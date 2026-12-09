import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Mode, ModeModel } from "../../shared/model";
import {
  EMPTY_OBSERVED, READ_HOOKS, RESERVED_HOOKS, convertFragment, mergeObserved, readBlocks, readCommands, readDecorations, readDiagnostics,
  readFrame, readHere, readIdentity, readSightlineRecord, readConsoleResult, consoleWords, type ConsoleResult, readIdentityProvider, readLegend, readLenses, readPages, readPanels, readToolbar,
  type Block, type Decoration, type ObservedModel, type PluginChrome, type PluginHook, type PluginInfo, type PluginLens, type Presentation,
} from "../../shared/plugins";
import { describeHooks, LuaPluginError } from "./lua";
import { LuaPool } from "./lua-pool";
import { readManifest, type PluginManifest } from "./manifest";
import { SourceCache, type Environment } from "./sources";
import { compileStyles, type CompiledStyles, type StudioSurface } from "./styles";

/**
 * Loads plugin directories and answers the page's plugin questions.
 *
 * Plugins never see or change the snapshot: they receive a compact, read-only
 * summary of the model, and their answers are validated and converted before they
 * leave this file. A plugin that fails is reported and skipped; the others and
 * Studio carry on.
 */

interface LoadedPlugin {
  readonly dir: string;
  readonly origin: string;
  readonly manifest?: PluginManifest;
  readonly source?: string;
  readonly hooks: readonly PluginHook[];
  readonly styles?: CompiledStyles;
  readonly problems: readonly string[];
}

export interface RuntimeOptions {
  /** Directories that each contain plugin folders. */
  readonly dirs: readonly string[];
  /** Where enable/disable choices are kept (survives restarts, never committed). */
  readonly stateDir: string;
  readonly surface: StudioSurface;
  /** Public path prefix the page is served under, e.g. `/aws-studio/`. */
  readonly basePath: string;
  readonly env?: Environment;
  readonly fetcher?: typeof fetch;
}

type Failure = { plugin: string; hook: PluginHook; message: string };

export class PluginRuntime {
  private plugins = new Map<string, LoadedPlugin>();
  private enabled = new Set<string>();
  private explicit = new Map<string, boolean>();
  readonly sources: SourceCache;
  private readonly stateFile: string;
  private readonly cache = new Map<string, unknown>();
  private readonly lua = new LuaPool(3);
  /** Last presentation per mode+lens+model revision: served at once while a fresh one is computed. */
  private readonly presented = new Map<string, { at: number; value: Presentation; refreshing?: Promise<Presentation> }>();

  constructor(private readonly options: RuntimeOptions) {
    this.sources = new SourceCache(options.env ?? process.env, options.fetcher ?? fetch);
    this.stateFile = path.join(options.stateDir, "plugins.json");
    this.reload();
  }

  /** Rescan the plugin directories. Enable choices are kept by id. */
  reload(): void {
    const next = new Map<string, LoadedPlugin>();
    for (const root of this.options.dirs) {
      if (!existsSync(root)) continue;
      for (const name of readdirSync(root).sort()) {
        const dir = path.join(root, name);
        if (!statSync(dir).isDirectory() || !existsSync(path.join(dir, "plugin.json"))) continue;
        const loaded = this.load(dir, root);
        const id = loaded.manifest?.id ?? name;
        if (next.has(id)) { next.set(`${id}@${root}`, { ...loaded, problems: [...loaded.problems, `duplicate id ${id}; the copy in ${next.get(id)!.origin} wins.`] }); continue; }
        next.set(id, loaded);
      }
    }
    this.plugins = next;
    this.cache.clear(); this.presented?.clear();
    this.explicit = this.readState();
    this.enabled = new Set([...next.entries()].filter(([id, plugin]) => plugin.manifest && !plugin.problems.length && (this.explicit.get(id) ?? plugin.manifest.enabledByDefault)).map(([id]) => id));
  }

