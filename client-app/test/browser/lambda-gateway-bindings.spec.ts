import { gatewaysOf } from "../../shared/gateways";
import type { ModelRoute, OwnershipFacts } from "../../shared/model";
import { location } from "./support/scenarios";
import { assertAccessible, expect, test, type StudioFixture } from "./support/test";

const httpLambda = "lambda:fixture-0";
const wsLambda = "lambda:notify";
const toolLambda = "lambda:calculate";
const httpRoute = "route:http:orders:/orders";
const wsRoute = "route:ws:updates:notify";
const ownership: OwnershipFacts = { managedBy: "developer", basis: "default" };

function fixtures(studio: StudioFixture) {
  for (const model of Object.values(studio.response.snapshot.models)) {
    const base = model.targets.find(item => item.ref === httpLambda)!;
    const http: ModelRoute = { id: httpRoute, kind: "http", path: "/orders", browserPath: "/__gateway/orders/orders", target: httpLambda,
      auth: false, methods: ["POST"], gateway: "gateway:http:orders", origin: 'http["/orders"]' };
    const websocket: ModelRoute = { id: wsRoute, kind: "webSocket", path: "notify", target: wsLambda,
      auth: false, gateway: "gateway:websocket:updates", origin: 'webSocket["notify"]' };
    const gateways = [
      { id: "gateway:http:orders", protocol: "http", title: "Orders API", origin: 'apiGateways["orders"]', routes: [http.id], stackResource: "framework-stack:Orders", lanes: base.lanes },
      { id: "gateway:websocket:updates", protocol: "websocket", title: "Updates API", origin: 'apiGateways["updates"]', routes: [websocket.id], stackResource: "framework-stack:Updates", lanes: base.lanes },
      { id: "gateway:agentcore:tools", protocol: "agentcore", title: "Tools gateway", origin: 'gateways["tools"]', key: "tools", tools: ["calculate", "round"], consumers: [], constructId: "Tools", constructIdPinned: false, lanes: base.lanes },
      { id: "gateway:agentcore:empty", protocol: "agentcore", title: "Empty gateway", origin: 'gateways["empty"]', key: "empty", tools: [], consumers: [], constructId: "Empty", constructIdPinned: false, lanes: base.lanes },
    ] as const;
    Object.assign(model, {
      gateways: [...gatewaysOf(model), ...gateways],
      targets: [...model.targets,
        { ...base, ref: wsLambda, id: "notify", role: "webSocket", title: "Notify", origins: [websocket.origin] },
        { ...base, ref: toolLambda, id: "calculate", role: "tool", title: "Calculate", origins: ['tools["calculate"]'] }],
      routes: [...model.routes, http, websocket],
      ownership: { ...model.ownership, ...Object.fromEntries([...gateways.map(gateway => gateway.id), httpLambda, wsLambda, toolLambda, http.id, websocket.id].map(id => [id, ownership])) },
    });
    for (const { id, origin } of gateways) Object.assign(studio.response.snapshot.source.entities, { [id]: { origin, key: location, value: location } });
    Object.assign(studio.response.snapshot.source.entities, { [wsLambda]: { origin: websocket.origin, key: location, value: location } });
  }
}

for (const scenario of [
  { lambda: httpLambda, gateway: "gateway:http:orders", title: "Orders API", route: httpRoute, label: "POST /__gateway/orders/orders", category: "http", field: "Route path", next: "/new-orders", width: 1440 },
  { lambda: wsLambda, gateway: "gateway:websocket:updates", title: "Updates API", route: wsRoute, label: "notify", category: "webSocket", field: "WebSocket route key", next: "notifyMore", width: 390 },
] as const) test(`${scenario.category} Lambda settings navigate and edit its scoped gateway bindings`, async ({ page, studio }) => {
  await page.setViewportSize({ width: scenario.width, height: 1000 });
  fixtures(studio);
  await studio.goto(`/?select=${encodeURIComponent(scenario.lambda)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  const settings = inspector.locator("summary").filter({ hasText: /^Settings$/ });
  await settings.click();
  const bindings = inspector.locator("[data-slot=lambda-gateway-bindings]");
  await bindings.getByRole("button", { name: scenario.title, exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("select") === scenario.gateway);
  await page.goBack();
  await expect(page).toHaveURL(url => url.searchParams.get("select") === scenario.lambda);
  await expect(bindings).toBeVisible();

  const remove = bindings.getByRole("button", { name: `Remove route ${scenario.label} on ${scenario.title}`, exact: true });
  await remove.click();
  await expect(bindings.getByRole("status")).toHaveText("Removal staged");
  await bindings.getByRole("button", { name: `Undo removal of ${scenario.label} on ${scenario.title}`, exact: true }).click();
  await expect(bindings.getByRole("status")).toHaveCount(0);
  await remove.click();
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  const plans = () => studio.requests.filter(request => request.path === "/api/edits/batch/plan");
  expect(plans().at(-1)?.body).toMatchObject({ edits: [{ kind: "removeGatewayRoute", gateway: scenario.gateway, route: scenario.route }] });
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();

  const add = bindings.getByRole("combobox", { name: "Add gateway", exact: true });
  await expect(add.getByRole("option").last()).toHaveAttribute("value", scenario.gateway);
  await expect(add.getByRole("option")).toHaveCount(2);
  await add.selectOption(scenario.gateway);
  const dialog = page.getByRole("dialog", { name: "Create API route", exact: true });
  await expect(dialog.getByRole("combobox", { name: "Gateway", exact: true })).toHaveValue(scenario.gateway);
  await expect(dialog.getByRole("combobox", { name: "Existing compatible function (optional)", exact: true })).toHaveValue(scenario.lambda);
  await dialog.getByRole("textbox", { name: scenario.field, exact: true }).fill(scenario.next);
  await dialog.getByRole("button", { name: "Review generated changes", exact: true }).click();
  expect(plans().at(-1)?.body).toMatchObject({ edits: [{ kind: "create", request: { kind: "route", category: scenario.category, gateway: scenario.gateway, existingTarget: scenario.lambda, path: scenario.next } }] });
  await page.getByRole("button", { name: "Back to Editing", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel creation", exact: true }).click();
  await assertAccessible(page);
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});

test("a tool Lambda edits the same gateway membership from its Settings", async ({ page, studio }) => {
  fixtures(studio);
  await studio.goto(`/?select=${encodeURIComponent(toolLambda)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector", exact: true });
  await inspector.locator("summary").filter({ hasText: /^Settings$/ }).click();
  const bindings = inspector.locator("[data-slot=lambda-gateway-bindings]");
  await bindings.getByRole("combobox", { name: "Add gateway", exact: true }).selectOption("gateway:agentcore:empty");
  await expect(bindings.getByText("Attachment staged", { exact: true })).toBeVisible();
  await bindings.getByRole("button", { name: "Remove gateway Tools gateway", exact: true }).click();
  await expect(bindings.getByText("Removal staged", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  expect(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({ edits: [
    { kind: "gatewayTools", gateway: "gateway:agentcore:empty", tools: ["calculate"] },
    { kind: "gatewayTools", gateway: "gateway:agentcore:tools", tools: ["round"] },
  ] });
  expect(studio.requests.filter(request => /apply$/.test(request.path))).toHaveLength(0);
});
