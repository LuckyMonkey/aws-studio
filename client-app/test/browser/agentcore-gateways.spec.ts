import { test, expect, assertAccessible, type StudioFixture } from "./support/test";
import { batchPlan, location } from "./support/scenarios";
import { gatewaysOf } from "../../shared/gateways";
import { withConnectionAuthorizations } from "../../shared/permissions";

const pool = "resource:cognito.userPool";
const client = "resource:cognito.userPoolClient";
const fallbackPool = "resource:alternate.pool";
const fallbackClient = "resource:alternate.client";
const fallbackLambda = "lambda:alternate-authorizer";

function apiGatewayFixture(studio: StudioFixture) {
  for (const model of Object.values(studio.response.snapshot.models)) {
    const base = model.targets[0]!;
    const http = { ...model.routes[0]!, id: "route:http:orders:/orders", path: "/orders", browserPath: "/api/orders", methods: ["GET"], auth: true };
    const socket = { id: "route:ws:updates:status", kind: "webSocket" as const, path: "status", target: "lambda:status", origin: 'webSocket["status"]', auth: false };
    const connect = { ...socket, id: "route:ws:updates:$connect", path: "$connect", auth: true, authorizer: "lambda:upgrade-authorizer" };
    const mount = { ...http, id: "route:service:orders:/reports/*", target: "service:reports", path: "/reports/*", browserPath: "/api/reports/*", kind: "service" as const, methods: "*" as const, auth: false };
    const routes = [http, socket, connect, mount];
    Object.assign(model, {
      cognitoAuthorizerResource: pool,
      resources: [...model.resources, ...[pool, client, fallbackPool, fallbackClient].map(id => ({ id, path: id.slice(9).split("."), kind: "member", absent: false }))],
      targets: [...model.targets,
        { ...base, ref: socket.target, id: "status", title: "Status", role: "webSocket", origins: [socket.origin] },
        { ...base, ref: connect.authorizer, id: "upgrade-authorizer", title: "Upgrade authorizer", role: "webSocketAuthorizer", origins: ['webSocket["connect"].authorizer'] },
        { ...base, ref: fallbackLambda, id: "alternate-authorizer", title: "Alternate authorizer", role: "webSocketAuthorizer", origins: ['webSocket["candidate"].authorizer'] },
      ],
      ownership: { ...model.ownership, [connect.authorizer]: { managedBy: "developer", basis: "default" }, [fallbackLambda]: { managedBy: "developer", basis: "default" } },
      routes: [...model.routes, ...routes],
      gateways: [
        ...gatewaysOf(model),
        { id: "gateway:http:orders", protocol: "http", title: "Orders API", routes: [http.id, mount.id], lanes: base.lanes, stackResource: "framework-stack:OrdersHttpApiGatewayStack", origin: 'apiGateways["orders"]', authorizerResource: pool, authorizerClient: client, authorizationEnabled: true },
        { id: "gateway:websocket:updates", protocol: "websocket", title: "Updates API", routes: [socket.id, connect.id], lanes: base.lanes, stackResource: "framework-stack:UpdatesWebSocketApiStack", origin: 'apiGateways["updates"]', authorizer: connect.authorizer, authorizationEnabled: true },
      ],
    });
  }
  for (const [id, origin] of [["gateway:http:orders", 'apiGateways["orders"]'], ["gateway:websocket:updates", 'apiGateways["updates"]']]) {
    Object.assign(studio.response.snapshot.source.entities, { [id]: { origin, key: location, value: location } });
    Object.assign(studio.response.snapshot.source.editability, { [id]: { deploy: { kind: "absent" }, authorization: { kind: "absent" }, userPoolId: { kind: "literal" }, userPoolClientId: { kind: "literal" }, authorizer: { kind: "literal" } } });
  }
  for (const id of ["route:ws:updates:$connect", "lambda:upgrade-authorizer", fallbackLambda]) {
    Object.assign(studio.response.snapshot.source.entities, { [id]: { origin: 'webSocket["connect"]', key: location, value: location } });
  }
  Object.assign(studio.response.snapshot.source, { permissionCapabilities: [
    ...[pool, fallbackPool].map(resource => ({ resource, canonicalTypes: ["aws-cognito:IUserPool"], category: "resource" })),
    ...[client, fallbackClient].map(resource => ({ resource, canonicalTypes: ["aws-cognito:IUserPoolClient"], category: "resource" })),
  ] });
}

