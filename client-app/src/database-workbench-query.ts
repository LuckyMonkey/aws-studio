import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import type { DatabaseWorkbenchSource } from "../shared/database-workbench";
import { ApiError, call } from "./http";

const workbenchPath = "/database/workbench";

function checkSource(source: DatabaseWorkbenchSource) {
  if (typeof source.source !== "string" || typeof source.revision !== "string" ||
    typeof source.configRevision !== "string" || !source.validation || !source.capabilities) {
    throw incompatibleWorkbench();
  }
  return source;
}

function incompatibleWorkbench() {
  return new ApiError(409, "The running server does not support this database workbench. Restart npm run studio in this checkout, then retry. Your draft is preserved.");
}

async function loadSource(signal: AbortSignal) {
  return checkSource(await call<DatabaseWorkbenchSource>(`${workbenchPath}/source`, undefined, signal));
}

const initialReads = new WeakMap<QueryClient, { controller: AbortController; result: Promise<DatabaseWorkbenchSource> }>();

/** During startup the authenticated server already fixes the project. The browser learns its cache key from the snapshot. */
export function startDatabaseWorkbenchBootstrap(client: QueryClient) {
  const controller = new AbortController();
  const result = loadSource(controller.signal);
  void result.catch(() => {});
  initialReads.set(client, { controller, result });
}

export function cancelDatabaseWorkbenchBootstrap(client: QueryClient) {
  initialReads.get(client)?.controller.abort();
  initialReads.delete(client);
}

async function readSource(client: QueryClient, signal: AbortSignal, snapshotSourceHash: string) {
  // React Strict Mode may immediately unsubscribe and resubscribe. Wait until
  // that cycle has settled before claiming the bootstrap or opening a connection.
  await Promise.resolve();
  signal.throwIfAborted();
  const initial = initialReads.get(client);
  if (!initial) return loadSource(signal);

  initialReads.delete(client);
  const abort = () => initial.controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await initial.result;
    signal.throwIfAborted();
    // A source edit can arrive before the shell subscribes to source events.
    if (snapshotSourceHash && result.validation.sourceHash !== snapshotSourceHash) return loadSource(signal);
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function useDatabaseWorkbench(repositoryRoot: string, { snapshotRevision, snapshotSourceHash, reconnectRevision }: {
  readonly snapshotRevision: string;
  readonly snapshotSourceHash: string;
  readonly reconnectRevision?: number;
}) {
  const client = useQueryClient();
  const readOptions = { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;
  const sourceKey = ["database-workbench-source", repositoryRoot] as const;
  const source = useQuery({
    queryKey: sourceKey,
    queryFn: ({ signal }) => readSource(client, signal, snapshotSourceHash),
    ...readOptions,
  });
  const refreshSource = source.refetch;
  const refetch = useCallback(() => refreshSource({ cancelRefetch: false }), [refreshSource]);
  const refreshAfterChange = useCallback(() => refreshSource({ cancelRefetch: true }), [refreshSource]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void refetch(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refetch]);

  const fetching = source.isFetching;
  const refreshForRevision = useEffectEvent(async (cancelled: () => boolean) => {
    const needsFollowUp = client.isFetching({ queryKey: sourceKey, exact: true }) > 0;
    await refetch();
    if (needsFollowUp && !cancelled()) void refetch();
  });
  const publication = useRef({ repositoryRoot, snapshotRevision, reconnectRevision });
  useEffect(() => {
    const previous = publication.current;
    publication.current = { repositoryRoot, snapshotRevision, reconnectRevision };
    if (previous.repositoryRoot !== repositoryRoot ||
      (previous.snapshotRevision === snapshotRevision && previous.reconnectRevision === reconnectRevision)) return;
    let cancelled = false;
    void refreshForRevision(() => cancelled);
    return () => { cancelled = true; };
  }, [repositoryRoot, snapshotRevision, reconnectRevision]);

  return {
    data: source.data,
    error: source.error,
    isFetching: fetching,
    refetch,
    refreshAfterChange,
  };
}
