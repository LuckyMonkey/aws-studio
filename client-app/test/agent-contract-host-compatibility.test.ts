import { platformSourceRoot, testProjectRoot, testProjectScratch } from "../../scripts/test-project";
import assert from "./support/assert";
import { checkContractPolicy, studioContractControl } from "../server/agent-runtime/contract-control";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { AgentTaskClient } from "../server/agent-runtime/client";
import { nativeAgentOptions } from "../server/agent-runtime/host";
import { GraphQLChainService } from "../server/graphql-chain/service";
import { projectContractInspection } from "../server/agent-runtime/contract-validation";
import { fingerprint } from "aws-studio/contract-chain/core";
import { GraphQLChainReviews } from "../server/graphql-chain/review";
import type { AgentRuntimeRelease } from "../server/agent-runtime/runtime-release-manifest";
import type { AgentWorkspace } from "aws-studio/source/workspace";
import { contractTaskFixture } from "./support/contract-propagation";
import { CONTRACT_PROOF_POLICY_FILES, portableProofPolicy, projectVerifierRoot } from "aws-studio/contract-chain/portable-identity";
import { ChainInspectionError } from "aws-studio/contract-chain/inspection-diagnostics";

function verifierFixture(t: TestContext) {
  const directory = testProjectScratch("verifier-policy-"), root = path.join(directory, "project");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function copy(name: string) {
    const target = path.join(root, name);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(testProjectRoot, name), target);
  }
  for (const name of [".nvmrc", "package.json", "node_modules/aws-studio/package.json"]) copy(name);
  for (const name of CONTRACT_PROOF_POLICY_FILES) copy("node_modules/aws-studio/" + name);
  const gate = "node_modules/aws-studio/scripts/source/source-gate.ts";
  return { root, state: path.join(directory, "state"),
    drift: () => appendFileSync(path.join(root, gate), '\nthrow new Error("Do not execute project code");\n'),
    restore: () => copy(gate), remove: () => rmSync(path.join(root, gate)) };
}

test("the inspection child and agent build the same real worker for a project outside Studio", async t => {
  const { root } = verifierFixture(t);
  const service = new GraphQLChainService(root);
  try {
    // Exercise the actual fork and worker bundles. Substituting fixed worker bytes
    // hides any difference between the two bundlers' working directories.
    const { chain } = await service.inspect(true);
    const identity = await projectContractInspection().identity!(root);
    assert.equal(chain.revision, fingerprint([identity, null]));
  } finally { await service.dispose(); }
});

test("explicit inspection, review, renewal and cache-only acceptance refuse incompatible project verifier bytes", async t => {
  const fixture = verifierFixture(t), { root } = fixture;
  assert.deepEqual(checkContractPolicy(root), portableProofPolicy());
  fixture.drift();
  const service = new GraphQLChainService(root), reviews = new GraphQLChainReviews(service);
  try {
    const { revision: expectedRevision } = await service.read();
    assert.equal((await service.read()).inspection?.status, "stale", "ordinary reads do not start policy checks");
    const mismatch = (error: unknown) => error instanceof ChainInspectionError && error.status === 409 &&
      error.diagnostic.code === "CONTRACT_POLICY_MISMATCH" && /Studio distribution.*pinned framework/.test(error.message);
    await assert.rejects(service.inspect(true), mismatch);
    const failed = await service.read();
    assert.equal(failed.inspection?.diagnostics?.[0]?.code, "CONTRACT_POLICY_MISMATCH");
    assert.ok(failed.links.every(link => !link.actions.length));
    await assert.rejects(reviews.review({ expectedRevision, scope: { kind: "baseline" } }), mismatch);
    await assert.rejects(reviews.renew({ expectedRevision, stage: "api", run: "sequential" }), mismatch);
    await assert.rejects(service.revalidate(), mismatch);
    for (const file of ["graphql-chain.review.json", "graphql-chain.approvals.json"]) assert.equal(existsSync(path.join(root, file)), false);
    fixture.remove();
    await assert.rejects(service.revalidate(), (error: unknown) => error instanceof ChainInspectionError && error.diagnostic.code === "CONTRACT_POLICY_UNAVAILABLE");
    fixture.restore();
    assert.deepEqual(checkContractPolicy(root), portableProofPolicy());
  } finally { await service.dispose(); }
});

