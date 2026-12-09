import type { ModelEdge, ModelResource, ModelRoute, ModelTarget, TargetKind } from "./model";

/**
 * The plugin contract shared by the Studio server and page.
 *
 * Plugins are read-only visualisers. What they contribute is converted here from a
 * small, provider-neutral fragment into Studio's own model types and marked
 * `observed`. Observed entities live only in the presentation: they are never part
 * of the snapshot, so drafts, plans, applies and deploys cannot see them.
 */

/** Manifests declare the contract they were written for. */
export const PLUGIN_CONTRACT = 1;

export const READ_HOOKS = [
  "lenses", "lens", "overlay", "diagnostics", "decorate", "legend",
  "identity", "identity_provider", "iam_analyze",
  "toolbar", "panels", "inspector", "pages", "page", "commands", "frame", "sightline", "here", "console", "coding", "graphql",
] as const;
export type PluginHook = typeof READ_HOOKS[number];

/** Reserved for a later contract version; a plugin may not define them yet. */
export const RESERVED_HOOKS = ["actions", "propose"] as const;

export interface ObservedMark {
  readonly plugin: string;
  readonly lens?: string;
  /** What the plugin calls this kind of thing, in its own words ("Postgres database", "FaaS app"). */
  readonly kind?: string;
}

export interface PluginLens { readonly plugin: string; readonly id: string; readonly title: string; readonly description?: string; readonly default?: true }
export interface PluginPage { readonly plugin: string; readonly id: string; readonly title: string; readonly icon?: string }

export interface PluginInfo {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly origin: string;
  readonly enabled: boolean;
  readonly status: "ok" | "failed" | "disabled";
  readonly problems: readonly string[];
  readonly hooks: readonly PluginHook[];
  readonly stylesheet: boolean;
  readonly tokens: Readonly<Record<string, string>>;
  /** Scripts this plugin loads into the page (already checked against the operator's allowlist). */
  readonly scripts: readonly string[];
  /** It draws behind the map (see the manifest's `backdrop`). */
  readonly backdrop?: boolean;
  readonly appearance?: { readonly cookie: string; readonly dark: string; readonly light: string; readonly corner: boolean; readonly tooltips?: "titles"; readonly layout?: "floating" };
}

// ---------------------------------------------------------------------------
// Fragments: what a lens or an overlay returns
// ---------------------------------------------------------------------------

export interface FragmentSection { readonly id: string; readonly title: string; readonly caption?: readonly string[] }
export interface FragmentTarget {
  readonly id: string;
  readonly title: string;
  readonly kind?: TargetKind;
  readonly section?: string;
  readonly artwork?: string;
  readonly description?: string;
  /** Shown wherever Studio names a kind (hover, inspector, navigator) instead of its own AWS terms. */
  readonly kind_label?: string;
}
export interface FragmentRoute {
  readonly id?: string;
  readonly path: string;
  readonly target: string;
  readonly kind?: ModelRoute["kind"];
  readonly methods?: "*" | readonly string[];
  readonly auth?: boolean;
}
export interface FragmentEdge { readonly id?: string; readonly from: string; readonly to: string; readonly label?: string; readonly detail?: string; readonly relation?: "routes" | "integration" | "contains" }
export interface FragmentResource { readonly id: string; readonly path: readonly string[]; readonly note?: string }
export interface Fragment {
  readonly sections?: readonly FragmentSection[];
  readonly targets?: readonly FragmentTarget[];
  readonly routes?: readonly FragmentRoute[];
  readonly edges?: readonly FragmentEdge[];
  readonly resources?: readonly FragmentResource[];
}

/** A fragment converted into Studio types. Refs are `<plugin>:<id>`. */
export interface ObservedModel {
  readonly sections: readonly (FragmentSection & { readonly plugin: string })[];
  readonly targets: readonly ModelTarget[];
  readonly routes: readonly ModelRoute[];
  readonly edges: readonly ModelEdge[];
  readonly resources: readonly ModelResource[];
}

export const EMPTY_OBSERVED: ObservedModel = { sections: [], targets: [], routes: [], edges: [], resources: [] };

// ---------------------------------------------------------------------------
// Decorations, diagnostics, legend
// ---------------------------------------------------------------------------

export type DecorationTone = "neutral" | "good" | "warn" | "bad" | "info";
export interface Decoration {
  readonly artwork?: string;
  readonly badge?: string;
  readonly tone?: DecorationTone;
  readonly label?: string;
  readonly tooltip?: string;
}
export interface PluginDiagnostic { readonly plugin: string; readonly entity?: string; readonly severity: "info" | "warning" | "error"; readonly message: string }
export interface LegendItem { readonly plugin: string; readonly label: string; readonly tone?: DecorationTone; readonly artwork?: string }

