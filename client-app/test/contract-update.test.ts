import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { APPROVALS_FILE } from "aws-studio/contract-chain/approvals";
import { PROOF_PREDECESSORS, PROOF_STAGES } from "aws-studio/contract-chain/contract-proof";
import { REVIEW_RECORD_FILE, parseReviewRecord, serializeReviewRecord } from "aws-studio/contract-chain/core";
import { portableProofPolicy } from "aws-studio/contract-chain/portable-identity";
import { DATABASE_RUNTIME_OUTPUTS, RUNTIME_CONTRACT } from "aws-studio/contract-chain/runtime-artifacts";
import { sourceFingerprints } from "aws-studio/contract-chain/source-fingerprints";
import { installSourceWriteGuard } from "aws-studio/source/io";
import { writeEvaluationArtifact } from "aws-studio/source/result-artifact";
import { CommandRunner } from "../server/commands";
import { SourceJournal } from "../server/edits/journal";
import { ACCESS_POLICY_FILE, CODEGEN_ARTIFACT_MARKER, CONTRACT_OUTPUT_FILES, GRAPHQL_GENERATED_FILES } from "../server/graphql-chain/codegen-files";
import { PRIVATE_MODEL_TEST, privateModelPlan } from "../server/graphql-chain/private-models";
import { checkedUpdate, updateContract } from "../server/graphql-chain/update";
import { projectRuntime } from "../server/project-runtime";
import assert from "./support/assert";
import { proofReceiptFixture } from "./support/contract-proof";
import { privateInventorySource } from "./support/private-models";
import { installFixtureRelease } from "./support/project-cli";

const prisma = "packages/database/prisma/contract.prisma";
const operations = "client-app/src/api/projects/operations.ts";
const policy = portableProofPolicy();
const checks = {
  database: ["database/compiled-emitted"], api: ["api/behavior-types-schema"],
  codegen: ["codegen/schema-documents-outputs"], client: ["client/cache-transport", "consumers/types", "integration/persisted-limits"],
};
const hash = "e".repeat(64);
function report(node: string, approved = false) {
  const recorded = approved ? hash : null;
  return {
    version: 1, authority: "checkout", policy, node, revision: hash, outcome: approved ? "verified" : "pending",
    environment: { platform: process.platform, arch: process.arch, execution: "trusted-checkout" },
    stages: PROOF_STAGES.map(stage => ({
      stage, status: approved || stage === "database" ? "verified" : stage === "api" ? "stale" : "blocked",
      current: hash, recorded, predecessors: PROOF_PREDECESSORS[stage].map(stage => ({ stage, current: hash, recorded, matches: approved })),
      checks: checks[stage].map(id => ({ id, outcome: "passed", evidence: hash })),
      diagnostics: [{ code: "PROOF_REVIEW_REQUIRED", message: "Review pending." }], action: "Review saved source.",
    })),
  };
}
const result = (value: unknown, exitCode = 1) => ({ exitCode, stdout: JSON.stringify(value), stderr: "" });

test("checkout evidence requires every passing check, the selected verifier and consistent exit status", () => {
  const node = "24.22.2";
  const check = (value: unknown, code = 1) => checkedUpdate(result(value, code), policy.digest, node);
  assert.equal(check(report(node)), "pending");
  assert.equal(check(report(node, true), 0), "verified");
  assert.throws(() => check(report(node), 0), /verification did not complete/i);
  assert.throws(() => check(report(node, true)), /verification did not complete/i);
  assert.throws(() => check({ ...report(node), authority: "ci" }), /verifier/);
  assert.throws(() => check(report("24.22.3")), /Node version/);
  assert.throws(() => check({ ...report(node), policy: { ...policy, digest: "0".repeat(64) } }), /verifier/);
  assert.throws(() => checkedUpdate({ exitCode: 0, stdout: "", stderr: "" }, policy.digest, node), /complete checkout report/);
  assert.throws(() => check({ ...report(node), stages: report(node).stages.slice(0, 3) }), /complete checkout report/);
  for (const outcome of ["missing", "blocked", "unavailable", "failed"]) {
    const incomplete = report(node);
    const client = incomplete.stages[3]!;
    if (outcome === "missing") client.checks.pop();
    else client.checks[2]!.outcome = outcome;
    assert.throws(() => check(incomplete), /integration\/persisted-limits/);
  }
});

