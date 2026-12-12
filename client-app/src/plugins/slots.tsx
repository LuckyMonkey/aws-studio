import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useStudio } from "../studio";
import { selectClasses } from "../ui/FormControls";
import { navigationItemClasses } from "../views/NavigationStrip";
import type { PluginFrame, PluginInfo } from "../../shared/plugins";
import { assetUrl, basePath, pluginApi, pluginKeys, useModules, usePluginChrome, usePluginList } from "./api";
import { PluginBlocks, PluginBoundary, studioHref } from "./blocks";
import { usePublishSightline } from "../sightline/bridge";
import { APPLICATION_LENS } from "./presentation";
import { shadeDone, shadeFail, shadeStep } from "../ui/studio-shade";

/**
 * The chrome slots plugins fill. Each renders nothing when no plugin uses it, so
 * with every plugin off Studio looks exactly as it does without the plugin host.
 */

/** Stylesheets of enabled plugins, added to <head> and removed when switched off. */
export function PluginStyles() {
  const plugins = usePluginList();
  const ids = (plugins.data ?? []).filter(plugin => plugin.enabled && plugin.stylesheet).map(plugin => `${plugin.id}@${plugin.version}`);
  const key = ids.join("|");
  useEffect(() => {
    const links = ids.map(entry => {
      const id = entry.split("@")[0]!;
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = `${basePath()}plugin-files/${encodeURIComponent(id)}/styles.css?v=${encodeURIComponent(entry)}`;
      link.dataset.studioPluginStyles = id;
      document.head.appendChild(link);
      return link;
    });
    return () => links.forEach(link => link.remove());
    // `key` captures the list; the array identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
}

/** Header slot: plugin toolbar items and the identity chip. */
export function PluginToolbar({ withIdentity = true }: { readonly withIdentity?: boolean } = {}) {
  const chrome = usePluginChrome();
  const { selected } = useStudio();
  const items = chrome.data?.toolbar ?? [];
  const identity = withIdentity ? chrome.data?.identity : undefined;
  if (!items.length && !identity) return null;
  return (
    <div data-ui="plugin-toolbar" className="flex min-w-0 items-center gap-2">
      {items.map((item, index) => (
        <PluginBoundary key={`${item.plugin}-${index}`} plugin={item.plugin}>
          <span data-studio-plugin={item.plugin} className="contents">
            {item.type === "image" ? (
              <a href={studioHref(item.href, selected)} data-ui="plugin-image-link" className="inline-flex items-center" {...(item.tooltip ? { "data-tip": item.tooltip } : {})} {...(item.more ? { "data-tip-more": item.more } : {})}>
                <img src={assetUrl(item.src)} {...(item.srcset ? { srcSet: item.srcset.split(", ").map(part => { const [file, scale] = part.split(" "); return `${assetUrl(file!)} ${scale}`; }).join(", ") } : {})} alt={item.alt} {...(item.width ? { width: item.width } : {})} {...(item.height ? { height: item.height } : {})} />
              </a>
            ) : item.type === "search" && item.action === "studio:find" ? (
              <StudioFind placeholder={item.placeholder} shortcut={item.shortcut} />
            ) : item.type === "link" ? (
              <a className={navigationItemClasses} href={studioHref(item.href, selected)} {...(item.tooltip ? { "data-tip": item.tooltip } : {})} {...(item.more ? { "data-tip-more": item.more } : {})}>
                {item.icon ? <span aria-hidden="true">{item.icon}</span> : null}<span className={item.icon ? "vp-560:sr-only" : ""}>{item.text}</span>
              </a>
            ) : item.type === "search" ? (
              <ToolbarSearch placeholder={item.placeholder} action={item.action} param={item.param} shortcut={item.shortcut} />
            ) : (
              <span className="rounded-full border border-rule px-2 py-0.5 text-caption text-graphite" {...(item.tooltip ? { "data-tip": item.tooltip } : {})} {...(item.more ? { "data-tip-more": item.more } : {})}>{item.text}</span>
            )}
          </span>
        </PluginBoundary>
      ))}
      {identity ? (
        <span data-studio-plugin={identity.plugin} data-ui="plugin-identity" className="inline-flex items-center gap-1 rounded-full border border-rule px-2 py-0.5 text-caption text-graphite" data-tip={identity.name} data-tip-more={`${identity.handle} · ${identity.groups.join(", ") || "no groups"} · from ${identity.source}`}>
          {identity.name}
        </span>
      ) : null}
    </div>
  );
}

function ToolbarSearch({ placeholder, action, param, shortcut }: { readonly placeholder: string; readonly action: string; readonly param: string; readonly shortcut?: string }) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (shortcut?.toLowerCase() !== "mod+k") return;
    const focus = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); input.current?.focus(); input.current?.select(); }
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, [shortcut]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    const url = new URL(action, window.location.origin);
    url.searchParams.set(param, query.trim());
    window.location.assign(url.toString());
  };
  return (
    <form role="search" onSubmit={submit} data-ui="plugin-search">
      <input ref={input} value={query} onChange={event => setQuery(event.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="h-8 w-40 rounded-md border border-rule bg-sheet px-2 text-label text-ink" />
    </form>
  );
}

/** Map toolbar slot: choose which map is shown. Hidden when no plugin offers a lens. */
export function LensSwitcher() {
  const studio = useStudio();
  const lenses = studio.plugins.lenses;
  if (!lenses.length) return null;
  return (
    <label data-ui="plugin-lens" className="pointer-events-auto inline-flex items-center gap-2 text-label text-graphite">
      <span>Map</span>
      <select className={selectClasses({ controlSize: "compact" })} value={studio.plugins.lens} onChange={event => studio.plugins.setLens(event.target.value)}>
        <option value={APPLICATION_LENS}>Application</option>
        {lenses.map(lens => <option key={`${lens.plugin}/${lens.id}`} value={`${lens.plugin}/${lens.id}`} title={lens.description}>{lens.title}</option>)}
      </select>
    </label>
  );
}

const TONE_DOT = { neutral: "bg-graphite", good: "bg-accept", warn: "bg-caution", bad: "bg-refuse", info: "bg-dev" } as const;

/** Map legend slot. */
export function PluginLegend() {
  const studio = useStudio();
  const items = studio.plugins.legend;
  if (!items.length) return null;
  return (
    <ul data-ui="plugin-legend" className="pointer-events-auto m-0 flex flex-wrap gap-2 rounded-md border border-rule bg-sheet/90 px-2 py-1 text-caption text-graphite">
      {items.map((item, index) => (
        <li key={index} data-studio-plugin={item.plugin} className="inline-flex list-none items-center gap-1">
          {item.artwork ? <img src={assetUrl(item.artwork)} alt="" className="h-3.5 w-3.5" />
            : item.tone ? <span aria-hidden="true" className={`inline-block size-2 rounded-full ${TONE_DOT[item.tone]}`} /> : null}{item.label}
        </li>
      ))}
    </ul>
  );
}

/** Inspector for an entity a plugin contributed: no editing controls exist here at all. */
export function ObservedInspector({ selected }: { readonly selected: string }) {
  const { index, model, select } = useStudio();
  const target = index.targets.get(selected);
  const route = index.routes.get(selected);
  const resource = index.resources.get(selected);
  const connection = model.edges.find(edge => edge.id === selected);
  const observed = target?.observed ?? route?.observed ?? resource?.observed ?? connection?.observed;
  const title = target?.title ?? route?.path ?? resource?.path.at(-1) ?? connection?.label ?? selected;
  return (
    <div data-ui="observed-inspector" className="grid gap-4 px-4 py-3">
      <header className="grid gap-1">
        <span className="text-meta text-graphite">{observed?.kind ?? `Observed by ${observed?.plugin}`} · read-only</span>
        <h2 className="m-0 font-condensed text-step1 font-semibold wrap-anywhere">{title}</h2>
        {target?.lanes.note ? <p className="m-0 text-label text-graphite">{target.lanes.note}</p> : null}
      </header>
      <PluginInspectorSections selected={selected} kind={target ? "target" : route ? "route" : resource ? "resource" : "connection"} onEntity={select} />
    </div>
  );
}

/** Inspector slot: sections any plugin adds for the selected entity (source or observed). */
export function PluginInspectorSections({ selected, kind, onEntity }: { readonly selected: string; readonly kind: string; readonly onEntity?: (ref: string) => void }) {
  const studio = useStudio();
  const mode = studio.model.mode;
  const lens = studio.plugins.lens;
  const sections = useQuery({
    queryKey: pluginKeys.inspector(selected, mode, lens),
    queryFn: () => pluginApi.inspector(selected, kind, mode, lens),
    staleTime: 15_000, retry: false,
  });
  if (!sections.data?.sections.length) return null;
  return (
    <div data-ui="plugin-inspector" className="grid gap-4">
      {sections.data.sections.map((section, index) => (
        <section key={`${section.plugin}-${index}`} data-studio-plugin={section.plugin} className="grid gap-2 border-t border-rule pt-3">
          <h3 className="m-0 text-label font-semibold text-ink">{section.title}</h3>
          <PluginBlocks plugin={section.plugin} blocks={section.blocks} onEntity={onEntity} />
        </section>
      ))}
    </div>
  );
}

/** Top-navigation slot: plugin pages, after Studio's own views. */
export function PluginNavigation() {
  const chrome = usePluginChrome();
  return <>{(chrome.data?.pages ?? []).map(page => (
    <Link key={`${page.plugin}/${page.id}`} to="/plugins/$plugin/$page" params={{ plugin: page.plugin, page: page.id }} search={{}} className={navigationItemClasses} activeOptions={{ includeSearch: false }}>
      {page.icon ? <span aria-hidden="true">{page.icon}</span> : null}{page.title}
    </Link>
  ))}</>;
}

/**
 * Coding tab slot: sections plugins add beside Studio's coding tasks (for example another tool's workflows,
 * shown as that tool draws them and linking back to it). Read-only, like every plugin surface.
 */
export function PluginCoding() {
  const chrome = usePluginChrome();
  const { select } = useStudio();
  const sections = chrome.data?.coding ?? [];
  if (!sections.length) return null;
  return (
    <div data-ui="plugin-coding" className="grid gap-4">
      {sections.map(section => (
        <details key={`${section.plugin}/${section.id}`} data-studio-plugin={section.plugin} open className="grid gap-2 rounded-md border border-rule p-3">
          <summary className="cursor-pointer text-label font-semibold">{section.icon ? `${section.icon} ` : ""}{section.title}</summary>
          <div className="mt-2"><PluginBlocks plugin={section.plugin} blocks={section.blocks} onEntity={select} /></div>
        </details>
      ))}
    </div>
  );
}

/** GraphQL workspace slot: what plugins add beside the app's own GraphQL (other services' schemas, links). Read-only. */
export function PluginGraphQL() {
  const chrome = usePluginChrome();
  const { select } = useStudio();
  const sections = chrome.data?.graphql ?? [];
  if (!sections.length) return null;
  return (
    <section data-ui="plugin-graphql" aria-label="From plugins" className="mt-6 grid gap-3">
      {sections.map(section => (
        <details key={`${section.plugin}/${section.id}`} data-studio-plugin={section.plugin} className="grid gap-2 rounded-md border border-rule p-3">
          <summary className="cursor-pointer text-label font-semibold">{section.icon ? `${section.icon} ` : ""}{section.title}</summary>
          <div className="mt-2"><PluginBlocks plugin={section.plugin} blocks={section.blocks} onEntity={select} /></div>
        </details>
      ))}
    </section>
  );
}

/** Drawer slot: plugin panels, then the plugin manager. */
export function PluginDrawer() {
  const chrome = usePluginChrome();
  const { select } = useStudio();
  return (
    <div className="grid gap-6">
      {(chrome.data?.panels ?? []).map(panel => (
        <section key={`${panel.plugin}/${panel.id}`} data-studio-plugin={panel.plugin} className="grid gap-2">
          <h3 className="m-0 text-label font-semibold">{panel.icon ? `${panel.icon} ` : ""}{panel.title}</h3>
          <PluginBlocks plugin={panel.plugin} blocks={panel.blocks} onEntity={select} />
        </section>
      ))}
      {(chrome.data?.commands ?? []).length ? (
        <section className="grid gap-2">
          <h3 className="m-0 text-label font-semibold">Commands</h3>
          <div className="flex flex-wrap gap-2">
            {(chrome.data?.commands ?? []).map((command, index) => (
              <button key={index} type="button" data-studio-plugin={command.plugin} className={navigationItemClasses} onClick={() => {
                if (command.run.open_url) window.open(studioHref(command.run.open_url), "_blank", "noopener,noreferrer");
                else if (command.run.navigate) window.location.assign(studioHref(command.run.navigate));
                else if (command.run.select) select(command.run.select);
              }}>{command.title}</button>
            ))}
          </div>
        </section>
      ) : null}
      {(chrome.data?.failures ?? []).map((failure, index) => <p key={index} className="m-0 text-caption text-refuse">{failure.plugin} · {failure.hook}: {failure.message}</p>)}
      <PluginManager />
    </div>
  );
}

/** Header button that opens the plugin drawer; absent when nothing is installed. */
export function PluginsButton({ onOpen, expanded }: { readonly onOpen: () => void; readonly expanded: boolean }) {
  const plugins = usePluginList();
  const list = plugins.data ?? [];
  if (!list.length) return null;
  const failed = list.some(plugin => plugin.status === "failed");
  const on = list.filter(plugin => plugin.enabled).length;
  return (
    <button type="button" data-ui="plugins-button" className={navigationItemClasses} aria-expanded={expanded} onClick={onOpen}
      data-tip={`Plugins: ${on} of ${list.length} on`} data-tip-more={failed ? "A plugin failed to load. Open to see why." : "Read-only views added to Studio. Open to switch them on or off."}>
      Plugins{failed ? <span aria-hidden="true" className="text-refuse">•</span> : null}
    </button>
  );
}

/** The `/plugins/$plugin/$page` route body. */
export function PluginPageView({ plugin, page }: { readonly plugin: string; readonly page: string }) {
  const { select } = useStudio();
  const params = typeof window === "undefined" ? "" : window.location.search.replace(/^\?/, "");
  const blocks = useQuery({ queryKey: pluginKeys.page(plugin, page, params), queryFn: () => pluginApi.page(plugin, page, params), staleTime: 15_000, retry: false });
  usePublishSightline("plugins", () => ({ plugin, page, blocks: blocks.data?.length ?? 0 }));
  return (
    <section data-ui="plugin-page" data-studio-plugin={plugin} className="mx-auto grid w-full max-w-5xl gap-4 p-6">
      {blocks.isError ? <p role="alert" className="m-0 text-refuse">{blocks.error instanceof Error ? blocks.error.message : "This page could not be loaded."}</p> : null}
      {blocks.data ? <PluginBlocks plugin={plugin} blocks={blocks.data} onEntity={select} /> : null}
    </section>
  );
}

/** Plugin manager: what is installed, whether it is on, and why one failed. */
export function PluginManager() {
  const plugins = usePluginList();
  const query = useQueryClient();
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => pluginApi.setEnabled(id, enabled),
    onSettled: () => void query.invalidateQueries({ queryKey: pluginKeys.all }),
  });
  const reload = useMutation({ mutationFn: pluginApi.reload, onSettled: () => void query.invalidateQueries({ queryKey: pluginKeys.all }) });
  const list = plugins.data ?? [];
  return (
    <div data-ui="plugin-manager" className="grid gap-3">
      <BuiltInModules />
      <p className="m-0 text-label text-graphite">Plugins add read-only views. They never edit source, plan, apply or deploy. Switching one off removes everything it added.</p>
      {!list.length ? <p className="m-0 text-label">No plugins are installed.</p> : null}
      <ul className="m-0 grid gap-2 p-0">
        {list.map(plugin => <PluginRow key={plugin.id} plugin={plugin} busy={toggle.isPending} onToggle={enabled => toggle.mutate({ id: plugin.id, enabled })} />)}
      </ul>
      {toggle.error ? <p role="alert" className="m-0 text-caption text-refuse">{toggle.error instanceof Error ? toggle.error.message : String(toggle.error)}</p> : null}
      <button type="button" className={navigationItemClasses} onClick={() => reload.mutate()} disabled={reload.isPending}>Reload plugins</button>
    </div>
  );
}