function gatewaysFixture(studio: StudioFixture) {
  for (const model of Object.values(studio.response.snapshot.models)) {
    const base = model.targets[0]!;
    const agent = { ...base, ref: "agent:gateway-agent", id: "gateway-agent", title: "Gateway agent", kind: "agent" as const, role: "agent" as const, auth: true,
      compute: { kind: "agent" as const, auth: true, gateways: ["arithmetic"] }, environment: [{ name: "FRAMEWORK_AGENTCORE_ADAPTER", via: "agentcore" as const, value: { kind: "literal" as const, value: "Generated gateway connections: arithmetic" } }], secrets: [], routes: [] };
    const tool = { ...base, ref: "lambda:arithmetic-tool", id: "arithmetic-tool", title: "Arithmetic tool", role: "tool" as const, auth: false, routes: [] };
    const gateway = { id: "gateway:agentcore:arithmetic" as const, key: "arithmetic", title: "Arithmetic gateway", protocol: "agentcore" as const, tools: [tool.id], consumers: [agent.ref], origin: 'gateways["arithmetic"]', constructId: "Arithmetic", constructIdPinned: false, lanes: base.lanes };
    const empty = { ...gateway, id: "gateway:agentcore:empty" as const, key: "empty", title: "Empty gateway", tools: [], consumers: [], origin: 'gateways["empty"]', constructId: "Empty" };
    Object.assign(model, { targets: [...model.targets, agent, tool], gateways: [...(model.gateways ?? []), gateway, empty], edges: [...model.edges,
      { id: "agent-gateway", from: agent.ref, to: gateway.id, relation: "usesGateway", label: gateway.key, provenance: "declared" },
      { id: "gateway-tool", from: gateway.id, to: tool.ref, relation: "usesTool", label: tool.id, provenance: "declared" }], fields: { ...model.fields, [agent.ref]: [] }, deployChoices: { ...model.deployChoices, agent: { both: {local:true,cloud:true,dev:false,prod:true}, "local-only": {local:true,cloud:false,dev:false,prod:false}, "cloud-only": {local:false,cloud:true,dev:false,prod:true}, none: {local:false,cloud:false,dev:false,prod:false} } } });
    Object.assign(model, withConnectionAuthorizations(model));
  }
  for (const [id, origin] of [["agent:gateway-agent", 'agents["gateway-agent"]'], ["gateway:agentcore:arithmetic", 'gateways["arithmetic"]'], ["gateway:agentcore:empty", 'gateways["empty"]']]) {
    Object.assign(studio.response.snapshot.source.entities, { [id]: { origin, key: location, value: location } });
    Object.assign(studio.response.snapshot.source.editability, { [id]: { tools: { kind: "literal", text: '[]' }, deploy: { kind: "literal", text: '"both"' }, gateways: { kind: "literal", text: '[]' } } });
  }
}