function put(root: string, name: string, value: string) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, value);
}
const generated = (name: string) => `generated ${name}\n`;
function fixture(t: TestContext, schema = "type Query { projects: [Project!]! } type Project { id: ID! }") {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "studio-contract-update-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  installFixtureRelease(root);
  put(root, "node_modules/tsx/index.js", "// fixture\n");
  put(root, prisma, "// use prisma-8\nmodel Project {\n id Uuid @id\n}\n");
  put(root, "compute/http/graphql-api/schema/index.ts", "export const schema = {};\n");
  put(root, operations, "export const keys = ['projects'];\n");
  put(root, RUNTIME_CONTRACT, "previous database output");
  const proof = proofReceiptFixture("database");
  const review = serializeReviewRecord({ version: 3, prisma: null, client: null, bindings: { api: null, client: null }, proofs: { database: proof } });
  put(root, REVIEW_RECORD_FILE, review);
  const approvals = JSON.stringify({ version: 1, stages: { database: { receipt: proof.id, channel: "studio", by: "Fixture", at: "2026-01-01T00:00:00.000Z" } } });
  put(root, APPROVALS_FILE, approvals);
  const runtime = projectRuntime(root);
  const read = (name: string) => readFileSync(path.join(root, name), "utf8");
  const output = (name: string) => name.endsWith("/schema.graphql") ? schema : generated(name);
  let copy = "";
  const steps: string[] = [];
  const run: Parameters<typeof updateContract>[2] = async spec => {
    assert.equal(spec.file, runtime.node);
    assert.equal(spec.env.FRAMEWORK_REPOSITORY_ROOT, spec.cwd);
    if (spec.args[1] === "db:generate") {
      steps.push("database");
      assert.notEqual(spec.cwd, root);
      copy = spec.cwd;
      for (const file of [...DATABASE_RUNTIME_OUTPUTS, ACCESS_POLICY_FILE]) put(copy, file, generated(file));
      return result({}, 0);
    }
    if (spec.args[0] === "--import") {
      steps.push("codegen");
      assert.equal(spec.cwd, copy);
      assert.equal(readFileSync(path.join(copy, RUNTIME_CONTRACT), "utf8"), generated(RUNTIME_CONTRACT));
      const receipt = writeEvaluationArtifact(spec.args.at(-1)!, GRAPHQL_GENERATED_FILES.map(filename => ({ filename, content: output(filename) })));
      return { exitCode: 0, stdout: CODEGEN_ARTIFACT_MARKER + JSON.stringify(receipt), stderr: "" };
    }
    steps.push("verify");
    assert.equal(spec.cwd, root);
    assert.deepEqual(spec.args.slice(1), ["verify", "--json"]);
    for (const file of CONTRACT_OUTPUT_FILES) assert.equal(read(file), output(file));
    return result(report(runtime.version));
  };
  const update = (step = run, digest?: string) => updateContract(root, new AbortController().signal, step, digest);
  return { root, read, run, steps, update, review, approvals, copy: () => copy };
}

function assertSettledJournal(root: string, status: "complete" | "restored") {
  const directory = path.join(root, ".cache/framework-studio/transactions");
  const files = readdirSync(directory).filter(name => name.endsWith(".json"));
  assert.equal(files.length, 1);
  const journal = JSON.parse(readFileSync(path.join(directory, files[0]!), "utf8"));
  assert.equal(journal.status, status);
  assert.deepEqual(journal.changes, []);
  assert.deepEqual(new SourceJournal(root).pending(), []);
}

test("a changed project lock pin stops the update before generation", async t => {
  const f = fixture(t);
  const lock = JSON.parse(f.read("package-lock.json"));
  lock.packages["node_modules/aws-studio"].version = "0.0.0-mismatch";
  put(f.root, "package-lock.json", JSON.stringify(lock));
  await assert.rejects(f.update(), /pin in package\.json must match package-lock\.json/);
  assert.deepEqual(f.steps, []);
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
});

test("a valid review record over 2 MiB is refused before generation", async t => {
  const f = fixture(t);
  const oversized = f.review.padEnd(2 * 1024 * 1024 + 1);
  put(f.root, REVIEW_RECORD_FILE, oversized);
  await assert.rejects(f.update(), /review record must be a bounded regular file/i);
  assert.deepEqual(f.steps, []);
  assert.equal(f.read(REVIEW_RECORD_FILE), oversized);
});

