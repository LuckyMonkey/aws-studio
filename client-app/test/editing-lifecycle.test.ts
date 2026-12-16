import { copyStudioTestProject, sourceFixtureCheckpoint } from "./support/source-fixture";
import assert from "./support/assert";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { locateConfigSource } from "aws-studio/source-index";
import { readSourceManifest } from "aws-studio/source/workspace";
import { SnapshotBuilder } from "../server/snapshot";
import { EditService } from "../server/edits/transaction";
import { SourceJournal } from "../server/edits/journal";
import { creationDefaults, readCreationRequest, type CreationKind } from "../shared/creation";

const root = path.resolve(__dirname, "../..");
let fixture: string;
let builder: SnapshotBuilder, edits: EditService;
const evaluatorLog: string[] = [];
before(async () => {
  fixture = copyStudioTestProject("lifecycle-", { physicalDependencies: true });
  builder = new SnapshotBuilder(fixture, line => { evaluatorLog.push(line); if (evaluatorLog.length > 60) evaluatorLog.shift(); }); edits = new EditService(fixture, builder); await builder.refresh();
});
let restoreSource: () => Promise<void>;
beforeEach(() => { restoreSource = sourceFixtureCheckpoint(fixture, builder, { physicalDependencies: true }); });
afterEach(async () => { await restoreSource(); });

after(async () => { await builder?.dispose(); if (fixture) rmSync(fixture, { recursive: true, force: true }); });
const state = () => builder.current!;
const revision = () => state().snapshot.revision;
const request = (kind: CreationKind, values: Record<string, unknown>) => {
  const defaults = creationDefaults(kind);
  if (kind === "function" && values.category === "http") defaults.gateway = "gateway:http";
  if (kind === "function" && values.category === "webSocket") defaults.gateway = "gateway:websocket";
  return readCreationRequest({ kind, ...defaults, ...values });
};

async function assertApplied(operation: Promise<{ readonly status: string; readonly message: string }>): Promise<void> {
  const result = await operation;
  assert.equal(result.status, "applied", JSON.stringify({ result, models: Object.fromEntries((["dev", "prod"] as const).map(mode => [mode, { status: state().snapshot.models[mode].status, stale: state().snapshot.models[mode].stale, diagnostics: state().snapshot.models[mode].diagnostics }])), evaluatorLog }));
}

test("lane-incompatible permissions survive real source review, apply, reload and removal", async () => {
  const target = "lambda:sign-in", destination = "task:audit-cloud-only-task";
  const directory = path.join(fixture, "compute/tasks/audit-cloud-only-task");
  mkdirSync(directory);
  writeFileSync(path.join(directory, "Dockerfile"), "FROM scratch\n");
  const tasksFile = path.join(fixture, "framework-config/workloads/tasks.ts");
  const tasks = readFileSync(tasksFile, "utf8");
  const declaration = "export const tasks = {";
  assert.ok(tasks.includes(declaration));
  writeFileSync(tasksFile, tasks.replace(declaration, `${declaration}
  "audit-cloud-only-task": {
    deploy: "cloud-only",
    cloud: { vpc: applicationVpc },
  },`));
  await builder.refresh();
  for (const model of Object.values(state().snapshot.models)) {
    assert.equal(model.status, "ok", JSON.stringify(model.diagnostics));
  }
  const operation = { kind: "connection", target, connection: "runsTask", destination, enabled: true } as const;
  const plan = await edits.planBatch([operation], revision());
  assert.ok(plan.ok, JSON.stringify(plan.preflight));
  await assertApplied(edits.applyBatch(plan.planId));
  await builder.refresh();
  for (const model of Object.values(state().snapshot.models)) {
    assert.equal(model.status, "ok", JSON.stringify(model.diagnostics));
    const edge = model.edges.find(edge => edge.from === target && edge.to === destination && edge.relation === "runsTask")!;
    assert.ok(edge, "the saved connection remains visible after re-evaluation");
    assert.equal(edge.readinessIssues?.[0]?.code, "invocation-deploy-mismatch");
    assert.match(edge.readinessIssues?.[0]?.message ?? "", /runs locally\..*unavailable in local development/);
  }
  const remove = await edits.planBatch([{ ...operation, enabled: false }], revision());
  assert.ok(remove.ok, JSON.stringify(remove.preflight));
  await assertApplied(edits.applyBatch(remove.planId));
  assert.ok(Object.values(state().snapshot.models).every(model => !model.edges.some(edge => edge.from === target && edge.to === destination && edge.relation === "runsTask")));
});

