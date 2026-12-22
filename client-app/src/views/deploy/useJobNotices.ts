import { useRouter, type AnyRouteMatch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { JobView } from "../../../shared/operations";
import { isProcess, recoveredLocalFailure, statusLabel, statusTone } from "./activity-model";

/** The latest job seen to finish while this page watched, for those not looking at the tray. */
export function useFinishedJob(jobs: readonly JobView[]): JobView | undefined {
  const running = useRef<ReadonlySet<string> | undefined>(undefined);
  const [finishedId, setFinishedId] = useState<string>();
  useEffect(() => {
    const previous = running.current;
    running.current = new Set(jobs.filter(job => job.status === "running").map(job => job.id));
    const ended = previous && jobs.find(job => previous.has(job.id) && job.status !== "running");
    if (ended) setFinishedId(ended.id);
  }, [jobs]);
  // A subsequent AWS observation can verify a finished command's outcome.
  return jobs.find(job => job.id === finishedId);
}

const MARK = { accept: "✓", refuse: "✕", caution: "!", quiet: "–" } as const;

export function studioTabTitle(
  [root, ...routes]: readonly Pick<AnyRouteMatch, "staticData" | "_notFound">[],
  applicationName?: string,
): string {
  // A root not-found can retain fuzzy parent matches that never rendered.
  const workspace = root?._notFound ? "" : routes.map((route) => route.staticData?.tabTitle).filter(Boolean).reverse().join(" · ");
  const base = applicationName ? `${applicationName} — AWS Studio` : "AWS Studio";
  const page = workspace || root?.staticData?.tabTitle;
  return page ? `${page} · ${base}` : base;
}

/** A tab in the background reports running work and what finished while it was away. */
export function useTabStatus(applicationName: string | undefined, jobs: readonly JobView[], finished: JobView | undefined): void {
  const router = useRouter({ warn: false });
  const missed = useRef<JobView | undefined>(undefined);
  const running = jobs.filter(job => job.status === "running" && !isProcess(job)).length;
  useEffect(() => { if (finished && document.hidden) missed.current = finished; }, [finished]);
  useEffect(() => {
    const baseTitle = () => studioTabTitle(router?.state.matches ?? [], applicationName);
    const report = () => {
      const name = baseTitle();
      if (!document.hidden) { missed.current = undefined; document.title = name; return; }
      const job = missed.current && !recoveredLocalFailure(missed.current, jobs) ? missed.current : undefined;
      document.title = job ? `${MARK[statusTone(job)]} ${job.title} · ${name}` : running ? `(${running}) Running · ${name}` : name;
    };
    report();
    const unsubscribe = router?.subscribe("onResolved", report);
    document.addEventListener("visibilitychange", report);
    return () => {
      unsubscribe?.();
      document.removeEventListener("visibilitychange", report);
      document.title = baseTitle();
    };
  }, [router, applicationName, running, finished, jobs]);
}

export const finishedAnnouncement = (job: JobView | undefined) => job ? `${job.title}: ${statusLabel(job)}` : "";
