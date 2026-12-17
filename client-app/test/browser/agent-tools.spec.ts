import type { Page } from "@playwright/test";
import type { AgentGatewayCatalog } from "../../shared/agent-lab";
import type { AgentQuestion } from "../../src/agent-lab-api";
import { test, expect, assertAccessible, type StudioFixture } from "./support/test";
import { discoveryFor, NOW, overview } from "./support/scenarios";

const catalog: AgentGatewayCatalog = {
  projectKey: "task-board",
  groups: [
    { id: "map", label: "Map", tokens: 600, scope: "local", defaultEnabled: true, description: "Read declarations." },
    { id: "runtime", label: "Local runtime", tokens: 200, scope: "local", defaultEnabled: true, devOnly: true, description: "Read local observations." },
    { id: "docs", label: "AWS documentation", tokens: 120, scope: "aws", defaultEnabled: false, description: "AWS receives query text." },
    { id: "cloud", label: "Cloud reads", tokens: 230, scope: "aws", defaultEnabled: false, description: "Read stack metadata." },
  ],
  skills: [
    { name: "explain-the-project", layer: "studio", description: "Understand the project." },
    { name: "declarations", layer: "framework", description: "Learn how to declare a resource." },
    { name: "project-help", layer: "project", description: "Understand local conventions.", defaultEnabled: false },
  ],
};
const trigger = (page: Page) => page.getByRole("button", { name: "Tools and skills", exact: true });
const panel = (page: Page) => page.locator('[data-ui="agent-panel"]');
const question = (page: Page) => panel(page).getByRole("textbox", { name: "Ask the agent", exact: true });
const check = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
const ask = async (page: Page, text: string) => {
  await question(page).fill(text);
  await question(page).press("Enter");
};
const open = async (page: Page) => {
  await page.getByRole("region", { name: "Activity", exact: true }).getByRole("tab", { name: /^Agent/ }).click();
  await expect(question(page)).toBeVisible();
};

test.beforeEach(async ({ studio }) => {
  studio.reply("GET", "/api/agent-lab/status", route => route.fulfill({ json: {
    providers: [{ id: "codex", label: "Codex", available: true, detail: "Fixture provider" }], busy: false, gateway: true,
  } }));
  studio.reply("GET", "/api/agent-lab/models", route => route.fulfill({ json: { provider: "codex", source: "cli", models: [] } }));
  studio.reply("GET", "/api/agent-lab/gateway", route => route.fulfill({ json: catalog }));
});