test("packaging conversion refuses missing canonical artifacts without source writes", async () => {
  const file = path.join(fixture, "framework-config/workloads/events.ts"), before = readFileSync(file, "utf8");
  const plan = await edits.planBatch([{ kind: "field", intent: { target: "lambda:invocation-test-step", field: "lambda.packaging", value: "container" } }], revision());
  assert.equal(plan.ok, false);
  assert.match(JSON.stringify(plan.preflight), /no Dockerfile/);
  await assert.rejects(edits.applyBatch(plan.planId), /rejected/);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("missing configured implementation is visible and reviewed repair preserves occupied paths", async () => {
  const created = await edits.planBatch([{ kind: "create", request: request("function", { id: "audit-repair", category: "http", path: "/audit-repair", auth: false, directory: "compute/http/audit-custom-repair" }) }], revision());
  assert.ok(created.ok, JSON.stringify(created.preflight)); await assertApplied(edits.applyBatch(created.planId));
  const directory = path.join(fixture, "compute/http/audit-custom-repair"), backup = path.join(fixture, "backup-step");
  renameSync(directory, backup);
  try {
    await builder.refresh();
    assert.equal(state().snapshot.models.dev.targets.find(target => target.ref === "lambda:audit-repair")?.implementation?.ready, false);
    const review = await edits.planBatch([{ kind: "implementation", target: "lambda:audit-repair" }], revision());
    assert.ok(review.ok, JSON.stringify(review.preflight));
    assert.ok(review.changes.some(change => change.file.endsWith("audit-custom-repair/index.ts") && change.operation === "create"));
    assert.equal(existsSync(directory), false, "review creates no implementation directory");
    mkdirSync(directory); writeFileSync(path.join(directory, "index.ts"), "// later editor\n");
    await assert.rejects(edits.applyBatch(review.planId), /changed/);
    assert.equal(readFileSync(path.join(directory, "index.ts"), "utf8"), "// later editor\n");
    rmSync(directory, { recursive: true });
    const retry = await edits.planBatch([{ kind: "implementation", target: "lambda:audit-repair" }], revision());
    await assertApplied(edits.applyBatch(retry.planId));
    assert.equal(state().snapshot.models.dev.targets.find(target => target.ref === "lambda:audit-repair")?.implementation?.ready, true);
  } finally { rmSync(directory, { recursive: true, force: true }); renameSync(backup, directory); await builder.refresh(); await restoreSource(); }
});

test("route edits review and install real generated contracts; late implementation changes stale the review", async () => {
  const generated = path.join(fixture, "packages/api-contract/src/generated/framework-routes.ts"), before = readFileSync(generated, "utf8");
  const plan = await edits.planBatch([{ kind: "route", route: "route:http:/graphql", value: "/audit-graphql" }], revision());
  assert.ok(plan.ok, JSON.stringify(plan.preflight));
  assert.ok(plan.changes.some(change => change.file.endsWith("framework-routes.ts")));
  const handler = path.join(fixture, "compute/http/graphql-api/index.ts"), original = readFileSync(handler, "utf8");
  writeFileSync(handler, original + "\n// external change\n");
  await assert.rejects(edits.applyBatch(plan.planId), /changed/);
  assert.equal(readFileSync(generated, "utf8"), before);
  writeFileSync(handler, original);
  await assertApplied(edits.applyBatch(plan.planId));
  assert.match(readFileSync(generated, "utf8"), /audit-graphql/);
  await restoreSource();
  assert.equal(readFileSync(generated, "utf8"), before);
});

test("event repair uses the edited creation template and rejects later template changes", async () => {
  const creation = await edits.planBatch([{ kind: "create", request: request("function", { id: "template-repair" }) }], revision());
  assert.ok(creation.ok, JSON.stringify(creation.preflight)); await assertApplied(edits.applyBatch(creation.planId));
  const file = path.join(fixture, "compute/events/template-repair/index.ts");
  rmSync(file); await builder.refresh();
  const template = path.join(fixture, "framework-config/templates/lambda/event/files/index.ts.template");
  writeFileSync(template, readFileSync(template, "utf8") + "\n// Shared repair starter.\n");
  const repair = await edits.planBatch([{ kind: "implementation", target: "lambda:template-repair" }], revision());
  assert.ok(repair.ok, JSON.stringify(repair.preflight));
  assert.match(repair.changes.find(change => change.file.endsWith("template-repair/index.ts"))!.diff.unified, /Shared repair starter/);
  writeFileSync(template, readFileSync(template, "utf8") + "\n// Template changed during review.\n");
  await assert.rejects(edits.applyBatch(repair.planId), /changed after review/);
  assert.equal(existsSync(file), false);
  const retry = await edits.planBatch([{ kind: "implementation", target: "lambda:template-repair" }], revision());
  assert.ok(retry.ok, JSON.stringify(retry.preflight)); await assertApplied(edits.applyBatch(retry.planId));
  assert.match(readFileSync(file, "utf8"), /withLocalReplay\(/);
});

test("echo and tool starters use real contracts without introducing model prerequisites", async () => {
  const agent = await edits.planBatch([{ kind: "create", request: request("agent", { id: "audit-echo", directory: "compute/agents/audit-custom-echo" }) }], revision());
  assert.ok(agent.ok, JSON.stringify(agent.preflight));
  assert.ok(agent.changes.some(change => change.file === "compute/agents/audit-custom-echo/index.ts"));
  assert.ok(!agent.changes.find(change => change.file === "compute/agents/audit-custom-echo/package.json")!.diff.unified.includes("@repo/models"));
  await assertApplied(edits.applyBatch(agent.planId));
  assert.equal(state().snapshot.models.prod.targets.find(target => target.ref === "agent:audit-echo")!.requirements, 0);
  await restoreSource();
  const tool = await edits.planBatch([{ kind: "create", request: request("tool", { id: "audit-tool" }) }], revision());
  assert.ok(tool.ok, JSON.stringify(tool.preflight));
  assert.match(tool.changes.find(change => change.file.endsWith("audit-tool/index.ts"))!.diff.unified, /authenticatedTool/);
  await assertApplied(edits.applyBatch(tool.planId));
  assert.equal(state().snapshot.models.dev.targets.find(target => target.ref === "lambda:audit-tool")!.role, "tool");
  await restoreSource();
});

test("partial tool scaffold rejects an incompatible existing contract without overwriting it", async () => {
  const creation = await edits.planBatch([{ kind: "create", request: request("tool", { id: "audit-partial-tool" }) }], revision());
  assert.ok(creation.ok, JSON.stringify(creation.preflight)); await assertApplied(edits.applyBatch(creation.planId));
  const directory = path.join(fixture, "compute/tools/audit-partial-tool"), handler = path.join(directory, "index.ts"), contract = path.join(directory, "contract.ts");
  const originalHandler = readFileSync(handler, "utf8"), originalContract = readFileSync(contract, "utf8");
  try {
    rmSync(handler); writeFileSync(contract, originalContract.replace("message: z.string().min(1).max(8000)", "other: z.string()")); await builder.refresh();
    const rejected = await edits.planBatch([{ kind: "implementation", target: "lambda:audit-partial-tool" }], revision());
    assert.equal(rejected.ok, false); assert.match(JSON.stringify(rejected.preflight), /message/);
    assert.equal(existsSync(handler), false); assert.match(readFileSync(contract, "utf8"), /other/);
    writeFileSync(contract, originalContract); await builder.refresh();
    const repair = await edits.planBatch([{ kind: "implementation", target: "lambda:audit-partial-tool" }], revision());
    assert.ok(repair.ok, JSON.stringify(repair.preflight));
    writeFileSync(contract, originalContract + "\n// changed after review\n");
    await assert.rejects(edits.applyBatch(repair.planId), /changed/); assert.equal(existsSync(handler), false);
  } finally { writeFileSync(contract, originalContract); writeFileSync(handler, originalHandler); await builder.refresh(); await restoreSource(); }
});

test("existing code creation uses the configured path and rejects unsafe implementation paths", async () => {
  for (const directory of ["compute/../escape", "compute/http/a\\b", "/outside/handler"]) assert.throws(() => request("function", { id: "audit-existing", category: "http", path: "/audit-existing", directory }));
  const directory = path.join(fixture, "compute/http/audit-existing-code"); mkdirSync(directory);
  const file = path.join(directory, "index.ts"), bytes = 'export const lambdaHandler = async () => ({ statusCode: 200, body: "User owned" });\n'; writeFileSync(file, bytes);
  try {
    const createRequest = request("function", { id: "audit-existing", category: "http", path: "/audit-existing", auth: false, directory: "compute/http/audit-existing-code", implementation: "existing" });
    const plan = await edits.planBatch([{ kind: "create", request: createRequest }], revision());
    assert.ok(plan.ok, JSON.stringify(plan.preflight)); assert.ok(!plan.changes.some(change => change.file === "compute/http/audit-existing-code/index.ts"));
    await assertApplied(edits.applyBatch(plan.planId)); assert.equal(readFileSync(file, "utf8"), bytes);
  } finally { rmSync(directory, { recursive: true }); }
});

test("container and agent removal include source archives, workspace projections and exact source writes", async () => {
  for (const kind of ["service", "task", "agent"] as const) {
    const id = `audit-remove-${kind}`, creation = await edits.planBatch([{ kind: "create", request: request(kind, { id, ...(kind === "service" ? { path: `/${id}/*` } : {}), ...(["service", "task"].includes(kind) ? { vpc: "application" } : {}) }) }], revision());
    assert.ok(creation.ok, JSON.stringify(creation.preflight)); await assertApplied(edits.applyBatch(creation.planId));
    const removal = await edits.planBatch([{ kind: "removeWorkload", target: `${kind}:${id}` }], revision());
    assert.ok(removal.ok, JSON.stringify(removal.preflight)); assert.ok(removal.changes.some(change => change.file.startsWith(`archived-workloads/${kind}/${id}/`)));
    await assertApplied(edits.applyBatch(removal.planId));
    assert.equal(state().snapshot.models.dev.targets.some(target => target.ref === `${kind}:${id}`), false);
    await restoreSource();
  }
});

test("tool removal detaches the gateway and refreshes its generated target manifest", async () => {
  const tool = "add-numbers", target = `lambda:${tool}`, gatewayId = "gateway:agentcore:example-gateway";
  const gatewayFile = path.join(fixture, "framework-config/workloads/gateways.ts");
  const manifestFile = path.join(fixture, "packages/framework-generated/src/target-ids.ts");
  const originalGateway = readFileSync(gatewayFile, "utf8"), originalManifest = readFileSync(manifestFile, "utf8");
  const savedTools = Object.fromEntries(Object.entries(state().snapshot.models).map(([mode, model]) => {
    const gateway = model.gateways?.find(item => item.id === gatewayId);
    assert.ok(gateway?.protocol === "agentcore" && gateway.tools.includes(tool));
    return [mode, gateway.tools];
  }));
  assert.ok(state().snapshot.models.dev.edges.some(edge => edge.relation === "usesTool" && edge.from === gatewayId && edge.to === target));
  const removal = await edits.planBatch([{ kind: "removeWorkload", target, deleteImplementation: true }], revision());
  assert.ok(removal.ok, JSON.stringify(removal.preflight));
  assert.ok(removal.summaries.some(summary => summary.includes(`Remove tool ${tool} from AgentCore Gateway example-gateway`)));
  assert.ok(removal.changes.some(change => change.file.endsWith("target-ids.ts") && change.diff.lines.some(line => line.kind === "remove" && line.text.includes(`"${tool}"`))));
  assert.equal(readFileSync(gatewayFile, "utf8"), originalGateway, "review does not write the gateway source");
  assert.equal(readFileSync(manifestFile, "utf8"), originalManifest, "review does not write the generated manifest");
  await assertApplied(edits.applyBatch(removal.planId));
  for (const [mode, model] of Object.entries(state().snapshot.models)) {
    assert.ok(!model.targets.some(item => item.ref === target));
    assert.ok(!model.edges.some(edge => edge.from === target || edge.to === target));
    const gateway = model.gateways?.find(item => item.id === gatewayId);
    assert.ok(gateway?.protocol === "agentcore");
    assert.deepEqual(gateway.tools, savedTools[mode]!.filter(id => id !== tool));
  }
  assert.ok(!readFileSync(manifestFile, "utf8").includes(`"${tool}"`));
  assert.equal(existsSync(path.join(fixture, `compute/tools/${tool}`)), false);
});

test("WebSocket workload removal prunes its route and preserves handshake authorization", async () => {
  const blocked = await edits.planBatch([{ kind: "removeWorkload", target: "lambda:ws-authorizer" }], revision());
  assert.equal(blocked.ok, false);
  assert.match(blocked.removalIssues?.join(" ") ?? "", /preserve handshake authentication/);
  const id = "audit-ws-removal", routeKey = "auditRemove";
  const creation = await edits.planBatch([{ kind: "create", request: request("function", { id, category: "webSocket", path: routeKey }) }], revision());
  assert.ok(creation.ok, JSON.stringify(creation.preflight));
  await assertApplied(edits.applyBatch(creation.planId));
  const removal = await edits.planBatch([{ kind: "removeWorkload", target: `lambda:${id}` }], revision());
  assert.ok(removal.ok, JSON.stringify(removal.preflight));
  assert.ok(removal.summaries.includes(`Remove WebSocket route ${routeKey}.`));
  await assertApplied(edits.applyBatch(removal.planId));
  for (const model of Object.values(state().snapshot.models)) {
    assert.ok(!model.routes.some(route => route.path === routeKey));
    assert.ok(model.routes.some(route => route.path === "customAction"));
    assert.equal(model.routes.find(route => route.path === "$connect")?.authorizer, "lambda:ws-authorizer");
  }
});

test("event workload removal prunes linked native triggers and rejects a remaining CDK lookup", async () => {
  const id = "audit-native-remove", target = `lambda:${id}`;
  const creation = await edits.planBatch([{ kind: "create", request: request("function", { id, category: "event" }) }], revision());
  assert.ok(creation.ok, JSON.stringify(creation.preflight));
  await assertApplied(edits.applyBatch(creation.planId));
  const stackFile = path.join(fixture, "cdk-app/lib/app/reference-example-stack.ts");
  const before = readFileSync(stackFile, "utf8");
  const native = `import { eventFunction } from "aws-studio/cdk/framework-events";\nimport { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";\n${before}`
    .replace(/\n(\s+linkResources\(this, stacks\.referenceExamples\);)/, `\n    eventFunction(this, "${id}").addEventSource(new SqsEventSource(this.processingQueue));\n$1`);
  writeFileSync(stackFile, native.replace(/\n(\s+linkResources\(this, stacks\.referenceExamples\);)/, `\n    if (props) eventFunction(this, "${id}");\n$1`));
  await builder.refresh();
  assert.ok(state().snapshot.source.cdkLinks.edges.some(edge => edge.relation === "trigger" && edge.to === target));
  const blocked = await edits.planBatch([{ kind: "removeWorkload", target }], revision());
  assert.equal(blocked.ok, false);
  assert.match(JSON.stringify(blocked.preflight), /remaining native reference to audit-native-remove/);
  writeFileSync(stackFile, native);
  await builder.refresh();
  const removal = await edits.planBatch([{ kind: "removeWorkload", target }], revision());
  assert.ok(removal.ok, JSON.stringify(removal.preflight));
  assert.ok(removal.summaries.some(summary => summary.includes("remove native SQS")));
  await assertApplied(edits.applyBatch(removal.planId));
  assert.equal(readFileSync(stackFile, "utf8"), before);
  assert.ok(!state().snapshot.source.cdkLinks.edges.some(edge => edge.to === target));
});

test("database and invocation connections preserve identities and generated outputs through source edits", async () => {
  const ref = "lambda:sign-in", construct = state().snapshot.models.prod.targets.find(target => target.ref === ref)!.constructId;
  for (const connection of [{ kind: "connection", target: ref, connection: "database", enabled: true } as const, { kind: "connection", target: ref, connection: "runsTask", destination: "task:invocation-test-task", enabled: true } as const]) {
    const plan = await edits.planBatch([connection], revision()); assert.ok(plan.ok, JSON.stringify(plan.preflight));
    await assertApplied(edits.applyBatch(plan.planId));
    assert.equal(state().snapshot.models.prod.targets.find(target => target.ref === ref)!.constructId, construct);
    assert.ok(state().snapshot.models.prod.edges.some(edge => edge.from === ref && edge.relation === connection.connection));
    await restoreSource();
  }
});

test("literal workload removal archives exact code and generated references", async () => {
  const creation = await edits.planBatch([{ kind: "create", request: request("function", { id: "audit-removable", category: "http", path: "/audit-removable", auth: false }) }], revision());
  assert.ok(creation.ok, JSON.stringify(creation.preflight)); await assertApplied(edits.applyBatch(creation.planId));
  const source = "compute/http/audit-removable/index.ts", bytes = readFileSync(path.join(fixture, source), "utf8");
  const folder = path.join(fixture, "compute/http/audit-removable");
  const config = locateConfigSource(path.join(fixture, "framework.config.ts"), { repositoryRoot: fixture });
  const http = config.sections.http.find(entry => entry.key === "/audit-removable")!;
  const declarations = readFileSync(http.file, "utf8");
  const definition = declarations.slice(http.valueSpan.start, http.valueSpan.end);
  writeFileSync(http.file, `${declarations.slice(0, http.keySpan.start)}"/audit-removable-alias": ${definition},\n  ${declarations.slice(http.keySpan.start)}`);
  mkdirSync(path.join(folder, "nested", "empty"), { recursive: true });
  writeFileSync(path.join(folder, "nested", "notes.txt"), "Keep these source notes.\n");
  await builder.refresh();
  const removal = await edits.planBatch([{ kind: "removeWorkload", target: "lambda:audit-removable", deleteImplementation: false }], revision());
  assert.ok(removal.ok, JSON.stringify(removal.preflight));
  assert.ok(removal.summaries.includes("Remove HTTP route /audit-removable."));
  assert.ok(removal.summaries.includes("Remove HTTP route /audit-removable-alias."));
  assert.ok(removal.changes.some(change => change.file === source && change.operation === "delete"));
  assert.ok(removal.changes.some(change => change.file === "archived-workloads/lambda/audit-removable/index.ts" && change.operation === "create"));
  const lateFolder = path.join(folder, "added-after-review");
  mkdirSync(lateFolder);
  await assert.rejects(edits.applyBatch(removal.planId), /folder changed since review/);
  assert.ok(existsSync(lateFolder));
  rmdirSync(lateFolder);
  await assertApplied(edits.applyBatch(removal.planId));
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(path.join(fixture, "archived-workloads/lambda/audit-removable/index.ts"), "utf8"), bytes);
  assert.equal(readFileSync(path.join(fixture, "archived-workloads/lambda/audit-removable/nested/notes.txt"), "utf8"), "Keep these source notes.\n");
  assert.equal(state().snapshot.models.dev.targets.some(target => target.ref === "lambda:audit-removable"), false);
  assert.ok(Object.values(state().snapshot.models).every(model => !model.routes.some(route => route.target === "lambda:audit-removable")));
});

test("workload removal can delete its implementation folder without an archive", async () => {
  const creation = await edits.planBatch([{ kind: "create", request: request("function", { id: "audit-delete-source", category: "http", path: "/audit-delete-source", auth: false }) }], revision());
  assert.ok(creation.ok, JSON.stringify(creation.preflight)); await assertApplied(edits.applyBatch(creation.planId));
  const folder = "compute/http/audit-delete-source";
  const removal = await edits.planBatch([{ kind: "removeWorkload", target: "lambda:audit-delete-source", deleteImplementation: true }], revision());
  assert.ok(removal.ok, JSON.stringify(removal.preflight));
  assert.ok(removal.summaries.some(summary => summary.includes(`Delete ${folder}`)));
  assert.ok(removal.changes.some(change => change.file === `${folder}/index.ts` && change.operation === "delete"));
  assert.ok(!removal.changes.some(change => change.file.startsWith("archived-workloads/")));
  await assertApplied(edits.applyBatch(removal.planId));
  assert.equal(existsSync(path.join(fixture, folder)), false);
  assert.equal(existsSync(path.join(fixture, "archived-workloads/lambda/audit-delete-source")), false);
  assert.equal(state().snapshot.models.dev.targets.some(target => target.ref === "lambda:audit-delete-source"), false);
});

test("private bucket template, native scoped grant and secret delivery use catalog authority", async () => {
  const stack = await edits.planBatch([{ kind: "create", request: request("stack", { id: "auditUploads", className: "AuditUploadsStack", template: "bucket" }) }], revision());
  assert.ok(stack.ok, JSON.stringify(stack.preflight));
  const code = stack.changes.find(change => change.file.endsWith("audit-uploads-stack.ts"))!.diff.unified;
  assert.match(code, /BLOCK_ALL/); assert.match(code, /RemovalPolicy.RETAIN/); assert.match(code, /autoDeleteObjects: false/);
  await assertApplied(edits.applyBatch(stack.planId));
  const grant = await edits.planBatch([{ kind: "connection", target: "lambda:sign-in", connection: "grant", destination: "resource:auditUploads.bucket", grant: "grantRead", scope: "uploads/*", enabled: true }], revision());
  assert.ok(grant.ok, JSON.stringify(grant.preflight));
  await assertApplied(edits.applyBatch(grant.planId));
  assert.ok(state().snapshot.models.prod.edges.some(edge => edge.from === "lambda:sign-in" && edge.to === "resource:auditUploads.bucket" && edge.relation === "grant"));
  const disconnect = await edits.planBatch([{ kind: "connection", target: "lambda:sign-in", connection: "grant", destination: "resource:auditUploads.bucket", grant: "grantRead", scope: "uploads/*", enabled: false }], revision());
  assert.ok(disconnect.ok, JSON.stringify(disconnect.preflight)); await assertApplied(edits.applyBatch(disconnect.planId));
  assert.ok(!state().snapshot.models.prod.edges.some(edge => edge.from === "lambda:sign-in" && edge.to === "resource:auditUploads.bucket" && edge.relation === "grant"));
  await restoreSource();
  // sign-in's environment is `{ ...authEndpointEnvironment }`: a new variable follows the spread, a name it supplies is refused.
  await assert.rejects(edits.planBatch([{ kind: "connection", target: "lambda:sign-in", connection: "resource", destination: "resource:openaiApiKey", variable: "TRUSTED_FRONTEND_ORIGINS", enabled: true }], revision()), /already exists/);
  const afterSpread = await edits.planBatch([{ kind: "connection", target: "lambda:sign-in", connection: "resource", destination: "resource:openaiApiKey", variable: "AUDIT_PROVIDER_SECRET_ARN", enabled: true }], revision());
  assert.ok(afterSpread.ok, JSON.stringify(afterSpread.preflight));
  assert.match(afterSpread.changes.find(change => change.file.endsWith("workloads/http.ts"))!.diff.unified, /\+\s+environment: \{ \.\.\.authEndpointEnvironment, AUDIT_PROVIDER_SECRET_ARN: inputs\["openaiApiKey"\]\.arn \},/);
  const secret = await edits.planBatch([{ kind: "connection", target: "lambda:test-run-task", connection: "resource", destination: "resource:openaiApiKey", variable: "AUDIT_PROVIDER_SECRET_ARN", enabled: true }], revision());
  assert.ok(secret.ok, JSON.stringify(secret.preflight));
  assert.ok(secret.changes.some(change => /\.arn/.test(change.diff.unified)));
  await assertApplied(edits.applyBatch(secret.planId));
  const source = readFileSync(path.join(fixture, "framework-config/workloads/http.ts"), "utf8");
  assert.ok(!source.includes("studioConnectionResources"), "existing catalog import is reused");
  await restoreSource();
});

test("durable interrupted source recovery preserves later edits and has a fingerprint-bound completion", () => {
  const directory = path.join(fixture, "framework-config/journal-fixture"), one = path.join(directory, "one.ts"), two = path.join(directory, "two.ts"); mkdirSync(directory);
  writeFileSync(one, "original one\n"); writeFileSync(two, "original two\n");
  const first = new SourceJournal(fixture), runningId = first.begin("Running fixture", [{ file: one, before: "original one\n", after: "reviewed one\n" }]);
  const separateService = new SourceJournal(fixture);
  assert.deepEqual(separateService.pending(), []);
  assert.throws(() => separateService.restore(runningId, "RESTORE SOURCE"), /still applying/);
  assert.throws(() => separateService.keepCurrent(runningId, "", "KEEP CURRENT SOURCE"), /still applying/);
  first.finish(runningId, "restored");
  const killed = spawnSync(process.execPath, ["--import", "tsx", "-e", `const {SourceJournal}=require(${JSON.stringify(path.join(root, "client-app/server/edits/journal.ts"))}); const {writeSourceChange}=require(${JSON.stringify(path.join(root, "packages/aws-studio/scripts/source/io.ts"))});const {withSourceWriteSync}=require(${JSON.stringify(path.join(root, "packages/aws-studio/scripts/source/source-gate.ts"))});withSourceWriteSync(${JSON.stringify(fixture)},()=>{const j=new SourceJournal(${JSON.stringify(fixture)});j.begin("Interrupted fixture",${JSON.stringify([{ file: one, before: "original one\n", after: "reviewed one\n" }, { file: two, before: "original two\n", after: "reviewed two\n" }])});writeSourceChange(${JSON.stringify(fixture)},${JSON.stringify(one)},"original one\\n","reviewed one\\n");process.kill(process.pid,"SIGKILL");});`], { cwd: root, encoding: "utf8" });
  if (process.platform === "win32") assert.notEqual(killed.status, 0, killed.stderr);
  else assert.equal(killed.signal, "SIGKILL", killed.stderr);
  const restarted = new SourceJournal(fixture);
  const id = restarted.pending()[0]!.id;
  assert.deepEqual(restarted.pending()[0]!.files.map(file => file.state), ["written", "original"]);
  writeFileSync(two, "later user edit\n");
  assert.throws(() => restarted.restore(id, ""), /RESTORE SOURCE/);
  const remaining = restarted.restore(id, "RESTORE SOURCE");
  assert.equal(readFileSync(one, "utf8"), "original one\n"); assert.equal(readFileSync(two, "utf8"), "later user edit\n");
  assert.equal(remaining[0]!.files[1]!.state, "conflicted");
  const fingerprint = remaining[0]!.fingerprint; writeFileSync(two, "newer edit\n");
  assert.throws(() => restarted.keepCurrent(id, fingerprint, "KEEP CURRENT SOURCE"), /changed/);
  assert.deepEqual(restarted.keepCurrent(id, restarted.pending()[0]!.fingerprint, "KEEP CURRENT SOURCE"), []);
  const linked = path.join(fixture, ".cache/framework-studio/transactions", `${randomUUID()}.json`); symlinkSync(one, linked);
  try { assert.throws(() => restarted.pending(), /symbolic/); } finally { rmSync(linked); rmSync(directory, { recursive: true }); }
});

test("competing Studio processes exclusively lock source and explicit recovery releases a dead owner", async () => {
  const file = path.join(fixture, "framework-config/concurrency-fixture.ts"), barrier = path.join(fixture, "begin-barrier"); writeFileSync(file, "original\n");
  const script = `const {SourceJournal}=require(${JSON.stringify(path.join(root, "client-app/server/edits/journal.ts"))}); const fs=require("node:fs"); const j=new SourceJournal(${JSON.stringify(fixture)}); process.stdout.write("ready\\n"); while(!fs.existsSync(${JSON.stringify(barrier)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5); try { const id=j.begin("Competing fixture",${JSON.stringify([{ file, before: "original\n", after: "reviewed\n" }])}); fs.writeFileSync(${JSON.stringify(file)},"reviewed\\n"); process.stdout.write("acquired "+id+"\\n"); setInterval(()=>{},1000); } catch(e) { process.stdout.write("rejected "+e.status+" "+String(e.code??"")+" "+String(e.message??"").slice(0,500)+"\\n"); }`;
  const children = [0, 1].map(() => { const child = spawn(process.execPath, ["--import", "tsx", "-e", script], { cwd: root, stdio: ["ignore", "pipe", "pipe"] }); const output = { child, text: "", errors: "" }; child.stdout.on("data", chunk => { output.text += String(chunk); }); child.stderr.on("data", chunk => { output.errors += String(chunk); }); return output; });
  const until = (ready: () => boolean) => new Promise<void>((resolve, reject) => { const started = Date.now(); const poll = () => { if (ready()) resolve(); else if (Date.now() - started > 15_000) reject(new Error(JSON.stringify(children.map(child => [child.text, child.errors])))); else setTimeout(poll, 10); }; poll(); });
  try {
    await until(() => children.every(child => child.text.includes("ready"))); writeFileSync(barrier, "start");
    await until(() => children.every(child => /acquired |rejected /.test(child.text)));
    const results = JSON.stringify(children.map(child => ({ text: child.text, errors: child.errors })));
    assert.equal(children.filter(child => child.text.includes("acquired ")).length, 1, results); assert.equal(children.filter(child => child.text.includes("rejected 409")).length, 1, results);
    const winner = children.find(child => child.text.includes("acquired "))!;
    assert.deepEqual(new SourceJournal(fixture).pending(), [], "a different live process is excluded from recovery");
    const exited = new Promise<void>(resolve => winner.child.once("exit", () => resolve())); winner.child.kill("SIGKILL"); await exited;
    const journal = new SourceJournal(fixture), pending = journal.pending(); assert.equal(pending.length, 1);
    assert.throws(() => journal.begin("No automatic stale reclaim", [{ file, before: "reviewed\n", after: "later\n" }]), /recovery/i);
    assert.deepEqual(journal.restore(pending[0]!.id, "RESTORE SOURCE"), []); assert.equal(readFileSync(file, "utf8"), "original\n");
    const orphan = randomUUID(); writeFileSync(path.join(fixture, ".cache/framework-studio/transactions/source.lock"), JSON.stringify({ id: orphan, root: realpathSync(fixture), ownerPid: winner.child.pid }));
    const interruptedBeforeWrites = journal.pending()[0]!; assert.equal(interruptedBeforeWrites.id, orphan); assert.deepEqual(interruptedBeforeWrites.files, []);
    assert.deepEqual(journal.keepCurrent(orphan, interruptedBeforeWrites.fingerprint, "KEEP CURRENT SOURCE"), []);
  } finally { for (const child of children) child.child.kill("SIGKILL"); rmSync(barrier, { force: true }); rmSync(file, { force: true }); }
});


test("Gateway source lifecycle reviews generated bindings and prunes connected agents", async () => {
  // Source-recovery fixtures above intentionally publish without the normal refresh.
  await builder.refresh();
  const gatewayId = "gateway:agentcore:audit-gateway";
  const create = await edits.planBatch([{ kind: "create", request: request("gateway", { id: "audit-gateway", tools: [] }) }], revision());
  assert.ok(create.ok, JSON.stringify(create.preflight));
  assert.equal(create.select, gatewayId);
  assert.ok(!create.changes.some(change => change.file.startsWith("compute/") || /\.env\.(?:dev|prod)$/.test(change.file)));
  await assertApplied(edits.applyBatch(create.planId));
  assert.ok(state().snapshot.models.dev.gateways?.some(gateway => gateway.id === gatewayId && gateway.protocol === "agentcore" && gateway.tools.length === 0));
  const access = await edits.planBatch([
    { kind: "gatewayTools", gateway: gatewayId, tools: ["add-numbers"] },
    { kind: "agentGateways", target: "agent:example-agent", gateways: ["audit-gateway", "example-gateway"] },
  ], revision());
  assert.ok(access.ok, JSON.stringify(access.preflight));
  assert.ok(access.changes.some(change => change.file === "packages/framework-generated/src/agentcore.ts" && change.diff.unified.includes("audit-gateway")));
  await assertApplied(edits.applyBatch(access.planId));
  const model = state().snapshot.models.prod;
  const agent = model.targets.find(target => target.ref === "agent:example-agent")!;
  assert.deepEqual(agent.compute.kind === "agent" && agent.compute.gateways, ["audit-gateway", "example-gateway"]);
  assert.ok(model.edges.some(edge => edge.relation === "usesGateway" && edge.from === agent.ref && edge.to === gatewayId));
  assert.ok(model.edges.some(edge => edge.relation === "usesTool" && edge.from === gatewayId && edge.to === "lambda:add-numbers"));
  assert.ok(agent.environment.some(entry => entry.name === "FRAMEWORK_AGENTCORE_ADAPTER" && entry.via === "agentcore" && entry.value.kind === "reference" && entry.value.display.includes("audit-gateway, example-gateway")));
  assert.match(readFileSync(path.join(fixture, "packages/framework-generated/src/agentcore.ts"), "utf8"), /"add-numbers": "audit-gateway"/);
  const remove = await edits.planBatch([{ kind: "removeGateway", gateway: gatewayId }], revision());
  assert.ok(remove.ok, JSON.stringify(remove.preflight));
  await assertApplied(edits.applyBatch(remove.planId));
  assert.ok(!state().snapshot.models.dev.gateways?.some(gateway => gateway.id === gatewayId));
  for (const graph of Object.values(state().snapshot.models)) {
    const consumer = graph.targets.find(target => target.ref === agent.ref);
    assert.deepEqual(consumer?.compute.kind === "agent" && consumer.compute.gateways, ["example-gateway"]);
    assert.ok(!graph.edges.some(edge => edge.from === gatewayId || edge.to === gatewayId));
  }
  assert.ok(state().snapshot.models.dev.targets.some(target => target.ref === "lambda:add-numbers"), "removing a Gateway retains its Lambda tool implementation");
});

test("HTTP gateway lifecycle reviews settings and prunes routes while retaining the Lambda", async () => {
  const gateway = "gateway:http:audit-http";
  const target = "lambda:sign-in";
  const route = "route:http:audit-http:/audit-sign-in";
  const pool = state().snapshot.models.dev.cognitoAuthorizerResource;
  assert.ok(pool);
  const implementation = path.join(fixture, "compute/http/sign-in/index.ts");
  const original = readFileSync(implementation, "utf8");
  async function review(operation: Parameters<EditService["planBatch"]>[0]) {
    const plan = await edits.planBatch(operation, revision());
    assert.ok(plan.ok, JSON.stringify(plan.preflight));
    await assertApplied(edits.applyBatch(plan.planId));
  }
  const createGateway = [{ kind: "create", request: request("gateway", { id: "audit-http", protocol: "http", authorizerResource: pool }) }] as const;
  const configFile = path.join(fixture, "framework.config.ts");
  const authored = readFileSync(configFile, "utf8");
  const shorthand = /^([ \t]*)apiGateways,([ \t]*)$/m;
  if (shorthand.test(authored)) {
    const before = readSourceManifest(fixture).digest;
    await assert.rejects(edits.planBatch(createGateway, revision()), {
      status: 422, message: /Compose workload sections as literal arrays/,
    });
    assert.equal(readSourceManifest(fixture).digest, before, "refusing the shipped shorthand leaves public source unchanged");
    // The creator accepts the same imported registry in a property assignment.
    writeFileSync(configFile, authored.replace(shorthand, "$1apiGateways: apiGateways,$2"));
    await builder.refresh();
  }
  await review(createGateway);
  await review([{ kind: "create", request: request("route", {
    id: "sign-in", gateway, existingTarget: target, path: "/audit-sign-in",
  }) }]);
  await review([
    { kind: "gatewayDeploy", gateway, value: "local-only" },
    { kind: "gatewayAuthorization", gateway, enabled: false },
  ]);
  const identities = Object.values(state().snapshot.models).map(graph => {
    const api = graph.gateways?.find(item => item.id === gateway);
    assert.ok(api?.protocol === "http");
    assert.deepEqual([api.lanes.local, api.lanes.prod, api.authorizationEnabled], [true, false, false]);
    assert.deepEqual(api.routes, [route]);
    assert.equal(api.authorizerResource, pool);
    return graph.targets.find(item => item.ref === target)?.constructId;
  });
  await review([{ kind: "removeGateway", gateway }]);
  for (const [index, graph] of Object.values(state().snapshot.models).entries()) {
    assert.ok(!graph.gateways?.some(item => item.id === gateway));
    assert.ok(!graph.routes.some(item => item.id === route));
    assert.ok(graph.routes.some(item => item.id === "route:http:/sign-in" && item.target === target));
    assert.equal(graph.targets.find(item => item.ref === target)?.constructId, identities[index]);
  }
  assert.equal(readFileSync(implementation, "utf8"), original);
});
