import { PLUGIN_CONTRACT, isRecord } from "../../shared/plugins";

/**
 * plugin.json, validated. Anything not understood is a problem, not a guess: a
 * plugin either loads exactly as written or is listed as failed with the reason.
 */

export interface SourceSpec {
  readonly name: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** header -> NAME of `STUDIO_PLUGIN_<ID>_<NAME>` (or `<NAME>_FILE`); values never reach Lua. */
  readonly secretHeaders: Readonly<Record<string, string>>;
  readonly refreshSeconds: number;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

export interface StyleSpec { readonly file: string; readonly scope: "plugin" | "studio" }

export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly studio: number;
  readonly entry: string;
  readonly enabledByDefault: boolean;
  readonly sources: readonly SourceSpec[];
  readonly request: readonly string[];
  readonly styles: readonly StyleSpec[];
  readonly tokens: Readonly<Record<string, string>>;
  /** Same-site scripts the page loads (e.g. fridge.run's console runtime); origins must be operator-allowed. */
  readonly scripts: readonly string[];
  /**
   * The plugin paints behind the map: Studio leaves the map's floor see-through and gives it an empty, inert layer
   * (`[data-ui="landscape-backdrop"]`) under the map canvas for one of its scripts to draw into. Purely visual.
   */
  readonly backdrop: boolean;
  /** The page's light/dark choice comes from this cookie (same-origin hosts such as go.fridge.run). */
  readonly appearance?: Appearance;
}

export interface Appearance {
  readonly cookie: string; readonly dark: string; readonly light: string; readonly corner: boolean;
  /** "titles": Studio's own `title` hints are shown by the delayed-expansion tooltip too. */
  readonly tooltips?: "titles";
  /** "floating": map controls and the bottom dock float over the map instead of sitting in bars. */
  readonly layout?: "floating";
}