for (const width of [1440, 390]) test(`agents select and reorder gateways through reviewed drafts at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 1000 });
  gatewaysFixture(studio);
  await studio.goto("/?select=agent%3Agateway-agent");
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  await inspector.locator("[data-inspector-disclosure] > details > summary").filter({ hasText: /^Settings$/ }).click();
  const picker = inspector.getByRole("combobox", { name: "Add gateway", exact: true });
  await picker.selectOption("empty");
  const up = inspector.getByRole("button", { name: "Move Empty gateway up", exact: true });
  await up.focus(); await up.press("Enter");
  await expect(inspector.locator("[data-slot=agent-gateway-binding-name]")).toHaveText(["Empty gateway", "Arithmetic gateway"]);
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  expect(JSON.stringify(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body)).toContain('"kind":"agentGateways","target":"agent:gateway-agent","gateways":["empty","arithmetic"]');
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await expect(inspector.locator("[data-slot=agent-gateway-binding-name]")).toHaveText(["Empty gateway", "Arithmetic gateway"]);
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(inspector.locator("[data-slot=agent-gateway-binding-name]")).toHaveText(["Arithmetic gateway"]);
  await inspector.locator("[data-inspector-disclosure] > details > summary").filter({ hasText: /^Configuration and inputs/ }).click();
  await expect(inspector).toContainText("FRAMEWORK_AGENTCORE_ADAPTER");
  await expect(inspector).toContainText("Generated by the framework from selected gateways.");
  await assertAccessible(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});

test("AgentCore gateways expose tools and independent deployment with an empty state", async ({ page, studio }) => {
  gatewaysFixture(studio);
  await studio.goto("/?select=gateway%3Aagentcore%3Aempty");
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  await expect(inspector.getByText("AgentCore Gateway", { exact: true })).toBeVisible();
  await inspector.locator("summary").filter({ hasText: /^Tools/ }).click();
  await expect(inspector).toContainText("No tools attached.");
  await inspector.getByRole("combobox", { name: "Add tool", exact: true }).selectOption("arithmetic-tool");
  await inspector.locator("summary").filter({ hasText: /^Settings/ }).click();
  await inspector.getByRole("combobox", { name: "Deploy", exact: true }).selectOption("none");
  await expect(inspector.locator("[data-slot=inspector-kind] [data-environment=prod]")).toHaveAttribute("data-enabled", "false");
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  const body = JSON.stringify(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body);
  expect(body).toContain('"kind":"gatewayTools","gateway":"gateway:agentcore:empty","tools":["arithmetic-tool"]');
  expect(body).toContain('"kind":"gatewayDeploy","gateway":"gateway:agentcore:empty","value":"none"');
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await assertAccessible(page);
});

for (const width of [1440, 390]) test(`API creator switches HTTP WebSocket and AgentCore while preserving identity at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 1000 });
  apiGatewayFixture(studio);
  await studio.goto();
  await page.getByRole("button", { name: "Add to application", exact: true }).click();
  await page.getByRole("dialog", { name: "Add to application", exact: true }).getByRole("button", { name: "API", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create API", exact: true });
  const type = dialog.getByRole("combobox", { name: "Type", exact: true });
  await expect(type).toHaveValue("http");
  const id = dialog.getByRole("textbox", { name: "Stable identifier", exact: true });
  const cognito = dialog.getByRole("combobox", { name: "Cognito user pool", exact: true });
  const review = dialog.getByRole("button", { name: "Review generated changes", exact: true });
  await id.fill("new-gateway");
  await expect(review).toBeDisabled();
  await cognito.selectOption(pool);
  await expect(review).toBeEnabled();
  await type.selectOption("websocket");
  await expect(cognito).toHaveCount(0);
  await expect(id).toHaveValue("new-gateway");
  await expect(review).toBeEnabled();
  await type.selectOption("agentcore");
  await expect(dialog.getByRole("textbox", { name: "Stable identifier", exact: true })).toHaveValue("new-gateway");
  await expect(dialog.getByRole("textbox", { name: "Implementation directory", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("textbox", { name: "Lambda tools", exact: true })).toBeVisible();
  await assertAccessible(page);
  await dialog.getByRole("button", { name: "Review generated changes", exact: true }).click();
  expect(JSON.stringify(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body)).toContain('"kind":"gateway"');
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel creation", exact: true }).click();
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});

for (const gateway of [
  { id: "gateway:http:orders", route: "route:http:orders:/orders", label: "GET /api/orders", category: "http", field: "Route path", value: "/second-order" },
  { id: "gateway:websocket:updates", route: "route:ws:updates:status", label: "status", category: "webSocket", field: "WebSocket route key", value: "second-status" },
] as const) test(`route reviews stay scoped to ${gateway.id}`, async ({ page, studio }) => {
  apiGatewayFixture(studio);
  await studio.goto(`/?select=${encodeURIComponent(gateway.id)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  if (gateway.category === "http") {
    await inspector.locator("summary").filter({ hasText: /^Settings$/ }).click();
    await expect(inspector.getByRole("button", { name: "Inspect cognito.userPool", exact: true })).toBeVisible();
  }
  await inspector.locator("summary").filter({ hasText: /^Routes/ }).click();
  const remove = inspector.getByRole("button", { name: `Remove route ${gateway.label}`, exact: true });
  await remove.click();
  await expect(inspector.getByText("Removal staged", { exact: true })).toBeVisible();
  await inspector.getByRole("button", { name: `Undo removal of ${gateway.label}`, exact: true }).click();
  await expect(inspector.getByText("Removal staged", { exact: true })).toHaveCount(0);
  await remove.click();
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  const plans = () => studio.requests.filter(request => request.path === "/api/edits/batch/plan");
  expect(JSON.stringify(plans()[0]?.body)).toContain(JSON.stringify({ kind: "removeGatewayRoute", gateway: gateway.id, route: gateway.route }));
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await inspector.getByRole("button", { name: "Add route", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create API route", exact: true });
  await expect(dialog.getByRole("combobox", { name: "Gateway", exact: true })).toHaveValue(gateway.id);
  await dialog.getByRole("textbox", { name: "Stable identifier", exact: true }).fill("second-route");
  await dialog.getByRole("textbox", { name: gateway.field, exact: true }).fill(gateway.value);
  await dialog.getByRole("button", { name: "Review generated changes", exact: true }).click();
  const creation = JSON.stringify(plans().at(-1)?.body);
  expect(creation).toContain('"kind":"route"');
  expect(creation).toContain(`"gateway":"${gateway.id}"`);
  expect(creation).toContain(`"path":"${gateway.value}"`);
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});

test("a protected gateway opens removal review with Apply disabled", async ({ page, studio }) => {
  gatewaysFixture(studio);
  const gateway = "gateway:agentcore:arithmetic";
  for (const model of Object.values(studio.response.snapshot.models)) {
    Object.assign(model, { ownership: { ...model.ownership, [gateway]: { managedBy: "framework", basis: "declared" } } });
  }
  const issue = "This gateway's declaration is protected.";
  const diagnostics = [{ severity: "error", stage: "validate", message: issue }];
  studio.reply("POST", "/api/edits/batch/plan", async route => {
    await route.fulfill({ json: {
      ...batchPlan(),
      ok: false,
      summaries: [`Remove ${gateway}`],
      removalIssues: [issue],
      preflight: {
        dev: { mode: "dev", ok: false, diagnostics },
        prod: { mode: "prod", ok: false, diagnostics },
      },
    } });
  });
  await studio.goto(`/?select=${encodeURIComponent(gateway)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const removal = inspector.locator("[data-slot=resource-removal]");
  await removal.locator("summary").click();
  await removal.getByRole("button", { name: "Review removal", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Review removal" });
  await expect(review.getByText(issue, { exact: true })).toBeVisible();
  await expect(review.getByRole("button", { name: "Apply All", exact: true })).toBeDisabled();
  expect(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({ edits: [{ kind: "removeGateway", gateway }] });
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});

for (const gateway of [
  { id: "gateway:http:orders", setting: "Cognito authorizer", link: "cognito.userPool", inactive: "Unavailable while the Cognito authorizer is off" },
  { id: "gateway:websocket:updates", setting: "Lambda authorizer", link: "Upgrade authorizer", inactive: "Handshake authorizer off" },
] as const) test(`edits scoped deployment and authorization for ${gateway.id}`, async ({ page, studio }) => {
  apiGatewayFixture(studio);
  await studio.goto(`/?select=${encodeURIComponent(gateway.id)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  await inspector.locator("summary").filter({ hasText: /^Settings$/ }).click();
  const picker = inspector.getByRole("combobox", { name: "Deploy", exact: true });
  await picker.selectOption("cloud-only");
  await expect(inspector.locator("[data-slot=inspector-kind] [data-environment=dev]")).toHaveAttribute("data-enabled", "false");
  await expect(inspector.locator("[data-slot=inspector-kind] [data-environment=prod]")).toHaveAttribute("data-enabled", "true");
  const authorizer = inspector.getByRole("switch", { name: gateway.setting, exact: true });
  await expect(authorizer).toHaveAttribute("aria-checked", "true");
  await authorizer.click();
  await expect(authorizer).toHaveAttribute("aria-checked", "false");
  // The authorizer resource stays reachable as an Inspect action while authorization is off.
  await expect(inspector.getByRole("button", { name: `Inspect ${gateway.link}`, exact: true })).toBeVisible();
  const selection = gateway.id.startsWith("gateway:http")
    ? { kind: "gatewayCognito", gateway: gateway.id, selection: { userPoolId: fallbackPool, userPoolClientId: fallbackClient } }
    : { kind: "gatewayLambdaAuthorizer", gateway: gateway.id, authorizer: fallbackLambda };
  if (selection.kind === "gatewayCognito") {
    const poolPicker = inspector.getByRole("combobox", { name: "User pool", exact: true });
    const clientPicker = inspector.getByRole("combobox", { name: "App client", exact: true });
    await expect(poolPicker).toHaveValue(pool);
    await expect(clientPicker).toHaveValue(client);
    await poolPicker.selectOption(fallbackPool);
    await clientPicker.selectOption(fallbackClient);
  } else {
    const lambdaPicker = inspector.getByRole("combobox", { name: "Authorizer Lambda", exact: true });
    await expect(lambdaPicker).toHaveValue("lambda:upgrade-authorizer");
    await expect(lambdaPicker).toHaveAccessibleDescription("Only Lambdas declared as WebSocket authorizers in the same file as $connect are eligible.");
    await lambdaPicker.selectOption(fallbackLambda);
  }
  await inspector.locator("summary").filter({ hasText: /^Routes/ }).click();
  await expect(inspector.getByText(gateway.inactive)).toBeVisible();
  await assertAccessible(page);
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Apply All", exact: true })).toBeVisible();
  expect(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({
    edits: [
      { kind: "gatewayDeploy", gateway: gateway.id, value: "cloud-only" },
      { kind: "gatewayAuthorization", gateway: gateway.id, enabled: false },
      selection,
    ],
  });
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(authorizer).toHaveAttribute("aria-checked", "true");
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});

for (const gateway of [
  "gateway:http:orders",
  "gateway:websocket:updates",
  "gateway:agentcore:arithmetic",
  "gateway:http",
]) test(`reviews removal with connections for ${gateway}`, async ({ page, studio }) => {
  if (gateway.startsWith("gateway:agentcore:")) gatewaysFixture(studio);
  else apiGatewayFixture(studio);
  await studio.goto(`/?select=${encodeURIComponent(gateway)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  const removal = inspector.locator("[data-slot=resource-removal]");
  await removal.locator("summary").click();
  await expect(removal).toHaveText(/^Remove resource\s*Apply removes the gateway and its connections from the project configuration\.\s*Review removal$/);
  await removal.getByRole("button", { name: "Review removal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Apply All", exact: true })).toBeVisible();
  expect(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({ edits: [{ kind: "removeGateway", gateway }] });
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});
