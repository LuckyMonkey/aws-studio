import assert from "./support/assert";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { IUserPool, IUserPoolClient } from "aws-cdk-lib/aws-cognito";
import { defineFrameworkConfig, defineInputs, defineStacks, input, stack, cdk, normalizeFrameworkConfig, type FrameworkConfigInput } from "aws-studio/config";
import { readDraftEdits } from "../server/server";
import { planGatewayOperation } from "../server/edits/gateways";
import { projectModel } from "../server/model/project";
import { withOwnership } from "../server/model/ownership";
import { buildSourceIndex } from "../server/source";
import { withConnectionEvidence } from "../server/source/evidence";
import { creationCapability, planCreation } from "../server/edits/creation";
import { readCreationRequest } from "../shared/creation";
import { readGatewayOperation } from "../shared/gateway-operations";
import type { StudioState } from "../server/snapshot";
import { buildScene } from "../src/scene/build";
import { GUARD_EDGE_COLOR } from "../src/scene/look";

const repository = path.resolve(__dirname, "../..");
const defaults = { lambda: { runtime: "nodejs24", packaging: "zip", architecture: "arm64", memorySize: 128, timeoutSeconds: 10, bundling: {} } } as const;
const resources = defineInputs({ flag: input.value("enabled").enum("enabled", "disabled") });
const fixtureConfig = (extra: Partial<FrameworkConfigInput> = {}) => defineFrameworkConfig({ defaults, inputs: resources, http: [], webSocket: [], events: [], services: [], tools: [{ first: {}, second: {} }], gateways: [{ primary: { tools: ["first"] }, secondary: { tools: ["first", "second"] }, empty: {} }], agents: [{ assistant: { gateways: ["secondary", "primary"] } }], ...extra });
function fixture() {
  mkdirSync(path.join(repository, ".cache/framework-studio"), { recursive: true });
  const root = mkdtempSync(path.join(repository, ".cache/framework-studio/gateway-"));
  mkdirSync(path.join(root, "framework-config/workloads"), { recursive: true });
  const write = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  write("framework.config.ts", `import { defineFrameworkConfig } from "aws-studio/config";
import { gateways } from "./framework-config/workloads/gateways";
import { agents } from "./framework-config/workloads/agents";
import { tools } from "./framework-config/workloads/tools";
import { resources as inputs } from "./framework-config/inputs";
export default defineFrameworkConfig({ inputs: inputs, defaults: ${JSON.stringify(defaults)}, http: [], webSocket: [], events: [], services: [], agents: [agents], tools: [tools], gateways: [gateways] });
`);
  write("framework-config/inputs.ts", 'import { defineInputs, input, stack, cdk } from "aws-studio/config"; export const resources = defineInputs({ flag: input.value("enabled").enum("enabled", "disabled") });\n');
  write("framework-config/workloads/gateways.ts", 'export const gateways = { primary: { tools: ["first"] }, secondary: { tools: ["first", "second"] }, empty: {} };\n');
  write("framework-config/workloads/agents.ts", 'export const agents = { assistant: { gateways: ["secondary", "primary"] } };\n');
  write("framework-config/workloads/tools.ts", 'export const tools = { first: {}, second: {} };\n');
  const models = { dev: projectModel(fixtureConfig(), { mode: "dev" }), prod: projectModel(fixtureConfig(), { mode: "prod" }) };
  const built = buildSourceIndex(root, models.dev);
  const state = { snapshot: { models, source: built.index }, built } as unknown as StudioState;
  return { root, state, write, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test("Gateway requests accept ordered arrays and reject extra settings, duplicates and obsolete direct tools", () => {
  const operations = [
    { kind: "agentGateways", target: "agent:assistant", gateways: ["secondary", "primary"] },
    { kind: "gatewayTools", gateway: "gateway:agentcore:primary", tools: [] },
    { kind: "gatewayDeploy", gateway: "gateway:agentcore:primary", value: { when: { resource: "resource:flag", equals: "enabled" } } },
    { kind: "removeGateway", gateway: "gateway:agentcore:empty" },
  ];
  assert.deepEqual(readDraftEdits(operations), operations);
  for (const edit of [
    { ...operations[0], gateways: ["primary", "primary"] },
    { ...operations[1], tools: ["lambda:first"] },
    { ...operations[2], value: { when: { resource: "resource:flag", equals: "enabled", expression: "private-do-not-reflect" } } },
    { ...operations[3], file: "private-do-not-reflect" },
  ]) assert.throws(() => readGatewayOperation(edit), error => error instanceof Error && !error.message.includes("private-do-not-reflect"));
  assert.throws(() => readDraftEdits([{ kind: "connection", target: "agent:assistant", connection: "tool", destination: "lambda:first", enabled: true }]));
  assert.throws(() => readCreationRequest({ kind: "agent", id: "new-agent", tools: ["first"] }), /unsupported/);
});

test("projection separates agent invocation from Gateway Lambda authorization and retains empty APIs", () => {
  const model = projectModel(fixtureConfig(), { mode: "prod" });
  const selected = model.targets.find(target => target.ref === "agent:assistant")!;
  assert.deepEqual(selected.compute.kind === "agent" && selected.compute.gateways, ["secondary", "primary"]);
  assert.ok(selected.environment.some(entry => entry.name === "FRAMEWORK_AGENTCORE_ADAPTER" && entry.via === "agentcore" && entry.value.kind === "reference" && entry.value.display.includes("secondary, primary")));
  assert.equal(model.gateways?.filter(gateway => gateway.protocol === "agentcore").length, 3);
  const firstHop = model.edges.filter(edge => edge.relation === "usesGateway");
  assert.deepEqual(firstHop.map(edge => edge.to), ["gateway:agentcore:secondary", "gateway:agentcore:primary"]);
  assert.ok(firstHop.every(edge => edge.authorization?.grants.length === 1 && edge.authorization.grants[0]!.actions?.includes("bedrock-agentcore:InvokeGateway")));
  const secondHop = model.edges.filter(edge => edge.relation === "usesTool");
  assert.equal(secondHop.length, 3);
  assert.ok(secondHop.every(edge => edge.from.startsWith("gateway:agentcore:") && edge.authorization?.grants[0]?.principalEntity === edge.from && edge.authorization.grants[0].actions?.includes("lambda:InvokeFunction")));
  assert.ok(!model.edges.some(edge => edge.from === selected.ref && edge.to.startsWith("lambda:")));
  assert.deepEqual(model.targets.find(target => target.id === "first")!.lanes.derivedFrom, ["gateway:agentcore:primary", "gateway:agentcore:secondary"]);
});

test("Gateway-only deployment conditions expose catalog dependencies and mode outcomes", () => {
  const config = fixtureConfig({ agents: [], gateways: [{ conditional: { tools: [], deploy: { when: { resource: resources.flag, equals: "enabled" } } } }] });
  const model = projectModel(config, { mode: "dev", inputs: { dev: { holds: () => true }, prod: { holds: () => false } } });
  const gateway = model.gateways!.find(gateway => gateway.protocol === "agentcore")!;
  assert.deepEqual([gateway.lanes.local, gateway.lanes.cloud, gateway.lanes.dev, gateway.lanes.prod], [true, true, false, false]);
  assert.ok(model.edges.some(edge => edge.relation === "deployWhen" && edge.from === "resource:flag" && edge.to === gateway.id));
  assert.ok(model.resources.some(resource => resource.id === "resource:flag"));
});

test("literal Gateway source lists expose editability and source evidence; ordered edits preserve other settings", () => {
  const current = fixture();
  try {
    assert.equal(current.state.built.index.editability["gateway:agentcore:primary"]?.tools?.kind, "literal");
    assert.equal(current.state.built.index.editability["agent:assistant"]?.gateways?.kind, "literal");
    const model = withConnectionEvidence(current.root, current.state.snapshot.models.dev, current.state.built.index, current.state.built.catalog);
    assert.ok(model.edges.filter(edge => edge.relation === "usesGateway" || edge.relation === "usesTool").every(edge => edge.evidence?.some(evidence => evidence.role === "declared")));
    const changes = new Map<string, string>();
    planGatewayOperation(current.root, current.state, { kind: "agentGateways", target: "agent:assistant", gateways: ["primary", "secondary"] }, changes);
    planGatewayOperation(current.root, current.state, { kind: "gatewayTools", gateway: "gateway:agentcore:primary", tools: ["second", "first"] }, changes);
    assert.match(changes.get(path.join(current.root, "framework-config/workloads/agents.ts"))!, /\["primary","secondary"\]/);
    assert.match(changes.get(path.join(current.root, "framework-config/workloads/gateways.ts"))!, /primary: \{ tools: \["second","first"\] \}/);
    planGatewayOperation(current.root, current.state, { kind: "gatewayDeploy", gateway: "gateway:agentcore:empty", value: { when: { resource: "resource:flag", equals: "enabled" } } }, changes);
    const declared = changes.get(path.join(current.root, "framework-config/workloads/gateways.ts"))!;
    assert.match(declared, /deploy: \{ when: \{ resource: inputs\["flag"\], equals: "enabled" \} \}/);
    assert.match(declared, /import \{ resources as inputs \} from "\.\.\/inputs"/);
    assert.match(readFileSync(path.join(current.root, "framework-config/workloads/agents.ts"), "utf8"), /\["secondary", "primary"\]/, "planning leaves saved source untouched");
  } finally { current.dispose(); }
});

test("Gateway removal prunes consumers and list writers reject computed, commented and missing references", () => {
  const current = fixture();
  try {
    const cascade = new Map<string, string>();
    planGatewayOperation(current.root, current.state, { kind: "removeGateway", gateway: "gateway:agentcore:primary" }, cascade);
    assert.match(cascade.get(path.join(current.root, "framework-config/workloads/agents.ts"))!, /gateways: \["secondary"\]/);
    assert.doesNotMatch(cascade.get(path.join(current.root, "framework-config/workloads/gateways.ts"))!, /primary:/);
    assert.ok(!cascade.has(path.join(current.root, "framework-config/workloads/tools.ts")));
    const changes = new Map<string, string>();
    planGatewayOperation(current.root, current.state, { kind: "removeGateway", gateway: "gateway:agentcore:empty" }, changes);
    assert.ok(!changes.get(path.join(current.root, "framework-config/workloads/gateways.ts"))!.includes("empty:"));
    assert.throws(() => planGatewayOperation(current.root, current.state, { kind: "agentGateways", target: "agent:assistant", gateways: ["missing"] }, new Map()), /existing/);
    assert.throws(() => planGatewayOperation(current.root, current.state, { kind: "gatewayTools", gateway: "gateway:agentcore:empty", tools: ["missing"] }, new Map()), /existing/);
    for (const array of ['[...shared]', '["first" /* keep */]']) {
      current.write("framework-config/workloads/gateways.ts", `export const gateways = { primary: { tools: ${array} }, empty: {} };\n`);
      assert.throws(() => planGatewayOperation(current.root, current.state, { kind: "gatewayTools", gateway: "gateway:agentcore:primary", tools: [] }, new Map()), /computed or commented/);
    }
  } finally { current.dispose(); }
});

test("Gateway creation reuses section registration and never scaffolds Lambda or authored environment files", () => {
  const current = fixture();
  try {
    const proposal = planCreation(current.root, current.state, readCreationRequest({ kind: "gateway", id: "new-gateway", tools: [] }));
    assert.equal(proposal.expected.select, "gateway:agentcore:new-gateway");
    assert.deepEqual(proposal.expected.gateways, [proposal.expected.select]);
    assert.match(proposal.overrides.get(path.join(current.root, "framework-config/workloads/gateways.ts"))!, /["']?new-gateway["']?:/);
    assert.ok([...proposal.overrides.keys()].every(file => path.relative(current.root, file).split(path.sep)[0] === "framework-config"));
    assert.ok(![...proposal.overrides.keys()].some(file => /(?:[\\/]compute[\\/]|\.env\.)/.test(file)));
    const tool = planCreation(current.root, current.state, readCreationRequest({
      kind: "tool", id: "next-tool", implementation: "existing", auth: false, gateway: "gateway:agentcore:primary",
    }));
    assert.deepEqual(tool.expected.gatewayTool, { gateway: "gateway:agentcore:primary", tool: "next-tool" });
    assert.match(tool.overrides.get(path.join(current.root, "framework-config/workloads/gateways.ts"))!, /primary: \{ tools: \["first","next-tool"\]/);
    assert.match(tool.overrides.get(path.join(current.root, "framework-config/workloads/tools.ts"))!, /["']next-tool["']:/);
  } finally { current.dispose(); }
});

test("Application APIs scope Lambda route review and detachment to one gateway", () => {
  const current = fixture();
  try {
    const inputs = defineInputs({ pool: input.value("pool"), client: input.value("client") });
    const authorizer = { userPoolId: inputs.pool, userPoolClientId: inputs.client };
    const config = fixtureConfig({
      inputs,
      userPool: authorizer,
      apiGateways: { http: { protocol: "http", authorizer }, reports: { protocol: "http", authorizer }, messages: { protocol: "websocket" } },
      http: [
        { "/report": { directory: "compute/http/main", methods: ["GET"] } },
        { "/named": { directory: "compute/http/named", methods: ["GET"], route: "/report", gateway: "reports" } },
      ],
    });
    current.write("framework-config/inputs.ts", 'import { defineInputs, input } from "aws-studio/config"; export const resources = defineInputs({ pool: input.value("pool"), client: input.value("client") });');
    current.write("framework-config/workloads/http.ts", 'export const http = { "/report": { directory: "compute/http/main", methods: ["GET"] }, "/named": { directory: "compute/http/named", methods: ["GET"], route: "/report", gateway: "reports" } };');
    current.write("framework-config/workloads/api-gateways.ts", 'import { resources } from "../inputs"; export const apiGateways = { http: { protocol: "http", authorizer: { userPoolId: resources.pool, userPoolClientId: resources.client } }, reports: { protocol: "http", authorizer: { userPoolId: resources.pool, userPoolClientId: resources.client } }, messages: { protocol: "websocket" } };');
    const rootConfig = path.join(current.root, "framework.config.ts");
    current.write("framework.config.ts", 'import { http } from "./framework-config/workloads/http";\nimport { apiGateways } from "./framework-config/workloads/api-gateways";\n' + readFileSync(rootConfig, "utf8").replace("http: []", "http: [http], apiGateways: [apiGateways]"));
    const models = { dev: withOwnership(projectModel(config, { mode: "dev" })), prod: withOwnership(projectModel(config, { mode: "prod" })) };
    const built = buildSourceIndex(current.root, models.dev);
    const state = { ...current.state, built, snapshot: { ...current.state.snapshot, models, source: built.index } };
    const named = "gateway:http:reports";
    const route = "route:http:reports:/report";
    const projected = models.prod.gateways?.find(gateway => gateway.id === named);
    assert.deepEqual(projected?.protocol === "http" && projected.routes, [route]);
    assert.equal(models.prod.cognitoAuthorizerResource, "resource:pool");

    const request = readCreationRequest({ kind: "function", id: "unbound", category: "http", gateway: "", auth: false, implementation: "existing" });
    assert.equal(creationCapability(request)?.feature, "application-api-gateways");
    const unbound = planCreation(current.root, state, request);
    const httpFile = path.join(current.root, "framework-config/workloads/http.ts");
    assert.match(unbound.overrides.get(httpFile)!, /route: false/);
    assert.deepEqual(unbound.expected.routes, []);
    assert.throws(() => planCreation(current.root, state, { ...request, gateway: "gateway:websocket:messages", path: "/report" } as typeof request), /selected function category/);
    const gateway = planCreation(current.root, state, readCreationRequest({ kind: "gateway", protocol: "http", id: "new-api", authorizerResource: "resource:pool" }));
    assert.match(gateway.overrides.get(path.join(current.root, "framework-config/workloads/api-gateways.ts"))!, /userPoolId: resources\["pool"\],\s*userPoolClientId: resources\["client"\]/);
    assert.deepEqual(gateway.expected.gateways, ["gateway:http:new-api"]);

    const edit = { kind: "removeGatewayRoute", route, gateway: named } as const;
    assert.deepEqual(readDraftEdits([edit]), [edit]);
    assert.throws(() => planGatewayOperation(current.root, state, { ...edit, gateway: "gateway:http" }, new Map()), /application-owned gateway/);
    const detached = new Map<string, string>();
    planGatewayOperation(current.root, state, edit, detached);
    assert.match(detached.get(httpFile)!, /"\/named": \{ directory: "compute\/http\/named", methods: \["GET"\], route: false \}/);
    assert.match(detached.get(httpFile)!, /"\/report": \{ directory: "compute\/http\/main", methods: \["GET"\] \}/);
    assert.match(readFileSync(httpFile, "utf8"), /route: "\/report"/);
    const authorization = { kind: "gatewayAuthorization", gateway: named, enabled: false } as const;
    assert.deepEqual(readDraftEdits([authorization]), [authorization]);
    const apiFile = path.join(current.root, "framework-config/workloads/api-gateways.ts");
    const settings = new Map<string, string>();
    planGatewayOperation(current.root, state, authorization, settings);
    planGatewayOperation(current.root, state, { kind: "gatewayDeploy", gateway: named, value: "local-only" }, settings);
    assert.match(settings.get(apiFile)!, /authorization: false, deploy: "local-only"/);
    assert.match(settings.get(apiFile)!, /resources\.pool/);
    const removed = new Map<string, string>();
    planGatewayOperation(current.root, state, { kind: "removeGateway", gateway: "gateway:http" }, removed);
    assert.match(removed.get(apiFile)!, /http: false/);
    assert.match(removed.get(httpFile)!, /"\/report": \{ directory: "compute\/http\/main", methods: \["GET"\], route: false \}/);
    assert.match(removed.get(httpFile)!, /gateway: "reports"/);

    for (const [file, text] of removed) writeFileSync(file, text);
    const restoredConfig = fixtureConfig({ inputs, userPool: authorizer, apiGateways: { ...config.apiGateways, http: false }, http: {
      ...config.http, "/report": { ...config.http["/report"]!, route: false },
    } });
    const after = { dev: withOwnership(projectModel(restoredConfig, { mode: "dev" })), prod: withOwnership(projectModel(restoredConfig, { mode: "prod" })) };
    const afterIndex = buildSourceIndex(current.root, after.dev);
    const afterState = { ...state, built: afterIndex, snapshot: { ...state.snapshot, models: after, source: afterIndex.index } };
    const replacement = planCreation(current.root, afterState, readCreationRequest({ kind: "gateway", protocol: "http", id: "http", authorizerResource: "resource:pool" }));
    assert.match(replacement.overrides.get(apiFile)!, /http: \{ protocol: "http", authorizer:/);
    assert.ok(!replacement.overrides.has(httpFile), "recreating the default does not reinstate pruned routes");
  } finally { current.dispose(); }
});

test("Cognito selection writes only gateway references and folds into a red stack-to-gateway wire", () => {
  const current = fixture();
  try {
    const apiFile = "framework-config/workloads/api-gateways.ts";
    current.write("framework-config/stacks.ts", 'import { defineStacks, stack } from "aws-studio/config";\nexport const registry = defineStacks({ cognito: stack(), alternate: stack() });\n');
    current.write(apiFile, `import { registry as catalogs } from "../stacks";
export const apiGateways = { http: { protocol: "http", authorizer: {
  userPoolId: catalogs.cognito.pool.userPoolId,
  // Keep the client reference comment.
  userPoolClientId: catalogs.cognito.client.userPoolClientId,
} } };`);
    const rootConfig = path.join(current.root, "framework.config.ts");
    current.write("framework.config.ts", 'import { registry } from "./framework-config/stacks";\nimport { apiGateways } from "./framework-config/workloads/api-gateways";\n' + readFileSync(rootConfig, "utf8").replace("http: []", 'stacks: registry, apiGateways: [apiGateways], http: [{ "/private": { directory: "compute/http/private", methods: ["GET"], auth: true } }]'));
    type Cognito = { readonly pool: IUserPool; readonly client: IUserPoolClient };
    const stacks = defineStacks({ cognito: stack<Cognito>(), alternate: stack<Cognito>() });
    const config = (which: "cognito" | "alternate", enabled: boolean) => fixtureConfig({ stacks,
      apiGateways: { http: { protocol: "http", authorizer: { userPoolId: stacks[which].pool.userPoolId, userPoolClientId: stacks[which].client.userPoolClientId }, authorization: enabled } },
      http: { "/private": { directory: "compute/http/private", methods: ["GET"], auth: true } },
    });
    const project = (which: "cognito" | "alternate", enabled: boolean) => ({ dev: withOwnership(projectModel(config(which, enabled), { mode: "dev" })), prod: withOwnership(projectModel(config(which, enabled), { mode: "prod" })) });
    const models = project("cognito", true);
    const built = buildSourceIndex(current.root, models.dev);
    const capabilities = [
      { resource: "resource:alternate.pool", canonicalTypes: ["aws-cognito:IUserPool"], category: "resource" as const },
      { resource: "resource:alternate.client", canonicalTypes: ["aws-cognito:IUserPoolClient"], category: "resource" as const },
    ];
    // Discovery normally lists public members of native stack classes, including unused members.
    for (const model of Object.values(models)) Object.assign(model, { resources: [...model.resources,
      ...[["pool", "IUserPool"], ["client", "IUserPoolClient"]].map(([id, typeText]) => ({ id: `resource:alternate.${id}`, kind: "member", parent: "resource:alternate", path: ["alternate", id], typeText, absent: false })),
    ] });
    const state = { ...current.state, built, snapshot: { ...current.state.snapshot, models, source: { ...built.index, permissionCapabilities: capabilities } } };
    const gateway = "gateway:http";
    const wire = buildScene(models.dev).edges.find(edge => edge.edge.relation === "authorizes" && edge.to === gateway);
    assert.deepEqual([wire?.from, wire?.edge.from, wire?.style.color, wire?.enabledInLens], ["resource:cognito", "resource:cognito.pool", GUARD_EDGE_COLOR, true]);
    const edit = { kind: "gatewayCognito", gateway, selection: { userPoolId: "resource:alternate.pool", userPoolClientId: "resource:alternate.client" } } as const;
    assert.deepEqual(readDraftEdits([edit]), [edit]);
    assert.throws(() => planGatewayOperation(current.root, state, { ...edit, selection: { ...edit.selection, userPoolId: "resource:alternate.client" } }, new Map()), /Cognito user pool and app client/);
    const changes = new Map<string, string>();
    planGatewayOperation(current.root, state, edit, changes);
    planGatewayOperation(current.root, state, { kind: "gatewayAuthorization", gateway, enabled: false }, changes);
    assert.equal(changes.size, 1);
    const after = changes.get(path.join(current.root, apiFile))!;
    assert.match(after, /userPoolId: catalogs\.alternate\.pool\.userPoolId,\s*\/\/ Keep the client reference comment\.\s*userPoolClientId: catalogs\.alternate\.client\.userPoolClientId/);
    const next = project("alternate", false).dev;
    const disabled = buildScene(next).edges.find(edge => edge.edge.relation === "authorizes" && edge.to === gateway);
    assert.deepEqual([disabled?.from, disabled?.style.color, disabled?.badge], ["resource:alternate", GUARD_EDGE_COLOR, "off"]);
    assert.equal(next.routes.find(route => route.path === "/private")?.auth, true);
  } finally { current.dispose(); }
});

test("WebSocket authorizer selection keeps the previous Lambda on a detached binding", async () => {
  const current = fixture();
  try {
    const file = "framework-config/workloads/websocket.ts";
    const declaration = `export const webSocket = {
  $connect: { directory: "compute/websocket/connect", authorizer: { directory: "compute/websocket/original", cloud: { constructId: "OriginalFunction" } } },
  candidate: { directory: "compute/websocket/detached", route: false, authorizer: { directory: "compute/websocket/alternate" } },
};\n`;
    current.write(file, declaration);
    const rootConfig = path.join(current.root, "framework.config.ts");
    current.write("framework.config.ts", 'import { webSocket } from "./framework-config/workloads/websocket";\n' + readFileSync(rootConfig, "utf8").replace("webSocket: []", 'webSocket: [webSocket], apiGateways: { websocket: { protocol: "websocket" } }'));
    const webSocket = (await import(`data:text/javascript,${encodeURIComponent(declaration)}`)).webSocket;
    const config = fixtureConfig({ webSocket, apiGateways: { websocket: { protocol: "websocket" } } });
    const models = { dev: withOwnership(projectModel(config, { mode: "dev" })), prod: withOwnership(projectModel(config, { mode: "prod" })) };
    const built = buildSourceIndex(current.root, models.dev);
    const state = { ...current.state, built, snapshot: { ...current.state.snapshot, models, source: built.index } };
    const edit = { kind: "gatewayLambdaAuthorizer", gateway: "gateway:websocket", authorizer: "lambda:alternate" } as const;
    assert.deepEqual(readDraftEdits([edit]), [edit]);
    assert.throws(() => planGatewayOperation(current.root, state, { ...edit, authorizer: "lambda:detached" }, new Map()), /WebSocket authorizer/);
    const changes = new Map<string, string>();
    planGatewayOperation(current.root, state, edit, changes);
    const after = changes.get(path.join(current.root, file))!;
    const evaluated = (await import(`data:text/javascript,${encodeURIComponent(after)}`)).webSocket;
    const normalized = normalizeFrameworkConfig(fixtureConfig({ webSocket: evaluated, apiGateways: { websocket: { protocol: "websocket" } } }));
    assert.deepEqual(normalized.webSocket.map(route => [route.routeKey, route.authorizer]), [["$connect", "lambda:alternate"]]);
    assert.equal(projectModel(fixtureConfig({ webSocket: evaluated }), { mode: "dev" }).targets.find(target => target.ref === "lambda:original")?.constructId, "OriginalFunction");
    assert.match(after, /detached-original/);
  } finally { current.dispose(); }
});