/** Studio's own ref prefixes: a plugin may not use one as its id. */
export const RESERVED_IDS = new Set([
  "lambda", "service", "task", "workflow", "agent", "resource", "route", "gateway", "island", "band", "prop",
  "local", "framework-stack", "contains", "edge", "input", "env", "studio", "plugin", "plugins", "plugin-files", "api",
]);
const FORBIDDEN_HEADERS = new Set(["host", "cookie", "set-cookie", "authorization", "proxy-authorization", "connection", "content-length", "transfer-encoding"]);
const HEADER = /^[a-z0-9-]{1,60}$/;
const FILE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export function readManifest(raw: unknown): PluginManifest {
  if (!isRecord(raw)) throw new Error("plugin.json must be an object.");
  const id = String(raw.id ?? "");
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) throw new Error("id must be lowercase letters, digits and hyphens (2-41 characters).");
  if (RESERVED_IDS.has(id)) throw new Error(`id "${id}" is reserved by Studio.`);
  if (typeof raw.name !== "string" || !raw.name.trim()) throw new Error("name is required.");
  if (typeof raw.version !== "string" || !/^\d+\.\d+\.\d+([-+][\w.]+)?$/.test(raw.version)) throw new Error("version must be semantic (1.2.3).");
  const studio = Number(raw.studio ?? 0);
  if (studio !== PLUGIN_CONTRACT) throw new Error(`written for plugin contract ${studio || "?"}; this Studio provides contract ${PLUGIN_CONTRACT}.`);
  const entry = raw.entry === undefined ? "main.lua" : String(raw.entry);
  if (!FILE.test(entry) || !entry.endsWith(".lua")) throw new Error("entry must be a .lua file inside the plugin.");
  for (const reserved of ["actions", "grants", "settings", "audience", "provides", "consumes"]) {
    if (reserved in raw) throw new Error(`"${reserved}" is reserved for a later plugin contract.`);
  }

  const sources: SourceSpec[] = [];
  if (raw.sources !== undefined) {
    if (!isRecord(raw.sources)) throw new Error("sources must be an object of named sources.");
    for (const [name, spec] of Object.entries(raw.sources)) {
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(name)) throw new Error(`source name "${name}" is invalid.`);
      if (!isRecord(spec) || typeof spec.url !== "string") throw new Error(`source ${name} needs a url.`);
      const headers = readHeaders(spec.headers, `source ${name} headers`);
      const githubRepos = githubUserReposUrl(spec.url);
      const secretHeaders = readHeaders(spec.secretHeaders, `source ${name} secretHeaders`, githubRepos);
      for (const value of Object.values(secretHeaders)) if (!/^[A-Z][A-Z0-9_]{0,40}$/.test(value)) throw new Error(`source ${name}: secretHeaders values name a variable (A-Z, 0-9, _).`);
      sources.push({
        name, url: spec.url, headers, secretHeaders,
        refreshSeconds: clamp(spec.refreshSeconds, 30, 5, 3600),
        maxBytes: clamp(spec.maxBytes, 2 * 1024 * 1024, 1024, 8 * 1024 * 1024),
        timeoutMs: clamp(spec.timeoutMs, 2500, 250, 10_000),
      });
    }
  }

  const request = raw.request === undefined ? [] : Array.isArray(raw.request) ? raw.request.map(value => String(value).toLowerCase()) : null;
  if (!request || request.some(value => !HEADER.test(value) || FORBIDDEN_HEADERS.has(value))) throw new Error("request must list readable request header names (no cookies or authorization).");

  const styles: StyleSpec[] = [];
  if (raw.styles !== undefined) {
    if (!Array.isArray(raw.styles)) throw new Error("styles must be a list.");
    for (const style of raw.styles) {
      const file = isRecord(style) ? String(style.file ?? "") : String(style);
      const scope = isRecord(style) && style.scope === "studio" ? "studio" : "plugin";
      if (!FILE.test(file) || !file.endsWith(".css") || file.includes("..")) throw new Error(`style ${file} must be a .css file inside the plugin.`);
      styles.push({ file, scope });
    }
  }

  const tokens: Record<string, string> = {};
  if (raw.tokens !== undefined) {
    if (!isRecord(raw.tokens)) throw new Error("tokens must map --custom-properties to values.");
    for (const [name, value] of Object.entries(raw.tokens)) {
      if (!/^--[A-Za-z0-9-]{1,80}$/.test(name) || typeof value !== "string" || /[;{}<>]/.test(value) || value.length > 200) throw new Error(`token ${name} is invalid.`);
      tokens[name] = value;
    }
  }

  let appearance: Appearance | undefined;
  if (raw.appearance !== undefined) {
    const value = raw.appearance;
    if (!isRecord(value) || typeof value.cookie !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(value.cookie)) throw new Error("appearance.cookie must name a cookie (letters, digits, _ and -).");
    const word = (key: string, fallback: string) => { const v = value[key] === undefined ? fallback : String(value[key]); if (!/^[A-Za-z0-9_-]{1,20}$/.test(v)) throw new Error(`appearance.${key} is invalid.`); return v; };
    if (value.tooltips !== undefined && value.tooltips !== "titles") throw new Error('appearance.tooltips may only be "titles".');
    if (value.layout !== undefined && value.layout !== "floating") throw new Error('appearance.layout may only be "floating".');
    appearance = { cookie: value.cookie, dark: word("dark", "dark"), light: word("light", "light"), corner: value.corner !== false, ...(value.tooltips === "titles" ? { tooltips: "titles" as const } : {}), ...(value.layout === "floating" ? { layout: "floating" as const } : {}) };
  }

  const scripts = raw.scripts === undefined ? [] : Array.isArray(raw.scripts) ? raw.scripts.map(String) : null;
  if (!scripts || scripts.length > 4 || scripts.some(url => !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/[A-Za-z0-9._~/-]+\.js$/.test(url))) throw new Error("scripts must list up to 4 https .js URLs.");

  return {
    id, name: raw.name.trim().slice(0, 80), version: raw.version, studio, scripts, backdrop: raw.backdrop === true, ...(appearance ? { appearance } : {}),
    ...(typeof raw.description === "string" ? { description: raw.description.slice(0, 400) } : {}),
    entry, enabledByDefault: raw.enabledByDefault !== false, sources, request, styles, tokens,
  };
}

function readHeaders(value: unknown, label: string, allowGithubAuthorization = false): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error(`${label} must be an object.`);
  const out: Record<string, string> = {};
  for (const [name, header] of Object.entries(value)) {
    const key = name.toLowerCase();
    const githubAuthorization = key === "authorization" && allowGithubAuthorization;
    if (!HEADER.test(key) || FORBIDDEN_HEADERS.has(key) && !githubAuthorization || typeof header !== "string" || /[\r\n]/.test(header)) throw new Error(`${label}: ${name} is not allowed.`);
    out[key] = header;
  }
  return out;
}

/** A secret bearer token is supported only for GitHub's authenticated repository listing. */
export function githubUserReposUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === "https://api.github.com" && url.pathname === "/user/repos";
  } catch { return false; }
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** `STUDIO_PLUGIN_<ID>_<NAME>`: the only environment a plugin's manifest can reach. */
export function pluginVariable(id: string, name: string): string {
  return `STUDIO_PLUGIN_${id.toUpperCase().replace(/-/g, "_")}_${name}`;
}
