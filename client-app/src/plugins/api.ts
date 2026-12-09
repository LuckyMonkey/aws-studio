import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { call, token } from "../http";
import { connectStudioEvents } from "../events";
import type { Block, PluginChrome, PluginInfo, Presentation } from "../../shared/plugins";
import type { Mode } from "../../shared/model";
export { assetUrl, basePath } from "./paths";

/** Every plugin question the page asks, and the cache keys they live under. */

export const pluginKeys = {
  all: ["plugins"] as const,
  list: ["plugins", "list"] as const,
  presentation: (mode: Mode, lens: string) => ["plugins", "presentation", mode, lens] as const,
  chrome: ["plugins", "chrome"] as const,
  modules: ["plugins", "modules"] as const,
  inspector: (ref: string, mode: Mode, lens: string) => ["plugins", "inspector", ref, mode, lens] as const,
  page: (plugin: string, page: string, params: string) => ["plugins", "page", plugin, page, params] as const,
};

export const pluginApi = {
  list: () => call<PluginInfo[]>("/plugins"),
  setEnabled: (id: string, enabled: boolean) => call<PluginInfo>(`/plugins/${encodeURIComponent(id)}`, { enabled }),
  reload: () => call<PluginInfo[]>("/plugins/reload", {}),
  presentation: (mode: Mode, lens: string) => call<Presentation>(`/plugins/presentation?mode=${mode}&lens=${encodeURIComponent(lens)}`),
  chrome: () => call<PluginChrome>("/plugins/chrome"),
  inspector: (ref: string, kind: string, mode: Mode, lens: string) => call<{ sections: { plugin: string; title: string; blocks: Block[] }[] }>("/plugins/inspector", { ref, kind, mode, lens }),
  page: (plugin: string, page: string, params: string) => call<Block[]>(`/plugins/${encodeURIComponent(plugin)}/pages/${encodeURIComponent(page)}${params ? `?${params}` : ""}`),
  modules: () => call<{ application: boolean }>("/plugins/modules"),
  setModules: (state: { application: boolean }) => call<{ application: boolean }>("/plugins/modules", state),
  sightline: (body: { ref?: string; mode: Mode; lens: string; pathname: string }) => call<{ plugin: string; record: Record<string, unknown> }[]>("/plugins/sightline", body),
  here: (body: { ref?: string; mode: Mode; lens: string; pathname: string }) => call<{ title?: string; meta: Record<string, string> }>("/plugins/here", body),
  iam: (statements: unknown) => call<{ plugin: string; findings: unknown }[]>("/plugins/iam", { statements }),
};

export function usePluginList() {
  return useQuery({ queryKey: pluginKeys.list, queryFn: pluginApi.list, staleTime: 30_000 });
}

export function usePluginChrome() {
  return useQuery({ queryKey: pluginKeys.chrome, queryFn: pluginApi.chrome, staleTime: 30_000, refetchInterval: 60_000 });
}

/** Refetch everything plugin-related when the server says plugins changed (toggle, reload). */
export function usePluginEvents() {
  const query = useQueryClient();
  useEffect(() => {
    if (!token) return;
    const source = connectStudioEvents(token);
    source.addEventListener("plugin", () => void query.invalidateQueries({ queryKey: pluginKeys.all }));
    return () => source.close();
  }, [query]);
}

export function useModules() {
  return useQuery({ queryKey: pluginKeys.modules, queryFn: pluginApi.modules, staleTime: 30_000 });
}
