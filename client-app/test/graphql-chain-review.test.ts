import { fixtureProofIdentity, fixtureDecisionsFor, fixtureReviewDecisions } from "./support/chain-verification";
import assert from "./support/assert";
import { afterEach, test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GraphQLChainService, PRISMA_FILE, REVIEW_FILE, recordContents, reviewRecordPath } from "../server/graphql-chain/service";
import { GraphQLChainReviews, readChainAcceptRequest, readChainReviewRequest } from "../server/graphql-chain/review";
import { runChainCli } from "../server/graphql-chain/cli";
import { canonicalPrisma, currentReviewRecord, fingerprint, parseReviewRecord, serializeReviewRecord, sdlSurface } from "aws-studio/contract-chain/core";
import { withLedgerEntries } from "aws-studio/contract-chain/ledger";
import { sourceFingerprints } from "aws-studio/contract-chain/source-fingerprints";
import type { LedgerStage, ReviewScope } from "aws-studio/contract-chain/graphql-chain";
import { ledgerStatus } from "../src/graphql-chain";
import type { ChainEvaluation } from "aws-studio/contract-chain/worker";
import { putRuntimeArtifacts, verifiedEvaluation } from "./support/chain-verification";
import { readSourceManifest } from "aws-studio/source/workspace";
import { APPROVALS_FILE, approvalsContents, parseApprovals, stageAttribution } from "aws-studio/contract-chain/approvals";
import { installSourceWriteGuard } from "aws-studio/source/io";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const prisma = `// use prisma-8\nmodel User {\n id Uuid @id\n}\nmodel Project {\n id Uuid @id\n name String\n}\n`;
const sdl = "type Project { id: ID! name: String! } type Query { projects: [Project!]! }";
function fixture(baseline = true) {
  const root = mkdtempSync(path.join(os.tmpdir(), "studio-chain-review-")); roots.push(root);
  mkdirSync(path.join(root, path.dirname(PRISMA_FILE)), { recursive: true }); writeFileSync(path.join(root, PRISMA_FILE), prisma);
  putRuntimeArtifacts(root);
  if (baseline) writeFileSync(path.join(root, REVIEW_FILE), serializeReviewRecord({ version: 1, prisma: { models: canonicalPrisma(prisma).models }, client: sdlSurface(sdl) }));
  const value: ChainEvaluation = verifiedEvaluation(sdl);
  const service = () => new GraphQLChainService(root, { portableIdentity: fixtureProofIdentity, identity: async () => fingerprint([Object.fromEntries(Object.entries(readSourceManifest(root).files).filter(([file]) => file !== REVIEW_FILE && file !== APPROVALS_FILE)), value]), evaluate: async () => value });
  return { root, service, value };
}

test("a saved-source sandbox failure identifies the failed check without exposing diagnostic text or requesting new decisions", async () => {
  const { root, service, value } = fixture(false);
  value.sdl = null;
  value.schemaDiagnostics = [{ code: "SANDBOX_UNAVAILABLE", message: "private output" }];
  const reader = service();
  try {
    const observation = await reader.inspect(true);
    await assert.rejects(new GraphQLChainReviews(reader).reviewStages(observation.chain.revision, ["api"], fixtureReviewDecisions, observation),
      (error: Error) => /SANDBOX_UNAVAILABLE/.test(error.message) && !/private output|decision/.test(error.message));
    assert.equal(recordContents(root), null);
    assert.equal(approvalsContents(root), null);
  } finally { await reader.dispose(); }
});

/** Stands in for the person at the terminal; the default confirmation refuses without one. */
const confirmed = async () => true;