/** Everything the presentation pipeline needs for one mode and lens, in one answer. */
export interface Presentation {
  readonly mode: "dev" | "prod";
  readonly lens: string;
  readonly lenses: readonly PluginLens[];
  /** Present when a plugin lens is chosen: replaces the visible model. */
  readonly lensModel?: ObservedModel;
  readonly overlays: ObservedModel;
  readonly diagnostics: readonly PluginDiagnostic[];
  readonly decorations: Readonly<Record<string, Decoration & { readonly plugin: string }>>;
  readonly legend: readonly LegendItem[];
  readonly failures: readonly { readonly plugin: string; readonly hook: PluginHook; readonly message: string }[];
}

// ---------------------------------------------------------------------------
// Declarative UI
// ---------------------------------------------------------------------------

export type Block =
  | { readonly type: "heading"; readonly text: string; readonly level?: 2 | 3 | 4 }
  | { readonly type: "text"; readonly text: string; readonly tone?: DecorationTone }
  | { readonly type: "markdown"; readonly text: string }
  | { readonly type: "kv"; readonly items: readonly { readonly key: string; readonly value: string; readonly tooltip?: string; readonly more?: string }[] }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: "list"; readonly items: readonly string[]; readonly ordered?: boolean }
  | { readonly type: "badge"; readonly text: string; readonly tone?: DecorationTone; readonly tooltip?: string; readonly more?: string }
  | { readonly type: "metric"; readonly label: string; readonly value: string; readonly tone?: DecorationTone; readonly tooltip?: string }
  | { readonly type: "link"; readonly text: string; readonly href: string; readonly tooltip?: string; readonly more?: string }
  | { readonly type: "entity"; readonly text: string; readonly ref: string }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "divider" }
  | { readonly type: "group"; readonly title?: string; readonly blocks: readonly Block[]; readonly collapsed?: boolean }
  /** A directed graph drawn as its own app draws it: boxes at given positions, curved connections. Read-only. */
  | GraphBlock;

export interface GraphBlock {
  readonly type: "graph";
  readonly title?: string;
  /** Where the whole graph lives natively (opened from the graph's caption). */
  readonly href?: string;
  readonly nodeWidth: number;
  readonly nodeHeight: number;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}
export interface GraphNode {
  readonly id: string; readonly x: number; readonly y: number; readonly title: string;
  readonly icon?: string; readonly badge?: string;
  /** A word the plugin's stylesheet keys on (`[data-status="running"]`). */
  readonly status?: string; readonly tone?: DecorationTone; readonly flag?: string;
  readonly href?: string; readonly tooltip?: string; readonly more?: string;
}
export interface GraphEdge { readonly from: string; readonly to: string; readonly kind?: string; readonly label?: string }

export type ToolbarItem =
  | { readonly type: "link"; readonly text: string; readonly href: string; readonly icon?: string; readonly tooltip?: string; readonly more?: string }
  /** An image link (a site's own "back home" art); src/srcset are plugin assets. */
  | { readonly type: "image"; readonly src: string; readonly srcset?: string; readonly alt: string; readonly href: string; readonly width?: number; readonly height?: number; readonly tooltip?: string; readonly more?: string }
  | { readonly type: "search"; readonly placeholder: string; readonly action: string; readonly param: string; readonly shortcut?: string }
  | { readonly type: "badge"; readonly text: string; readonly tone?: DecorationTone; readonly tooltip?: string; readonly more?: string };

/** A plugin-drawn app bar: Studio's own views then sit in the bar's second row (the "app row"). */
export interface PluginFrame {
  readonly plugin: string;
  readonly brand: { readonly text: string; readonly suffix?: string; readonly href: string; readonly logo?: string; readonly logo2x?: string };
  readonly actions: readonly (ToolbarItem & { readonly plugin: string })[];
}

export interface PluginPanel { readonly plugin: string; readonly id: string; readonly title: string; readonly icon?: string; readonly blocks: readonly Block[] }
export interface PluginCommand { readonly plugin: string; readonly title: string; readonly run: { readonly navigate?: string; readonly open_url?: string; readonly select?: string } }
export interface PluginIdentity { readonly plugin: string; readonly id: string; readonly handle: string; readonly name: string; readonly groups: readonly string[]; readonly source: string }
export interface IdentityProviderView {
  readonly plugin: string;
  readonly title: string;
  readonly issuer?: string;
  readonly audience?: string;
  readonly claims?: Readonly<Record<string, string>>;
  readonly groups?: readonly string[];
  readonly blocks?: readonly Block[];
}

