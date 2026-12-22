import assert from "./support/assert";
import { test } from "node:test";
import type { GraphQLChain, LinkId } from "aws-studio/contract-chain/graphql-chain";
import type { CodingTask } from "../shared/agent-runtime";
import { stageStatus } from "../src/graphql-chain";
import { chainNextStep, type ChainNextStepInput } from "../src/graphql-chain-next-step";
import { contractTaskFixture } from "./support/contract-propagation";
import { graphqlChainFixture, uncheckedChainFixture as unchecked, withChainLink } from "./support/graphql-chain";

const links: readonly LinkId[] = ["prisma-pothos", "pothos-generated", "generated-client"];

const changedDatabase = { prisma: { fingerprint: { status: "available", value: "e".repeat(64) } } };
/** A completed check whose API stage needs work. */
function needsApi(): GraphQLChain {
  const chain = { ...graphqlChainFixture(), inspection: { status: "ready" as const }, fingerprints: "ready" as const };
  return withChainLink(chain, { id: "prisma-pothos", kind: "reviewed", state: { status: "changed", diffs: [] }, models: { Project: { status: "changed", diffs: [] } }, actions: [] });
}
const input = (chain: GraphQLChain | undefined, rest: Partial<ChainNextStepInput> = {}): ChainNextStepInput => ({ chain, availability: "available", checking: false, baseline: false, propagate: false, ...rest });
const run = (status: CodingTask["status"], contract: Partial<NonNullable<CodingTask["contract"]>> = {}, rest: Partial<CodingTask> = {}): CodingTask => {
  const task = contractTaskFixture("client");
  return { ...task, status, ...rest, contract: { ...task.contract!, run: "sequential", status: "working", ...contract } };
};
const statuses = (chain: GraphQLChain) => links.map(id => stageStatus(chain, id, { availability: "available", checking: false, retained: true }));

test("a saved approval keeps its green check until something changes", () => {
  for (const status of statuses(unchecked({}, true))) assert.deepEqual([status.label, status.shape, status.tone], ["Saved approval", "passed", "accept"]);
  // Matching hashes alone were never approved, so they stay neutral.
  for (const status of statuses(unchecked())) assert.deepEqual([status.label, status.shape, status.tone], ["Hashes match", "pending", "quiet"]);
});

test("a saved approval is re-read as checking while its own check runs", () => {
  const chain = unchecked({}, true);
  assert.equal(stageStatus(chain, "prisma-pothos", { availability: "available", checking: true, retained: true }).label, "Checking…");
});

test("amber marks only what the developer can act on, always as a triangle", () => {
  const [api, codegen, client] = statuses(unchecked(changedDatabase));
  assert.deepEqual([api!.label, api!.shape, api!.tone], ["Upstream changed", "attention", "caution"]);
  for (const waiting of [codegen!, client!]) assert.deepEqual([waiting.label, waiting.shape, waiting.tone], ["Waiting for upstream", "pending", "quiet"]);
  const [unrecorded] = statuses(unchecked({ pothos: { reviewedAgainst: null, recordedOutput: null } }));
  assert.deepEqual([unrecorded!.label, unrecorded!.shape, unrecorded!.tone], ["Not recorded", "attention", "caution"]);
  const review = statuses(withChainLink({ ...graphqlChainFixture(), inspection: { status: "ready" } }, { id: "prisma-pothos", kind: "reviewed", state: { status: "no-review" }, models: {}, actions: [] }))[0]!;
  assert.deepEqual([review.label, review.shape, review.tone], ["Review required", "attention", "caution"]);
});

test("a changed Prisma source leads with the offline update and a checked change offers propagation", () => {
  const before = chainNextStep(input(unchecked(changedDatabase)));
  assert.equal(before.action, "update");
  assert.match(before.message, /database contract changed/i);
  const after = chainNextStep(input(needsApi(), { propagate: true }));
  assert.equal(after.action, "propagate");
  assert.match(after.message, /^Project changed/);
});

