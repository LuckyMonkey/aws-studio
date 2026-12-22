import assert from "./support/assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PlanStore, TeardownStore } from "../server/deploy/plans";
import { assertPrivateDeployTarget, buildOperation, type OperationContext } from "../server/deploy/registry";
import { changesAws } from "../shared/operations";
import { Tools } from "../server/deploy/process";

/** Plan directories Studio cleans up, and the ones it must leave alone. */

const root = path.resolve(__dirname, "..", "..");

function store() {
  mkdirSync(path.join(root, ".cache"), { recursive: true });
  const state = mkdtempSync(path.join(root, ".cache", "studio-plans-"));
  return { state, plans: new PlanStore(state) };
}

function aged(directory: string) {
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(directory, old, old);
}

test("a plan directory a running job is still writing is never cleared away, however old", () => {
  const { state, plans } = store();
  try {
    const running = path.join(plans.directory, "my-aws-app-prod-running1");
    const abandoned = path.join(plans.directory, "my-aws-app-prod-abandon1");
    for (const directory of [running, abandoned]) { mkdirSync(path.join(directory, "assembly"), { recursive: true }); aged(directory); }
    plans.list((key) => key === "my-aws-app-prod-running1");
    assert.equal(existsSync(running), true, "still being written");
    assert.equal(existsSync(abandoned), false, "a failed synth an hour ago is litter");
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test("a plan that prepared change sets before stopping is kept and listed as unfinished", () => {
  const { state, plans } = store();
  try {
    const directory = path.join(plans.directory, "my-aws-app-prod-stopped1");
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "preparing.json"), JSON.stringify({ version: 1, planId: "plan-x-abcdef", createdAt: "2026-10-17T12:00:00Z", identity: { deployment: "my-aws-app-prod", mode: "prod", account: "222233334444", region: "us-east-1" }, stacks: [] }));
    aged(directory);
    plans.removeUnfinished("my-aws-app-prod-stopped1");
    assert.deepEqual(plans.list().map((plan) => [plan.key, plan.status]), [["my-aws-app-prod-stopped1", "unfinished"]]);
    assert.equal(existsSync(directory), true);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test("plan summaries identify only reviewed stacks being created for the first time", () => {
  const { state, plans } = store();
  const key = "my-aws-app-newstacks";
  try {
    mkdirSync(plans.path(key), { recursive: true });
    writeFileSync(path.join(plans.path(key), "plan.json"), JSON.stringify({
      planId: "plan-new-abcdef", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "ready", review: "template", profile: "dev", identity: { deployment: "my-aws-app", mode: "dev", account: "222233334444", region: "us-east-1" },
      stacks: [
        { name: "my-aws-app-NewStack", fingerprint: { exists: false } },
        { name: "my-aws-app-ExistingStack", fingerprint: { exists: true } },
        { name: "my-aws-app-UnchangedStack", fingerprint: { exists: false }, noChanges: true },
        { name: "my-aws-app-DeferredStack", fingerprint: { exists: false }, deferred: "Needs an export" },
        { name: "my-aws-app-UnknownStack" },
      ],
    }));
    assert.deepEqual(plans.list()[0]?.creatingStacks, ["my-aws-app-NewStack"]);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test("production review preserves separate verified infrastructure and failed hook outcomes", () => {
  const { state, plans } = store();
  const key = "production-hook-review", planId = "production-hook-plan";
  try {
    mkdirSync(plans.path(key), { recursive: true });
    const stackHooks = [{ id: "seed-data", events: ["postCreate"] }];
    const stackHookRun = { operationId: "operation-id", phase: "postCreate", results: [{ id: "seed-data", status: "failed" }] };
    writeFileSync(path.join(plans.path(key), "plan.json"), JSON.stringify({ planId, identity: { mode: "prod" }, stackHooks }));
    writeFileSync(path.join(plans.path(key), "result.json"), JSON.stringify({ planId, status: "hook-failed", verification: { verified: true, stacks: [] }, stackHookRun }));
    const plan = plans.read(key);
    assert.deepEqual(plan?.stackHooks, stackHooks);
    assert.equal(plan?.result?.status, "hook-failed");
    assert.equal(plan?.result?.verification.verified, true);
    assert.deepEqual(plan?.result?.stackHookRun, stackHookRun);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test("discard captures local template cleanup while cloud or unfinished reviews remain conservative", async () => {
  const { state, plans } = store();
  const key = "my-aws-app-discard";
  const target = { name: "my-aws-app", mode: "dev", origin: "declared", stage: "dev", appId: "e0c1a852-07e2-4eac-bcab-251553ff5397", account: "222233334444", region: "us-east-1" } as const;
  const context = { root: state, plans, env: process.env, tools: new Tools(root), targets: () => [target], profiles: async () => [{ name: "dev" }] } as unknown as OperationContext;
  const file = path.join(plans.path(key), "plan.json");
  const base = { planId: "plan-discard-abcdef", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    status: "ready", profile: "dev", identity: { deployment: target.name, mode: target.mode, account: target.account, region: target.region } };
  try {
    mkdirSync(plans.path(key), { recursive: true });
    for (const review of ["template", "change-set"]) {
      writeFileSync(file, JSON.stringify({ ...base, review, stacks: [] }));
      const spec = await buildOperation(context, { kind: "deploy-discard", params: { plan: key, profile: "dev" } });
      assert.equal(spec.params.discardCloud, review !== "template");
      assert.equal(changesAws(spec), review !== "template");
      assert.equal(spec.steps[0]?.label, review === "template" ? "Remove the local plan" : "Remove change sets and the plan");
    }
    writeFileSync(file, JSON.stringify({ ...base, review: "template", stacks: [{ name: "my-aws-app-Stack", changeSet: { name: "unexpected" } }] }));
    assert.equal((await buildOperation(context, { kind: "deploy-discard", params: { plan: key, profile: "dev", discardCloud: false } })).params.discardCloud, true, "caller fields cannot override observed change-set evidence");
    rmSync(file);
    writeFileSync(path.join(plans.path(key), "preparing.json"), JSON.stringify({ ...base, stacks: [] }));
    assert.equal((await buildOperation(context, { kind: "deploy-discard", params: { plan: key, profile: "dev" } })).params.discardCloud, true);
    assert.equal(changesAws({ kind: "deploy-discard", params: {} }), true, "historical scope defaults to potentially cloud-writing");
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test("live deployment journals remain active; stopped and unreadable outcomes stay visible for recovery", () => {
  const { state, plans } = store();
  const key = "my-aws-app-review1";
  const directory = plans.path(key);
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "plan.json"), JSON.stringify({ planId: "plan-x-abcdef", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), status: "ready", review: "template", identity: { deployment: "my-aws-app", mode: "dev", account: "222233334444", region: "us-east-1" } }));
    const journal = path.join(directory, "operation.json");
    writeFileSync(journal, JSON.stringify({ pid: process.pid, stage: "applying infrastructure", secretUpdates: ["API_KEY"] }));
    assert.equal(new PlanStore(state).read(key)?.result, undefined, "another store must not mark the current process interrupted");
    writeFileSync(journal, JSON.stringify({ pid: 999_999_999, stage: "applying infrastructure", secretUpdates: ["API_KEY"] }));
    assert.equal(plans.read(key)?.result?.status, "interrupted");
    assert.deepEqual(plans.read(key)?.result?.secretUpdates, ["API_KEY"]);
    writeFileSync(journal, "broken");
    assert.equal(plans.read(key)?.result?.status, "unverified");
    writeFileSync(path.join(directory, "result.json"), "broken");
    assert.equal(plans.list()[0]?.applied, "unverified", "corrupt results must not hide an uncertain release from history");
  } finally { rmSync(state, { recursive: true, force: true }); }
});

function synthesisStore() {
  const { state } = store();
  const checkout = path.join(state, "checkout");
  mkdirSync(path.join(checkout, "compute/events/example"), { recursive: true });
  mkdirSync(path.join(checkout, "cdk-app"), { recursive: true });
  writeFileSync(path.join(checkout, "framework.config.ts"), "export default {};\n");
  writeFileSync(path.join(checkout, "cdk-app/.env.dev"), "PRIVATE_INPUT=fixture-private-input\n");
  const handler = path.join(checkout, "compute/events/example/index.ts");
  writeFileSync(handler, "export const handler = () => 1;\n");
  const config = path.join(state, "aws-config"), credentials = path.join(state, "aws-credentials");
  writeFileSync(config, "[profile dev]\nregion=us-east-1\n");
  writeFileSync(credentials, "[dev]\naws_access_key_id=fixture-private-credential\n");
  const env = { ...process.env, AWS_CONFIG_FILE: config, AWS_SHARED_CREDENTIALS_FILE: credentials };
  const plans = new PlanStore(state, checkout, env);
  const key = "my-aws-app-current1";
  const before = () => plans.captureSynthesis("dev", "dev");
  const save = () => {
    mkdirSync(plans.path(key), { recursive: true });
    writeFileSync(path.join(plans.path(key), "plan.json"), JSON.stringify({
      planId: "plan-current-abcdef", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "ready", review: "template", profile: "dev", target: { inputsFile: path.join(checkout, "cdk-app/.env.dev") },
      identity: { deployment: "my-aws-app-dev", mode: "dev", account: "222233334444", region: "us-east-1" },
    }));
  };
  return { state, checkout, plans, key, before, save, handler, credentials, env };
}

test("reusable synthesis covers handler bytes, private inputs and connection changes without exposing fingerprints", () => {
  const f = synthesisStore();
  try {
    const before = f.before(); f.save(); f.plans.recordSynthesis(f.key, before);
    assert.deepEqual(f.plans.read(f.key)?.synthesis, { current: true });
    assert.deepEqual(f.plans.list()[0]?.synthesis, { current: true });
    const original = "export const handler = () => 1;\n";
    writeFileSync(f.handler, "export const handler = () => 2;\n");
    assert.equal(f.plans.read(f.key)?.synthesis?.current, false, "implementation changes matter even without a declaration graph change");
    writeFileSync(f.handler, original);
    assert.equal(f.plans.read(f.key)?.synthesis?.current, true);
    writeFileSync(path.join(f.checkout, "cdk-app/.env.dev"), "PRIVATE_INPUT=changed-private-input\n");
    assert.equal(f.plans.read(f.key)?.synthesis?.current, false);
    writeFileSync(path.join(f.checkout, "cdk-app/.env.dev"), "PRIVATE_INPUT=fixture-private-input\n");
    writeFileSync(f.credentials, "[dev]\naws_access_key_id=changed-private-credential\n");
    assert.equal(f.plans.read(f.key)?.synthesis?.current, false);
    const publicEvidence = JSON.stringify({ plan: f.plans.read(f.key), summaries: f.plans.list() });
    assert.doesNotMatch(publicEvidence, /fingerprint|fixture-private-input|fixture-private-credential|changed-private/);
  } finally { rmSync(f.state, { recursive: true, force: true }); }
});

test("sources changed during synthesis never produce a reusable assembly, even after source is restored", () => {
  const f = synthesisStore();
  try {
    const before = f.before();
    writeFileSync(f.handler, "export const handler = () => 2;\n");
    f.save(); f.plans.recordSynthesis(f.key, before);
    assert.match(f.plans.read(f.key)?.synthesis?.reason ?? "", /during synthesis/);
    writeFileSync(f.handler, "export const handler = () => 1;\n");
    assert.equal(f.plans.read(f.key)?.synthesis?.current, false);
  } finally { rmSync(f.state, { recursive: true, force: true }); }
});

test("synthesis freshness follows the host's explicit inputs override", () => {
  const f = synthesisStore();
  try {
    const inputs = path.join(f.state, "explicit-inputs.env");
    writeFileSync(inputs, "PRIVATE_INPUT=explicit-private-input\n");
    const plans = new PlanStore(f.state, f.checkout, { ...f.env, FRAMEWORK_INPUTS_FILE: inputs });
    const before = plans.captureSynthesis("dev", "dev");
    f.save(); plans.recordSynthesis(f.key, before);
    assert.equal(plans.read(f.key)?.synthesis?.current, true);
    writeFileSync(inputs, "PRIVATE_INPUT=changed-explicit-input\n");
    assert.equal(plans.read(f.key)?.synthesis?.current, false);
  } finally { rmSync(f.state, { recursive: true, force: true }); }
});

test("implicit dev apply verifies the selected profile against the reviewed destination", async () => {
  const f = synthesisStore();
  try {
    const before = f.before(); f.save(); f.plans.recordSynthesis(f.key, before);
    const target = { name: "my-aws-app-dev", mode: "dev", appId: "fixture-app-id", stage: "dev", origin: "implicit" };
    const destination = { profile: "dev", account: "222233334444", region: "us-east-1" };
    let identity: typeof destination | undefined = destination;
    let reads = 0;
    const context = {
      root: f.checkout, plans: f.plans, env: f.env, targets: () => [target], profiles: async () => [{ name: "dev" }],
      jobs: { holder: () => undefined }, probeDocker: async () => ({ engine: "stopped" }), local: { assertStopped: async () => {} },
      observer: { identity: async (profile: string, force: boolean) => {
        reads++;
        assert.equal(profile, "dev"); assert.equal(force, true);
        if (!identity) return { ok: false, problem: { kind: "expired", message: "Session expired" } };
        return { ok: true, value: { context: identity } };
      } },
    } as unknown as OperationContext;
    const request = { kind: "deploy-apply" as const, params: { plan: f.key, profile: "dev", currentSource: true } };
    await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, profile: "other" } }), { status: 409 });
    assert.equal(reads, 0);
    assert.equal((await buildOperation(context, request)).deployment, target.name);
    assert.equal(reads, 1);
    for (const mismatch of [{ region: "us-west-2" }, { account: "111122223333" }, { profile: "other" }, { region: "" }]) {
      identity = { ...destination, ...mismatch };
      await assert.rejects(buildOperation(context, request), { status: 409 });
    }
    identity = undefined;
    await assert.rejects(buildOperation(context, request), { status: 409, message: /Session expired/ });
    identity = destination;
    const discard = { kind: "deploy-discard" as const, params: { plan: f.key, profile: "dev" } };
    assert.equal((await buildOperation(context, discard)).params.discardCloud, false);
    const plan = { kind: "deploy-plan" as const, params: { deployment: target.name, profile: "dev", createSecrets: true } };
    assert.equal((await buildOperation(context, plan)).deployment, target.name);
    await assert.rejects(buildOperation(context, { ...plan, params: { ...plan.params, region: "us-west-2" } }), { status: 409 });
  } finally { rmSync(f.state, { recursive: true, force: true }); }
});

test("declared development stages resolve missing pins consistently for preparation, apply, discard and destroy", async () => {
  const f = synthesisStore();
  try {
    const before = f.before(); f.save(); f.plans.recordSynthesis(f.key, before);
    const target = { name: "my-aws-app-dev", mode: "dev", appId: "fixture-app-id", stage: "qa", origin: "declared" } as const;
    const profile = "dev", account = "222233334444", region = "us-east-1";
    const teardowns = new TeardownStore(f.state);
    const review = teardowns.save({ deployment: target.name, mode: "dev", account, region, digest: "fixture",
      expiresAt: new Date(Date.now() + 60_000).toISOString(), stacks: [], leftInPlace: [], remains: [], secrets: [], record: false },
    { root: f.checkout, profile, appId: target.appId, stage: target.stage });
    const destroy = { kind: "destroy" as const, params: { deployment: target.name, mode: target.mode, profile, region, review: review.key, confirm: target.name } };
    const prepare = { kind: "deploy-plan" as const, params: { deployment: target.name, profile, review: "change-set", account, region } };
    for (const pins of [{}, { account }, { region }]) {
      let reads = 0;
      let caller = { profile, account, region };
      const context = {
        root: f.checkout, plans: f.plans, env: f.env, teardowns,
        targets: () => [{ ...target, ...pins }], profiles: async () => [{ name: profile }],
        jobs: { holder: () => undefined }, probeDocker: async () => ({ engine: "stopped" }), local: { assertStopped: async () => {} },
        observer: { identity: async (name: string, force: boolean, pinned?: string) => {
          reads++;
          assert.deepEqual([name, force, pinned], [profile, true, pins.region]);
          return { ok: true, value: { context: caller } };
        } },
      } as unknown as OperationContext;
      for (const change of [{ confirm: "" }, { profile: "production" }, { region: "us-west-2" }, { mode: "prod" }, { retainFailed: true }]) {
        await assert.rejects(buildOperation(context, { ...destroy, params: { ...destroy.params, ...change } }));
      }
      assert.equal(reads, 0, "reject conflicting request fields before contacting AWS");
      const requests = [prepare, destroy, { kind: "deploy-apply", params: { plan: f.key, profile } },
        { kind: "deploy-discard", params: { plan: f.key, profile } }] as const;
      for (const request of requests) {
        const operation = await buildOperation(context, request);
        assert.equal(operation.deployment, target.name);
        if (request === prepare) assert.deepEqual([operation.params.account, operation.params.region], [account, region]);
      }
      for (const change of [{ account: "111122223333" }, { region: "us-west-2" }]) {
        caller = { profile, account, region, ...change };
        for (const request of requests) await assert.rejects(buildOperation(context, request), { status: 409 });
      }
    }
  } finally { rmSync(f.state, { recursive: true, force: true }); }
});

test("deployment apply keeps the private review scope and legacy saved-assembly behavior", async () => {
  const f = synthesisStore();
  try {
    const before = f.before(); f.save(); f.plans.recordSynthesis(f.key, before);
    const declared = { name: "my-aws-app-dev", mode: "dev", account: "222233334444", region: "us-east-1", appId: "fixture-app-id", stage: "dev", origin: "declared" };
    let profileReads = 0;
    const context = { root: f.checkout, plans: f.plans, env: f.env, targets: () => [declared], profiles: async () => { profileReads++; return [{ name: "dev" }]; }, jobs: { holder: () => undefined }, probeDocker: async () => ({ engine: "stopped" }), local: { assertStopped: async () => {} } } as unknown as OperationContext;
    const request = { kind: "deploy-apply" as const, params: { plan: f.key, profile: "dev", currentSource: true } };
    {
      await assert.rejects(buildOperation(context, { ...request, params: { profile: "dev" } }), { status: 400, message: /Name the plan/ });
      await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, plan: "my-aws-app-absent1" } }), { status: 404, message: /no longer exists/ });
      await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, profile: "other" } }), { status: 409, message: /Review the current project sources/ });
      for (const mismatch of [{ account: "111122223333" }, { region: "us-west-2" }, { mode: "prod" as const }]) {
        await assert.rejects(buildOperation({ ...context, targets: () => [{ ...declared, ...mismatch }] } as OperationContext, request), { status: 409, message: /exact account, region, and mode/ });
      }
      await assert.rejects(buildOperation({ ...context, targets: () => [] }, request), { status: 400, message: /is not a deployment this repository declares/ });
      assert.equal(profileReads, 0);
    }
    assert.equal((await buildOperation(context, request)).params.currentSource, true);
    assert.equal(profileReads, 1);
    writeFileSync(f.handler, "export const handler = () => 2;\n");
    const savedAssembly = { ...request, params: { plan: f.key, profile: "dev" } };
    {
      await assert.rejects(buildOperation(context, request), { status: 409, message: /Review the current project sources/ });
      await assert.rejects(buildOperation(context, savedAssembly), { status: 409, message: /Review the current project sources/ });
      assert.equal(profileReads, 1);
    }
    assert.equal(existsSync(path.join(f.plans.path(f.key), "operation.json")), false, "refusal performs no deployment attempt");
  } finally { rmSync(f.state, { recursive: true, force: true }); }
});