/** The chrome contributions of every enabled plugin, in one answer. */
export interface PluginChrome {
  readonly toolbar: readonly (ToolbarItem & { readonly plugin: string })[];
  readonly panels: readonly PluginPanel[];
  /** Sections in the Agent's Coding tab (e.g. workflows from another tool), same shape as panels. */
  readonly coding: readonly PluginPanel[];
  /** Sections at the foot of the GraphQL workspace (e.g. another service's schema, read-only), same shape as panels. */
  readonly graphql: readonly PluginPanel[];
  readonly pages: readonly PluginPage[];
  readonly commands: readonly PluginCommand[];
  readonly identity?: PluginIdentity;
  readonly identityProviders: readonly IdentityProviderView[];
  readonly frame?: PluginFrame;
  readonly failures: readonly { readonly plugin: string; readonly hook: PluginHook; readonly message: string }[];
}

// ---------------------------------------------------------------------------
// Validation and conversion (pure; the server runs it on every hook result)
// ---------------------------------------------------------------------------

const ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
const TONES: readonly DecorationTone[] = ["neutral", "good", "warn", "bad", "info"];
const KINDS: readonly TargetKind[] = ["lambda", "service", "task", "workflow", "agent"];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const list = (value: unknown, limit: number): unknown[] => Array.isArray(value) ? value.slice(0, limit) : [];
const text = (value: unknown, limit: number): string | undefined => typeof value === "string" ? value.slice(0, limit) : typeof value === "number" || typeof value === "boolean" ? String(value).slice(0, limit) : undefined;
const tone = (value: unknown): DecorationTone | undefined => TONES.includes(value as DecorationTone) ? value as DecorationTone : undefined;

/** Plugin artwork must come from the plugin's own assets. */
export function pluginAssetUrl(plugin: string, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/^assets\//, "");
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:svg|png|webp|jpe?g)$/i.test(name) || name.includes("..")) return undefined;
  return `plugin-files/${encodeURIComponent(plugin)}/assets/${name}`;
}

export function convertFragment(plugin: string, raw: unknown, lens?: string): ObservedModel {
  if (!isRecord(raw)) throw new Error("expected a fragment table");
  const mark: ObservedMark = lens ? { plugin, lens } : { plugin };
  const ref = (id: string) => `${plugin}:${id}`;
  const sections = list(raw.sections, 64).flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string" || !ID.test(item.id)) return [];
    return [{ plugin, id: item.id, title: text(item.title, 120) ?? item.id, ...(Array.isArray(item.caption) ? { caption: item.caption.flatMap(line => text(line, 300) ?? []).slice(0, 4) } : {}) }];
  });
  const sectionTitle = new Map(sections.map(section => [section.id, section.title]));
  const seen = new Set<string>();
  const targets: ModelTarget[] = list(raw.targets, 2000).flatMap((item): ModelTarget[] => {
    if (!isRecord(item) || typeof item.id !== "string" || !ID.test(item.id) || seen.has(item.id)) return [];
    seen.add(item.id);
    const kind = KINDS.includes(item.kind as TargetKind) ? item.kind as TargetKind : "service";
    const artwork = pluginAssetUrl(plugin, item.artwork);
    const kindLabel = text(item.kind_label, 80);
    const section = typeof item.section === "string" ? sectionTitle.get(item.section) ?? text(item.section, 120) : undefined;
    return [{
      ref: ref(item.id), kind, id: item.id, role: kind === "agent" ? "agent" : "service",
      title: text(item.title, 160) ?? item.id,
      ...(section ? { section } : {}),
      ...(artwork ? { artwork: { url: artwork, alt: text(item.title, 160) ?? item.id } } : {}),
      origins: [`plugin:${plugin}`],
      constructId: `${plugin}-${item.id}`, constructIdPinned: true,
      lanes: { deploy: "none", origin: "derived", local: false, cloud: false, dev: true, prod: true, note: text(item.description, 300) ?? `Observed by the ${plugin} plugin; read-only.` },
      compute: kind === "agent" ? { kind: "agent", auth: false, gateways: [] } : { kind: "container", cpu: 0, memoryMiB: 0, subnet: "public", architecture: "observed" },
      placement: { kind: "outside", reason: `Observed by the ${plugin} plugin; not part of this application's source.` },
      environment: [], secrets: [], access: [], requirements: 0, outputs: [],
      observed: kindLabel ? { ...mark, kind: kindLabel } : mark,
    }];
  });
  const routes: ModelRoute[] = list(raw.routes, 4000).flatMap((item, index): ModelRoute[] => {
    if (!isRecord(item) || typeof item.target !== "string" || !seen.has(item.target)) return [];
    const path = text(item.path, 300);
    if (!path) return [];
    const kind = item.kind === "http" || item.kind === "webSocket" || item.kind === "agent" ? item.kind : "service";
    const methods = item.methods === "*" ? "*" as const : Array.isArray(item.methods) ? item.methods.flatMap(method => text(method, 12) ?? []).slice(0, 12) : undefined;
    return [{
      id: `${plugin}:route:${typeof item.id === "string" && ID.test(item.id) ? item.id : index}`,
      kind, path, browserPath: path, ...(methods ? { methods } : {}),
      auth: item.auth === true, target: ref(item.target), origin: `plugin:${plugin}`, observed: mark,
    }];
  });
  const ends = new Set([...seen].map(ref));
  const edgeIds = new Set<string>();
  const edges: ModelEdge[] = list(raw.edges, 8000).flatMap((item, index): ModelEdge[] => {
    if (!isRecord(item) || typeof item.from !== "string" || typeof item.to !== "string") return [];
    const from = ref(item.from), to = ref(item.to);
    if (!ends.has(from) || !ends.has(to) || from === to) return [];
    const relation = item.relation === "routes" || item.relation === "contains" ? item.relation : "integration";
    let id = `${plugin}:edge:${typeof item.id === "string" && ID.test(item.id) ? item.id : `${item.from}->${item.to}`}`;
    if (edgeIds.has(id)) id = `${id}#${index}`;
    edgeIds.add(id);
    const detail = text(item.detail, 300);
    return [{ id, relation, from, to, provenance: "derived", label: text(item.label, 120) ?? "observed", ...(detail ? { detail } : {}), observed: mark }];
  });
  const resources: ModelResource[] = list(raw.resources, 4000).flatMap((item): ModelResource[] => {
    if (!isRecord(item) || typeof item.id !== "string" || !ID.test(item.id)) return [];
    const path = list(item.path, 8).flatMap(part => text(part, 120) ?? []);
    if (!path.length) return [];
    const note = text(item.note, 300);
    return [{ id: ref(`resource:${item.id}`), path, kind: "construct", absent: false, ...(note ? { note } : {}), observed: mark }];
  });
  return { sections, targets, routes, edges, resources };
}

