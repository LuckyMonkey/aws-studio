import { test } from "node:test";
import type { AwsObserver } from "../server/deploy/observe";
import type { RepositoryTarget } from "../server/deploy/registry";
import { DeployService } from "../server/deploy/service";
import type { AccountContext, DiscoveredDeploymentView, TeardownPlanView } from "../shared/deploy";
import assert from "./support/assert";

const root = "/fixture", profile = "team", account = "222233334444", region = "us-east-1";
const otherAccount = "111122223333", otherRegion = "us-west-2";
const implicit: RepositoryTarget = { name: "example-dev", mode: "dev", stage: "dev", origin: "implicit", appId: "fixture-app" };
const development: RepositoryTarget = { ...implicit, origin: "declared", name: "example-qa", stage: "qa" };
const production: RepositoryTarget = { ...development, name: "example-prod", mode: "prod", stage: "prod", account };

/** Exercise the review boundary without constructing a job manager or starting any processes. */
function fixture(target: RepositoryTarget) {
  const discoveries: Parameters<AwsObserver["discover"]>[] = [];
  const requests: Parameters<AwsObserver["teardown"]>[] = [];
  const saved: Parameters<DeployService["teardowns"]["save"]>[] = [];
  const stub = {
    identity: {} as Partial<AccountContext>, deployed: {} as Partial<DiscoveredDeploymentView>,
    response: {} as Partial<TeardownPlanView>, expired: false,
  };
  const plan: TeardownPlanView = {
    deployment: target.name, mode: target.mode, account: target.account ?? account, region: target.region ?? region,
    stacks: [], leftInPlace: [], remains: [], secrets: [], record: false,
  };
  const observer: Pick<AwsObserver, "discover" | "teardown"> = {
    async discover(...args) {
      discoveries.push(args);
      if (stub.expired) return { ok: false, problem: { kind: "expired", message: "Session expired." } };
      const context = { profile, account, region: args[1] ?? region, arn: `arn:aws:sts::${stub.identity.account ?? account}:assumed-role/Team/test`, ...stub.identity };
      const deployed: DiscoveredDeploymentView = {
        name: target.name, mode: target.mode, appId: target.appId, stage: target.stage,
        account: context.account, region: context.region, contracts: [2], stacks: [], state: { kind: "ready", stacks: [] }, ...stub.deployed,
      };
      return { ok: true, value: { context, deployments: [deployed], targets: [], unrecognized: [], records: {}, unreadable: [], observedAt: "2026-01-01T00:00:00Z" } };
    },
    async teardown(...args) {
      requests.push(args);
      return { ok: true, value: { ...plan, ...stub.response } };
    },
  };
  const teardowns: Pick<DeployService["teardowns"], "save"> = {
    save(...args) { saved.push(args); return { ...args[0], key: "review" }; },
  };
  const service = { root, targets: () => [target], observer, teardowns } as unknown as DeployService;
  const review = (requestedRegion?: string, mode = target.mode, deployment = target.name) =>
    DeployService.prototype.teardown.call(service, profile, deployment, mode, requestedRegion, true, false);
  return { review, stub, requests, discoveries, saved, plan };
}

for (const target of [
  implicit, development, { ...development, account }, { ...development, region: otherRegion }, production,
  { ...development, account, region: otherRegion }, { ...production, region: otherRegion },
]) test(`teardown resolves ${target.stage} with ${target.account ? "pinned" : "profile"} account and ${target.region ? "pinned" : "profile"} region`, async () => {
  const f = fixture(target);
  const destination = target.region ?? region;
  for (const requested of [undefined, destination]) {
    assert.deepEqual(await f.review(requested), { ok: true, value: { ...f.plan, key: "review" } });
    assert.deepEqual(f.requests.at(-1), [profile, target.name, target.mode, destination, true, false]);
    assert.deepEqual(f.saved.at(-1), [f.plan, { root, profile, appId: target.appId, stage: target.stage }]);
  }
  const expected = [profile, target.region, true];
  assert.deepEqual(f.discoveries, [expected, expected]);
  assert.equal(f.saved.length, 2);
});