for (const width of [1440, 390]) test(`Tool settings, streamed reads and retries stay inspectable at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 900 });
  const requests: AgentQuestion[] = [];
  studio.reply("POST", "/api/agent-lab/chat", route => {
    const question: AgentQuestion = route.request().postDataJSON();
    requests.push(question);
    expect(route.request().headers().accept).toBe("application/x-ndjson");
    const events = [
      { type: "call", id: "1", name: "load_skill", args: { name: "explain-the-project" } },
      { type: "result", id: "1", result: { provenance: "declared", data: "SKILL_CANARY" }, replayed: question.tools?.replay },
      { type: "call", id: "2", name: "overview", args: {} },
      { type: "result", id: "2", result: { provenance: "declared", data: "RESULT_CANARY" }, replayed: question.tools?.replay },
      requests.length === 1 ? { type: "error", error: "Disconnected after reading." } : { type: "answer", answer: "A grounded answer." },
    ];
    return route.fulfill({ contentType: "application/x-ndjson", body: events.map(event => JSON.stringify(event)).join("\n") });
  });
  await studio.goto("/graphql");
  await open(page);
  await trigger(page).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Tools and skills" });
  await expect(dialog).toContainText("Local · ~600 tokens");
  await expect(dialog).toContainText("AWS receives query text");
  await expect(check(page, "project-help")).not.toBeChecked();
  await expect(check(page, "Cloud reads")).toBeDisabled();
  await check(page, "Local runtime").press("Space");
  await check(page, "declarations").uncheck();
  await check(page, "AWS documentation").check();
  await assertAccessible(page);
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeFocused();
  await ask(page, "What does this project do?");
  await expect(panel(page).getByRole("alert")).toContainText("Disconnected after reading.");
  await expect(panel(page).getByText("load_skill · explain-the-project", { exact: true })).toBeVisible();
  expect(requests[0]!.tools).toEqual({ groups: ["map", "docs"], skills: ["explain-the-project"], requestId: expect.any(String) });
  await panel(page).getByRole("button", { name: "Retry with recorded reads" }).click();
  const answer = panel(page).getByRole("article", { name: "Codex answer" });
  await expect(answer).toContainText("A grounded answer.");
  expect(requests[1]).toEqual({ ...requests[0], tools: { ...requests[0]!.tools, replay: true } });
  await answer.getByText("overview · Replayed", { exact: true }).press("Enter");
  await expect(answer.getByLabel("overview arguments and result")).toContainText("RESULT_CANARY");
  await answer.getByRole("button", { name: "Retry with fresh reads" }).click();
  await expect(answer).toHaveCount(2);
  expect(requests[2]!.tools!.requestId).not.toBe(requests[0]!.tools!.requestId);
  expect(requests[2]!.tools!.replay).toBeUndefined();
  await ask(page, "And the routes?");
  await expect(answer).toHaveCount(3);
  expect(JSON.stringify(requests[3])).not.toContain("CANARY");
  expect(await panel(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await assertAccessible(page);
  await panel(page).getByRole("button", { name: "New chat" }).click();
  await panel(page).getByRole("button", { name: "Clear", exact: true }).click();
  await trigger(page).click();
  await expect(check(page, "AWS documentation")).not.toBeChecked();
  await page.reload();
  await trigger(page).click();
  await expect(check(page, "Local runtime")).not.toBeChecked();
  await expect(check(page, "declarations")).not.toBeChecked();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("CANARY");
});

for (const width of [1440, 390]) test(`Application briefs and document consent at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 900 });
  studio.reply("GET", "/api/agent-lab/gateway", route => route.fulfill({ json: { ...catalog, groups: [
    ...catalog.groups,
    { id: "application", label: "Application", tokens: 200, scope: "local", defaultEnabled: true, description: "Explain the app." },
    { id: "project-docs", label: "Project documents", tokens: 150, scope: "local", defaultEnabled: false, description: "Find project guides." },
    { id: "source", label: "Source excerpts", tokens: 120, scope: "local", defaultEnabled: false, description: "Read source excerpts." },
  ] } }));
  studio.reply("POST", "/api/agent-lab/chat", route => route.fulfill({ contentType: "application/x-ndjson", body: [
    { type: "call", id: "1", name: "project_brief", args: {} },
    { type: "result", id: "1", result: { provenance: "declared", data: { excerpt: "BRIEF_CANARY" } } },
    { type: "answer", answer: "The board helps teams track tasks." },
  ].map(event => JSON.stringify(event)).join("\n") }));
  await studio.goto("/graphql");
  await open(page);
  await trigger(page).click();
  const documents = check(page, "Project documents");
  await expect(check(page, "Application")).toBeChecked();
  await expect(documents).not.toBeChecked();
  await expect(documents).toHaveAccessibleDescription(/linked local Markdown files on your device.*selected excerpts with your provider.*this chat and selection/);
  await documents.press("Space");
  await expect(check(page, "Source excerpts")).not.toBeChecked();
  await expect(check(page, "AWS documentation")).not.toBeChecked();
  await assertAccessible(page);
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toHaveText("Tools · Docs");
  await expect(trigger(page)).toHaveAccessibleDescription(/Project documents/);
  await ask(page, "Tell me about this app");
  const answer = panel(page).getByRole("article", { name: "Codex answer" });
  await answer.getByText("project_brief", { exact: true }).press("Enter");
  await expect(answer.getByLabel("project_brief arguments and result")).toContainText("BRIEF_CANARY");
  const request = studio.requests.find(item => item.path === "/api/agent-lab/chat")!.body as AgentQuestion;
  expect(request.tools?.groups).toEqual(["map", "runtime", "application", "project-docs"]);
  await panel(page).getByRole("button", { name: "New chat" }).click();
  await panel(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(trigger(page)).toHaveText("Tools");
  await trigger(page).click();
  await expect(documents).not.toBeChecked();
  await check(page, "Application").uncheck();
  await documents.check();
  await check(page, "Source excerpts").check();
  await check(page, "AWS documentation").check();
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toHaveText("Tools · AWS · Docs · Source");
  expect(await panel(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole("group", { name: "Source environment" }).getByRole("button", { name: "Production" }).click();
  await expect(trigger(page)).toHaveText("Tools");
  await page.reload();
  await trigger(page).click();
  await expect(documents).not.toBeChecked();
  await expect(check(page, "Application")).not.toBeChecked();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("BRIEF_CANARY");
});

test("a catalog failure can be retried or bypassed by excluding context", async ({ page, studio }) => {
  let fail = true;
  studio.reply("GET", "/api/agent-lab/gateway", route => route.fulfill(fail
    ? { status: 503, json: { error: "Unavailable" } } : { json: { ...catalog, skills: [], groups: [] } }));
  studio.reply("POST", "/api/agent-lab/chat", route => route.fulfill({ json: { answer: "No tools." } }));
  await studio.goto("/graphql");
  await open(page);
  await question(page).fill("Hello.");
  await expect(panel(page).getByRole("button", { name: "Send" })).toBeDisabled();
  fail = false;
  await panel(page).getByRole("button", { name: /Tools unavailable/ }).click();
  await trigger(page).click();
  await expect(page.getByText(/No tools available/)).toBeVisible();
  await expect(page.getByText(/No skills available/)).toBeVisible();
  await page.keyboard.press("Escape");
  await panel(page).getByRole("button", { name: /^Context:/ }).click();
  await check(page, "Include Studio context").uncheck();
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toHaveCount(0);
  await question(page).press("Enter");
  await expect(panel(page).getByText("No tools.")).toBeVisible();
  expect(studio.requests.find(request => request.path === "/api/agent-lab/chat")?.body).toEqual({
    provider: "codex", messages: [{ role: "user", content: "Hello." }],
  });
});

function cloudFixture(studio: StudioFixture, fault?: "region" | "expired" | "appId" | "stage" | "tags" | "identity") {
  const appId = studio.response.snapshot.application!.appId!;
  const config = overview();
  studio.reply("GET", "/api/deploy/overview", route => route.fulfill({ json: {
    ...config,
    targets: config.targets.map(target => ({
      ...target, appId: fault === "appId" ? undefined : appId, stage: fault === "stage" ? undefined : target.mode,
    })),
  } }));
  studio.reply("GET", "/api/deploy/status", (route, url) => {
    const deployment = url.searchParams.get("deployment")!, discovery = discoveryFor(url);
    const mode = deployment.endsWith("prod") ? "prod" : "dev";
    const context = { ...discovery.context, region: fault === "region" && mode === "dev" ? "ca-central-1" : discovery.context.region };
    const observedAt = fault === "expired" ? new Date(Date.parse(NOW) - 300_000).toISOString() : NOW;
    const stacks = [{
      name: "TaskBoard", status: "CREATE_COMPLETE", health: "complete", evidence: fault === "tags" ? "output" : "tags",
      identity: { deployment, mode, contract: 2 },
    }];
    return route.fulfill({ json: { ok: true, value: { ...discovery, context, observedAt, deployment, detail: {
      name: deployment, mode, appId, stage: mode, account: fault === "identity" ? "222233334444" : context.account,
      region: context.region, stacks, contracts: [2], state: { kind: "ready" }, events: [], changeSets: [],
    } } } });
  });
}

test("only the active destination can receive a chat-scoped cloud grant", async ({ page, studio }) => {
  cloudFixture(studio);
  studio.reply("POST", "/api/agent-lab/chat", route => route.fulfill({ json: { answer: "Checked." } }));
  await studio.goto("/graphql");
  await open(page);
  await trigger(page).click();
  await expect(page.getByRole("dialog")).toContainText("browser · 123456789012 · us-east-1 · browser-dev");
  await check(page, "Cloud reads").check();
  await page.keyboard.press("Escape");
  await ask(page, "How is the development stack?");
  await expect(panel(page).getByText("Checked.")).toBeVisible();
  const request = studio.requests.find(request => request.path === "/api/agent-lab/chat")!.body as AgentQuestion;
  expect(request.tools?.cloud).toEqual({ profile: "browser", account: "123456789012", region: "us-east-1",
    deployment: "browser-dev", observedAt: expect.any(String) });
  expect(request.context).not.toContain("123456789012");
  await page.getByRole("group", { name: "Source environment" }).getByRole("button", { name: "Production" }).click();
  await trigger(page).click();
  await expect(page.getByRole("dialog")).toContainText("browser-prod");
  await expect(check(page, "Cloud reads")).not.toBeChecked();
  await expect(check(page, "Local runtime")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Replay addresses the server's original record only. Fresh reads need a new, matching grant.
  await panel(page).getByRole("button", { name: "Retry with recorded reads" }).click();
  await expect(panel(page).getByText("Checked.")).toHaveCount(2);
  await panel(page).getByRole("button", { name: "Retry with fresh reads" }).click();
  await expect(panel(page).getByText("Checked.")).toHaveCount(3);
  const [, replay, fresh] = studio.requests.filter(item => item.path === "/api/agent-lab/chat")
    .map(item => item.body as AgentQuestion);
  expect(replay).toEqual({ ...request, tools: { ...request.tools, replay: true } });
  expect(fresh!.tools!.cloud).toBeUndefined();
  expect(fresh!.tools!.groups).toEqual(["map"]);
  expect(JSON.parse(fresh!.context!).source.mode).toBe("prod");
});

test("mismatched observation details cannot authorize cloud reads", async ({ page, studio }) => {
  cloudFixture(studio, "identity");
  await studio.goto("/graphql");
  await open(page);
  await trigger(page).click();
  await expect(check(page, "Cloud reads")).toBeDisabled();
  await expect(page.getByRole("dialog")).not.toContainText("222233334444");
});

for (const [fault, reason] of [
  ["region", "AWS MCP is unavailable in the selected region"],
  ["expired", "The deployment observation is out of date"],
  ["appId", "Cloud reads require a target with an application ID and stage"],
  ["stage", "Cloud reads require a target with an application ID and stage"],
  ["tags", "Cloud reads require a matching account and tagged app stacks"],
] as const) test(`cloud reads explain ineligibility for ${fault}`, async ({ page, studio }) => {
  cloudFixture(studio, fault);
  await studio.goto("/graphql");
  await open(page);
  await trigger(page).click();
  await expect(page.getByRole("dialog")).toContainText(reason);
  await expect(check(page, "Cloud reads")).toBeDisabled();
  await expect(check(page, "Cloud reads")).not.toBeChecked();
  expect(studio.requests.some(request => request.path === "/api/agent-lab/chat")).toBe(false);
});