export function mergeObserved(parts: readonly ObservedModel[]): ObservedModel {
  return {
    sections: parts.flatMap(part => part.sections),
    targets: parts.flatMap(part => part.targets),
    routes: parts.flatMap(part => part.routes),
    edges: parts.flatMap(part => part.edges),
    resources: parts.flatMap(part => part.resources),
  };
}

export function readDecorations(plugin: string, raw: unknown): Record<string, Decoration & { plugin: string }> {
  if (!isRecord(raw)) return {};
  const out: Record<string, Decoration & { plugin: string }> = {};
  for (const [key, value] of Object.entries(raw).slice(0, 4000)) {
    if (!isRecord(value) || !ID.test(key)) continue;
    const artwork = pluginAssetUrl(plugin, value.artwork);
    const decoration = {
      plugin,
      ...(artwork ? { artwork } : {}),
      ...(text(value.badge, 24) ? { badge: text(value.badge, 24) } : {}),
      ...(tone(value.tone) ? { tone: tone(value.tone) } : {}),
      ...(text(value.label, 160) ? { label: text(value.label, 160) } : {}),
      ...(text(value.tooltip, 400) ? { tooltip: text(value.tooltip, 400) } : {}),
    };
    out[key] = decoration;
  }
  return out;
}

export function readDiagnostics(plugin: string, raw: unknown): PluginDiagnostic[] {
  return list(raw, 500).flatMap((item): PluginDiagnostic[] => {
    if (!isRecord(item)) return [];
    const message = text(item.message, 400);
    if (!message) return [];
    const severity = item.severity === "error" || item.severity === "warning" ? item.severity : "info";
    return [{ plugin, severity, message, ...(typeof item.entity === "string" && ID.test(item.entity) ? { entity: item.entity } : {}) }];
  });
}

export function readLegend(plugin: string, raw: unknown): LegendItem[] {
  return list(raw, 40).flatMap((item): LegendItem[] => {
    if (!isRecord(item)) return [];
    const label = text(item.label, 80);
    if (!label) return [];
    const artwork = pluginAssetUrl(plugin, item.artwork);
    return [{ plugin, label, ...(tone(item.tone) ? { tone: tone(item.tone) } : {}), ...(artwork ? { artwork } : {}) }];
  });
}

const GRAPH_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const GRAPH_WORD = /^[a-z][a-z0-9_-]{0,23}$/;
const coordinate = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(-20000, Math.min(20000, value)) : undefined;