  private load(dir: string, origin: string): LoadedPlugin {
    const problems: string[] = [];
    let manifest: PluginManifest | undefined;
    try { manifest = readManifest(JSON.parse(readFileSync(path.join(dir, "plugin.json"), "utf8"))); } catch (error) {
      return { dir, origin, hooks: [], problems: [`plugin.json: ${message(error)}`] };
    }
    let source: string | undefined;
    let hooks: PluginHook[] = [];
    try {
      source = readFileSync(this.inside(dir, manifest.entry), "utf8");
      const defined = describeHooks(source, `${manifest.id}/${manifest.entry}`);
      const reserved = defined.filter(name => (RESERVED_HOOKS as readonly string[]).includes(name));
      if (reserved.length) problems.push(`hooks reserved for a later contract: ${reserved.join(", ")}`);
      const unknown = defined.filter(name => !(READ_HOOKS as readonly string[]).includes(name) && !(RESERVED_HOOKS as readonly string[]).includes(name) && !name.startsWith("_"));
      if (unknown.length) problems.push(`unknown hooks: ${unknown.join(", ")} (private helpers start with _)`);
      hooks = defined.filter((name): name is PluginHook => (READ_HOOKS as readonly string[]).includes(name));
    } catch (error) {
      problems.push(`${manifest.entry}: ${message(error)}`);
    }
    let styles: CompiledStyles | undefined;
    if (manifest.styles.length || Object.keys(manifest.tokens).length) {
      try {
        const sheets = manifest.styles.map(style => ({ ...style, css: readFileSync(this.inside(dir, style.file), "utf8") }));
        styles = compileStyles(manifest.id, sheets, manifest.tokens, this.options.surface, `${this.options.basePath}plugin-files/${manifest.id}/assets/`);
      } catch (error) {
        problems.push(`styles: ${message(error)}`);
      }
    }
    return { dir, origin, manifest, ...(source ? { source } : {}), hooks, ...(styles ? { styles } : {}), problems };
  }

