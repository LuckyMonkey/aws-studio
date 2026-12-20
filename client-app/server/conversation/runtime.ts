import type { LocalRunView } from "../../shared/deploy";
import { groupDevelopmentLogOperations } from "../../shared/development-log-operations";
import {
  developmentHttpStatus,
  developmentHttpStatusSource,
  developmentDuration,
} from "../../shared/development-log-outcomes";
import type { DevelopmentLogEvent, DevelopmentLogPage } from "../../shared/development-logs";
import { buildDevelopmentTrace } from "../../shared/development-traces";
import {
  developmentExecution,
  readDevelopmentLogQuery,
  readDevelopmentTracePage,
  type DevelopmentLogReadOwner,
} from "../development-logs";
import { safeText, stringField, type Args, type Evidence, type Tool, type ToolSource } from "./tools";

const resource = stringField(),
  runId = stringField(160),
  traceId = stringField(256);

function collector(page: DevelopmentLogPage) {
  const run = page.run;
  return {
    collection: page.collection,
    runId: run?.runtimeSessionId,
    startedAt: run?.startedAt,
    heartbeatAt: run?.heartbeatAt,
    endedAt: run?.endedAt,
    declarationDigest: run?.declarationDigest,
    dropped: page.dropped,
    truncatedRecords: page.truncated,
    gapReasons: [...new Set(page.gaps.map((gap) => gap.reason))],
  };
}

/** Keep the deployment owner's last completed observation separate from
 * the collector. Neither its probes nor its recovery logic may run here. */
function machine(view: LocalRunView | undefined): unknown[] {
  if (!view?.readiness) return [{ localStatus: "unavailable" }];
  const observedAt = view.readiness.observedAt;
  const docker = view.docker.engine;
  if (view.observationProblem || view.ownershipConflict)
    return [{ observedAt, docker, localStatus: "observation-failed" }];
  return [
    {
      observedAt,
      docker,
      readiness: view.readiness.state,
      lifecycle: view.lifecycle,
      activeContainerCount: view.activeContainerCount,
      watchRunning: view.watch.running,
      clientRunning: view.client.running,
    },
    ...view.services.map(({ name, state, health, oneShot, exitCode }) => ({
      service: name,
      state,
      health,
      oneShot,
      exitCode,
    })),
  ];
}

/** The reader already reconstructs sanitized records. Exclude payloads,
 * private binding metadata, producer identities and arbitrary detail fields. */
function logRow(event: DevelopmentLogEvent) {
  const { traceId, spanId, parentSpanId, requestId, invocationId, executionId, taskRunId, toolCallId } =
    event.correlation;
  return {
    resourceId: event.resource.id,
    at: event.occurredAt,
    kind: event.kind,
    stream: event.stream,
    level: event.level,
    attribution: event.attribution,
    httpStatus: developmentHttpStatus(event),
    httpStatusSource: developmentHttpStatusSource(event),
    durationMs: developmentDuration(event),
    traceId,
    spanId,
    parentSpanId,
    requestId,
    invocationId,
    executionId,
    taskRunId,
    toolCallId,
    message: event.message ? safeText(event.message, 360) : undefined,
    truncated: !!event.omissions.length || (event.message?.length ?? 0) > 360,
  };
}

function digests(page: DevelopmentLogPage, args: Args) {
  const since = args.since ? Date.parse(args.since) : undefined;
  if (since !== undefined && (!Number.isFinite(since) || !/^\d{4}-\d{2}-\d{2}T/.test(args.since!)))
    throw new Error();
  return groupDevelopmentLogOperations(page.entries)
    .filter((operation) => operation.kind !== "event")
    .map((operation) => developmentExecution(operation, page.observedAt))
    .filter(
      (item) =>
        (!args.outcome || item.outcome === args.outcome) &&
        (since === undefined || Date.parse(item.endedAt ?? item.lastRecordAt!) >= since),
    )
    .sort((a, b) => b.sequence - a.sequence)
    .map(({ sequence: _sequence, error, errorLevelOutput, ...digest }) => ({
      ...digest,
      error: error && safeText(error, 240),
      errorLevelOutput: errorLevelOutput && safeText(errorLevelOutput, 240),
    }));
}