test("recoverable database diagnostics offer generation while an in-flight agent retains priority", () => {
  const chain = needsApi();
  const diagnostic = (code: string, message = ""): GraphQLChain => ({
    ...chain, verification: { ...chain.verification, database: { status: "unavailable", diagnostics: [{ code, message }] } },
  });
  for (const code of ["GENERATED_DATABASE_STALE", "GENERATED_DATABASE_TYPES_STALE", "GENERATED_ACCESS_GRAPH_STALE", "GENERATED_ROLE_POLICIES_STALE", "GENERATED_CLIENT_ACCESS_STALE", "GENERATED_CONTRACT_UNAVAILABLE"]) {
    assert.equal(chainNextStep(input(diagnostic(code), { propagate: true })).action, "update", code);
  }
  for (const message of ["Generated access settings are missing.", "The generated Access Graph artifact is missing."]) {
    assert.equal(chainNextStep(input(diagnostic("VALIDATION_UNAVAILABLE", message))).action, "update");
  }
  assert.notEqual(chainNextStep(input(diagnostic("VALIDATION_UNAVAILABLE", "Installation incomplete."))).action, "update");
  const failed: GraphQLChain = { ...chain, inspection: { status: "failed", diagnostics: [{ code: "GENERATED_CONTRACT_UNAVAILABLE", message: "" }] } };
  assert.equal(chainNextStep(input(failed)).action, "update");
  for (const task of [run("running"), run("recovery_required"), run("awaiting_review")]) {
    assert.equal(chainNextStep(input(failed, { task })).exclusive, true);
  }
});

test("an untouched chain never says that something changed", () => {
  const approved = chainNextStep(input(unchecked({}, true))), matching = chainNextStep(input(unchecked()));
  assert.equal(approved.action, "check"); assert.equal(matching.action, "check");
  assert.match(approved.message, /nothing has changed/i);
  assert.match(matching.message, /hashes match/i);
  assert.doesNotMatch(matching.message, /approved/i);
});

test("only the changed stage is named when later files drift", () => {
  const client = { client: { fingerprint: { status: "available", value: "f".repeat(64) } } };
  assert.match(chainNextStep(input(unchecked(client, true))).message, /^Client operations changed/);
  const generated = { generated: { fingerprint: { status: "available", value: "f".repeat(64) } } };
  const drift = chainNextStep(input(unchecked(generated, true), { codegen: "regenerate" }));
  assert.equal(drift.action, "codegen", "regeneration needs no check first");
  assert.equal(chainNextStep(input(unchecked(generated, true))).action, "check", "an unavailable generator is never recommended");
});

test("regeneration is not recommended while an earlier stage needs work", () => {
  const drifted = { ...changedDatabase, generated: { fingerprint: { status: "available", value: "f".repeat(64) } } };
  assert.equal(chainNextStep(input(unchecked(drifted), { codegen: "regenerate" })).action, "update");
  assert.equal(chainNextStep(input(needsApi(), { codegen: "regenerate", propagate: true })).action, "propagate");
});

test("a busy check, read or generator keeps the button that shows it", () => {
  assert.equal(chainNextStep(input(undefined, { availability: "loading" })).action, "check");
  assert.equal(chainNextStep(input(needsApi(), { checking: true, propagate: true })).action, "check");
  assert.equal(chainNextStep(input(needsApi(), { checking: true, work: "regenerate" })).action, "codegen");
});

test("an unreadable chain, record or checker leads back to a check instead of new work", () => {
  assert.equal(chainNextStep(input(undefined, { availability: "failed" })).action, "check");
  assert.equal(chainNextStep(input({ ...needsApi(), record: "invalid" })).action, "check");
  assert.equal(chainNextStep(input({ ...needsApi(), inspection: { status: "failed" } })).action, "check");
  const unavailable = withChainLink({ ...graphqlChainFixture(), inspection: { status: "ready" } }, { id: "pothos-generated", kind: "derived", state: { status: "unknown", diagnostics: [] }, checks: { schema: { status: "unavailable", diagnostics: [] }, documents: { status: "passed" }, "generated-files": { status: "unavailable", diagnostics: [] } }, actions: [] });
  assert.equal(chainNextStep(input(unavailable, { propagate: true })).action, "check");
});

test("a finished, working, failed or conflicted agent run is never mistaken for an idle chain", () => {
  const idle = chainNextStep(input(needsApi(), { propagate: true })), seen = new Set([idle.message]);
  for (const task of [
    run("running", { stage: "api" }), run("validating", { stage: "codegen" }), run("running"), run("waiting_for_permission"), run("integrating"),
    run("awaiting_review", { status: "ready" }), run("awaiting_review", { status: "checkpoint" }), run("failed"), run("interrupted"), run("conflicted"), run("recovery_required"),
  ]) {
    const step = chainNextStep(input(needsApi(), { propagate: true, task }));
    assert.equal(step.action, "task", task.status);
    assert.ok(step.label, task.status);
    assert.equal(seen.has(step.message), false, `${task.status} has its own sentence`);
    seen.add(step.message);
  }
});

test("the working sentence follows the agent through the stages", () => {
  const message = (stage: "api" | "codegen" | "client") => chainNextStep(input(needsApi(), { task: run("running", { stage }) })).message;
  assert.match(message("api"), /stage 1 of 3/); assert.match(message("codegen"), /stage 2 of 3/); assert.match(message("client"), /stage 3 of 3/);
});