test("accepting a review records who approved each stage, bound to the receipt it wrote", async () => {
  const { root, service } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader, () => "Dev <dev@example.test>");
  const chain = await reader.load(), plan = await reviews.review({ expectedRevision: chain.revision, scope: { kind: "baseline" }, decisions: fixtureDecisionsFor({ kind: "baseline" }) });
  assert.ok(plan.effects.some(effect => effect.includes(REVIEW_FILE) && effect.includes(APPROVALS_FILE)));
  assert.equal(approvalsContents(root), null, "preparing a review records no approval");
  const result = await reviews.accept({ reviewId: plan.reviewId, expectedRevision: chain.revision });
  const record = parseReviewRecord(recordContents(root)!), approvals = parseApprovals(approvalsContents(root));
  const proofs = record.version === 3 ? record.proofs : {};
  assert.deepEqual(stageAttribution(approvals, proofs).map(item => [item.stage, item.status, item.status === "approved" ? item.by : null]),
    [["database", "approved", "Dev <dev@example.test>"], ["api", "approved", "Dev <dev@example.test>"], ["codegen", "approved", "Dev <dev@example.test>"], ["client", "approved", "Dev <dev@example.test>"]]);
  assert.equal(result.revision, (await reader.load()).revision, "an approval is not source: it leaves the chain revision unchanged");
});

test("CLI acceptance needs a person at an interactive terminal", async () => {
  const { root, service } = fixture(), before = recordContents(root), output: unknown[] = [];
  const revision = (await service().load()).revision, asked: unknown[] = [];
  const args = ["accept", "--api", "--expected", revision, "--decision", fixtureReviewDecisions.api.statement, "--evidence", fixtureReviewDecisions.api.evidence];
  assert.equal(await runChainCli(args, root, value => output.push(value), service()), 2, "the default confirmation refuses without a terminal");
  assert.match(JSON.stringify(output), /interactive terminal/);
  assert.equal(recordContents(root), before); assert.equal(approvalsContents(root), null);
  assert.equal(await runChainCli(args, root, () => {}, service(), async request => { asked.push(request); return false; }), 2);
  assert.deepEqual(asked, [{ scope: { kind: "api" }, revision }]);
  assert.equal(recordContents(root), before);
});

test("baseline review is read-only, exact apply creates the record once, and reads never acknowledge", async () => {
  const { root, service } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader);
  const chain = await reader.load(), plan = await reviews.review({ expectedRevision: chain.revision, scope: { kind: "baseline" }, decisions: fixtureDecisionsFor({ kind: "baseline" }) });
  assert.equal(recordContents(root), null); assert.equal(plan.before, null);
  const baseline = parseReviewRecord(plan.after);
  assert.equal(baseline.prisma?.models.Project.fields.name.type, "String");
  assert.ok(!Object.hasOwn(baseline, "ledger"));
  const result = await reviews.accept({ reviewId: plan.reviewId, expectedRevision: chain.revision });
  assert.equal(result.status, "recorded"); assert.equal(recordContents(root), plan.after);
  assert.equal(result.revision, (await reader.load()).revision);
  assert.deepEqual((await reader.load()).links.map(link => link.state.status), ["reviewed", "current", "reviewed"]);
  const recordedApprovals = approvalsContents(root);
  assert.deepEqual(await reviews.accept({ reviewId: plan.reviewId, expectedRevision: chain.revision }), result, "lost responses can replay the same accepted plan");
  assert.equal(approvalsContents(root), recordedApprovals, "a replay never changes attribution or its time");
  await assert.rejects(reviews.accept({ reviewId: plan.reviewId, expectedRevision: "b".repeat(64) }), /expired|unavailable/);
  await assert.rejects(reviews.review({ expectedRevision: (await reader.load()).revision, scope: { kind: "baseline" }, decisions: fixtureDecisionsFor({ kind: "baseline" }) }), /only available/);
});

test("concurrent acceptance of the same review shares one recorded result", async () => {
  const { root, service } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader);
  const observed = await reader.load(), plan = await reviews.review({ expectedRevision: observed.revision, scope: { kind: "baseline" }, decisions: fixtureReviewDecisions });
  let recordWrites = 0, attributionWrites = 0;
  const restore = installSourceWriteGuard((_root, file) => {
    if (path.basename(file) === REVIEW_FILE) recordWrites++;
    if (path.basename(file) === APPROVALS_FILE) attributionWrites++;
  });
  try {
    const input = { reviewId: plan.reviewId, expectedRevision: observed.revision };
    const [first, second] = await Promise.all([reviews.accept(input), reviews.accept(input)]);
    assert.deepEqual(first, second);
    assert.equal(recordWrites, 1);
    assert.equal(attributionWrites, 1);
    assert.equal(recordContents(root), plan.after);
  } finally { restore(); await reader.dispose(); }
});

