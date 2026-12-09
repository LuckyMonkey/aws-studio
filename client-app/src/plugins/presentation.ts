import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { Mode, Snapshot } from "../../shared/model";
import type { Decoration, LegendItem, PluginDiagnostic, PluginLens, Presentation } from "../../shared/plugins";
import { pluginApi, pluginKeys, useModules } from "./api";
import { applyPresentation } from "./apply";
import type { EntityIssue } from "../issues";

/**
 * The presentation pipeline: the one place plugin content joins what every view
 * reads. Order: lens (which map), overlays (observed additions), diagnostics,
 * decorations. The draft never sees the result: it syncs against the server's
 * snapshot, so nothing here can be edited, planned or deployed.
 */

export const APPLICATION_LENS = "application";
const LENS_STORAGE = "framework-studio:plugin-lens";

function storedLens(): string {
  try { return window.localStorage.getItem(LENS_STORAGE) ?? APPLICATION_LENS; } catch { return APPLICATION_LENS; }
}

export interface PresentationState {
  readonly snapshot: Snapshot;
  readonly lens: string;
  readonly setLens: (lens: string) => void;
  readonly lenses: readonly PluginLens[];
  readonly decorations: Readonly<Record<string, Decoration & { readonly plugin: string }>>;
  readonly diagnostics: readonly PluginDiagnostic[];
  readonly legend: readonly LegendItem[];
  readonly sectionCaptions: Readonly<Record<string, readonly string[]>>;
  /** Plugin diagnostics as scene issues, by entity ref. */
  readonly reportedIssues: Readonly<Record<string, readonly EntityIssue[]>>;
  readonly failures: Presentation["failures"];
  /** The application module is switched off (Studio shows only plugin maps). */
  readonly applicationOff: boolean;
  /** A plugin map is still loading for this mode. */
  readonly loading: boolean;
  /** A request required to assemble the current map failed. */
  readonly loadError?: string;
  /** Why the chosen plugin map is empty, in the plugin's words (its section captions), if it is. */
  readonly emptyReasons: readonly string[];
}

export function usePresentation(snapshot: Snapshot, mode: Mode): PresentationState {
  // The lens lives in the URL (?lens=) so a view can be shared; the last choice is remembered per browser.
  const urlLens = useLocation({ select: location => (location.search as { lens?: string }).lens });
  const navigate = useNavigate();
  const [remembered, setLensState] = useState(storedLens);
  const prodReady = useRef(false);
  const chosen = urlLens ?? remembered;
  const modules = useModules();
  const lensList = useQuery({ queryKey: pluginKeys.presentation("dev", "application"), queryFn: () => pluginApi.presentation("dev", "application"), staleTime: 15_000, retry: false });
  // With the application module off there is no Application map: open on the first plugin lens.
  const firstLens = lensList.data?.lenses.find(item => item.default) ?? lensList.data?.lenses[0];
  const lens = modules.data?.application === false && chosen === APPLICATION_LENS && firstLens ? `${firstLens.plugin}/${firstLens.id}` : chosen;
  const setLens = useCallback((next: string) => {
    setLensState(next);
    try { window.localStorage.setItem(LENS_STORAGE, next); } catch { /* per-viewer convenience only */ }
    void navigate({ to: ".", search: (previous: Record<string, unknown>) => ({ ...previous, lens: next }), replace: true });
  }, [navigate]);
  // The mode on screen loads first; the other one follows once it is in.
  const dev = useQuery({ queryKey: pluginKeys.presentation("dev", lens), queryFn: () => pluginApi.presentation("dev", lens), staleTime: 15_000, refetchInterval: 30_000, retry: 2, enabled: mode === "dev" || prodReady.current });
  const prod = useQuery({ queryKey: pluginKeys.presentation("prod", lens), queryFn: () => pluginApi.presentation("prod", lens), staleTime: 15_000, refetchInterval: 30_000, retry: 2, enabled: mode === "prod" || !!dev.data });
  prodReady.current = !!prod.data;
  const current = mode === "prod" ? prod.data : dev.data;
  const requestError = modules.error ?? lensList.error ?? (mode === "prod" ? prod.error : dev.error);
  const loadError = requestError ? (requestError instanceof Error ? requestError.message : String(requestError)) : undefined;
  // A lens that no longer exists (plugin switched off) falls back to the application.
  const effectiveLens = current && current.lens !== lens ? APPLICATION_LENS : lens;

  const presented = useMemo(() => {
    if (!dev.data && !prod.data) return snapshot;
    return { ...snapshot, models: { dev: applyPresentation(snapshot.models.dev, dev.data), prod: applyPresentation(snapshot.models.prod, prod.data) } };
  }, [snapshot, dev.data, prod.data]);

  return useMemo(() => ({
    snapshot: presented,
    lens: effectiveLens,
    setLens,
    lenses: current?.lenses ?? [],
    decorations: current?.decorations ?? {},
    diagnostics: current?.diagnostics ?? [],
    legend: current?.legend ?? [],
    sectionCaptions: Object.fromEntries([...(current?.lensModel?.sections ?? []), ...(current?.overlays.sections ?? [])].flatMap(section => section.caption ? [[section.title, section.caption]] : [])),
    failures: current?.failures ?? [],
    reportedIssues: reportedIssues(current?.diagnostics ?? []),
    applicationOff: modules.data?.application === false,
    emptyReasons: current?.lensModel && !current.lensModel.targets.length
      ? [...current.lensModel.sections.map(section => [section.title, ...(section.caption ?? [])].join(": ")), ...current.failures.map(failure => `${failure.plugin}: ${failure.message}`)]
      : [],
    loadError,
    loading: modules.isPending || lensList.isPending || (mode === "prod" ? prod.isPending : dev.isPending),
  }), [presented, effectiveLens, setLens, current, modules.data, modules.isPending, modules.error, lensList.isPending, lensList.error, mode, dev.isPending, dev.error, prod.isPending, prod.error, loadError]);
}

function reportedIssues(diagnostics: readonly PluginDiagnostic[]): Record<string, EntityIssue[]> {
  const out: Record<string, EntityIssue[]> = {};
  for (const diagnostic of diagnostics) {
    if (!diagnostic.entity || diagnostic.severity === "info") continue;
    (out[diagnostic.entity] ??= []).push({ severity: diagnostic.severity, title: `Reported by ${diagnostic.plugin}`, badge: diagnostic.severity === "error" ? "error" : "warning", details: [diagnostic.message] });
  }
  return out;
}