  /** A path inside the plugin folder, after resolving links. */
  inside(dir: string, relative: string): string {
    const base = realpathSync(dir);
    const full = realpathSync(path.join(base, relative));
    if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`${relative} leaves the plugin folder.`);
    return full;
  }

  list(): PluginInfo[] {
    return [...this.plugins.entries()].map(([id, plugin]): PluginInfo => {
      const enabled = this.enabled.has(id);
      return {
        id, name: plugin.manifest?.name ?? id, version: plugin.manifest?.version ?? "?",
        ...(plugin.manifest?.description ? { description: plugin.manifest.description } : {}),
        origin: plugin.origin, enabled,
        status: plugin.problems.length || !plugin.manifest ? "failed" : enabled ? "ok" : "disabled",
        problems: [...plugin.problems, ...(plugin.styles?.warnings ?? [])],
        hooks: plugin.hooks, stylesheet: !!plugin.styles?.css, tokens: plugin.manifest?.tokens ?? {},
        ...(plugin.manifest?.appearance ? { appearance: plugin.manifest.appearance } : {}),
        scripts: (plugin.manifest?.scripts ?? []).filter(url => this.scriptAllowed(url)),
        ...(plugin.manifest?.backdrop ? { backdrop: true } : {}),
      };
    });
  }

  ids(): ReadonlySet<string> { return new Set(this.plugins.keys()); }

  /** Scripts may come only from origins the operator lists in STUDIO_PLUGIN_SCRIPT_ORIGINS. */
  private scriptAllowed(url: string): boolean {
    const allowed = ((this.options.env ?? process.env).STUDIO_PLUGIN_SCRIPT_ORIGINS ?? "").split(",").map(value => value.trim().replace(/\/$/, "")).filter(Boolean);
    try { return allowed.includes(new URL(url).origin); } catch { return false; }
  }

  close(): Promise<void> { return this.lua.close(); }

  setEnabled(id: string, enabled: boolean): PluginInfo {
    const plugin = this.plugins.get(id);
    if (!plugin) throw Object.assign(new Error(`Unknown plugin: ${id}.`), { status: 404 });
    if (enabled && (plugin.problems.length || !plugin.manifest)) throw Object.assign(new Error(`${id} failed to load: ${plugin.problems.join("; ")}`), { status: 409 });
    if (enabled) this.enabled.add(id); else this.enabled.delete(id);
    this.explicit.set(id, enabled);
    this.cache.clear(); this.presented?.clear();
    mkdirSync(path.dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile, `${JSON.stringify({ choices: Object.fromEntries([...this.explicit].sort()) }, null, 2)}\n`, { mode: 0o600 });
    return this.list().find(info => info.id === id)!;
  }

  private readState(): Map<string, boolean> {
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8")) as { choices?: Record<string, unknown>; enabled?: unknown };
      if (raw.choices) return new Map(Object.entries(raw.choices).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
    } catch { /* first run */ }
    return new Map();
  }

  stylesheet(id: string): string | undefined {
    return this.enabled.has(id) ? this.plugins.get(id)?.styles?.css : undefined;
  }

  asset(id: string, relative: string): string | undefined {
    const plugin = this.plugins.get(id);
    if (!plugin || !this.enabled.has(id) || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(relative)) return undefined;
    try { return this.inside(path.join(plugin.dir, "assets"), relative); } catch { return undefined; }
  }

  // -------------------------------------------------------------------------
  // Calling hooks
  // -------------------------------------------------------------------------

  private active(hook: PluginHook): [string, LoadedPlugin][] {
    return [...this.plugins.entries()].filter(([id, plugin]) => this.enabled.has(id) && plugin.hooks.includes(hook));
  }

  /** Run one hook of one plugin with its sources. Cached until its sources or input change. */
  async call(id: string, hook: PluginHook, input: unknown, extra: { request?: Readonly<Record<string, string | undefined>>; mode?: Mode } = {}): Promise<{ present: boolean; value: unknown }> {
    const plugin = this.plugins.get(id);
    if (!plugin?.manifest || !plugin.source || !this.enabled.has(id)) throw new Error(`${id} is not enabled.`);
    const manifest = plugin.manifest;
    const sources: Record<string, unknown> = {};
    const sourceErrors: Record<string, string> = {};
    await Promise.all(manifest.sources.map(async spec => {
      const value = await this.sources.read(id, spec);
      if (value.ok) sources[spec.name] = value.data; else sourceErrors[spec.name] = value.error ?? "unavailable";
    }));
    const request = Object.fromEntries(manifest.request.flatMap(name => { const value = extra.request?.[name]; return typeof value === "string" ? [[name, value.slice(0, 600)]] : []; }));
    const ctx = { plugin: { id, version: manifest.version }, mode: extra.mode ?? "dev", sources, source_errors: sourceErrors, request };
    const key = JSON.stringify([id, hook, this.sources.revision(id), ctx.mode, request, input]);
    if (this.cache.has(key)) return this.cache.get(key) as { present: boolean; value: unknown };
    const result = await this.lua.run({ source: plugin.source, name: `${id}/${manifest.entry}`, hook, ctx, input });
    const answer = { present: result.present, value: result.value };
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(key, answer);
    return answer;
  }

  private async each<T>(hook: PluginHook, input: (id: string) => unknown, read: (id: string, value: unknown) => T, failures: Failure[], extra: { request?: Readonly<Record<string, string | undefined>>; mode?: Mode } = {}): Promise<{ id: string; value: T }[]> {
    // Plugins answer in parallel (the Lua pool bounds the work); results keep plugin order.
    const results = await Promise.all(this.active(hook).map(async ([id]) => {
      try {
        const result = await this.call(id, hook, input(id), extra);
        return result.present ? { id, value: read(id, result.value) } : undefined;
      } catch (error) {
        failures.push({ plugin: id, hook, message: message(error) });
        return undefined;
      }
    }));
    return results.filter((item): item is { id: string; value: T } => item !== undefined);
  }

  async lenses(failures: Failure[] = []): Promise<PluginLens[]> {
    return (await this.each("lenses", () => ({}), readLenses, failures)).flatMap(item => item.value);
  }

  /** Everything the presentation pipeline needs for one mode and lens. */
  /**
   * Stale-while-revalidate: a presentation computed in the last 5 minutes is answered at once; one older than
   * 20 s is recomputed in the background. Plugin changes (toggle, reload) clear it.
   */
  async presentation(mode: Mode, lens: string, model: ModeModel | undefined, revision = ""): Promise<Presentation> {
    const key = `${mode}\u0000${lens}\u0000${revision}`;
    const entry = this.presented.get(key);
    const now = Date.now();
    const compute = () => {
      const job = this.computePresentation(mode, lens, model).then(value => {
        this.presented.set(key, { at: Date.now(), value });
        if (this.presented.size > 40) this.presented.delete(this.presented.keys().next().value!);
        return value;
      }).finally(() => { const current = this.presented.get(key); if (current?.refreshing === job) delete current.refreshing; });
      return job;
    };
    if (entry && now - entry.at < 5 * 60_000) {
      if (now - entry.at > 20_000 && !entry.refreshing) entry.refreshing = compute();
      return entry.value;
    }
    if (entry?.refreshing) return entry.refreshing;
    const job = compute();
    if (entry) entry.refreshing = job;
    return job;
  }

  /** Compute the default lens ahead of the first visitor (and keep it warm). */
  warm(model: (mode: Mode) => ModeModel | undefined, revision: () => string): void {
    void (async () => {
      try {
        const lenses = await this.lenses();
        const first = lenses.find(item => item.default) ?? lenses[0];
        const lens = first ? `${first.plugin}/${first.id}` : "application";
        for (const mode of ["dev", "prod"] as const) await this.presentation(mode, lens, model(mode), revision());
      } catch { /* warming is best effort */ }
    })();
  }

  private async computePresentation(mode: Mode, lens: string, model: ModeModel | undefined): Promise<Presentation> {
    const failures: Failure[] = [];
    const lenses = await this.lenses(failures);
    const chosen = lenses.find(item => `${item.plugin}/${item.id}` === lens);
    let lensModel: ObservedModel | undefined;
    if (chosen) {
      try {
        const result = await this.call(chosen.plugin, "lens", { lens: chosen.id, mode }, { mode });
        lensModel = result.present ? convertFragment(chosen.plugin, result.value, chosen.id) : EMPTY_OBSERVED;
      } catch (error) {
        failures.push({ plugin: chosen.plugin, hook: "lens", message: message(error) });
        lensModel = EMPTY_OBSERVED;
      }
    }
    const summary = chosen ? summarize(lensModel!, mode, `${chosen.plugin}/${chosen.id}`) : summarize(model, mode, "application");
    const overlays = mergeObserved((await this.each("overlay", () => summary, (id, value) => convertFragment(id, value), failures, { mode })).map(item => item.value));
    const visible = summarize({ targets: [...summary.targets, ...overlays.targets.map(t => ({ ref: t.ref, kind: t.kind, title: t.title, section: t.section, plugin: t.observed?.plugin }))], routes: summary.routes, resources: summary.resources }, mode, summary.lens);
    const diagnostics = (await this.each("diagnostics", () => visible, readDiagnostics, failures, { mode })).flatMap(item => item.value);
    const decorations: Record<string, Decoration & { plugin: string }> = {};
    for (const item of await this.each("decorate", () => ({ ...visible, nodes: visible.targets }), readDecorations, failures, { mode })) {
      for (const [ref, decoration] of Object.entries(item.value)) decorations[ref] = { ...(decorations[ref] ?? {}), ...decoration };
    }
    const legend = (await this.each("legend", () => ({ mode, lens: summary.lens }), readLegend, failures, { mode })).flatMap(item => item.value);
    return { mode, lens: chosen ? lens : "application", lenses, ...(lensModel ? { lensModel } : {}), overlays, diagnostics, decorations, legend, failures };
  }

  async chrome(request: Readonly<Record<string, string | undefined>>): Promise<PluginChrome> {
    const failures: Failure[] = [];
    const extra = { request };
    const toolbar = (await this.each("toolbar", () => ({}), readToolbar, failures, extra)).flatMap(item => item.value);
    const panels = (await this.each("panels", () => ({}), readPanels, failures, extra)).flatMap(item => item.value);
    const coding = (await this.each("coding", () => ({}), readPanels, failures, extra)).flatMap(item => item.value);
    const graphql = (await this.each("graphql", () => ({}), readPanels, failures, extra)).flatMap(item => item.value);
    const pages = (await this.each("pages", () => ({}), readPages, failures, extra)).flatMap(item => item.value);
    const commands = (await this.each("commands", () => ({}), readCommands, failures, extra)).flatMap(item => item.value);
    const identity = (await this.each("identity", () => ({}), readIdentity, failures, extra)).map(item => item.value).find(Boolean);
    const identityProviders = (await this.each("identity_provider", () => ({}), readIdentityProvider, failures, extra)).flatMap(item => item.value ? [item.value] : []);
    const frame = (await this.each("frame", () => ({}), readFrame, failures, extra)).map(item => item.value).find(Boolean);
    return { toolbar, panels, coding, graphql, pages, commands, ...(identity ? { identity } : {}), identityProviders, ...(frame ? { frame } : {}), failures };
  }

  async inspector(input: { ref: string; kind: string; mode: Mode; lens: string }, request: Readonly<Record<string, string | undefined>>, model?: ModeModel): Promise<{ sections: { plugin: string; title: string; blocks: Block[] }[]; failures: Failure[] }> {
    const failures: Failure[] = [];
    const owner = input.ref.split(":")[0] ?? "";
    const entity = entityFacts(model, input.ref);
    const results = await this.each("inspector", id => ({ ...input, ...(entity ? { entity } : {}), id: owner === id ? input.ref.slice(id.length + 1) : undefined, own: owner === id }), (_id, value) => Array.isArray(value) ? value : [], failures, { request, mode: input.mode });
    const sections = results.flatMap(({ id, value }) => (value as unknown[]).flatMap(section => {
      if (!section || typeof section !== "object") return [];
      const record = section as Record<string, unknown>;
      const title = typeof record.title === "string" ? record.title.slice(0, 120) : "";
      return title ? [{ plugin: id, title, blocks: readBlocks(record.blocks) }] : [];
    }));
    // The plugin that owns the entity speaks first; the others follow.
    sections.sort((a, b) => Number(b.plugin === owner) - Number(a.plugin === owner));
    return { sections, failures };
  }

  async page(id: string, page: string, params: Readonly<Record<string, string>>, request: Readonly<Record<string, string | undefined>>): Promise<Block[]> {
    if (!this.plugins.get(id)?.hooks.includes("page")) throw Object.assign(new Error(`${id} has no pages.`), { status: 404 });
    const result = await this.call(id, "page", { id: page, params }, { request });
    return result.present ? readBlocks(result.value) : [];
  }

  /** A fridge.run console line: the first plugin that answers wins; nothing is ever executed. */
  async console(input: { line: string; cwd: string; route: string; object: string; lens: string; mode: Mode }, request: Readonly<Record<string, string | undefined>>, model?: ModeModel): Promise<ConsoleResult> {
    const failures: Failure[] = [];
    const words = consoleWords(input.line);
    if (!words.length) return { kind: "text", lines: [] };
    const summary = summarize(model, input.mode, input.lens);
    const answers = await this.each("console", () => ({ ...input, words, model: summary }), (_id, value) => readConsoleResult(value), failures, { request, mode: input.mode });
    const answer = answers.map(item => item.value).find(Boolean);
    if (answer) return answer;
    if (failures.length) return { kind: "error", text: `The Studio console could not answer: ${failures[0]!.message}` };
    return { kind: "error", text: `Studio does not know "${words[0]}". Try: help` };
  }

  /** Agent context (sightline): each plugin's bounded record about what is in focus. */
  async sightline(input: { ref?: string; mode: Mode; lens: string; pathname: string }, model?: ModeModel): Promise<{ plugin: string; record: Record<string, unknown> }[]> {
    const failures: Failure[] = [];
    const entity = input.ref ? entityFacts(model, input.ref) : undefined;
    const owner = input.ref?.split(":")[0] ?? "";
    return (await this.each("sightline", id => ({ ...input, ...(entity ? { entity } : {}), own: owner === id, id: owner === id && input.ref ? input.ref.slice(id.length + 1) : undefined }), (_id, value) => readSightlineRecord(value), failures, { mode: input.mode }))
      .flatMap(item => item.value ? [{ plugin: item.id, record: item.value }] : []);
  }

  /** Where the person is: title and meta tags from plugins (first title wins, meta merged). */
  async here(input: { ref?: string; mode: Mode; lens: string; pathname: string }, request: Readonly<Record<string, string | undefined>>, model?: ModeModel): Promise<{ title?: string; meta: Record<string, string> }> {
    const failures: Failure[] = [];
    const entity = input.ref ? entityFacts(model, input.ref) : undefined;
    const results = await this.each("here", () => ({ ...input, ...(entity ? { entity } : {}) }), (_id, value) => readHere(value), failures, { request, mode: input.mode });
    const title = results.map(item => item.value?.title).find(Boolean);
    return { ...(title ? { title } : {}), meta: Object.assign({}, ...results.map(item => item.value?.meta ?? {})) };
  }

  async iamAnalyze(statements: unknown): Promise<{ plugin: string; findings: unknown }[]> {
    const failures: Failure[] = [];
    return (await this.each("iam_analyze", () => ({ statements }), (_id, value) => value, failures)).map(item => ({ plugin: item.id, findings: item.value }));
  }
}