test("passing test totals cannot authorize a manual baseline with executable schema diagnostics", async () => {
  const { root, service, value } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader);
  value.schemaDiagnostics = [{ code: "ACCESS_GRAPH_BINDING_REQUIRED", message: "Missing reviewed API policy binding." }];
  const observed = await reader.load();
  assert.equal(observed.verification.api.status, "passed");
  try {
    await assert.rejects(reviews.review({ expectedRevision: observed.revision, scope: { kind: "baseline" }, decisions: fixtureReviewDecisions }), /Every required saved-source check must pass/);
    assert.equal(recordContents(root), null);
  } finally { await reader.dispose(); }
});

test("an interrupted attribution write can complete the exact accepted plan without rewriting its review", async () => {
  const { root, service } = fixture(false), reader = service();
  const reviews = new GraphQLChainReviews(reader, () => "Fixture reviewer"), observed = await reader.load();
  const plan = await reviews.review({ expectedRevision: observed.revision, scope: { kind: "baseline" }, decisions: fixtureReviewDecisions });
  const accept = () => reviews.accept({ reviewId: plan.reviewId, expectedRevision: observed.revision });
  const restore = installSourceWriteGuard((_root, file) => {
    if (path.basename(file) === APPROVALS_FILE) throw new Error("Interrupted attribution");
  });
  try { await assert.rejects(accept(), /Interrupted attribution/); } finally { restore(); }
  assert.equal(recordContents(root), plan.after);
  assert.equal(approvalsContents(root), null);
  const recovered = await accept();
  assert.equal(recovered.status, "recorded");
  assert.equal(recordContents(root), plan.after);
  assert.deepEqual(stageAttribution(parseApprovals(approvalsContents(root)), currentReviewRecord(parseReviewRecord(plan.after)).proofs).map(stage => stage.status), ["approved", "approved", "approved", "approved"]);
  await reader.dispose();
});

test("pending attribution recovery refuses source edits made after the receipt write", async () => {
  const { root, service } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader);
  const observed = await reader.load(), plan = await reviews.review({ expectedRevision: observed.revision, scope: { kind: "baseline" }, decisions: fixtureReviewDecisions });
  const accept = () => reviews.accept({ reviewId: plan.reviewId, expectedRevision: observed.revision });
  const restore = installSourceWriteGuard((_root, file) => {
    if (path.basename(file) === APPROVALS_FILE) throw new Error("Interrupted attribution");
  });
  try { await assert.rejects(accept(), /Interrupted attribution/); } finally { restore(); }
  writeFileSync(path.join(root, PRISMA_FILE), prisma + "\n// edited after approval");
  await assert.rejects(accept(), /Source changed/);
  assert.equal(recordContents(root), plan.after);
  assert.equal(approvalsContents(root), null);
  await reader.dispose();
});

test("a fresh guided review restores missing attribution for the explicitly selected stages only", async () => {
  const { root, service } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader, () => "First reviewer");
  const observed = await reader.inspect(), first = await reviews.reviewStages(observed.chain.revision, ["api", "codegen", "client"], fixtureReviewDecisions, observed);
  assert.ok(first);
  await reviews.accept({ reviewId: first!.reviewId, expectedRevision: observed.chain.revision });
  const complete = parseApprovals(approvalsContents(root));
  writeFileSync(path.join(root, APPROVALS_FILE), JSON.stringify({ version: 1, stages: { api: complete.stages.api } }));
  const next = await reader.inspect(), retry = new GraphQLChainReviews(reader, () => "Retry reviewer");
  const attributionOnly = await retry.reviewStages(next.chain.revision, ["codegen"], {}, next);
  assert.ok(attributionOnly);
  assert.equal(attributionOnly!.before, attributionOnly!.after);
  await retry.accept({ reviewId: attributionOnly!.reviewId, expectedRevision: next.chain.revision });
  const result = parseApprovals(approvalsContents(root));
  assert.deepEqual(result.stages.api, complete.stages.api);
  assert.equal(result.stages.codegen?.by, "Retry reviewer");
  assert.equal(result.stages.database, undefined);
  assert.equal(result.stages.client, undefined);
  assert.equal(await retry.reviewStages(next.chain.revision, ["codegen"], {}, await reader.inspect()), null);
  await reader.dispose();
});