test("a review cannot select a foreign deployment, another mode, a malformed target or unpinned production account", async () => {
  for (const entry of [
    { ...development, origin: "named", account, region }, { ...development, stage: undefined }, { ...implicit, appId: undefined },
    { ...implicit, stage: "qa" }, { ...production, account: undefined }, { ...production, account: undefined, region },
  ] satisfies RepositoryTarget[]) {
    const f = fixture(entry);
    await assert.rejects(f.review(region), { status: 409 });
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.saved, []);
  }
  const f = fixture(implicit);
  await assert.rejects(f.review(region, "prod"), { status: 409 });
  await assert.rejects(f.review(region, "dev", "foreign-dev"), { status: 409 });
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.saved, []);
});

test("a requested region cannot override the profile or a declared region", async () => {
  for (const target of [implicit, development, { ...development, region }, production, { ...production, region }]) {
    const f = fixture(target);
    await assert.rejects(f.review(otherRegion), { status: 409 });
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.saved, []);
  }
});

test("unverified identities and conflicting account or region pins cannot start a teardown review", async () => {
  for (const identity of [{ profile: "another" }, { account: "" }, { account: "1234" }, { region: "" }, { region: "invalid" }]) {
    const f = fixture(implicit);
    f.stub.identity = identity;
    await assert.rejects(f.review(region), { status: 409 });
    assert.deepEqual(f.requests, []);
  }
  const expired = fixture(development);
  expired.stub.expired = true;
  assert.deepEqual(await expired.review(region), { ok: false, problem: { kind: "expired", message: "Session expired." } });
  assert.deepEqual(expired.requests, []);
  for (const target of [{ ...development, account }, production, { ...development, region: otherRegion }]) {
    const f = fixture(target);
    f.stub.identity = target.account ? { account: otherAccount } : { region };
    await assert.rejects(f.review(target.region ?? region), { status: 409 });
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.saved, []);
  }
});

test("the deployment must belong to the selected application and stage even for a fully pinned target", async () => {
  for (const target of [implicit, { ...production, region }]) {
    for (const deployed of [{ appId: "another-app" }, { stage: "another-stage" }, { name: "another-deployment" },
      { stacks: [{ name: "mixed-stack", health: "complete", status: "CREATE_COMPLETE", evidence: "tags",
        identity: { deployment: target.name, mode: target.mode, appId: "another-app" } }] },
      { account: otherAccount }, { region: otherRegion }, { mode: target.mode === "dev" ? "prod" : "dev" }] satisfies Partial<DiscoveredDeploymentView>[]) {
      const f = fixture(target);
      f.stub.deployed = deployed;
      await assert.rejects(f.review(region), { status: 409 });
      assert.deepEqual(f.requests, []);
      assert.deepEqual(f.saved, []);
    }
  }
});

test("a mismatched CLI response never becomes a saved review, including for fully pinned targets", async () => {
  for (const target of [implicit, { ...production, region }]) {
    for (const response of [{ account: otherAccount }, { region: otherRegion }, { deployment: "foreign-dev" },
      { stacks: [{ name: "unobserved", status: "CREATE_COMPLETE", terminationProtection: false, importedBy: [] }] },
      { mode: target.mode === "dev" ? "prod" : "dev" }] satisfies Partial<TeardownPlanView>[]) {
      const f = fixture(target);
      f.stub.response = response;
      await assert.rejects(f.review(region), { status: 409 });
      assert.equal(f.requests.length, 1);
      assert.deepEqual(f.saved, []);
    }
  }
});

test("repeating a review refreshes the same profile and rejects a response from its previous account", async () => {
  const f = fixture(implicit);
  await f.review();
  f.stub.identity = { account: otherAccount };
  await assert.rejects(f.review(), { status: 409 });
  assert.equal(f.saved.length, 1);
  f.stub.response = { account: otherAccount };
  await f.review();
  assert.deepEqual(f.discoveries, Array(3).fill([profile, undefined, true]));
  assert.deepEqual(f.saved.map(([review]) => review.account), [account, otherAccount]);
});
