import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { callHook, describeHooks } from "../server/plugins/lua";
import { readManifest } from "../server/plugins/manifest";
import { SourceCache } from "../server/plugins/sources";
import { compileStyles } from "../server/plugins/styles";
import { PluginRuntime } from "../server/plugins/runtime";
import { findObservedRef } from "../server/plugins/guard";
import { convertFragment, isObserved, readBlocks, readConsoleResult, safeHref } from "../shared/plugins";
import type { ModeModel } from "../shared/model";

const surface = { tokens: new Set(["--ink", "--sheet"]), dataUi: new Set(["bar", "tooltip", "canvas"]) };

function pluginDir(root: string, id: string, manifest: Record<string, unknown>, lua: string, extra: Record<string, string> = {}) {
  const dir = path.join(root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ id, name: id, version: "1.0.0", studio: 1, ...manifest }));
  writeFileSync(path.join(dir, "main.lua"), lua);
  for (const [file, content] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  }
  return dir;
}

function emptyModel(mode: "dev" | "prod" = "dev"): ModeModel {
  return { mode, status: "ok", targets: [], routes: [], resources: [], edges: [], workflows: [], fields: {}, diagnostics: [], evaluatedInMs: 0 } as unknown as ModeModel;
}

test("the Lua sandbox has no io, os, load or require, and enforces its budget", () => {
  assert.equal(callHook({ source: `return { lens = function(ctx, input) return tostring(input.port) .. "|" .. tostring(input.half) end }`, name: "t/main.lua", hook: "lens", ctx: {}, input: { port: 443, half: 0.5 } }).value, "443|0.5");
  // fengari integers are 32-bit; larger whole numbers (bytes of memory) must still cross.
  assert.equal(callHook({ source: `return { lens = function(ctx, input) return input.big > 1e10 end }`, name: "t/main.lua", hook: "lens", ctx: {}, input: { big: 16664473108 } }).value, true);
  const source = `return { lens = function(ctx, input) return { io = type(io), os = type(os), load = type(load), require = type(require), dofile = type(dofile), dump = type(string.dump), sum = 1 + input.n } end,
    spin = function() while true do end end }`;
  const result = callHook({ source, name: "t/main.lua", hook: "lens", ctx: {}, input: { n: 2 } });
  assert.deepEqual(result.value, { io: "nil", os: "nil", load: "nil", require: "nil", dofile: "nil", dump: "nil", sum: 3 });
  assert.throws(() => callHook({ source: `return { lens = function() while true do end end }`, name: "t/main.lua", hook: "lens", ctx: {}, input: {}, limits: { instructions: 200_000 } }), /instruction budget|time limit/);
  assert.equal(callHook({ source, name: "t/main.lua", hook: "toolbar", ctx: {}, input: {} }).present, false);
  assert.deepEqual(describeHooks(source, "t/main.lua"), ["lens", "spin"]);
});

test("manifests are strict: reserved ids, contract version, reserved fields, forbidden headers", () => {
  assert.throws(() => readManifest({ id: "lambda", name: "x", version: "1.0.0", studio: 1 }), /reserved/);
  // backdrop is opt-in and only ever true or false (a plugin that paints behind the map, e.g. an ocean)
  assert.equal(readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1 }).backdrop, false);
  assert.equal(readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, backdrop: true }).backdrop, true);
  assert.equal(readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, backdrop: "yes" }).backdrop, false);
  assert.throws(() => readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 2 }), /contract/);
  assert.throws(() => readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, actions: [] }), /reserved for a later/);
  assert.throws(() => readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, sources: { a: { url: "https://x", headers: { cookie: "a" } } } }), /not allowed/);
  assert.throws(() => readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, request: ["authorization"] }), /request/);
  assert.throws(() => readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, sources: { private: { url: "https://example.com/user/repos", secretHeaders: { authorization: "TOKEN" } } } }), /not allowed/);
  const github = readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, sources: { private: { url: "https://api.github.com/user/repos", secretHeaders: { authorization: "TOKEN" } } } });
  assert.equal(github.sources[0]?.secretHeaders.authorization, "TOKEN");
  const manifest = readManifest({ id: "ok-id", name: "x", version: "1.0.0", studio: 1, sources: { census: { url: "${ORIGIN}/api/census", secretHeaders: { "x-token": "TOKEN" } } } });
  assert.equal(manifest.sources[0]?.refreshSeconds, 30);
});