test("a healthy scoped Codegen review requires no previous Codegen receipt or recorded hash", async () => {
  const { root, service } = fixture(), reader = service(), reviews = new GraphQLChainReviews(reader);
  const before = await reader.load(), api = await reviews.review({ scope: { kind: "api" }, expectedRevision: before.revision, decisions: fixtureDecisionsFor({ kind: "api" }) });
  await reviews.accept({ reviewId: api.reviewId, expectedRevision: before.revision });
  const pending = await reader.load();
  assert.equal(pending.proof.stages.find(stage => stage.stage === "api")?.status, "verified");
  assert.equal(pending.proof.stages.find(stage => stage.stage === "codegen")?.recorded, null);
  const request = { expectedRevision: pending.revision, stage: "codegen", run: "stage" };
  assert.equal((await reviews.renew(request)).status, "remediation-required", "legacy renewal still requires prior reviewed identity");
  assert.equal((await reviews.renew({ ...request, onlySelectedStage: true })).status, "recorded");
  const result = await reader.load();
  assert.equal(result.proof.stages.find(stage => stage.stage === "codegen")?.status, "verified");
  assert.equal(result.proof.stages.find(stage => stage.stage === "client")?.recorded, null);
  assert.equal(currentReviewRecord(parseReviewRecord(recordContents(root)!)).proofs.api?.id, pending.proof.stages.find(stage => stage.stage === "api")?.recorded?.id);
  await reader.dispose();
});

test("scoped Codegen review rejects an unverified API or failed current generation even after an earlier successful review", async () => {
  const { service, value } = fixture(), reader = service(), reviews = new GraphQLChainReviews(reader);
  const before = await reader.load(), codegen = { stage: "codegen", run: "stage", onlySelectedStage: true };
  assert.equal((await reviews.renew({ ...codegen, expectedRevision: before.revision })).status, "remediation-required");
  const api = await reviews.review({ scope: { kind: "api" }, expectedRevision: before.revision, decisions: fixtureDecisionsFor({ kind: "api" }) });
  await reviews.accept({ reviewId: api.reviewId, expectedRevision: before.revision });
  value.codegen = { status: "out-of-date", files: ["client-app/src/api/generated/graphql.ts"], diagnostics: [] };
  const pending = await reader.load();
  assert.equal(pending.proof.stages.find(stage => stage.stage === "api")?.status, "verified");
  assert.equal((await reviews.renew({ ...codegen, expectedRevision: pending.revision })).status, "remediation-required");
  await reader.dispose();
});

function ledgerFixture(stages: readonly LedgerStage[]) {
  const { root, service } = fixture(false);
  const put = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  };
  const api = "compute/http/graphql-api/schema/project.ts", client = "client-app/src/api/projects/operations.ts";
  put(api, "export const project = true;");
  put("client-app/src/api/generated/schema.graphql", sdl);
  put(client, "export const keys = ['projects'];");
  const initial = withLedgerEntries(currentReviewRecord(null), sourceFingerprints(root), stages, "2025-01-01T00:00:00.000Z");
  put(REVIEW_FILE, serializeReviewRecord(initial));
  const reader = service(), reviews = new GraphQLChainReviews(reader, () => "Fixture reviewer");
  const review = async (scope: ReviewScope) => {
    const { revision } = await reader.load();
    const plan = await reviews.review({ expectedRevision: revision, scope, decisions: fixtureDecisionsFor(scope) });
    assert.equal(recordContents(root), plan.before);
    await reviews.accept({ reviewId: plan.reviewId, expectedRevision: revision });
    assert.equal(recordContents(root), plan.after);
    return currentReviewRecord(parseReviewRecord(plan.after));
  };
  const rail = () => {
    const nodes = sourceFingerprints(root);
    return (["prisma-pothos", "pothos-generated", "generated-client"] as const).map(link => ledgerStatus(link, nodes)?.label);
  };
  return { put, api, client, initial, review, rail };
}