test("a matching pinned agent cannot mask Studio and project drift or block ordinary Coding", async t => {
  const fixture = verifierFixture(t), client = new AgentTaskClient(fixture.root, fixture.state);
  const task = contractTaskFixture(), forwarded: string[] = [];
  const prompt = { requestKey: "project-checker-drift", provider: "codex" as const, prompt: "Preserve current source behavior." };
  const request = { ...prompt, contract: task.contract!.context, contractRun: "sequential" as const };
  const info = { capabilities: ["contract-proof-v1", "contract-runs-v1"], contractPolicyDigest: portableProofPolicy().digest, contractControlDigest: studioContractControl(platformSourceRoot) };
  Object.assign(client, { ping: async () => info, get: async () => task, call: async (route: string) => { forwarded.push(route); return task; } });
  const mismatch = { status: 409, message: /Studio distribution.*pinned framework/ };
  try {
    await client.submit(request);
    fixture.drift();
    await assert.rejects(client.submit(request), mismatch);
    await assert.rejects(client.action(task.id, "continue", { contractRun: "sequential" }), mismatch);
    for (const action of ["resume", "continue", "approve", "refresh"] as const) await assert.rejects(client.action(task.id, action), mismatch);
    assert.deepEqual(forwarded, ["/tasks"]);
    Object.assign(client, { get: async () => ({ ...task, contract: undefined }) });
    await client.submit(prompt);
    await client.action(task.id, "approve");
    fixture.restore();
    await client.submit(request);
    assert.deepEqual(forwarded, ["/tasks", "/tasks", `/tasks/${task.id}/approve`, "/tasks"]);
  } finally { client.close(); }
});

test("an obsolete host cannot receive bypassed advancing or Apply requests for retained contracts", async t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-contract-old-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = new AgentTaskClient(root, path.join(root, "state")), task = contractTaskFixture("client"), forwarded: string[] = [];
  Object.assign(client, { ping: async () => ({ capabilities: ["contract-propagation-v1"] }), get: async () => task, call: async (route: string) => { forwarded.push(route); return task; } });
  for (const action of ["resume", "continue", "approve", "refresh"] as const) await assert.rejects(client.action(task.id, action, { digest: task.proposalDigest }), /older agent host|Restart agent host/);
  assert.deepEqual(forwarded, [], "rejected actions perform no host mutation");
  for (const action of ["cancel", "reject", "cleanup"] as const) await client.action(task.id, action);
  assert.equal(forwarded.length, 3, "retention, rejection and cancellation remain compatible");
  client.close();
});

test("native contract callbacks reject legacy releases even when authenticated IPC bypasses the client", () => {
  const options = nativeAgentOptions({ version: 1 } as AgentRuntimeRelease), task = contractTaskFixture(), workspace = {} as AgentWorkspace;
  assert.throws(() => options.contractOrigin!("/unused", task.contract!.context), /legacy agent host|restart the agent host/);
  assert.throws(() => options.prepareContractDatabase!({ workspace, signal: new AbortController().signal, onOutput: () => {} }), /legacy agent host|restart the agent host/);
  assert.throws(() => options.contractIdentity!(workspace, "client"), /legacy agent host|restart the agent host/);
  assert.throws(() => options.contractRefreshContext!("/unused", "client", [], task.contract!.context), /legacy agent host|restart the agent host/);
  assert.throws(() => options.validateContract!({ workspace, stage: "client", signal: new AbortController().signal, onOutput: () => {} }), /legacy agent host|restart the agent host/);
  assert.equal(typeof options.runProvider, "function", "generic native Coding remains configured");
});

