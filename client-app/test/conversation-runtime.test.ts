import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "./support/assert";
import { capture, taskBoard } from "./conversation/fixture";
import { logEvent, logPage, logRun, logTime } from "./support/development-logs";
import { ConversationGateway, RESULT_LIMIT } from "../server/conversation/gateway";
import type { DevelopmentLogReadOwner } from "../server/development-logs";
import type { LocalRunView } from "../shared/deploy";

const resource = "lambda:demo-board";
const runId = "acde0000-0000-4000-8000-abcdef123456";
const traceId = "test-trace";
const hidden = "PRIVATE_CANARY";
const run = { ...logRun, runtimeSessionId: runId, binding: { account: "123456789012", deployment: hidden } };
const local: LocalRunView = {
  project: hidden,
  profile: hidden,
  appUrl: hidden,
  startedBy: "studio",
  restartNeeded: [],
  docker: { engine: "running", desktop: false, problem: hidden },
  readiness: { observedAt: logTime, state: "ready", message: hidden },
  watch: { running: true, summary: hidden },
  client: { running: true },
  services: [{ name: "web", state: "running", container: hidden, ports: hidden, oneShot: false }],
  exported: { account: "123456789012", client: true },
};
const entries = Array.from({ length: 18 }, (_, i) =>
  logEvent(i + 1, {
    resource: { id: resource, kind: "lambda" },
    runtimeSessionId: runId,
    kind: "lambda.invocation.completed",
    outcome: "succeeded",
    durationMs: 23,
    correlation: { invocationId: "inv-" + i, traceId, spanId: "span-" + i, parentSpanId: "disconnected" },
    message: "Readable failure. /Users/" + hidden + "/test.ts 123456789012 Bearer " + hidden,
    details: { http: { status: 401 }, request: { body: hidden }, result: { body: hidden }, sql: hidden },
  }),
);

test("Task Board runtime uses retained Development evidence, refuses unanchored traces and replays without reads", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  let reads = 0,
    wide = 0;
  const logs: DevelopmentLogReadOwner = {
    model: () => snapshot.models.dev,
    readRuns: async () => [run],
    async readEntries(query) {
      reads++;
      assert.ok(query.limit! <= 200);
      assert.equal(query.search, undefined);
      if (query.resourceIds) assert.deepEqual(query.resourceIds, [resource]);
      return { ...logPage(entries.slice(0, query.limit)), run, olderCursor: hidden };
    },
    async readTrace(query) {
      reads++;
      if (query.resourceIds) assert.deepEqual(query.resourceIds, [resource]);
      else wide++;
      const record = entries[0]!;
      const event =
        query.traceId === traceId
          ? record
          : {
              ...record,
              resource: { id: "lambda:foreign", kind: "lambda" },
              relatedResourceIds: [],
              correlation: { traceId: query.traceId },
            };
      return { ...logPage([event]), run, traceId: query.traceId, complete: false };
    },
  };
  const gateway = new ConversationGateway({ snapshot: () => snapshot, logs, cachedLocal: () => local });
  assert.ok(gateway.catalog("dev").groups.some((g) => g.id === "runtime" && g.devOnly));
  assert.ok(!gateway.catalog("prod").groups.some((g) => g.id === "runtime"));
  const choice = { requestId: randomUUID(), groups: ["runtime"], skills: [] };
  const signal = new AbortController().signal;
  const context = capture(snapshot);
  assert.throws(() => gateway.open(choice, capture(snapshot, "prod"), [], signal), /unavailable/);
  const session = gateway.open(choice, context, [], signal);
  assert.equal(reads, 0);
  const read = async (name: string, args: object = {}) => {
    const result = (await session.call(name, args)) as any;
    assert.ok(JSON.stringify(result).length <= RESULT_LIMIT);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CANARY|123456789012|ingestSequence|detailsPreview/);
    return result;
  };
  const status = await read("runtime_status");
  assert.equal(status.provenance, "cached");
  assert.equal(status.data[0].runId, runId);
  assert.equal(status.data[1].docker, "running");
  assert.equal(status.data[2].service, "web");
  const digest = await read("executions", { resource, outcome: "returned" });
  assert.equal(digest.provenance, "observed-local");
  assert.equal(digest.observedAt, logTime);
  assert.equal(digest.data[0].olderUnread, true);
  assert.equal(digest.data[0].matches, 18);
  assert.equal(digest.data[1].invocationId, "inv-17");
  assert.equal(digest.data[1].httpStatusSource, "handler-result");
  assert.equal(digest.data[1].httpStatus, 401);
  assert.equal(digest.data[1].startObserved, false);
  assert.ok(digest.truncated && digest.cursor);
  const next = await read("executions", { resource, outcome: "returned", cursor: digest.cursor });
  assert.notEqual(next.data[0].invocationId, "inv-17");
  assert.equal(reads, 2);
  const logged = await read("logs", { resource, level: "error", traceId, text: "readable" });
  assert.match(logged.data[1].message, /Readable failure/);
  const other = await read("trace", { resource, runId, traceId: "wrong-resource" });
  assert.equal(other.data[0].complete, false);
  assert.equal(other.data.length, 1);
  assert.equal(wide, 0);
  const trace = await read("trace", { resource, runId, traceId });
  assert.equal(wide, 1);
  assert.equal(trace.data[1].orphan, true);
  assert.equal(trace.data[1].httpStatusSource, "handler-result");
  const before = reads;
  assert.ok((await read("trace", { resource: "../unknown", runId, traceId })).error);
  assert.ok((await read("logs", { resource, path: "private" })).error);
  const retry = gateway.open({ ...choice, replay: true }, context, [], signal);
  assert.deepEqual(await retry.call("runtime_status", {}), status);
  assert.deepEqual(await retry.call("trace", { resource, runId, traceId }), trace);
  assert.equal(reads, before);
});
