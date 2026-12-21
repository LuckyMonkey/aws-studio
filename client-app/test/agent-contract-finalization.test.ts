import assert from "./support/assert";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import { finalizeContractStages } from "../server/agent-runtime/contract-finalization";
import { dependencyContentIdentity, invalidateDependencyIdentity } from "aws-studio/contract-chain/dependencies";
import { GraphQLChainService } from "../server/graphql-chain/service";
import { GraphQLChainReviews } from "../server/graphql-chain/review";
import { readSourceManifest, type AgentWorkspace, type AgentProposal } from "aws-studio/source/workspace";
import { putRuntimeArtifacts } from "./support/chain-verification";
import { ALL_AFFECTED_CONTRACT_CHANGES, type ContractDecision, type ContractStage } from "../shared/contract-propagation";
import { REVIEW_DECISION_LIMIT, type ReviewDecisions } from "aws-studio/contract-chain/contract-proof";
import { proofDigest } from "aws-studio/contract-chain/proof-core";
import type { ChainObservation } from "aws-studio/contract-chain/inspector";

async function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "studio-fresh-finalization-")));
  const entry = path.join(root, "node_modules/example/index.js"); fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), '{"private":true}');
  fs.writeFileSync(path.join(root, "node_modules/example/package.json"), '{"name":"example","version":"1.0.0"}');
  fs.writeFileSync(entry, "export const value = 1;\n"); putRuntimeArtifacts(root);
  const dependencyDigest = await dependencyContentIdentity(root), baseline = readSourceManifest(root);
  const workspace = { repositoryRoot: root, workingDirectory: root, baseline, dependencyDigest } as AgentWorkspace;
  const proposal = { changes: [] } as unknown as AgentProposal;
  const decisions = [{ id: "keep", kind: "exposure", target: "query", status: "established", value: "preserve", evidence: "fixture" }] as ContractDecision[];
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); invalidateDependencyIdentity(root); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, entry, workspace, proposal, decisions };
}
function hooks(t: TestContext, root: string, mutate?: () => void) {
  const events: string[] = []; let inventories = 0, opens = 0, notes: ReviewDecisions | undefined;
  const stat = fs.lstatSync, open = fsPromises.open;
  t.mock.method(fs, "lstatSync", ((file: fs.PathLike, options?: { bigint?: boolean }) => {
    if (options?.bigint && path.resolve(String(file)) === path.join(root, "node_modules")) { inventories++; events.push(`inventory:${inventories}`); if (inventories === 3) mutate?.(); }
    return stat(file, options as undefined);
  }) as typeof fs.lstatSync);
  t.mock.method(fsPromises, "open", async (...args: Parameters<typeof fsPromises.open>) => { if (String(args[0]).startsWith(path.join(root, "node_modules") + path.sep)) opens++; return open(...args); });
  syncBuiltinESMExports();
  t.mock.method(GraphQLChainService.prototype, "inspect", async () => { events.push("inspect"); return { chain: { revision: "fixture-revision" } } as ChainObservation; });
  t.mock.method(GraphQLChainReviews.prototype, "reviewStages", async (_revision: string, _stages: readonly ContractStage[], decisions: ReviewDecisions) => { notes = decisions; events.push("plan"); return { reviewId: "fixture-plan", expectedRevision: "fixture-revision" } as never; });
  t.mock.method(GraphQLChainReviews.prototype, "accept", async () => { events.push("accept"); return { status: "recorded", revision: "fixture-recorded", message: "fixture" } as const; });
  return { events, inventories: () => inventories, opens: () => opens, notes: () => notes };
}

test("saved-source finalization freshly reads package bytes once and closes before accepting the review plan", async t => {
  const f = await fixture(t), h = hooks(t, f.root);
  await finalizeContractStages(f.workspace, f.proposal, ["api"], f.decisions);
  assert.equal(h.opens(), 2); assert.equal(h.inventories(), 3);
  assert.deepEqual(h.events, ["inventory:1", "inventory:2", "inspect", "plan", "inventory:3", "accept"]);
  const digest = proofDigest(f.decisions);
  assert.deepEqual(h.notes()?.api, { statement: `query (exposure): preserve\nDecision set SHA-256: ${digest}`, evidence: `Explicit contract run with typed source/user decisions SHA-256: ${digest}. Independently checked saved source after application. Full evidence remains in the task checkpoints.` });
});

