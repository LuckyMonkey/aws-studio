import assert from "./support/assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { identityAlive, processIdentity } from "aws-studio/source/identity";
import type { Runner } from "../server/deploy/process";
import { DeployService } from "../server/deploy/service";
import { OperationStore } from "../server/operations/store";
import { reconcileFinishedTeardown } from "../server/operations/teardown-recovery";
import type { OperationIntent } from "../shared/operations";

const destination = { profile: "fixture", account: "123456789012", region: "us-east-1", deployment: "fixture-dev" };
const { profile, account, region, deployment } = destination;
const appId = "12345678-1234-4321-8123-123456789abc";
const key = "delete-fixture";
const consumptionKey = `destroy:${key}`;
const locks = [`deployment:${deployment}`, "local", "workspace-tooling"];
const config = JSON.stringify({ context: { "framework:app": "fixture", "framework:appId": appId } });
const conflict = { status: 409 };

function fixture(t: TestContext, worker: "exited" | "alive" | "running" | "lost" | "held" = "exited") {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "studio-teardown-recovery-")));
  const state = path.join(root, ".cache/framework-studio");
  const file = path.join(state, "teardowns", key + ".json"), result = file + ".result.json";
  const cdk = path.join(root, "cdk-app/cdk.json");
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  mkdirSync(path.dirname(cdk));
  writeFileSync(cdk, config);
  const env = {
    ...process.env, AWS_CONFIG_FILE: path.join(root, "config"), AWS_SHARED_CREDENTIALS_FILE: path.join(root, "credentials"),
    AWS_REGION: region, AWS_DEFAULT_REGION: region, AWS_EC2_METADATA_DISABLED: "true", FRAMEWORK_AWS_CLI: path.join(root, "no-aws.mjs"),
  };
  writeFileSync(env.AWS_CONFIG_FILE, `[profile ${profile}]\nregion = ${region}\n`, { mode: 0o600 });
  writeFileSync(env.AWS_SHARED_CREDENTIALS_FILE, `[${profile}]\naws_access_key_id = fixture\naws_secret_access_key = fixture\n`, { mode: 0o600 });
  writeFileSync(env.FRAMEWORK_AWS_CLI, "process.exit(127);\n");

  const stacks = ["Api", "Tasks", "Queue", "Auth", "Data", "Network"].map((label, index) => {
    const name = `${deployment}-${label}Stack`;
    return { name, id: `arn:aws:cloudformation:${region}:${account}:stack/${name}/12345678-1234-4321-8123-123456789ab${index}`,
      status: "CREATE_COMPLETE", templateDigest: "b".repeat(64), failedResources: [], terminationProtection: false, importedBy: [] };
  });
  const ids = stacks.map(stack => stack.id);
  const time = Date.now() - 120_000;
  const at = (seconds: number) => new Date(time + seconds * 1000).toISOString();
  const review = {
    version: 1, createdAt: at(0), expiresAt: at(900), digest: "a".repeat(64), deployment, mode: "dev", account, region, stacks,
    scope: { root, profile, appId, stage: "dev" }, policy: { retainFailed: false, disableProtection: false },
    blockers: [], warnings: [], leftInPlace: [], remains: [], secrets: [], record: true,
  };
  const receipt = { digest: review.digest, deployment, account, region, state: "failed", updatedAt: at(60),
    completed: ids.slice(0, -1), pending: ids.at(-1)!, problem: "Timed out while waiting for the final stack." };
  const reviewText = JSON.stringify(review, null, 2) + "\n", receiptText = JSON.stringify(receipt, null, 2) + "\n";
  writeFileSync(file, reviewText, { mode: 0o600 });
  writeFileSync(result, receiptText, { mode: 0o600 });
  const intent: OperationIntent = {
    version: 1, workspace: root, locks, consumptionKey,
    request: { kind: "destroy", params: { deployment, mode: "dev", profile, region, review: key, confirm: deployment } },
    binding: createHash("sha256").update(JSON.stringify(reviewText)).digest("hex"),
    view: { kind: "destroy", title: `Delete ${deployment}`, deployment, params: { deployment, mode: "dev", profile },
      steps: [{ label: "Delete stacks, importers first", status: "pending" }], origin: "/deploy" },
  };
  const store = new OperationStore(path.join(state, "operations"), { now: () => time + 10_000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  store.bindWorkspace(root);
  const { id } = store.accept(intent, "first-attempt");
  const token = store.dispatch(id)!, owner = processIdentity(token);
  // A reused PID has a different start time. Extremely high PIDs can fail the host probe.
  const active = worker === "alive" || worker === "running";
  const claimed = active ? owner : { ...owner, started: process.platform === "win32" ? "630822816000000000" : "Sat Jan 1 00:00:00 2000" };
  assert.equal(identityAlive(claimed), active);
  assert.equal(store.claim(id, token, claimed), true);
  store.append(id, "Deletion wait stopped.", "err");
  if (worker !== "running") store.update(id, {
    ...(worker === "lost" ? { execution: "lost", status: "interrupted" } : { execution: "finished", status: "failed", exitCode: 1 }),
    endedAt: at(61), outcome: "uncertain", recovery: "Inspect the saved operation and AWS.",
    steps: [{ label: "Delete stacks, importers first", status: "failed", startedAt: at(11), endedAt: at(61) }],
  });
  if (worker === "held") {
    store.reconcileConfirmed(id, { outcome: "unverified", summary: "Prior observation kept a recovery hold." });
    store.update(id, { outcome: "uncertain" });
  }

  const calls: string[][] = [];
  const success = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  const run: Runner = async spec => {
    const args = [...spec.args];
    if (args[0] === env.FRAMEWORK_AWS_CLI) args.shift();
    calls.push(args);
    if (args[0] === "sts" && args[1] === "get-caller-identity") return success({ Account: account, Arn: `arn:aws:iam::${account}:user/fixture` });
    if (args[0] === "cloudformation" && args[1] === "describe-stacks") {
      const stack = stacks.find(item => item.id === args[args.indexOf("--stack-name") + 1]);
      if (stack) return success({ Stacks: [{ StackId: stack.id, StackName: stack.name, StackStatus: "DELETE_COMPLETE" }] });
    }
    throw new Error("Only identity and read-only checks by immutable stack ID are available.");
  };
  const recover = (runner = run, target = destination) => reconcileFinishedTeardown(root, state, id, target, env, runner);
  const next: OperationIntent = { version: 1, workspace: root, locks, request: { kind: "framework-check", params: {} },
    view: { kind: "framework-check", title: "Later operation", params: {} } };
  const held = () => {
    assert.ok(store.isConsumed(consumptionKey));
    for (const lock of locks) assert.throws(() => store.accept({ ...next, locks: [lock] }, "later-operation"), conflict, lock);
  };
  return { root, state, env, store, id, intent, file, result, cdk, receipt, reviewText, receiptText, ids, calls, run, recover, next, held, success };
}

test("status checks an absent deployment only for the original profile and shares concurrent verification", async t => {
  const f = fixture(t);
  const target = { name: deployment, status: "present" };
  const service = {
    observer: { async status(selected: string) {
      return { ok: true, value: { deployment, context: { profile: selected, account, region }, targets: [target] } };
    } },
    operationsClient: { root: f.root, state: f.state }, env: f.env, run: f.run, deletionChecks: new Map(),
    operationViews: f.store.list(), async refreshOperations() { this.operationViews = f.store.list(); },
  };
  const status = (selected = profile) => DeployService.prototype.status.call(service as unknown as DeployService, selected, deployment, region, true);
  await status();
  target.status = "absent";
  await status("another");
  assert.deepEqual(f.calls, []);
  f.held();
  await Promise.all([status(), status()]);
  assert.equal(service.operationViews[0]?.outcome, "confirmed");
  assert.equal(f.calls.length, 1 + f.ids.length);
  assert.equal(service.deletionChecks.size, 0);
});

test("fresh deletion evidence for every reviewed stack releases only the failed teardown's locks and keeps its review consumed", async t => {
  const f = fixture(t);
  const before = f.store.get(f.id)!;
  const other = { ...f.next, locks: ["deployment:unrelated"] };
  f.store.accept(other, "unrelated-operation");
  f.held();
  assert.equal(await f.recover(), true);
  assert.deepEqual(f.calls.filter(args => args[0] === "cloudformation").map(args => args[args.indexOf("--stack-name") + 1]).sort(), [...f.ids].sort());
  assert.ok(f.calls.some(args => args[0] === "sts" && args[1] === "get-caller-identity"));
  for (const args of f.calls) {
    assert.ok(["sts get-caller-identity", "cloudformation describe-stacks"].includes(args.slice(0, 2).join(" ")));
    assert.equal(args[args.indexOf("--profile") + 1], profile);
    assert.equal(args[args.indexOf("--region") + 1], region);
  }
  const after = f.store.get(f.id)!;
  assert.equal(after.view.outcome, "confirmed");
  assert.equal(after.view.execution, "finished");
  assert.equal(after.view.status, "failed");
  assert.equal(after.view.exitCode, 1);
  assert.equal(after.view.endedAt, before.view.endedAt);
  assert.equal(after.view.recovery, undefined);
  assert.match(after.view.summary ?? "", /6/);
  assert.match(after.view.completionDetail ?? "", /CloudFormation/);
  assert.deepEqual(after.intent, before.intent);
  assert.deepEqual(after.view.steps, before.view.steps);
  assert.equal(f.store.log(f.id).lines[0]!.text, "Deletion wait stopped.");
  assert.equal(readFileSync(f.file, "utf8"), f.reviewText);
  assert.equal(readFileSync(f.result, "utf8"), f.receiptText);
  assert.equal(f.store.dispatch(f.id), undefined);
  assert.ok(f.store.isConsumed(consumptionKey));
  assert.throws(() => f.store.accept(f.intent, "repeat-review"), conflict);
  assert.throws(() => f.store.accept(other, "conflicting-other"), conflict);
  assert.equal(f.store.accept(f.next, "later-operation").execution, "accepted");
  const reads = f.calls.length;
  assert.equal(await f.recover(), false);
  assert.equal(f.calls.length, reads);
  assert.throws(() => f.store.accept(f.next, "cannot-steal-later-locks"), conflict);
});

test("wrong caller, replaced or incomplete stacks and denied reads keep all teardown claims", async t => {
  const f = fixture(t);
  for (const problem of ["caller", "id", "name", "in progress", "denied", "absent", "unreadable"]) {
    const refused: Runner = async spec => {
      const answer = await f.run(spec);
      if (problem === "caller" && spec.args.includes("get-caller-identity")) return f.success({ Account: "999999999999", Arn: "arn:aws:iam::999999999999:user/fixture" });
      // An earlier completed stack needs independent evidence just like the pending one.
      if (!spec.args.includes(f.ids[0]!)) return answer;
      if (problem === "denied") return { code: 1, stdout: "", stderr: "AccessDenied" };
      if (problem === "absent") return f.success({ Stacks: [] });
      if (problem === "unreadable") return { code: 0, stdout: "broken", stderr: "" };
      const parsed = JSON.parse(answer.stdout);
      if (problem === "id") parsed.Stacks[0].StackId += "-replacement";
      if (problem === "name") parsed.Stacks[0].StackName = "another-stack";
      if (problem === "in progress") parsed.Stacks[0].StackStatus = "DELETE_IN_PROGRESS";
      return f.success(parsed);
    };
    assert.equal(await f.recover(refused), false, problem);
    assert.equal(f.store.get(f.id)?.view.outcome, "uncertain");
    f.held();
  }
});

test("changed accepted bytes, project lineage, destination and missing or mismatched receipts preserve the claim", async t => {
  const f = fixture(t);
  for (const mismatch of [{ profile: "other" }, { account: "999999999999" }, { region: "us-west-2" }, { deployment: "other-dev" }]) {
    assert.equal(await f.recover(f.run, { ...destination, ...mismatch }), false);
  }
  writeFileSync(f.file, f.reviewText + "\n");
  assert.equal(await f.recover(), false);
  writeFileSync(f.file, f.reviewText);
  writeFileSync(f.cdk, config.replace(appId, "11112222-1234-4321-8123-123456789abc"));
  assert.equal(await f.recover(), false);
  writeFileSync(f.cdk, config);
  for (const patch of [{ digest: "c".repeat(64) }, { pending: f.ids[1] }, { completed: [] }, { state: "running" },
    { completed: [...f.receipt.completed].reverse() }, { updatedAt: new Date(Date.parse(f.receipt.updatedAt) - 55_000).toISOString() },
    { updatedAt: new Date(Date.parse(f.receipt.updatedAt) + 5_000).toISOString() }]) {
    writeFileSync(f.result, JSON.stringify({ ...f.receipt, ...patch }));
    assert.equal(await f.recover(), false, JSON.stringify(patch));
  }
  rmSync(f.result);
  assert.equal(await f.recover(), false);
  assert.deepEqual(f.calls, []);
  f.held();
});

test("evidence or operation changes during the live checks prevent the final confirmation", async t => {
  const f = fixture(t);
  for (const source of ["receipt", "operation"]) {
    const changed: Runner = async spec => {
      const answer = await f.run(spec);
      if (spec.args.includes(f.ids.at(-1)!)) {
        if (source === "receipt") writeFileSync(f.result, JSON.stringify({ ...f.receipt, problem: "Changed during verification." }));
        else f.store.append(f.id, "New evidence arrived during verification.");
      }
      return answer;
    };
    assert.equal(await f.recover(changed), false, source);
    assert.equal(f.store.get(f.id)?.view.outcome, "uncertain");
    f.held();
    writeFileSync(f.result, f.receiptText);
  }
});

for (const worker of ["running", "alive", "lost", "held"] as const) test(`deletion checks preserve the claim when the worker state is ${worker}`, async t => {
  const f = fixture(t, worker);
  const before = f.store.get(f.id);
  assert.equal(await f.recover(), false);
  assert.deepEqual(f.store.get(f.id), before);
  f.held();
});