test("Access Graph errors retain rule locations and omit the unrelated Prisma skills sync warning", async t => {
  const f = fixture(t);
  const diagnostic = "contract.prisma:12: AG-SYNTAX: Write the rule inside parentheses.";
  await assert.rejects(f.update(async spec => {
    await f.run(spec);
    return { exitCode: 1, stdout: diagnostic, stderr: "Warning: Prisma skills sync failed.\n" };
  }), (error: Error) => {
    assert.match(error.message, /stopped before publication/);
    assert.ok(error.message.includes(diagnostic));
    assert.doesNotMatch(error.message, /skills sync/i);
    return true;
  });
  assert.deepEqual(f.steps, ["database"]);
  assert.equal(f.read(RUNTIME_CONTRACT), "previous database output");
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
});

test("one update publishes database and GraphQL outputs, records all edges once and preserves existing proof", async t => {
  const f = fixture(t), before = f.read(operations);
  assert.match(await f.update(), /Approval is pending/);
  assert.deepEqual(f.steps, ["database", "codegen", "verify"]);
  assert.equal(existsSync(f.copy()), false);
  const saved = f.read(REVIEW_RECORD_FILE), record = parseReviewRecord(saved);
  if (record.version !== 3) assert.fail("Expected the versioned ledger");
  const { ledger, ...preserved } = record;
  assert.deepEqual(preserved, parseReviewRecord(f.review));
  const fingerprints = sourceFingerprints(f.root).map(node => node.fingerprint.status === "available" ? node.fingerprint.value : assert.fail(node.id));
  for (const [index, stage] of (["api", "codegen", "client"] as const).entries()) {
    assert.equal(ledger?.[stage]?.source, fingerprints[index]);
    assert.equal(ledger?.[stage]?.output, fingerprints[index + 1]);
  }
  await f.update();
  assert.equal(f.read(REVIEW_RECORD_FILE), saved, "no timestamp churn");
  assert.equal(f.read(APPROVALS_FILE), f.approvals);
  assert.equal(f.read(operations), before);
  assertSettledJournal(f.root, "complete");
});

function withNewModel(t: TestContext, schema?: string) {
  const f = fixture(t, schema);
  put(f.root, PRIVATE_MODEL_TEST, privateInventorySource("[]", '  Project: "Project",'));
  put(f.root, prisma, f.read(prisma) + "\nmodel AuditEvent {\n id Uuid @id\n}\n");
  const plan = privateModelPlan(f.root);
  assert.ok(plan);
  assert.deepEqual(plan.models, ["AuditEvent"]);
  return { ...f, plan };
}

test("only the confirmed model list changes the private inventory, before the checkout checks", async t => {
  const f = withNewModel(t);
  const outcome = await f.update(async spec => {
    if (spec.args[1] === "verify") assert.equal(f.read(PRIVATE_MODEL_TEST), f.plan.after);
    return f.run(spec);
  }, f.plan.digest);
  assert.match(outcome, /Updated the private model inventory/);
  assert.equal(f.read(PRIVATE_MODEL_TEST), f.plan.before.replace("    [],", '    ["AuditEvent"],'));
  assert.equal(privateModelPlan(f.root), undefined);
  assert.equal(f.read(APPROVALS_FILE), f.approvals);
  assertSettledJournal(f.root, "complete");
});

test("an interrupted update retains generated and private test bytes until explicit recovery", async t => {
  const f = withNewModel(t), journal = new SourceJournal(f.root);
  const changes = [
    { file: RUNTIME_CONTRACT, before: f.read(RUNTIME_CONTRACT), after: generated(RUNTIME_CONTRACT), authority: "contract-output" },
    { file: PRIVATE_MODEL_TEST, before: f.plan.before, after: f.plan.after, authority: "private-models" },
  ] as const;
  const id = journal.begin("Update contract outputs", changes.map(change => ({ ...change, file: path.join(f.root, change.file) })));
  for (const change of changes) put(f.root, change.file, change.after);
  journal.finish(id, "pending");
  const record = `.cache/framework-studio/transactions/${id}.json`;
  await assert.rejects(f.update(), /source transaction needs recovery/i);
  assert.deepEqual(f.steps, []);
  assert.deepEqual(JSON.parse(f.read(record)).changes, changes);
  assert.deepEqual(journal.pending().map(item => item.id), [id]);
  assert.deepEqual(journal.restore(id, "RESTORE SOURCE"), []);
  for (const change of changes) assert.equal(f.read(change.file), change.before);
  assertSettledJournal(f.root, "restored");
});

test("an omitted or stale confirmation preserves the authored model inventory", async t => {
  const f = withNewModel(t);
  put(f.root, prisma, f.read(prisma) + "\nmodel AnotherEvent {\n id Uuid @id\n}\n");
  await assert.rejects(f.update(f.run, f.plan.digest), /private model list changed/i);
  assert.deepEqual(f.steps, []);
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
  await f.update();
  assert.equal(f.read(PRIVATE_MODEL_TEST), f.plan.before);
});