test("teardown refuses an expired or mismatched review before profile resolution", async () => {
  const fixture = synthesisStore();
  try {
    const teardown = new TeardownStore(fixture.state);
    const target = { name: "fixture-prod", mode: "prod", origin: "declared", account: "222233334444", region: "us-east-1", appId: "fixture-app-id", stage: "prod" } as const;
    const review = { deployment: target.name, mode: "prod" as const, account: target.account, region: target.region,
      digest: "fixture", expiresAt: new Date(Date.now() + 60_000).toISOString(), stacks: [], leftInPlace: [], remains: [], secrets: [], record: false };
    const scope = { root: fixture.checkout, profile: "fixture", appId: target.appId, stage: target.stage };
    const saved = teardown.save(review, scope);
    const expired = teardown.save({ ...review, expiresAt: "2000-01-01T00:00:00Z" }, scope);
    let profileReads = 0;
    const context = {
      root: fixture.checkout, targets: () => [target], teardowns: teardown,
      profiles: async () => { profileReads++; return [{ name: scope.profile }]; },
    } as unknown as OperationContext;
    const request = { kind: "destroy" as const, params: { deployment: target.name, mode: "prod", profile: scope.profile, region: target.region, review: saved.key, confirm: target.name } };
    await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, review: undefined } }), { status: 428, message: /Review the exact deployed stack set/ });
    const differentTarget = { ...target, name: "fixture-second-prod" };
    await assert.rejects(buildOperation({ ...context, targets: () => [target, differentTarget] } as OperationContext, { ...request, params: { ...request.params, deployment: differentTarget.name, confirm: differentTarget.name } }), { status: 409, message: /names another destination/ });
    await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, region: undefined } }), /current review/);
    await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, profile: "another-fixture" } }), /current review/);
    const otherCheckout = path.join(fixture.state, "second-project");
    mkdirSync(otherCheckout);
    await assert.rejects(buildOperation({ ...context, root: otherCheckout }, request), /current review/);
    await assert.rejects(buildOperation(context, { ...request, params: { ...request.params, review: expired.key } }), /expired/);
    assert.equal(profileReads, 0);
    assert.equal((await buildOperation(context, request)).kind, "destroy");
    assert.equal(profileReads, 1);
  } finally { rmSync(fixture.state, { recursive: true, force: true }); }
});


test("the private deployment gate requires the exact declared target scope", () => {
  const declared = { name: "fixture-prod", mode: "prod" as const, account: "222233334444", region: "us-east-1",
    appId: "fixture-app-id", stage: "prod", origin: "declared" as const };
  assert.doesNotThrow(() => assertPrivateDeployTarget(declared, declared));
  for (const scope of [{ ...declared, account: "111122223333" }, { ...declared, region: "us-west-2" }, { ...declared, mode: "dev" as const }]) {
    assert.throws(() => assertPrivateDeployTarget(declared, scope), /exact account, region, and mode/);
  }
  assert.throws(() => assertPrivateDeployTarget({ ...declared, account: undefined }, declared), /exact account, region, and mode/);
});