/**
 * Public facts about one source entity for inspector hooks: identity, names and
 * declared access. Never environment values, secrets or source text.
 */
function entityFacts(model: ModeModel | undefined, ref: string) {
  if (!model) return undefined;
  const target = model.targets.find(item => item.ref === ref);
  if (target) return {
    ref, entity: "target", kind: target.kind, role: target.role, title: target.title, id: target.id,
    access: target.access.map(item => ({ actions: [...item.actions], resources: [...item.resources] })),
    environment: target.environment.map(item => item.name), secrets: target.secrets.map(item => item.name),
    routes: model.routes.filter(route => route.target === ref).map(route => ({ path: route.path, kind: route.kind, auth: route.auth })),
  };
  const route = model.routes.find(item => item.id === ref);
  if (route) return { ref, entity: "route", kind: route.kind, path: route.path, target: route.target, auth: route.auth };
  const resource = model.resources.find(item => item.id === ref);
  if (resource) return { ref, entity: "resource", kind: resource.kind, path: [...resource.path] };
  return undefined;
}

/** The read-only view of a model a plugin is given: identities and names, no source. */
function summarize(model: Pick<ModeModel, "targets" | "routes" | "resources"> | { targets: readonly { ref: string; kind: string; title: string; section?: string; plugin?: string }[]; routes: readonly { id: string; path: string; target: string }[]; resources: readonly { id: string; path: readonly string[]; kind: string }[] } | undefined, mode: Mode, lens: string) {
  const targets = (model?.targets ?? []).map(target => ({
    ref: target.ref, kind: target.kind, title: target.title,
    ...("section" in target && target.section ? { section: target.section } : {}),
    ...("observed" in target && target.observed ? { plugin: target.observed.plugin } : "plugin" in target && target.plugin ? { plugin: target.plugin } : {}),
  }));
  const routes = (model?.routes ?? []).map(route => ({ id: route.id, path: route.path, target: route.target }));
  const resources = (model?.resources ?? []).map(resource => ({ id: resource.id, path: resource.path, kind: resource.kind }));
  return { mode, lens, targets, routes, resources };
}

function message(error: unknown): string {
  if (error instanceof LuaPluginError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