/** A graph block: at most 150 nodes and 400 connections, every id unique, connections only between known nodes. */
function readGraph(item: Record<string, unknown>): GraphBlock | undefined {
  const seen = new Set<string>();
  const nodes = list(item.nodes, 150).flatMap((node): GraphNode[] => {
    if (!isRecord(node) || typeof node.id !== "string" || !GRAPH_ID.test(node.id) || seen.has(node.id)) return [];
    const x = coordinate(node.x), y = coordinate(node.y), title = text(node.title, 140);
    if (x === undefined || y === undefined || !title) return [];
    seen.add(node.id);
    const href = safeHref(node.href), t = tone(node.tone);
    return [{ id: node.id, x, y, title,
      ...(text(node.icon, 8) ? { icon: text(node.icon, 8)! } : {}), ...(text(node.badge, 8) ? { badge: text(node.badge, 8)! } : {}),
      ...(typeof node.status === "string" && GRAPH_WORD.test(node.status) ? { status: node.status } : {}), ...(t ? { tone: t } : {}),
      ...(text(node.flag, 4) ? { flag: text(node.flag, 4)! } : {}), ...(href ? { href } : {}),
      ...(text(node.tooltip, 200) ? { tooltip: text(node.tooltip, 200)! } : {}), ...(text(node.more, 600) ? { more: text(node.more, 600)! } : {}) }];
  });
  if (!nodes.length) return undefined;
  const edges = list(item.edges, 400).flatMap((edge): GraphEdge[] => isRecord(edge) && typeof edge.from === "string" && typeof edge.to === "string" && seen.has(edge.from) && seen.has(edge.to)
    ? [{ from: edge.from, to: edge.to, ...(typeof edge.kind === "string" && GRAPH_WORD.test(edge.kind) ? { kind: edge.kind } : {}), ...(text(edge.label, 40) ? { label: text(edge.label, 40)! } : {}) }] : []);
  const size = (value: unknown, fallback: number) => typeof value === "number" && value >= 40 && value <= 400 ? value : fallback;
  const href = safeHref(item.href);
  return { type: "graph", ...(text(item.title, 160) ? { title: text(item.title, 160)! } : {}), ...(href ? { href } : {}),
    nodeWidth: size(item.nodeWidth, 164), nodeHeight: size(item.nodeHeight, 46), nodes, edges };
}

export function readBlocks(raw: unknown, depth = 0): Block[] {
  if (depth > 4) return [];
  return list(raw, 300).flatMap((item): Block[] => {
    if (!isRecord(item)) return [];
    const t = tone(item.tone);
    const tip = { ...(text(item.tooltip, 200) ? { tooltip: text(item.tooltip, 200)! } : {}), ...(text(item.more, 600) ? { more: text(item.more, 600)! } : {}) };
    switch (item.type) {
      case "heading": { const value = text(item.text, 200); return value ? [{ type: "heading", text: value, ...(item.level === 3 || item.level === 4 ? { level: item.level } : {}) }] : []; }
      case "text": { const value = text(item.text, 4000); return value ? [{ type: "text", text: value, ...(t ? { tone: t } : {}) }] : []; }
      case "markdown": { const value = text(item.text, 8000); return value ? [{ type: "markdown", text: value }] : []; }
      case "kv": return [{ type: "kv", items: list(item.items, 200).flatMap(entry => isRecord(entry) && text(entry.key, 120) ? [{ key: text(entry.key, 120)!, value: text(entry.value, 600) ?? "", ...(text(entry.tooltip, 200) ? { tooltip: text(entry.tooltip, 200)! } : {}), ...(text(entry.more, 600) ? { more: text(entry.more, 600)! } : {}) }] : []) }];
      case "table": {
        const columns = list(item.columns, 12).flatMap(column => text(column, 80) ?? []);
        return columns.length ? [{ type: "table", columns, rows: list(item.rows, 500).flatMap(row => Array.isArray(row) ? [row.slice(0, columns.length).map(cell => text(cell, 300) ?? "")] : []) }] : [];
      }
      case "list": return [{ type: "list", items: list(item.items, 300).flatMap(entry => text(entry, 400) ?? []), ...(item.ordered === true ? { ordered: true } : {}) }];
      case "badge": { const value = text(item.text, 60); return value ? [{ type: "badge", text: value, ...(t ? { tone: t } : {}), ...tip }] : []; }
      case "metric": { const label = text(item.label, 80); return label ? [{ type: "metric", label, value: text(item.value, 80) ?? "", ...(t ? { tone: t } : {}), ...(tip.tooltip ? { tooltip: tip.tooltip } : {}) }] : []; }
      case "link": { const value = text(item.text, 120), href = safeHref(item.href); return value && href ? [{ type: "link", text: value, href, ...tip }] : []; }
      case "entity": { const value = text(item.text, 160); return value && typeof item.ref === "string" && ID.test(item.ref) ? [{ type: "entity", text: value, ref: item.ref }] : []; }
      case "code": { const value = text(item.text, 8000); return value ? [{ type: "code", text: value }] : []; }
      case "divider": return [{ type: "divider" }];
      case "group": return [{ type: "group", ...(text(item.title, 160) ? { title: text(item.title, 160)! } : {}), blocks: readBlocks(item.blocks, depth + 1), ...(item.collapsed === true ? { collapsed: true } : {}) }];
      case "graph": { const graph = readGraph(item); return graph ? [graph] : []; }
      default: return [];
    }
  });
}

