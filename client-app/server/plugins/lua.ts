import { createRequire } from "node:module";

/**
 * The plugin Lua sandbox (salvaged from the `fridge-enhanced` branch and widened).
 *
 * Each call gets a fresh VM: no state leaks between calls or plugins. The VM has
 * `string`, `table`, `math`, `utf8` and a trimmed base library; there is no `io`,
 * `os`, `package`, `require`, `load`, `dofile`, `debug` or `collectgarbage`. A
 * count hook enforces an instruction budget and a wall-clock limit. Values cross
 * the boundary as JSON only.
 */

const require = createRequire(import.meta.url);
const fengari = require("fengari") as {
  readonly lua: Record<string, (...args: any[]) => any> & Record<string, number>;
  readonly lauxlib: Record<string, (...args: any[]) => any> & Record<string, number>;
  readonly lualib: Record<string, (...args: any[]) => any>;
  readonly to_luastring: (value: string) => unknown;
  readonly to_jsstring: (value: unknown) => string;
};
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = fengari;

export const LUA_LIMITS = {
  sourceBytes: 256 * 1024,
  inputBytes: 4 * 1024 * 1024,
  outputBytes: 2 * 1024 * 1024,
  instructions: 20_000_000,
  milliseconds: 1500,
};

/** Marks "the plugin has no such hook", distinct from a hook returning nil. */
const ABSENT = "\u0000studio:absent";

export class LuaPluginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LuaPluginError";
  }
}

export interface LuaCall {
  readonly source: string;
  /** Chunk name used in error messages, e.g. `whale-runtime/main.lua`. */
  readonly name: string;
  readonly hook: string;
  readonly ctx: unknown;
  readonly input: unknown;
  readonly limits?: Partial<typeof LUA_LIMITS>;
}

export interface LuaResult {
  readonly present: boolean;
  readonly value: unknown;
  readonly logs: readonly string[];
}

const STRIP = ["dofile", "loadfile", "load", "loadstring", "collectgarbage", "print", "rawequal", "rawlen", "require", "module"];