test("manual baseline refreshes stale ledger entries and uses receipts for absent entries", async () => {
  const { put, api, initial, review, rail } = ledgerFixture(["api", "codegen"]);
  put(api, "export const project = false;");
  assert.deepEqual(rail(), ["Output changed", "Upstream changed", "Not recorded"]);
  const baseline = await review({ kind: "baseline" });
  assert.deepEqual(rail(), ["In sync", "In sync", "In sync"]);
  assert.equal(baseline.ledger?.client, undefined);
  for (const stage of ["api", "codegen"] as const) {
    assert.equal(baseline.ledger?.[stage]?.source, baseline.proofs[stage]!.inputs.upstreamContent);
    assert.equal(baseline.ledger?.[stage]?.output, baseline.proofs[stage]!.outputs.content);
    assert.notEqual(baseline.ledger?.[stage]?.recordedAt, initial.ledger?.[stage]?.recordedAt);
  }
});

test("manual reviews refresh only their own stale hashes and preserve matching timestamps", async () => {
  const { put, api, client, initial, review, rail } = ledgerFixture(["api", "codegen", "client"]);
  const baseline = await review({ kind: "baseline" });
  assert.deepEqual(baseline.ledger, initial.ledger);
  put(PRISMA_FILE, prisma.replace(" name String", " name String\n privateNote String?"));
  put(api, "export const project = false;");
  put(client, "export const keys = ['projects', 'list'];");
  const model = await review({ kind: "model", model: "Project" });
  assert.deepEqual(model.ledger, initial.ledger, "model review alone cannot refresh the API handoff");
  const backend = await review({ kind: "api" });
  assert.deepEqual(rail(), ["In sync", "Upstream changed", "Output changed"]);
  assert.deepEqual(backend.ledger?.codegen, initial.ledger?.codegen);
  assert.deepEqual(backend.ledger?.client, initial.ledger?.client);
  const frontend = await review({ kind: "client" });
  assert.deepEqual(rail(), ["In sync", "In sync", "In sync"]);
  assert.deepEqual(frontend.ledger?.api, backend.ledger?.api);
});

test("Project acknowledgement is deterministic and preserves User/client entries", async () => {
  const { root, service } = fixture(), reader = service(), reviews = new GraphQLChainReviews(reader);
  const before = parseReviewRecord(recordContents(root)!);
  writeFileSync(path.join(root, PRISMA_FILE), prisma.replace(" name String", " name String\n dueDate temporal.timestamptzString(6)?"));
  const chain = await reader.load();
  const plan = await reviews.review({ expectedRevision: chain.revision, scope: { kind: "model", model: "Project" } });
  const next = parseReviewRecord(plan.after);
  assert.deepEqual(next.prisma?.models.User, before.prisma?.models.User); assert.deepEqual(next.client, before.client);
  assert.equal(next.prisma?.models.Project.fields.dueDate.nullability, "optional");
  assert.equal(plan.after, serializeReviewRecord(next));
  await reviews.accept({ reviewId: plan.reviewId, expectedRevision: chain.revision });
  assert.equal((await reader.load()).links[0].state.status, "reviewed");
});

test("stale source or a concurrently edited record refuses apply without overwriting it", async () => {
  const { root, service } = fixture(false), reader = service(), reviews = new GraphQLChainReviews(reader);
  const chain = await reader.load(), plan = await reviews.review({ expectedRevision: chain.revision, scope: { kind: "baseline" }, decisions: fixtureDecisionsFor({ kind: "baseline" }) });
  writeFileSync(path.join(root, PRISMA_FILE), prisma + "\n// outside edit");
  await assert.rejects(reviews.accept({ reviewId: plan.reviewId, expectedRevision: chain.revision }), /Source changed/);
  assert.equal(recordContents(root), null);
  const latest = await reader.load(), next = await reviews.review({ expectedRevision: latest.revision, scope: { kind: "baseline" }, decisions: fixtureDecisionsFor({ kind: "baseline" }) });
  writeFileSync(path.join(root, REVIEW_FILE), "outside record");
  await assert.rejects(reviews.accept({ reviewId: next.reviewId, expectedRevision: latest.revision }), /record changed/);
  assert.equal(readFileSync(path.join(root, REVIEW_FILE), "utf8"), "outside record");
});