test("the saved grouped review retains the developer's API and client notes and the complete decision set identity", async t => {
  const f = await fixture(t), h = hooks(t, f.root);
  const apiStatement = "Keep Project ownership and existing API behavior.\n" + "a".repeat(1900);
  const apiEvidence = "Reviewed repository filters and matching tests.\n" + "e".repeat(1900);
  const clientStatement = "Preserve the existing project list and invalidation behavior.";
  const clientEvidence = "Reviewed the Project operations and cache tests.";
  const decisions = (["exposure", "graphql", "write", "ownership", "validation", "selection", "cache"] as const).map(kind => ({
    id: `${ALL_AFFECTED_CONTRACT_CHANGES}:${kind}`, target: ALL_AFFECTED_CONTRACT_CHANGES, kind, status: "established" as const,
    value: kind === "selection" || kind === "cache" ? clientStatement : apiStatement,
    evidence: kind === "selection" || kind === "cache" ? clientEvidence : apiEvidence,
  }));
  await finalizeContractStages(f.workspace, f.proposal, ["api", "codegen", "client"], decisions);
  assert.deepEqual(h.notes(), {
    api: { statement: `${apiStatement}\nDecision set SHA-256: ${proofDigest(decisions.slice(0, 5))}`,
      evidence: `${apiEvidence}\nIndependently checked saved source after application. Full decision text and evidence remain in the task checkpoints.` },
    client: { statement: `${clientStatement}\nDecision set SHA-256: ${proofDigest(decisions.slice(5))}`,
      evidence: `${clientEvidence}\nIndependently checked saved source after application. Full decision text and evidence remain in the task checkpoints.` },
  });
});

test("bounded grouped continuation notes preserve each distinct decision and evidence", async t => {
  const f = await fixture(t), h = hooks(t, f.root);
  const decisions = (["exposure", "graphql", "write", "ownership", "validation"] as const).map(kind => ({
    id: `${ALL_AFFECTED_CONTRACT_CHANGES}:${kind}`, target: ALL_AFFECTED_CONTRACT_CHANGES, kind, status: "established" as const,
    value: `Intent for ${kind}: ` + "v".repeat(1900),
    evidence: `Evidence for ${kind}: ` + "e".repeat(1900),
  }));
  await finalizeContractStages(f.workspace, f.proposal, ["api"], decisions);
  const notes = h.notes()?.api!;
  assert.ok(notes.statement.length <= REVIEW_DECISION_LIMIT);
  assert.ok(notes.evidence.length <= REVIEW_DECISION_LIMIT);
  for (const item of decisions) {
    assert.ok(notes.statement.includes(`${item.kind}: Intent for ${item.kind}`));
    assert.ok(notes.evidence.includes(`${item.kind}: Evidence for ${item.kind}`));
  }
  assert.ok(notes.statement.includes(proofDigest(decisions)));
  assert.ok(notes.statement.includes("…"));
  assert.ok(notes.evidence.includes("…"));
});

test("a dependency drift hidden by equal metadata is rejected before saved-source inspection or review publication", async t => {
  const f = await fixture(t), stamp = fs.lstatSync(f.entry, { bigint: true }), original = fs.lstatSync;
  t.mock.method(fs, "lstatSync", ((file: fs.PathLike, options?: { bigint?: boolean }) => path.resolve(String(file)) === f.entry && options?.bigint ? stamp : original(file, options as undefined)) as typeof fs.lstatSync);
  syncBuiltinESMExports();
  fs.writeFileSync(f.entry, "export const value = 2;\n");
  const h = hooks(t, f.root);
  await assert.rejects(finalizeContractStages(f.workspace, f.proposal, ["api"], f.decisions), /Installed project dependencies changed after candidate validation/);
  assert.equal(h.opens(), 2); assert.deepEqual(h.events, ["inventory:1", "inventory:2"]);
});

test("a failed finalization physical close prevents review receipt publication", async t => {
  const f = await fixture(t), h = hooks(t, f.root, () => fs.writeFileSync(f.entry, "external edit during finalization checks"));
  await assert.rejects(finalizeContractStages(f.workspace, f.proposal, ["api"], f.decisions), /changed during independent contract validation/);
  assert.deepEqual(h.events, ["inventory:1", "inventory:2", "inspect", "plan", "inventory:3"]);
});