test("generic tasks and compatible contract hosts retain their existing actions", async t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-contract-host-capability-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = new AgentTaskClient(root, path.join(root, "state")), task = contractTaskFixture(), forwarded: string[] = [];
  Object.assign(client, { ping: async () => ({ capabilities: ["contract-proof-v1"] }), call: async (route: string) => { forwarded.push(route); return task; } });
  await client.action(task.id, "approve");
  Object.assign(client, { ping: async () => ({}), get: async () => ({ ...task, contract: undefined }) });
  await client.action(task.id, "resume");
  assert.deepEqual(forwarded, [`/tasks/${task.id}/approve`, `/tasks/${task.id}/resume`]);
  client.close();
});

test("one-click execution modes require a capable host before submitting or promoting a contract", async t => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-contract-run-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = new AgentTaskClient(root, path.join(root, "state")), task = contractTaskFixture(), forwarded: string[] = [];
  const request = { requestKey: "one-click-contract-run", provider: "codex" as const, prompt: "Preserve current source behavior.", contract: task.contract!.context, contractRun: "sequential" as const };
  Object.assign(client, { ping: async () => ({ capabilities: ["contract-proof-v1"] }), call: async (route: string) => { forwarded.push(route); return task; } });
  await assert.rejects(client.submit(request), /one-click contract runs|Restart agent host/);
  await assert.rejects(client.action(task.id, "continue", { digest: task.proposalDigest, contractRun: "sequential" }), /one-click contract runs|Restart agent host/);
  assert.deepEqual(forwarded, []);
  Object.assign(client, { ping: async () => ({ capabilities: ["contract-proof-v1", "contract-runs-v1"] }) });
  await client.submit(request);
  await client.action(task.id, "continue", { digest: task.proposalDigest, contractRun: "stage" });
  assert.deepEqual(forwarded, ["/tasks", `/tasks/${task.id}/continue`]);
  client.close();
});

test("guided submissions and continuation reject an older pinned checker before mutating the host", async t => {
  const state = testProjectScratch("contract-host-compatibility-");
  const client = new AgentTaskClient(testProjectRoot, state), task = contractTaskFixture(), forwarded: string[] = [];
  t.after(() => { client.close(); rmSync(state, { recursive: true, force: true }); });
  const request = { requestKey: "stale-checker-contract-run", provider: "codex" as const, prompt: "Preserve current source behavior.", contract: task.contract!.context, contractRun: "sequential" as const };
  const capabilities = ["contract-proof-v1", "contract-runs-v1"], current = portableProofPolicy(projectVerifierRoot(testProjectRoot)).digest;
  Object.assign(client, { ping: async () => ({ capabilities, contractPolicyDigest: "0".repeat(64) }), call: async (route: string) => { forwarded.push(route); return task; } });
  await assert.rejects(client.submit(request), /pinned contract checker.*Restart agent host/);
  await assert.rejects(client.action(task.id, "continue", { digest: task.proposalDigest, contractRun: "sequential" }), /pinned contract checker.*Restart agent host/);
  assert.deepEqual(forwarded, []);
  // The receipts' policy alone is not enough: the pinned host's Studio contract code must be current too.
  Object.assign(client, { ping: async () => ({ capabilities, contractPolicyDigest: current, contractControlDigest: "0".repeat(64) }) });
  await assert.rejects(client.submit(request), /pinned contract checker.*Restart agent host/);
  Object.assign(client, { ping: async () => ({ capabilities, contractPolicyDigest: current }) });
  await assert.rejects(client.submit(request), /pinned contract checker.*Restart agent host/, "a host that predates Studio contract control is refused");
  assert.deepEqual(forwarded, []);
  Object.assign(client, { ping: async () => ({ capabilities, contractPolicyDigest: current, contractControlDigest: studioContractControl(platformSourceRoot) }) });
  await client.submit(request);
  await client.action(task.id, "continue", { digest: task.proposalDigest, contractRun: "stage" });
  assert.deepEqual(forwarded, ["/tasks", `/tasks/${task.id}/continue`]);
  client.close();
});