test("the newly generated schema vetoes private classification even with a matching digest", async t => {
  const f = withNewModel(t, "type Query { event: AuditEvent } type AuditEvent { id: ID! }");
  await assert.rejects(f.update(f.run, f.plan.digest), /private model has a GraphQL type/);
  assert.deepEqual(f.steps, ["database", "codegen"]);
  assert.equal(f.read(PRIVATE_MODEL_TEST), f.plan.before);
  assert.equal(f.read(RUNTIME_CONTRACT), "previous database output");
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
});

test("a failed React consumer check leaves generated files available and never advances the ledger", async t => {
  const f = fixture(t);
  await assert.rejects(f.update(async spec => {
    const execution = await f.run(spec);
    if (spec.args[1] !== "verify") return execution;
    const failed = JSON.parse(execution.stdout) as ReturnType<typeof report>;
    failed.stages[3]!.checks[1]!.outcome = "failed";
    return result(failed);
  }), /consumers\/types/);
  assert.equal(f.read(RUNTIME_CONTRACT), generated(RUNTIME_CONTRACT));
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
  assert.equal(f.read(APPROVALS_FILE), f.approvals);
});

test("edits during generation prevent publication and edits during verification prevent hash updates", async t => {
  const f = fixture(t);
  for (const phase of ["generate", "verify"]) {
    await assert.rejects(f.update(async spec => {
      const answer = await f.run(spec);
      if (phase === "generate" ? spec.args[0] === "--import" : spec.args[1] === "verify") put(f.root, operations, phase);
      return answer;
    }), /inputs changed/i);
    assert.equal(f.read(operations), phase);
    assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
    if (phase === "generate") assert.equal(f.read(RUNTIME_CONTRACT), "previous database output");
  }
});

test("a missing Codegen receipt or an edit to staged Prisma output cannot publish a partial update", async t => {
  const f = fixture(t);
  for (const problem of ["receipt", "database"]) {
    await assert.rejects(f.update(async spec => {
      const result = await f.run(spec);
      if (spec.args[0] === "--import") {
        if (problem === "receipt") return { ...result, stdout: "" };
        put(spec.cwd, RUNTIME_CONTRACT, "modified by Codegen");
      }
      return result;
    }), problem === "receipt" ? /complete output receipt/ : /changed/i);
    assert.equal(f.read(RUNTIME_CONTRACT), "previous database output");
    assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
    assert.equal(existsSync(f.copy()), false);
  }
  assert.ok(!f.steps.includes("verify"));
});

test("a dependency edit during verification invalidates the checkout report", async t => {
  const f = fixture(t);
  await assert.rejects(f.update(async spec => {
    const result = await f.run(spec);
    if (spec.args[1] === "verify") put(f.root, "node_modules/tsx/index.js", "// dependency changed\n");
    return result;
  }), /changed/i);
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
});

test("a refused output write restores previous files, removes additions and closes the journal", async t => {
  const f = fixture(t);
  const restore = installSourceWriteGuard((_root, file) => {
    if (file === path.join(f.root, ACCESS_POLICY_FILE)) throw new Error("Fixture denied policy write");
  });
  t.after(restore);
  await assert.rejects(f.update(), /Fixture denied policy write/);
  assert.deepEqual(f.steps, ["database", "codegen"]);
  assert.equal(f.read(RUNTIME_CONTRACT), "previous database output");
  for (const name of CONTRACT_OUTPUT_FILES) if (name !== RUNTIME_CONTRACT) assert.equal(existsSync(path.join(f.root, name)), false);
  assertSettledJournal(f.root, "restored");
  assert.equal(f.read(REVIEW_RECORD_FILE), f.review);
});

test("the command requires confirmation and refuses incompatible checkers before starting a generator", async t => {
  const f = fixture(t), runner = new CommandRunner(f.root);
  t.after(() => runner.dispose());
  await assert.rejects(runner.run("contract:update", false), { status: 428 });
  put(f.root, "node_modules/aws-studio/scripts/contract-chain/proof.ts", "// different policy\n");
  const pending = runner.run("contract:update", true);
  await assert.rejects(runner.run("contract:update", true), { status: 409 });
  const outcome = await pending;
  assert.equal(outcome.exitCode, 1);
  assert.match(outcome.output, /different contract checkers/);
  assert.equal(f.read(RUNTIME_CONTRACT), "previous database output");
});