export function runtimeTools(
  { snapshot, mode }: ToolSource,
  logs?: DevelopmentLogReadOwner,
  cachedLocal?: () => LocalRunView | undefined,
): Tool[] {
  if (!logs || mode !== "dev") return [];
  const model = snapshot.models.dev;
  if (
    !model.localServices?.length &&
    !model.targets.some(
      (target) => target.lanes.local || (target.compute.kind === "lambda" && target.compute.localReplay),
    )
  )
    return [];

  const readWindow = async (args: Args, signal: AbortSignal, executions: boolean): Promise<Evidence> => {
    const { query, scope } = readDevelopmentLogQuery(
      {
        mode,
        resource: args.resource,
        runId: args.runId,
        level: args.level,
        limit: 200,
      },
      model,
    );
    if (scope?.kind === "unsupported")
      return { rows: [], provenance: "observed-local", omitted: [scope.reason!] };
    signal.throwIfAborted();
    const page = await logs.readEntries(query);
    signal.throwIfAborted();
    if (
      (args.runId && page.run && args.runId !== page.run.runtimeSessionId) ||
      page.entries.some((event) => event.runtimeSessionId !== page.run?.runtimeSessionId)
    )
      throw new Error();
    // Search only text visible to the model. Hidden payloads must not become a search oracle.
    const matching = executions
      ? digests(page, args)
      : page.entries
          .filter((event) => !args.traceId || event.correlation.traceId === args.traceId)
          .map(logRow)
          .filter((row) => !args.text || row.message?.toLowerCase().includes(args.text.toLowerCase()));
    return {
      provenance: "observed-local",
      observedAt: page.observedAt,
      rows: [
        {
          ...collector(page),
          coverage: scope?.kind ?? "overview",
          records: page.entries.length,
          olderUnread: !!page.olderCursor,
          matches: matching.length,
        },
        ...matching,
      ],
      omitted: [
        ...(scope
          ? scope.reason
            ? [scope.reason]
            : []
          : [
              "Overview covers lifecycle, warning and error records only. Specify a resource for its stream.",
            ]),
        ...(page.olderCursor
          ? ["Older cache history was not read. Cursors cover only this observation."]
          : []),
      ],
    };
  };

  const tools: Tool[] = [
    {
      name: "runtime_status",
      description:
        "Check the last cached Docker and service observation, plus Development collector state and run ID. No live checks.",
      properties: {},
      async read(_, signal) {
        signal.throwIfAborted();
        const view = cachedLocal?.();
        const page = await logs.readEntries({ limit: 1 }).catch(() => undefined);
        signal.throwIfAborted();
        return {
          provenance: "cached",
          observedAt: page?.observedAt ?? view?.readiness?.observedAt,
          rows: [page ? collector(page) : { collection: "unavailable" }, ...machine(view)],
        };
      },
    },
    {
      name: "executions",
      description:
        "Recent Development invocation/request digests, newest first. Filter by resource ID, runId, outcome or ISO timestamp since. HTTP status is separate from outcome.",
      properties: {
        resource,
        runId,
        outcome: stringField(16, ["returned", "failed", "timed-out", "aborted", "cancelled", "unobserved"]),
        since: stringField(40),
      },
      read: (args, signal) => readWindow(args, signal, true),
    },
    {
      name: "logs",
      description:
        "Recent sanitized Development records by resource ID, runId, level, traceId or message text. Without a resource, read the overview only.",
      properties: {
        resource,
        runId,
        level: stringField(8, ["debug", "info", "warn", "error"]),
        traceId,
        text: stringField(128),
      },
      read: (args, signal) => readWindow(args, signal, false),
    },
  ];
  if (logs.readTrace)
    tools.push({
      name: "trace",
      description:
        "Reconstruct one Development trace, anchored to a resource, original runId and traceId from logs or executions. Follow explicit span links only.",
      properties: { resource, runId, traceId },
      required: ["resource", "runId", "traceId"],
      async read(args, signal) {
        signal.throwIfAborted();
        const page = await readDevelopmentTracePage(logs, { mode, ...args }, model, signal);
        signal.throwIfAborted();
        if ((page.run && page.run.runtimeSessionId !== args.runId) || page.traceId !== args.traceId)
          throw new Error();
        const trace = buildDevelopmentTrace(page);
        return {
          provenance: "observed-local",
          observedAt: trace.observedAt,
          rows: [
            { ...collector(page), traceId: trace.traceId, complete: trace.complete, omitted: trace.omitted },
            ...trace.spans.map(({ spanId, parentSpanId, resourceId, kind, orphan, incomplete, summary }) => ({
              spanId,
              parentSpanId,
              resourceId,
              kind,
              orphan,
              incomplete,
              outcome: summary.execution,
              label: summary.label,
              httpStatus: summary.httpStatus,
              httpStatusSource: summary.httpStatusSource,
              durationMs: summary.durationMs,
              startedAt: summary.startedAt,
              endedAt: summary.endedAt,
              startObserved: !summary.missingStart,
            })),
          ],
          omitted: trace.complete ? [] : ["Partial trace. Missing spans do not establish an outcome."],
        };
      },
    });
  return tools;
}