/** Built-in parts of Studio that can be switched off to make it lighter. */
function BuiltInModules() {
  const modules = useModules();
  const query = useQueryClient();
  const set = useMutation({
    mutationFn: pluginApi.setModules,
    onSettled: () => void query.invalidateQueries({ queryKey: pluginKeys.all }),
  });
  const application = modules.data?.application;
  if (application === undefined) return null;
  return (
    <section data-ui="plugin-modules" className="grid gap-2 rounded-md border border-rule p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">Application</span>
        <label className="inline-flex items-center gap-2 text-label">
          <input type="checkbox" checked={application} disabled={set.isPending} onChange={event => set.mutate({ application: event.target.checked })} />
          {application ? "On" : "Off"}
        </label>
      </div>
      <p className="m-0 text-caption text-graphite">
        Studio's own view of the app in this repository: its map, Database, Deploy and the rest. It is the heaviest part of Studio.
        Off, Studio starts faster and uses less memory; the plugin maps keep working.
      </p>
    </section>
  );
}

function PluginRow({ plugin, busy, onToggle }: { readonly plugin: PluginInfo; readonly busy: boolean; readonly onToggle: (enabled: boolean) => void }) {
  return (
    <li className="grid list-none gap-1 rounded-md border border-rule p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">{plugin.name} <span className="text-caption text-graphite">{plugin.version}</span></span>
        <label className="inline-flex items-center gap-2 text-label">
          <input type="checkbox" checked={plugin.enabled} disabled={busy || (plugin.status === "failed" && !plugin.enabled)} onChange={event => onToggle(event.target.checked)} />
          {plugin.status === "failed" ? "Failed" : plugin.enabled ? "On" : "Off"}
        </label>
      </div>
      {plugin.description ? <p className="m-0 text-caption text-graphite">{plugin.description}</p> : null}
      <p className="m-0 text-caption text-graphite">{plugin.id} · {plugin.hooks.join(", ") || "no hooks"}{plugin.stylesheet ? " · stylesheet" : ""}</p>
      {plugin.problems.map((problem, index) => <p key={index} className="m-0 text-caption text-refuse wrap-anywhere">{problem}</p>)}
    </li>
  );
}