/** Links leave Studio only over https, or stay inside it. */
export function safeHref(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 600) return undefined;
  // `{studio:path}`, `{studio:url}` and `{studio:selected}` are filled in by the page when followed.
  // no control characters or backslashes anywhere: "/\\host" is "//host" to a browser
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return undefined;
  if (/^https:\/\/[^\s"'<>]+$/i.test(value)) return value;
  if (/^\/(?![\/\\])[^\s"'<>]*$/.test(value)) return value;
  return undefined;
}

export function readToolbar(plugin: string, raw: unknown): (ToolbarItem & { plugin: string })[] {
  return list(raw, 12).flatMap((item): (ToolbarItem & { plugin: string })[] => {
    if (!isRecord(item)) return [];
    const tip = { ...(text(item.tooltip, 200) ? { tooltip: text(item.tooltip, 200)! } : {}), ...(text(item.more, 600) ? { more: text(item.more, 600)! } : {}) };
    if (item.type === "link") { const value = text(item.text, 60), href = safeHref(item.href); return value && href ? [{ plugin, type: "link", text: value, href, ...(text(item.icon, 8) ? { icon: text(item.icon, 8)! } : {}), ...tip }] : []; }
    if (item.type === "image") {
      const src = pluginAssetUrl(plugin, item.src), href = safeHref(item.href), alt = text(item.alt, 80);
      const srcset = typeof item.srcset === "string" ? item.srcset.split(",").map(part => { const [file, scale] = part.trim().split(/\s+/); const url = pluginAssetUrl(plugin, file); return url && /^\d(\.\d)?x$/.test(scale ?? "") ? `${url} ${scale}` : ""; }).filter(Boolean).join(", ") : "";
      const dimension = (value: unknown) => typeof value === "number" && value > 0 && value < 400 ? Math.round(value) : undefined;
      return src && href && alt ? [{ plugin, type: "image", src, alt, href, ...(srcset ? { srcset } : {}), ...(dimension(item.width) ? { width: dimension(item.width)! } : {}), ...(dimension(item.height) ? { height: dimension(item.height)! } : {}), ...tip }] : [];
    }
    if (item.type === "search" && item.action === "studio:find") {
      return [{ plugin, type: "search", placeholder: text(item.placeholder, 80) ?? "Search", action: "studio:find", param: "q", ...(text(item.shortcut, 12) ? { shortcut: text(item.shortcut, 12)! } : {}) }];
    }
    if (item.type === "search") {
      const action = safeHref(item.action), param = text(item.param, 40);
      return action && param && /^[A-Za-z0-9_-]+$/.test(param) ? [{ plugin, type: "search", placeholder: text(item.placeholder, 80) ?? "Search", action, param, ...(text(item.shortcut, 12) ? { shortcut: text(item.shortcut, 12)! } : {}) }] : [];
    }
    if (item.type === "badge") { const value = text(item.text, 60); return value ? [{ plugin, type: "badge", text: value, ...(tone(item.tone) ? { tone: tone(item.tone) } : {}), ...tip }] : []; }
    return [];
  });
}

export function readLenses(plugin: string, raw: unknown): PluginLens[] {
  return list(raw, 8).flatMap(item => isRecord(item) && typeof item.id === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(item.id)
    ? [{ plugin, id: item.id, title: text(item.title, 80) ?? item.id, ...(text(item.description, 300) ? { description: text(item.description, 300)! } : {}), ...(item.default === true ? { default: true as const } : {}) }] : []);
}

export function readFrame(plugin: string, raw: unknown): PluginFrame | undefined {
  if (!isRecord(raw) || !isRecord(raw.brand)) return undefined;
  const textValue = text(raw.brand.text, 60), href = safeHref(raw.brand.href);
  if (!textValue || !href) return undefined;
  const logo = pluginAssetUrl(plugin, raw.brand.logo), logo2x = pluginAssetUrl(plugin, raw.brand.logo2x);
  return {
    plugin,
    brand: { text: textValue, href, ...(text(raw.brand.suffix, 40) ? { suffix: text(raw.brand.suffix, 40)! } : {}), ...(logo ? { logo } : {}), ...(logo2x ? { logo2x } : {}) },
    actions: readToolbar(plugin, raw.actions),
  };
}

export function readPages(plugin: string, raw: unknown): PluginPage[] {
  return list(raw, 12).flatMap(item => isRecord(item) && typeof item.id === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(item.id)
    ? [{ plugin, id: item.id, title: text(item.title, 40) ?? item.id, ...(text(item.icon, 8) ? { icon: text(item.icon, 8)! } : {}) }] : []);
}

export function readPanels(plugin: string, raw: unknown): PluginPanel[] {
  return list(raw, 8).flatMap(item => isRecord(item) && typeof item.id === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(item.id)
    ? [{ plugin, id: item.id, title: text(item.title, 80) ?? item.id, ...(text(item.icon, 8) ? { icon: text(item.icon, 8)! } : {}), blocks: readBlocks(item.blocks) }] : []);
}

export function readCommands(plugin: string, raw: unknown): PluginCommand[] {
  return list(raw, 40).flatMap((item): PluginCommand[] => {
    if (!isRecord(item) || !isRecord(item.run)) return [];
    const title = text(item.title, 120);
    const navigate = safeHref(item.run.navigate), open_url = safeHref(item.run.open_url);
    const select = typeof item.run.select === "string" && ID.test(item.run.select) ? item.run.select : undefined;
    const run = navigate ? { navigate } : open_url ? { open_url } : select ? { select } : undefined;
    return title && run ? [{ plugin, title, run }] : [];
  });
}

export function readIdentity(plugin: string, raw: unknown): PluginIdentity | undefined {
  if (!isRecord(raw)) return undefined;
  const id = text(raw.id, 80), handle = text(raw.handle, 80);
  if (!id || !handle) return undefined;
  return { plugin, id, handle, name: text(raw.name, 120) ?? handle, groups: list(raw.groups, 40).flatMap(group => text(group, 60) ?? []), source: text(raw.source, 80) ?? plugin };
}

export function readIdentityProvider(plugin: string, raw: unknown): IdentityProviderView | undefined {
  if (!isRecord(raw)) return undefined;
  const title = text(raw.title, 120);
  if (!title) return undefined;
  const claims = isRecord(raw.claims) ? Object.fromEntries(Object.entries(raw.claims).slice(0, 40).flatMap(([key, value]) => text(value, 200) ? [[key.slice(0, 80), text(value, 200)!]] : [])) : undefined;
  return {
    plugin, title,
    ...(text(raw.issuer, 300) ? { issuer: text(raw.issuer, 300)! } : {}),
    ...(text(raw.audience, 120) ? { audience: text(raw.audience, 120)! } : {}),
    ...(claims ? { claims } : {}),
    ...(Array.isArray(raw.groups) ? { groups: list(raw.groups, 100).flatMap(group => text(group, 60) ?? []) } : {}),
    ...(raw.blocks ? { blocks: readBlocks(raw.blocks) } : {}),
  };
}

/** What a plugin adds to the agent context (sightline): JSON only, at most this many characters. */
export const SIGHTLINE_PLUGIN_BUDGET = 3000;

export function readSightlineRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const json = JSON.stringify(raw);
  if (!json || json.length > SIGHTLINE_PLUGIN_BUDGET) return undefined;
  return JSON.parse(json) as Record<string, unknown>;
}

/** Where the person is, as plugins describe it: the page title and named meta tags (e.g. for a console). */
export interface PluginHere { readonly title?: string; readonly meta: Readonly<Record<string, string>> }

export function readHere(raw: unknown): PluginHere | undefined {
  if (!isRecord(raw)) return undefined;
  const meta = isRecord(raw.meta) ? Object.fromEntries(Object.entries(raw.meta).slice(0, 12).flatMap(([name, value]) =>
    /^[a-z][a-z0-9-]{0,40}$/.test(name) && !["viewport", "charset", "studio-token", "studio-protocol", "referrer", "robots"].includes(name) && text(value, 300) ? [[name, text(value, 300)!]] : [])) : {};
  const title = text(raw.title, 120);
  return { ...(title ? { title } : {}), meta };
}

/**
 * A console answer in fridge.run's CLI format (go's src/console.php): typed results only, printed as text by the
 * console runtime. A nav route must stay inside fridge.run.
 */
export type ConsoleResult =
  | { readonly kind: "text"; readonly lines: readonly string[] }
  | { readonly kind: "error"; readonly text: string }
  | { readonly kind: "table"; readonly cols: readonly string[]; readonly rows: readonly (readonly string[])[]; readonly links: readonly string[]; readonly total: number }
  | { readonly kind: "objects"; readonly items: readonly { handle: string; title: string; type: string; link?: string }[]; readonly total: number }
  | { readonly kind: "object"; readonly handle: string; readonly title: string; readonly type: string; readonly fields: readonly (readonly [string, string])[]; readonly link: string | null }
  | { readonly kind: "nav"; readonly route: string; readonly text: string }
  /** Browser-held console state the CLI runtime applies itself: only moving the working folder. */
  | { readonly kind: "client"; readonly action: "cwd" | "explore"; readonly cwd: string; readonly app?: string };

/** Split a console line into words; double or single quotes group words. */
export function consoleWords(line: string): string[] {
  const words: string[] = [];
  for (const match of line.slice(0, 500).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) words.push(match[1] ?? match[2] ?? match[3] ?? "");
  return words.slice(0, 40);
}

export function readConsoleResult(raw: unknown): ConsoleResult | undefined {
  if (!isRecord(raw)) return undefined;
  // a path on this site only: never //host or /\\host (a browser reads both as another site), no control characters
  const route = (value: unknown) => typeof value === "string" && /^\/(?![\/\\])[^\s"'<>\\\u0000-\u001f\u007f]{0,300}$/.test(value) ? value : undefined;
  switch (raw.kind) {
    case "text": return { kind: "text", lines: list(raw.lines, 200).map(line => text(line, 400) ?? "") };
    case "error": return { kind: "error", text: text(raw.text, 400) ?? "Error." };
    case "table": {
      const cols = list(raw.cols, 10).map(col => text(col, 60) ?? "");
      const rows = list(raw.rows, 300).flatMap(row => Array.isArray(row) ? [row.slice(0, cols.length).map(cell => text(cell, 200) ?? "")] : []);
      return { kind: "table", cols, rows, links: list(raw.links, 300).map(link => route(link) ?? ""), total: typeof raw.total === "number" ? raw.total : rows.length };
    }
    case "objects": {
      const items = list(raw.items, 200).flatMap(item => isRecord(item) && text(item.title, 160) ? [{ handle: text(item.handle, 160) ?? "", title: text(item.title, 160)!, type: text(item.type, 60) ?? "", ...(route(item.link) ? { link: route(item.link)! } : {}) }] : []);
      return { kind: "objects", items, total: typeof raw.total === "number" ? raw.total : items.length };
    }
    case "object": {
      const fields = list(raw.fields, 60).flatMap(field => Array.isArray(field) && field.length >= 2 ? [[text(field[0], 40) ?? "", text(field[1], 300) ?? ""] as const] : []);
      return { kind: "object", handle: text(raw.handle, 160) ?? "", title: text(raw.title, 160) ?? "", type: text(raw.type, 60) ?? "", fields, link: route(raw.link) ?? null };
    }
    case "client": {
      // Only the CLI's folder moves, and only inside the app's own virtual folders (/apps/<word>/...).
      const cwd = typeof raw.cwd === "string" && /^\/apps\/[a-z0-9-]+(?:\/[A-Za-z0-9._:-]+){0,6}\/?$/.test(raw.cwd) && !raw.cwd.includes("..") ? raw.cwd : undefined;
      if ((raw.action !== "cwd" && raw.action !== "explore") || !cwd) return { kind: "error", text: "That is not a Fridge folder." };
      return { kind: "client", action: raw.action, cwd, ...(raw.action === "explore" && typeof raw.app === "string" && /^[a-z0-9-]{1,40}$/.test(raw.app) ? { app: raw.app } : {}) };
    }
    case "nav": { const target = route(raw.route); return target ? { kind: "nav", route: target, text: text(raw.text, 200) ?? "" } : { kind: "error", text: "That is not a Fridge page." }; }
    default: return undefined;
  }
}

/** True for anything a plugin contributed: never edited, planned or deployed. */
export function isObserved(entity: { readonly observed?: ObservedMark } | undefined | null): boolean {
  return !!entity?.observed;
}

/** Refs a plugin can own are namespaced `<plugin>:`; core refs use framework prefixes. */
export function pluginNamespace(ref: string, plugins: ReadonlySet<string>): string | undefined {
  const head = ref.split(":")[0] ?? "";
  return plugins.has(head) ? head : undefined;
}