test("fixed target refuses linked files and request-supplied paths", async () => {
  const { root } = fixture(false), outside = path.join(root, "other.json"); writeFileSync(outside, "unchanged");
  symlinkSync(outside, path.join(root, REVIEW_FILE));
  assert.throws(() => reviewRecordPath(root), /regular file without links/);
  assert.equal(readFileSync(outside, "utf8"), "unchanged");
  assert.throws(() => readChainReviewRequest({ expectedRevision: "a".repeat(64), scope: { kind: "client" }, path: outside }), /supported/);
  assert.throws(() => readChainReviewRequest({ expectedRevision: "a".repeat(64), scope: { kind: "model", model: "../other" } }), /baseline, one model/);
  assert.throws(() => readChainAcceptRequest({ expectedRevision: "a".repeat(64), reviewId: "unknown" }), /reviewed/);
});

test("invalid documents cannot be acknowledged; a whole-client review preserves model entries", async () => {
  const { service, value } = fixture(), reader = service(), reviews = new GraphQLChainReviews(reader);
  value.sdl = sdl.replace("name: String!", "name: String! dueDate: String");
  value.documents = [{ document: "ProjectSummary", file: "operations.ts", line: 1, message: "Invalid selection" }];
  await assert.rejects(reviews.review({ expectedRevision: (await reader.load()).revision, scope: { kind: "client" }, decisions: fixtureDecisionsFor({ kind: "client" }) }), /must validate/);
  value.documents = [];
  value.generatedSdl = value.sdl;
  const apiSource = await reader.load();
  const apiPlan = await reviews.review({ expectedRevision: apiSource.revision, scope: { kind: "api" }, decisions: fixtureDecisionsFor({ kind: "api" }) });
  await reviews.accept({ reviewId: apiPlan.reviewId, expectedRevision: apiSource.revision });
  const current = await reader.inspect();
  const plan = await reviews.review({ expectedRevision: current.chain.revision, scope: { kind: "client" }, decisions: fixtureDecisionsFor({ kind: "client" }) });
  const parsed = parseReviewRecord(plan.after);
  assert.deepEqual(parsed.prisma, current.record?.prisma); assert.ok(parsed.client?.types.Project.definition.includes("dueDate"));
});

test("CLI status/check and accept use the same writer; init records no reviewed baseline", async () => {
  const { root, service } = fixture(false), output: unknown[] = [];
  assert.equal(await runChainCli(["status", "--json"], root, value => output.push(value), service()), 0);
  assert.equal(recordContents(root), null);
  assert.equal(await runChainCli(["--check"], root, () => {}, service()), 1);
  assert.equal(await runChainCli(["init"], root, () => {}, service()), 0);
  assert.deepEqual(parseReviewRecord(recordContents(root)!), { version: 3, prisma: null, client: null, bindings: { api: null, client: null }, proofs: {} });
  const decisionsFile = path.join(root, ".cache/decisions.json"); mkdirSync(path.dirname(decisionsFile), { recursive: true }); writeFileSync(decisionsFile, JSON.stringify(fixtureReviewDecisions));
  const revision = (await service().load()).revision;
  assert.equal(await runChainCli(["accept", "--baseline", "--expected", revision, "--decisions-file", decisionsFile], root, () => {}, service(), confirmed), 0);
  assert.equal(await runChainCli(["--check"], root, () => {}, service()), 0);
  assert.equal(await runChainCli(["accept", "--baseline", "--expected", revision, "--path", "other"], root, () => {}, service()), 2);
});

test("CLI API acceptance upgrades legacy evidence and enforces the same predecessor rules", async () => {
  const { root, service } = fixture();
  const before = recordContents(root);
  let revision = (await service().load()).revision;
  assert.equal(await runChainCli(["accept", "--client", "--expected", revision], root, () => {}, service()), 2);
  assert.equal(recordContents(root), before);
  assert.equal(await runChainCli(["accept", "--api", "--expected", revision, "--decision", fixtureReviewDecisions.api.statement, "--evidence", fixtureReviewDecisions.api.evidence], root, () => {}, service(), confirmed), 0);
  revision = (await service().load()).revision;
  assert.equal(await runChainCli(["accept", "--client", "--expected", revision, "--decision", fixtureReviewDecisions.client.statement, "--evidence", fixtureReviewDecisions.client.evidence], root, () => {}, service(), confirmed), 0);
  assert.equal(await runChainCli(["--check"], root, () => {}, service()), 0);
});