test("new runs pause only while one is working or ready", () => {
  const paused = (task: CodingTask) => Boolean(chainNextStep(input(needsApi(), { propagate: true, task })).exclusive);
  assert.equal(paused(run("running")), true);
  assert.equal(paused(run("awaiting_review", { status: "ready" })), true);
  assert.equal(paused(run("failed")), false);
  assert.equal(paused(run("conflicted")), false);
});

test("an agent update without valid candidate proof is never described as passing", () => {
  const step = chainNextStep(input(needsApi(), { task: run("awaiting_review", { status: "ready", proofs: undefined }) }));
  assert.equal(step.action, "task");
  assert.doesNotMatch(step.message, /passed/);
});

test("an agent result for older source says so and leaves propagation available", () => {
  const step = chainNextStep(input({ ...needsApi(), revision: "newer" }, { propagate: true, task: run("awaiting_review", { status: "ready" }) }));
  assert.match(step.message, /changed after the agent started/);
  assert.equal(step.exclusive, undefined);
});

test("runs that are over never take the header from the current source", () => {
  const idle = chainNextStep(input(needsApi(), { propagate: true }));
  for (const task of [run("cancelled"), run("rejected"), run("completed", { status: "applied-awaiting-check", approval: { status: "approved", message: "Approved." } })]) assert.deepEqual(chainNextStep(input(needsApi(), { propagate: true, task })), idle, task.status);
  assert.deepEqual(chainNextStep(input({ ...needsApi(), revision: "newer" }, { propagate: true, task: run("failed") })), idle, "a failed run for older source");
  const approved = { ...graphqlChainFixture(), inspection: { status: "ready" as const } };
  for (const status of ["failed", "conflicted", "awaiting_review"] as const) assert.match(chainNextStep(input(approved, { task: run(status, { status: "ready" }) })).message, /All stages approved/);
});

test("a failed run that touched saved source never claims nothing was applied", () => {
  assert.match(chainNextStep(input(needsApi(), { task: run("failed") })).message, /Nothing was applied/);
  assert.doesNotMatch(chainNextStep(input(needsApi(), { task: run("failed", {}, { sourceOutcome: "kept" }) })).message, /Nothing was applied/);
});

test("by hand, each stage names its own action and an approved chain asks for nothing", () => {
  const ready = { ...graphqlChainFixture(), inspection: { status: "ready" as const } };
  assert.equal(chainNextStep(input(needsApi(), { review: "api", propagate: true })).action, "review");
  const codegen = withChainLink(ready, { id: "pothos-generated", kind: "derived", state: { status: "out-of-date", reasons: ["schema-changed"], files: [] }, checks: { schema: { status: "passed" }, documents: { status: "passed" }, "generated-files": { status: "failed", diagnostics: [] } }, actions: [] });
  assert.equal(chainNextStep(input(codegen, { codegen: "regenerate", propagate: true })).action, "codegen");
  assert.match(chainNextStep(input(codegen, { codegen: "renew", propagate: true })).message, /Renew/);
  const client = withChainLink(ready, { id: "generated-client", kind: "derived-then-reviewed", state: { status: "changed", diffs: [] }, validation: { status: "passed" }, actions: [] });
  assert.equal(chainNextStep(input(client, { review: "client", propagate: true })).action, "review");
  assert.equal(chainNextStep(input(ready)).action, undefined);
  assert.equal(chainNextStep(input(needsApi(), { baseline: true })).action, "baseline");
});

test("invalid client documents are not reported as a generation step", () => {
  const diagnostics = [{ code: "INVALID_DOCUMENT", message: "Cannot query field." }];
  const chain = withChainLink({ ...graphqlChainFixture(), inspection: { status: "ready" } }, { id: "pothos-generated", kind: "derived", state: { status: "out-of-date", reasons: ["documents-changed"], files: [] }, checks: { schema: { status: "passed" }, documents: { status: "failed", diagnostics }, "generated-files": { status: "failed", diagnostics: [] } }, actions: [] });
  const step = chainNextStep(input(chain, { propagate: true }));
  assert.match(step.message, /client operation is invalid/i);
  assert.equal(step.action, "propagate");
});

test("unreadable task history is reported without recommending a run that cannot start", () => {
  const step = chainNextStep(input(needsApi(), { propagate: true, taskHistoryUnavailable: true, task: run("running") }));
  assert.match(step.message, /Task history is unavailable/);
  assert.equal(step.action, undefined);
  assert.equal(chainNextStep(input(unchecked(changedDatabase), { taskHistoryUnavailable: true })).action, "update");
});