export function callHook(call: LuaCall): LuaResult {
  const limits = { ...LUA_LIMITS, ...call.limits };
  if (Buffer.byteLength(call.source, "utf8") > limits.sourceBytes) throw new LuaPluginError(`${call.name} exceeds ${limits.sourceBytes / 1024} KiB.`);
  const encoded = JSON.stringify({ ctx: call.ctx, input: call.input });
  if (encoded === undefined || Buffer.byteLength(encoded, "utf8") > limits.inputBytes) throw new LuaPluginError("hook input is too large.");

  const logs: string[] = [];
  const state = lauxlib.luaL_newstate();
  try {
    openSafeLibraries(state);
    let instructions = 0;
    const started = Date.now();
    lua.lua_sethook(state, () => {
      instructions += 10_000;
      if (instructions > limits.instructions || Date.now() - started > limits.milliseconds) {
        lua.lua_pushstring(state, to_luastring(instructions > limits.instructions ? "instruction budget exceeded" : "time limit exceeded"));
        lua.lua_error(state);
      }
    }, lua.LUA_MASKCOUNT, 10_000);

    installStudioTable(state, logs);
    pushJson(state, call.ctx); lua.lua_setglobal(state, to_luastring("__ctx"));
    pushJson(state, call.input); lua.lua_setglobal(state, to_luastring("__input"));
    lua.lua_pushstring(state, to_luastring(call.hook)); lua.lua_setglobal(state, to_luastring("__hook"));
    lua.lua_pushstring(state, to_luastring(ABSENT)); lua.lua_setglobal(state, to_luastring("__absent"));

    const loaded = lauxlib.luaL_loadbuffer(state, to_luastring(call.source), null, to_luastring(`@${call.name}`));
    if (loaded !== lua.LUA_OK) throw new LuaPluginError(readError(state));
    // The chunk is the plugin; the dispatcher below is ours.
    lua.lua_setglobal(state, to_luastring("__chunk"));
    const dispatcher = `
      local plugin = __chunk()
      if type(plugin) ~= "table" then error("main.lua must return a table of hook functions", 0) end
      local hook = plugin[__hook]
      if hook == nil then return __absent end
      if type(hook) ~= "function" then error("hook " .. __hook .. " is not a function", 0) end
      return hook(__ctx, __input)`;
    if (lauxlib.luaL_loadstring(state, to_luastring(dispatcher)) !== lua.LUA_OK) throw new LuaPluginError(readError(state));
    if (lua.lua_pcall(state, 0, 1, 0) !== lua.LUA_OK) throw new LuaPluginError(readError(state));
    if (lua.lua_type(state, -1) === lua.LUA_TSTRING && to_jsstring(lua.lua_tostring(state, -1)) === ABSENT) return { present: false, value: null, logs };
    const value = readJson(state, -1, 0);
    if (Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8") > limits.outputBytes) throw new LuaPluginError("hook output is too large.");
    return { present: true, value, logs };
  } finally {
    lua.lua_close(state);
  }
}

/** Lists the hook functions a plugin defines, without calling any of them. */
export function describeHooks(source: string, name: string): string[] {
  if (Buffer.byteLength(source, "utf8") > LUA_LIMITS.sourceBytes) throw new LuaPluginError(`${name} exceeds ${LUA_LIMITS.sourceBytes / 1024} KiB.`);
  const state = lauxlib.luaL_newstate();
  try {
    openSafeLibraries(state);
    installStudioTable(state, []);
    let instructions = 0;
    lua.lua_sethook(state, () => {
      instructions += 10_000;
      if (instructions > LUA_LIMITS.instructions) { lua.lua_pushstring(state, to_luastring("instruction budget exceeded")); lua.lua_error(state); }
    }, lua.LUA_MASKCOUNT, 10_000);
    if (lauxlib.luaL_loadbuffer(state, to_luastring(source), null, to_luastring(`@${name}`)) !== lua.LUA_OK) throw new LuaPluginError(readError(state));
    lua.lua_setglobal(state, to_luastring("__chunk"));
    const lister = `
      local plugin = __chunk()
      if type(plugin) ~= "table" then error("main.lua must return a table of hook functions", 0) end
      local names = {}
      for key, value in pairs(plugin) do if type(key) == "string" and type(value) == "function" then names[#names + 1] = key end end
      table.sort(names)
      return names`;
    if (lauxlib.luaL_loadstring(state, to_luastring(lister)) !== lua.LUA_OK) throw new LuaPluginError(readError(state));
    if (lua.lua_pcall(state, 0, 1, 0) !== lua.LUA_OK) throw new LuaPluginError(readError(state));
    const names = readJson(state, -1, 0);
    return Array.isArray(names) ? names.filter((value): value is string => typeof value === "string") : [];
  } finally {
    lua.lua_close(state);
  }
}

function openSafeLibraries(state: unknown): void {
  const open = (name: string, opener: (...args: any[]) => any) => {
    lauxlib.luaL_requiref(state, to_luastring(name), opener, 1);
    lua.lua_pop(state, 1);
  };
  open("_G", lualib.luaopen_base!);
  open("string", lualib.luaopen_string!);
  open("table", lualib.luaopen_table!);
  open("math", lualib.luaopen_math!);
  open("utf8", lualib.luaopen_utf8!);
  for (const name of STRIP) { lua.lua_pushnil(state); lua.lua_setglobal(state, to_luastring(name)); }
  // string.dump would hand bytecode back to a loader we no longer expose; remove it anyway.
  lua.lua_getglobal(state, to_luastring("string"));
  lua.lua_pushnil(state); lua.lua_setfield(state, -2, to_luastring("dump"));
  lua.lua_pop(state, 1);
  // math.random is deterministic per call; seeding is pointless in a fresh VM.
}

/** The `studio` helper table: logging, a JSON null, wildcard tests and small text helpers. */
function installStudioTable(state: unknown, logs: string[]): void {
  lua.lua_createtable(state, 0, 6);
  lua.lua_pushjsfunction(state, (s: unknown) => {
    if (logs.length < 100) logs.push(to_jsstring(lauxlib.luaL_tolstring(s, 1, null)).slice(0, 500));
    return 0;
  });
  lua.lua_setfield(state, -2, to_luastring("log"));
  lua.lua_pushjsfunction(state, (s: unknown) => {
    const value = lua.lua_type(s, 1) === lua.LUA_TSTRING ? to_jsstring(lua.lua_tostring(s, 1)) : "";
    lua.lua_pushboolean(s, value.includes("*") || value.includes("?"));
    return 1;
  });
  lua.lua_setfield(state, -2, to_luastring("wildcard"));
  lua.lua_pushjsfunction(state, (s: unknown) => {
    const value = lua.lua_type(s, 1) === lua.LUA_TSTRING ? to_jsstring(lua.lua_tostring(s, 1)) : "";
    let decoded = value;
    try { decoded = decodeURIComponent(value); } catch { decoded = ""; }
    lua.lua_pushstring(s, to_luastring(decoded));
    return 1;
  });
  lua.lua_setfield(state, -2, to_luastring("uri_decode"));
  lua.lua_pushjsfunction(state, (s: unknown) => {
    const bytes = lua.lua_type(s, 1) === lua.LUA_TNUMBER ? Number(lua.lua_tonumber(s, 1)) : 0;
    lua.lua_pushstring(s, to_luastring(formatBytes(bytes)));
    return 1;
  });
  lua.lua_setfield(state, -2, to_luastring("bytes"));
  lua.lua_pushjsfunction(state, (s: unknown) => {
    const seconds = lua.lua_type(s, 1) === lua.LUA_TNUMBER ? Number(lua.lua_tonumber(s, 1)) : 0;
    lua.lua_pushstring(s, to_luastring(seconds > 0 ? new Date(seconds * 1000).toISOString() : ""));
    return 1;
  });
  lua.lua_setfield(state, -2, to_luastring("iso_time"));
  lua.lua_setglobal(state, to_luastring("studio"));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const power = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** power;
  return `${value >= 10 || power === 0 ? Math.round(value) : value.toFixed(1)} ${units[power]}`;
}

function pushJson(state: unknown, value: unknown, depth = 0): void {
  if (depth > 64) throw new LuaPluginError("input is nested too deeply.");
  if (value === null || value === undefined) return void lua.lua_pushnil(state);
  if (typeof value === "string") return void lua.lua_pushstring(state, to_luastring(value));
  // Whole numbers stay integers in Lua (so tostring(443) is "443", not "443.0"). fengari's
  // integers are 32-bit: anything larger (byte counts, timestamps in ms) stays a float.
  if (typeof value === "number") return void (!Number.isFinite(value) ? lua.lua_pushnil(state) : Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? lua.lua_pushinteger(state, value) : lua.lua_pushnumber(state, value));
  if (typeof value === "boolean") return void lua.lua_pushboolean(state, value);
  if (Array.isArray(value)) {
    lua.lua_createtable(state, value.length, 0);
    value.forEach((item, index) => { pushJson(state, item, depth + 1); lua.lua_rawseti(state, -2, index + 1); });
    return;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    lua.lua_createtable(state, 0, entries.length);
    for (const [key, item] of entries) { pushJson(state, item, depth + 1); lua.lua_setfield(state, -2, to_luastring(key)); }
    return;
  }
  lua.lua_pushnil(state);
}

function readJson(state: unknown, index: number, depth: number): unknown {
  if (depth > 64) throw new LuaPluginError("output is nested too deeply.");
  const type = lua.lua_type(state, index);
  if (type === lua.LUA_TNIL) return null;
  if (type === lua.LUA_TBOOLEAN) return lua.lua_toboolean(state, index);
  if (type === lua.LUA_TNUMBER) { const value = lua.lua_tonumber(state, index); return Number.isFinite(value) ? value : null; }
  if (type === lua.LUA_TSTRING) return to_jsstring(lua.lua_tostring(state, index));
  if (type !== lua.LUA_TTABLE) return null;

  const absolute = lua.lua_absindex(state, index);
  const length = lua.lua_rawlen(state, absolute);
  const array: unknown[] = [];
  const object: Record<string, unknown> = {};
  let onlyArrayKeys = true;
  lua.lua_pushnil(state);
  while (lua.lua_next(state, absolute) !== 0) {
    const keyType = lua.lua_type(state, -2);
    if (keyType === lua.LUA_TNUMBER) {
      const key = lua.lua_tointeger(state, -2);
      if (!Number.isInteger(key) || key < 1 || key > length) { onlyArrayKeys = false; object[String(key)] = readJson(state, -1, depth + 1); }
      else array[key - 1] = readJson(state, -1, depth + 1);
    } else if (keyType === lua.LUA_TSTRING) {
      onlyArrayKeys = false;
      object[to_jsstring(lua.lua_tostring(state, -2))] = readJson(state, -1, depth + 1);
    }
    lua.lua_pop(state, 1);
  }
  if (onlyArrayKeys) return array;
  for (let i = 0; i < array.length; i += 1) if (array[i] !== undefined) object[String(i + 1)] = array[i];
  return object;
}

function readError(state: unknown): string {
  return to_jsstring(lauxlib.luaL_tolstring(state, -1, null));
}