/** Cognito workspace slot: external identity sources a plugin maps onto user pools. */
export function IdentitySources() {
  const chrome = usePluginChrome();
  const { select } = useStudio();
  const providers = chrome.data?.identityProviders ?? [];
  if (!providers.length) return null;
  return (
    <div data-ui="plugin-identity-sources" className="grid gap-3">
      {providers.map(provider => (
        <details key={provider.plugin} data-studio-plugin={provider.plugin} className="rounded-md border border-rule bg-sheet p-3">
          <summary className="cursor-pointer font-medium">
            Identity source: {provider.title}
            {provider.issuer ? <span className="ml-2 font-mono text-caption text-graphite">{provider.issuer}</span> : null}
          </summary>
          <div className="mt-3">
            <PluginBlocks plugin={provider.plugin} blocks={provider.blocks ?? []} onEntity={select} />
          </div>
        </details>
      ))}
    </div>
  );
}

/**
 * Appearance: when a plugin names the cookie that holds the person's light/dark
 * choice (fridge.run's `fridge_theme`), Studio follows it through `data-theme` on
 * <html> and shows that site's round corner switch. Without such a plugin Studio
 * follows the operating system, as always.
 */
export function AppearanceBridge() {
  const plugins = usePluginList();
  const appearance = (plugins.data ?? []).find(plugin => plugin.enabled && plugin.appearance)?.appearance;
  const read = () => {
    if (!appearance) return undefined;
    const match = document.cookie.split("; ").find(entry => entry.startsWith(`${appearance.cookie}=`));
    const value = match?.slice(appearance.cookie.length + 1);
    return value === appearance.dark ? "dark" : "light";
  };
  const [mode, setMode] = useState<"dark" | "light" | undefined>(read);
  useEffect(() => {
    const root = document.documentElement;
    if (!appearance) { delete root.dataset.theme; delete root.dataset.studioLayout; setMode(undefined); return; }
    if (appearance.layout) root.dataset.studioLayout = appearance.layout; else delete root.dataset.studioLayout;
    const current = read();
    setMode(current);
    root.dataset.theme = current;
    return () => { delete root.dataset.theme; delete root.dataset.studioLayout; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appearance?.cookie, appearance?.dark, appearance?.light, appearance?.layout]);
  if (!appearance?.corner || !mode) return null;
  const toggle = () => {
    const next = mode === "dark" ? "light" : "dark";
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${appearance.cookie}=${next === "dark" ? appearance.dark : appearance.light}; path=/; max-age=31536000; samesite=lax${secure}`;
    document.documentElement.dataset.theme = next;
    setMode(next);
  };
  return (
    <div data-ui="theme-switch" className="fixed right-4 bottom-14 z-50" role="group" aria-label="Light or dark">
      <button type="button" aria-pressed={mode === "dark"} aria-label="Dark mode" onClick={toggle}
        data-tip="Light or dark" data-tip-more="Remembered in this browser, on every page of this site."
        className="grid size-10 cursor-pointer place-items-center rounded-full border border-rule bg-sheet text-step0 shadow-md">
        <span aria-hidden="true">{mode === "dark" ? "🌙" : "☀️"}</span>
      </button>
    </div>
  );
}

/**
 * Studio-wide find (a toolbar search with action "studio:find"): everything on the current map
 * (application and plugin lenses), plugin pages and commands. Enter or click opens the result.
 */
/** The map listens for this: Studio find in the bar drives the map's highlight, so there is one search, not two. */
export const MAP_QUERY_EVENT = "studio:map-query";
const tellMap = (query: string) => window.dispatchEvent(new CustomEvent(MAP_QUERY_EVENT, { detail: query }));

/** True when a plugin bar (frame or toolbar) carries Studio find: the map then hides its own search field. */
export function useBarFind(): boolean {
  const chrome = usePluginChrome();
  const items = [...(chrome.data?.frame?.actions ?? []), ...(chrome.data?.toolbar ?? [])];
  return items.some(item => item.type === "search" && item.action === "studio:find");
}

export function StudioFind({ placeholder, shortcut }: { readonly placeholder: string; readonly shortcut?: string }) {
  const { index, model, select } = useStudio();
  const chrome = usePluginChrome();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (shortcut?.toLowerCase() !== "mod+k") return;
    const focus = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); input.current?.focus(); input.current?.select(); }
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, [shortcut]);
  const results = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
    const out: { key: string; label: string; detail: string; run: () => void }[] = [];
    for (const target of model.targets) {
      const label = target.title || target.id;
      const detail = target.observed?.kind ?? target.section ?? target.kind;
      if (matches(`${label} ${target.id} ${detail} ${target.section ?? ""}`)) out.push({ key: target.ref, label, detail, run: () => { void navigate({ to: "/", search: { select: target.ref } }); select(target.ref); } });
    }
    for (const resource of model.resources) {
      const label = resource.path.join(" · ");
      if (matches(label)) out.push({ key: resource.id, label, detail: resource.kind, run: () => { void navigate({ to: "/", search: { select: resource.id } }); select(resource.id); } });
    }
    for (const page of chrome.data?.pages ?? []) if (matches(page.title)) out.push({ key: `page:${page.plugin}/${page.id}`, label: `${page.icon ?? ""} ${page.title}`.trim(), detail: "Page", run: () => void navigate({ to: "/plugins/$plugin/$page", params: { plugin: page.plugin, page: page.id }, search: {} }) });
    for (const command of chrome.data?.commands ?? []) if (matches(command.title)) out.push({ key: `command:${command.plugin}:${command.title}`, label: command.title, detail: "Command", run: () => {
      if (command.run.open_url) window.open(studioHref(command.run.open_url), "_blank", "noopener,noreferrer");
      else if (command.run.navigate) window.location.assign(studioHref(command.run.navigate));
      else if (command.run.select) select(command.run.select);
    } });
    void index;
    return out.slice(0, 12);
  }, [query, model, chrome.data, index, navigate, select]);
  const choose = (item: (typeof results)[number] | undefined) => { if (!item) return; item.run(); setOpen(false); setQuery(""); tellMap(""); input.current?.blur(); };
  return (
    <div data-ui="studio-find" className="relative" role="search">
      <input ref={input} type="search" value={query} placeholder={placeholder} aria-label={placeholder} autoComplete="off"
        aria-expanded={open && results.length > 0} aria-controls="studio-find-results" role="combobox"
        onChange={event => { setQuery(event.target.value); tellMap(event.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={event => {
          if (event.key === "ArrowDown") { event.preventDefault(); setActive(value => Math.min(results.length - 1, value + 1)); }
          if (event.key === "ArrowUp") { event.preventDefault(); setActive(value => Math.max(0, value - 1)); }
          if (event.key === "Enter") { event.preventDefault(); choose(results[active]); }
          if (event.key === "Escape") { setOpen(false); setQuery(""); tellMap(""); input.current?.blur(); }
        }}
        className="h-8 w-56 rounded-full border border-rule bg-sheet px-3 text-label text-ink vp-760:w-40 vp-560:w-28" />
      {shortcut ? <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-caption text-faint vp-760:hidden">Ctrl+K</kbd> : null}
      {open && results.length ? (
        <ul id="studio-find-results" role="listbox" data-ui="studio-find-results" className="absolute top-full right-0 z-50 mt-1 grid max-h-96 w-80 overflow-auto rounded-md border border-rule bg-sheet p-1 shadow-lg">
          {results.map((item, index_) => (
            <li key={item.key} role="option" aria-selected={index_ === active} onMouseDown={event => { event.preventDefault(); choose(item); }} onMouseEnter={() => setActive(index_)}
              className={`grid cursor-pointer gap-0.5 rounded px-2 py-1.5 ${index_ === active ? "bg-wash" : ""}`}>
              <span className="text-label text-ink">{item.label}</span>
              <span className="text-caption text-graphite">{item.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A plugin-drawn app bar (frame hook): brand, the person's chip and actions on row one; Studio's
 * own views and status controls stay in the second row (the app row), passed in by the Shell.
 */
export function FramedBar({ frame, row, end }: { readonly frame: PluginFrame; readonly row: ReactNode; readonly end: ReactNode }) {
  const chrome = usePluginChrome();
  const identity = chrome.data?.identity;
  const owner = identity?.groups.includes("owner");
  return (
    <header data-ui="bar app-bar" data-studio-plugin={frame.plugin} className="grid min-w-0 grid-rows-[auto_auto] border-b border-rule bg-sheet">
      <div data-ui="app-bar-main" className="flex min-w-0 items-center gap-3 px-4 py-2">
        <a data-ui="app-brand" href={studioHref(frame.brand.href)} className="inline-flex min-w-0 items-center gap-2 text-ink no-underline">
          {frame.brand.logo ? <img src={assetUrl(frame.brand.logo)} {...(frame.brand.logo2x ? { srcSet: `${assetUrl(frame.brand.logo2x)} 2x` } : {})} alt="" width={42} height={48} className="h-9 w-auto" /> : null}
          <span className="truncate font-semibold">{frame.brand.text}{frame.brand.suffix ? <span data-ui="app-brand-suffix" className="font-normal text-graphite vp-560:hidden"> · {frame.brand.suffix}</span> : null}</span>
        </a>
        {identity ? <span data-ui="app-chip" className="inline-flex items-center gap-1 rounded-full border border-rule px-2 py-0.5 text-caption text-graphite vp-560:hidden" data-tip={identity.name} data-tip-more={`${identity.handle} · ${identity.groups.join(", ") || "no groups"}`}>{owner ? "👑" : "⭐"} {identity.name}</span> : null}
        <span className="flex-1" />
        <PluginToolbar withIdentity={false} />
        {frame.actions.map((item, index) => (
          <PluginBoundary key={index} plugin={item.plugin}>
            {item.type === "image" ? (
              <a href={studioHref(item.href)} data-ui="app-bar-art" className="inline-flex items-center vp-560:hidden" {...(item.tooltip ? { "data-tip": item.tooltip } : {})}>
                <img src={assetUrl(item.src)} {...(item.srcset ? { srcSet: item.srcset.split(", ").map(part => { const [file, scale] = part.split(" "); return `${assetUrl(file!)} ${scale}`; }).join(", ") } : {})} alt={item.alt} {...(item.width ? { width: item.width } : {})} {...(item.height ? { height: item.height } : {})} />
              </a>
            ) : item.type === "link" ? (
              <a href={studioHref(item.href)} data-ui="app-bar-action" className={navigationItemClasses} {...(item.tooltip ? { "data-tip": item.tooltip } : {})} {...(item.more ? { "data-tip-more": item.more } : {})}>
                {item.icon ? <span aria-hidden="true">{item.icon}</span> : null}<span className="vp-560:sr-only">{item.text}</span>
              </a>
            ) : null}
          </PluginBoundary>
        ))}
      </div>
      <div data-ui="app-row" className="flex min-w-0 items-center gap-3 px-4 pb-1.5 vp-760:flex-wrap">
        <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{row}</div>
        <div data-ui="app-row-end" className="flex flex-none items-center gap-2">{end}</div>
      </div>
    </header>
  );
}

/**
 * Where the person is, published by plugins (here hook): the document title and named meta tags
 * (for example fridge.run's console reads fridge-app / fridge-route / fridge-object). Studio's own
 * title returns when no plugin speaks.
 */
export function PageContext() {
  const studio = useStudio();
  const pathname = useLocation({ select: location => location.pathname });
  const body = { ...(studio.selected ? { ref: studio.selected } : {}), mode: studio.model.mode, lens: studio.plugins.lens, pathname };
  const here = useQuery({ queryKey: ["plugins", "here", body], queryFn: () => pluginApi.here(body), staleTime: 30_000, retry: false });
  useEffect(() => {
    const data = here.data;
    if (!data) return;
    const previousTitle = document.title;
    if (data.title) document.title = data.title;
    const added: HTMLMetaElement[] = [];
    for (const [name, content] of Object.entries(data.meta)) {
      const meta = document.createElement("meta");
      meta.name = name; meta.content = content; meta.dataset.studioPluginMeta = "";
      document.head.appendChild(meta);
      added.push(meta);
    }
    return () => { document.title = previousTitle; for (const meta of added) meta.remove(); };
  }, [here.data]);
  return null;
}

/** Scripts enabled plugins load (operator-allowlisted). Loaded once; switching a plugin off applies after a reload. */
export function PluginScripts() {
  const plugins = usePluginList();
  const urls = (plugins.data ?? []).filter(plugin => plugin.enabled).flatMap(plugin => plugin.scripts);
  const key = urls.join("|");
  useEffect(() => {
    for (const url of urls) {
      if (document.querySelector(`script[data-studio-plugin-script="${CSS.escape(url)}"]`)) continue;
      const script = document.createElement("script");
      script.src = url; script.defer = true; script.dataset.studioPluginScript = url;
      document.head.appendChild(script);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
}

/**
 * Lifts the loading shade (index.html) only when Studio is ready to show: plugins listed, the bar (frame) known,
 * plugin stylesheets applied, map data present, and the landscape canvas visible for two frames. A failed
 * prerequisite leaves a visible diagnosis and a manual continue action instead of hiding the problem.
 */
export function ShadeController() {
  const studio = useStudio();
  const plugins = usePluginList();
  const chrome = usePluginChrome();
  const [stylesReady, setStylesReady] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const [styleProblem, setStyleProblem] = useState("");
  const expectedSheets = (plugins.data ?? []).filter(plugin => plugin.enabled && plugin.stylesheet).length;
  useEffect(() => {
    if (!plugins.isSuccess) return;
    const check = () => {
      const links = [...document.querySelectorAll<HTMLLinkElement>("link[data-studio-plugin-styles]")];
      return links.length >= expectedSheets && links.every(link => !!link.sheet);
    };
    if (check()) { setStylesReady(true); return; }
    const timer = window.setInterval(() => { if (check()) { setStylesReady(true); window.clearInterval(timer); } }, 100);
    const timeout = window.setTimeout(() => setStyleProblem("The Fridge plugin stylesheets did not finish loading."), 15_000);
    return () => { window.clearInterval(timer); window.clearTimeout(timeout); };
  }, [plugins.isSuccess, expectedSheets]);
  const failedPlugin = plugins.data?.find(plugin => plugin.enabled && plugin.status === "failed");
  const emptyMap = !studio.plugins.loading && studio.model.status === "ok"
    && studio.plugins.applicationOff && studio.plugins.lens !== APPLICATION_LENS
    && !studio.model.targets.length && !studio.model.routes.length && !studio.model.edges.length;
  const loadProblem = plugins.error
    ? `Could not load the plugin list: ${plugins.error.message}`
    : plugins.isSuccess && failedPlugin
      ? `Plugin ${failedPlugin.id} failed to load: ${failedPlugin.problems.join("; ") || "no details were returned"}`
      : chrome.error
        ? `Could not load the Studio toolbar: ${chrome.error.message}`
        : chrome.data?.failures[0]
          ? `${chrome.data.failures[0].plugin} failed while preparing the Studio toolbar.`
          : studio.plugins.loadError
            ? `Could not load the ${studio.plugins.lens} visualization: ${studio.plugins.loadError}`
            : studio.plugins.failures[0]
              ? `${studio.plugins.failures[0].plugin} failed while building the ${studio.plugins.lens} visualization: ${studio.plugins.failures[0].message}`
              : styleProblem
                ? styleProblem
                : emptyMap
                  ? `The ${studio.plugins.lens} plugin returned no infrastructure to draw.`
                  : "";
  useEffect(() => { if (loadProblem) shadeFail(loadProblem); }, [loadProblem]);

  const prerequisitesReady = plugins.isSuccess && chrome.isSuccess && !studio.plugins.loading && stylesReady && !loadProblem;
  useEffect(() => {
    if (!prerequisitesReady) return;
    const canvasReady = () => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-ui="landscape-canvas"]');
      const rect = canvas?.getBoundingClientRect();
      return !!canvas && !!rect && rect.width > 1 && rect.height > 1 && canvas.width > 1 && canvas.height > 1;
    };
    let frames = 0;
    const check = () => {
      if (!canvasReady()) { frames = 0; return; }
      frames++;
      if (frames >= 2) { setSceneReady(true); return; }
      requestAnimationFrame(check);
    };
    const frame = requestAnimationFrame(check);
    const interval = window.setInterval(() => { if (canvasReady()) { frames = 0; requestAnimationFrame(check); } }, 120);
    const timeout = window.setTimeout(() => {
      if (!canvasReady()) setStyleProblem("The visualization canvas did not appear. Studio has not reached the map screen.");
    }, 15_000);
    return () => { cancelAnimationFrame(frame); window.clearInterval(interval); window.clearTimeout(timeout); };
  }, [prerequisitesReady]);

  const waiting = !plugins.isSuccess ? "plugins" : !chrome.isSuccess ? "chrome" : studio.plugins.loading ? "map" : !stylesReady ? "styles" : !sceneReady ? "scene" : "";
  useEffect(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-ui="landscape-canvas"]');
    const rect = canvas?.getBoundingClientRect();
    const sheets = [...document.querySelectorAll<HTMLLinkElement>("link[data-studio-plugin-styles]")];
    console.log("[aws-studio] startup readiness", {
      waiting: waiting || "ready",
      plugins: plugins.status,
      pluginCount: plugins.data?.length ?? 0,
      chrome: chrome.status,
      mapLoading: studio.plugins.loading,
      lens: studio.plugins.lens,
      modelStatus: studio.model.status,
      modelCounts: { targets: studio.model.targets.length, routes: studio.model.routes.length, edges: studio.model.edges.length },
      styles: { ready: stylesReady, expected: expectedSheets, found: sheets.length, loaded: sheets.filter(link => !!link.sheet).length },
      canvas: canvas ? { cssWidth: rect?.width ?? 0, cssHeight: rect?.height ?? 0, width: canvas.width, height: canvas.height } : "missing",
      sceneReady,
      problem: loadProblem || undefined,
    });
  }, [waiting, plugins.status, plugins.data?.length, chrome.status, studio.plugins.loading, studio.plugins.lens, studio.model.status, studio.model.targets.length, studio.model.routes.length, studio.model.edges.length, stylesReady, expectedSheets, sceneReady, loadProblem]);
  useEffect(() => {
    if (loadProblem) return;
    if (waiting === "plugins") shadeStep("Loading plugins…", 0.3);
    else if (waiting === "chrome") shadeStep("Setting up the bar…", 0.45);
    else if (waiting === "map") shadeStep(studio.plugins.lens === APPLICATION_LENS ? "Reading the application…" : "Loading the Fridge map…", 0.65);
    else if (waiting === "styles") shadeStep("Putting on the Fridge look…", 0.85);
    else if (waiting === "scene") shadeStep("Drawing the visualization…", 0.95);
    else {
      shadeStep("Visualization ready", 1);
      shadeDone();
    }
  }, [waiting, studio.plugins.lens, loadProblem]);
  return null;
}