test("GitHub repository credentials use a bounded bearer token only on the approved endpoint", async () => {
  let sent = "";
  const cache = new SourceCache({ STUDIO_PLUGIN_ORIGINS: "https://api.github.com", STUDIO_PLUGIN_FRIDGE_REPOS_TOKEN: "ghp_123456789012345678901234567890123456" }, (async (_url: string | URL | Request, init?: RequestInit) => {
    sent = new Headers(init?.headers).get("authorization") ?? "";
    return new Response("[]", { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch);
  const source = readManifest({ id: "fridge-repos", name: "Repos", version: "1.0.0", studio: 1, sources: { private: { url: "https://api.github.com/user/repos", secretHeaders: { authorization: "TOKEN" } } } }).sources[0]!;
  const result = await cache.read("fridge-repos", source);
  assert.equal(result.ok, true);
  assert.equal(sent, "Bearer ghp_123456789012345678901234567890123456");
});

test("fragments become namespaced, observed Studio entities and drop dangling links", () => {
  const observed = convertFragment("whale-runtime", {
    sections: [{ id: "edge", title: "Edge" }],
    targets: [{ id: "caddy", title: "Caddy", section: "edge", artwork: "cube.svg", kind_label: "Front door" }, { id: "go", title: "Go" }, { id: "bad id!", title: "x" }],
    routes: [{ path: "/", target: "go" }, { path: "/x", target: "missing" }],
    edges: [{ from: "caddy", to: "go", label: "routes", relation: "routes" }, { from: "caddy", to: "missing" }],
  });
  assert.deepEqual(observed.targets.map(target => target.ref), ["whale-runtime:caddy", "whale-runtime:go"]);
  assert.equal(observed.targets[0]?.section, "Edge");
  assert.equal(observed.targets[0]?.observed?.kind, "Front door");
  assert.equal(observed.targets[1]?.observed?.kind, undefined);
  assert.equal(observed.targets[0]?.artwork?.url, "plugin-files/whale-runtime/assets/cube.svg");
  assert.ok(observed.targets.every(isObserved));
  assert.equal(observed.routes.length, 1);
  assert.equal(observed.edges.length, 1);
  assert.equal(observed.edges[0]?.relation, "routes");
});

test("plugin stylesheets are confined to the plugin; studio-scope sheets keep only the published surface", () => {
  const { css, warnings } = compileStyles("fridge-theme", [
    { file: "a.css", scope: "plugin", css: `:root { --x: 1 } .card { color: red } @import url(evil.css); .bg { background: url(assets/ice.png) } .bad { background: url(https://evil/x.png) }` },
    { file: "b.css", scope: "studio", css: `:root { --ink: #000; --nope: 1; color: red } [data-ui="bar"] { background: blue } .studio-class { color: red } [data-ui="unknown"] { color: red }` },
  ], { "--sheet": "#fff", "--made-up": "1" }, surface, "/aws-studio/plugin-files/fridge-theme/assets/");
  assert.match(css, /\[data-studio-plugin="fridge-theme"\] \{ --x: 1 \}/);
  assert.match(css, /\[data-studio-plugin="fridge-theme"\] \.card/);
  assert.match(css, /url\("\/aws-studio\/plugin-files\/fridge-theme\/assets\/ice\.png"\)/);
  assert.doesNotMatch(css, /evil/);
  assert.match(css, /--ink: #000/);
  assert.doesNotMatch(css, /--nope|color: red;?\s*\}\s*\[data-ui="bar"\]|studio-class|unknown/);
  assert.match(css, /\[data-ui="bar"\] \{ background: blue \}/);
  assert.match(css, /--sheet: #fff/);
  assert.ok(warnings.some(warning => /--made-up/.test(warning)));
});

test("the runtime isolates failures, honours enable state, and keeps secrets out of Lua", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "studio-plugins-"));
  const state = mkdtempSync(path.join(os.tmpdir(), "studio-plugin-state-"));
  pluginDir(root, "good", { sources: { census: { url: "${ORIGIN}/census", secretHeaders: { "x-token": "TOKEN" } } } }, `
    local M = {}
    function M.lenses() return { { id = "runtime", title = "Runtime" } } end
    function M.lens(ctx, input)
      local targets = {}
      for _, c in ipairs((ctx.sources.census or {}).containers or {}) do targets[#targets + 1] = { id = c.id, title = c.title, section = "Run" } end
      return { targets = targets, sections = { { id = "Run", title = "Run", caption = { "Observed." } } } }
    end
    function M.decorate(ctx, input) local out = {} for _, n in ipairs(input.nodes) do out[n.ref] = { label = n.title .. "!" } end return out end
    function M.toolbar(ctx) return { { type = "badge", text = tostring(ctx.sources.census ~= nil) .. ":" .. tostring(ctx.request["x-fridge-user"]) .. ":" .. tostring(ctx.request["x-token"]) } } end
    return M`);
  pluginDir(root, "broken", {}, `return { toolbar = function() error("boom") end }`);
  pluginDir(root, "bad-manifest", { studio: 9 }, `return {}`);
  pluginDir(root, "chatty", { request: ["x-fridge-user"] }, `return { toolbar = function(ctx) return { { type = "badge", text = ctx.request["x-fridge-user"] or "?" } } end }`);
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetcher = (async (url: string, init: { headers: Record<string, string> }) => {
    seen.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ containers: [{ id: "caddy", title: "Caddy" }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const runtime = new PluginRuntime({
    dirs: [root], stateDir: state, surface, basePath: "/",
    env: { STUDIO_PLUGIN_ORIGINS: "http://whale:8080", STUDIO_PLUGIN_GOOD_ORIGIN: "http://whale:8080", STUDIO_PLUGIN_GOOD_TOKEN: "s3cret" },
    fetcher,
  });
  const list = Object.fromEntries(runtime.list().map(info => [info.id, info]));
  assert.equal(list["bad-manifest"]?.status, "failed");
  assert.equal(list.good?.status, "ok");

  const presentation = await runtime.presentation("dev", "good/runtime", emptyModel());
  assert.deepEqual(presentation.lensModel?.targets.map(target => target.ref), ["good:caddy"]);
  assert.equal(presentation.decorations["good:caddy"]?.label, "Caddy!");
  assert.equal(seen[0]?.headers["x-token"], "s3cret");
  assert.equal(seen[0]?.url, "http://whale:8080/census");

  const chrome = await runtime.chrome({ "x-fridge-user": "kenny", "x-token": "leak" });
  const texts = chrome.toolbar.map(item => item.type === "badge" ? `${item.plugin}=${item.text}` : "");
  assert.ok(texts.includes("good=true:nil:nil"), "an unlisted header and the secret never reach Lua");
  assert.ok(texts.includes("chatty=kenny"));
  assert.ok(chrome.failures.some(failure => failure.plugin === "broken" && /boom/.test(failure.message)));

  runtime.setEnabled("good", false);
  const off = await runtime.presentation("dev", "good/runtime", emptyModel());
  assert.equal(off.lens, "application");
  assert.equal(off.lensModel, undefined);
  const reloaded = new PluginRuntime({ dirs: [root], stateDir: state, surface, basePath: "/", env: {}, fetcher });
  assert.equal(reloaded.list().find(info => info.id === "good")?.enabled, false, "the choice survives a restart");
});

test("sources outside STUDIO_PLUGIN_ORIGINS are refused", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "studio-plugins-"));
  pluginDir(root, "nosy", { sources: { x: { url: "https://example.com/data" } } }, `return { toolbar = function(ctx) return { { type = "badge", text = ctx.source_errors.x or "fetched" } } end }`);
  let called = false;
  const runtime = new PluginRuntime({ dirs: [root], stateDir: mkdtempSync(path.join(os.tmpdir(), "s-")), surface, basePath: "/", env: {}, fetcher: (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch });
  const chrome = await runtime.chrome({});
  assert.equal(called, false);
  assert.match(chrome.toolbar[0]?.type === "badge" ? chrome.toolbar[0].text : "", /not in STUDIO_PLUGIN_ORIGINS/);
});

test("the read-only guard finds plugin refs anywhere in a request body", () => {
  const ids = new Set(["whale-runtime"]);
  assert.equal(findObservedRef({ edits: [{ entity: "lambda:sign-in" }, { entity: "whale-runtime:caddy" }] }, ids, 0), "whale-runtime:caddy");
  assert.equal(findObservedRef({ description: "whale-runtime: a note with spaces" }, ids, 0), undefined);
  assert.equal(findObservedRef({ entity: "lambda:sign-in" }, ids, 0), undefined);
});

test("iam-scope flags wildcard access in an inspector section", async () => {
  const runtime = new PluginRuntime({ dirs: [path.join(__dirname, "..", "plugins")], stateDir: mkdtempSync(path.join(os.tmpdir(), "s-")), surface, basePath: "/", env: {} });
  const model = { ...emptyModel(), targets: [{ ref: "lambda:api", kind: "lambda", role: "http", id: "api", title: "/api", access: [{ actions: ["s3:*"], resources: ["*"] }], environment: [], secrets: [] }] } as unknown as ModeModel;
  const { sections } = await runtime.inspector({ ref: "lambda:api", kind: "target", mode: "dev", lens: "application" }, {}, model);
  const iam = sections.find(section => section.plugin === "iam-scope");
  assert.ok(iam);
  assert.match(JSON.stringify(iam.blocks), /s3:\*/);
});

test("the application module defaults from STUDIO_APPLICATION and remembers a choice", async () => {
  const { StudioModules } = await import("../server/plugins/modules");
  const dir = mkdtempSync(path.join(os.tmpdir(), "studio-modules-"));
  assert.equal(new StudioModules(dir, {}).application, true);
  assert.equal(new StudioModules(dir, { STUDIO_APPLICATION: "off" }).application, false);
  new StudioModules(dir, { STUDIO_APPLICATION: "off" }).set({ application: true });
  assert.equal(new StudioModules(dir, { STUDIO_APPLICATION: "off" }).application, true, "a choice made in Studio wins over the default");
});

test("hooks run in worker threads: the main thread stays free and a runaway hook is stopped", async () => {
  const { LuaPool } = await import("../server/plugins/lua-pool");
  const pool = new LuaPool(1);
  try {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 10);
    const slow = pool.run({ source: `return { lens = function() local x = 0 for i = 1, 3000000 do x = x + i end return x end }`, name: "t/main.lua", hook: "lens", ctx: {}, input: {} });
    const value = await slow;
    clearInterval(timer);
    assert.equal(value.present, true);
    assert.ok(ticks > 0, "the main thread kept running while Lua worked");
    await assert.rejects(pool.run({ source: `return { lens = function() while true do end end }`, name: "t/main.lua", hook: "lens", ctx: {}, input: {}, limits: { milliseconds: 300, instructions: 1e12 } }), /time limit|instruction/);
    const after = await pool.run({ source: `return { lens = function() return 7 end }`, name: "t/main.lua", hook: "lens", ctx: {}, input: {} });
    assert.equal(after.value, 7, "a replacement worker takes over");
  } finally {
    await pool.close();
  }
});

test("graph blocks: positioned nodes, connections only between them, links checked, sizes bounded", () => {
  const [graph] = readBlocks([{
    type: "graph", title: "Release", href: "https://go.fridge.run/freon/?project=3", nodeWidth: 9999,
    nodes: [
      { id: "n1", x: 30, y: 30, title: "Build", icon: "🧱", badge: "S", status: "running", href: "https://go.fridge.run/freon/?project=3&node=1" },
      { id: "n2", x: 260, y: 1e9, title: "Ship", status: "Not A Word", href: "javascript:alert(1)" },
      { id: "n1", x: 0, y: 0, title: "duplicate id" },
      { id: "n3", x: "left", y: 0, title: "no position" },
    ],
    edges: [{ from: "n1", to: "n2", kind: "depends_on", label: "then" }, { from: "n1", to: "ghost" }, { from: "n2", to: "n1", kind: "loop" }],
  }]);
  assert.equal(graph?.type, "graph");
  if (graph?.type !== "graph") return;
  assert.deepEqual(graph.nodes.map(node => node.id), ["n1", "n2"]);
  assert.equal(graph.nodes[1]!.y, 20000);
  assert.equal(graph.nodes[1]!.status, undefined);
  assert.equal(graph.nodes[1]!.href, undefined);
  assert.equal(graph.nodes[0]!.href, "https://go.fridge.run/freon/?project=3&node=1");
  assert.deepEqual(graph.edges.map(edge => `${edge.from}>${edge.to}:${edge.kind ?? ""}`), ["n1>n2:depends_on", "n2>n1:loop"]);
  assert.equal(graph.nodeWidth, 164);
  assert.deepEqual(readBlocks([{ type: "graph", nodes: [] }]), []);
});

test("links and console routes refuse other sites in disguise", () => {
  for (const bad of ["//evil.com", "/\\evil.com", "javascript:alert(1)", "/ok\nnext", "https://ok.example/\u0000"]) assert.equal(safeHref(bad), undefined, bad);
  for (const good of ["/plugins/x/y", "https://go.fridge.run/freon/?project=1"]) assert.equal(safeHref(good), good);
  assert.equal(readConsoleResult({ kind: "nav", route: "/\\evil.com", text: "" })?.kind, "error");
  assert.equal(readConsoleResult({ kind: "nav", route: "/aws-studio/plugins/a/b", text: "" })?.kind, "nav");
});
