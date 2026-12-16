import { workflowLogModel } from "../support/development-logs";
import { installLocalRuntime, localRuntimeView } from "./support/local-runtime";
import { assertAccessible, expect, test, type StudioFixture } from "./support/test";

const target = "workflow:fixture-workflow";
const disabledTarget = "workflow:local-disabled";
const endpoint = "/api/workflows/run";

function installWorkflow(studio: StudioFixture) {
  const { models } = studio.response.snapshot;
  for (const model of [models.dev, models.prod]) {
    const withWorkflow = workflowLogModel(model);
    const workflow = withWorkflow.workflows[0]!;
    const owner = withWorkflow.targets.find(item => item.ref === workflow.ref)!;
    Object.assign(model, withWorkflow, {
      targets: [...withWorkflow.targets, { ...owner, id: "local-disabled", ref: disabledTarget,
        title: "Disabled workflow", constructId: "DisabledWorkflow", lanes: { ...owner.lanes, local: false } }],
      workflows: [...withWorkflow.workflows, { ...workflow, id: "local-disabled", ref: disabledTarget }],
    });
  }
}

test("the workflow hover action validates input and starts a single local execution", async ({ page, studio }, testInfo) => {
  installWorkflow(studio);
  const runtime = installLocalRuntime(studio);
  runtime.set(localRuntimeView("ready"));
  const submissions = () => studio.requests.filter(request => request.path === endpoint).map(request => request.body);
  let finish!: () => void;
  const running = new Promise<void>(resolve => { finish = resolve; });
  studio.reply("POST", endpoint, async route => {
    await running;
    return route.fulfill({ status: 202, json: { executionId: "fixture-execution" } });
  });
  await studio.goto();
  await expect(page.locator("[data-ui=compose-preview]")).toHaveAttribute("data-scene", "running");
  const point = await page.evaluate((id) => {
    const landscape = (window as unknown as { __studioLandscape: {
      screenOf(id: string): { building: { x: number; y: number }; card?: { x: number; y: number } };
    } }).__studioLandscape;
    const resource = landscape.screenOf(id);
    const { x, y } = resource.card ?? resource.building;
    const canvas = document.querySelector("canvas")!.getBoundingClientRect();
    return { x: x + canvas.left, y: y + canvas.top };
  }, target);
  await page.mouse.move(point.x, point.y);
  const preview = page.locator("[data-map-tooltip]").filter({ hasText: "fixture-workflow" });
  await preview.getByRole("button", { name: "Invoke", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Invoke workflow", exact: true });
  const input = dialog.getByRole("textbox", { name: "JSON input" });
  const submit = dialog.getByRole("button", { name: "Invoke", exact: true });
  await expect(input).toHaveValue("{}");
  await expect(input).toBeFocused();
  await assertAccessible(page);
  await input.fill("{");
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText(/JSON/i);
  expect(submissions()).toEqual([]);

  await input.fill('{"items":[1,true]}');
  try {
    await submit.click();
    await expect.poll(submissions).toEqual([
      { mode: "dev", revision: studio.response.snapshot.revision, target, input: { items: [1, true] } },
    ]);
    await expect(dialog.getByRole("button", { name: /invoke|starting/i })).toBeDisabled();
  } finally { finish(); }
  await expect(dialog).toContainText(/Execution started/i);
  await expect(dialog).toContainText("fixture-execution");
  await page.screenshot({ path: testInfo.outputPath("workflow-invocation.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("the workflow action is keyboard accessible on a narrow map and requires a ready Development runtime", async ({ page, studio }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installWorkflow(studio);
  const runtime = installLocalRuntime(studio);
  const entity = page.locator(`button[data-hover-id="${target}"]`);
  const preview = page.locator("[data-map-tooltip]").filter({ hasText: "fixture-workflow" });
  const invoke = preview.getByRole("button", { name: "Invoke", exact: true });
  const source = page.getByRole("group", { name: "Source environment", exact: true });
  studio.reply("POST", endpoint, route => route.fulfill({ status: 409, json: { error: "The local runner needs a restart." } }));
  await studio.goto();
  await entity.focus();
  await expect(preview).toBeVisible();
  await expect(invoke).toHaveCount(0);

  await runtime.publish(localRuntimeView("ready"));
  await expect(page.locator("[data-ui=compose-preview]")).toHaveAttribute("data-scene", "running");
  await expect(invoke).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(invoke).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Invoke workflow", exact: true });
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds).toBeTruthy();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
  await dialog.getByRole("button", { name: "Invoke", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("The local runner needs a restart.");
  await page.screenshot({ path: testInfo.outputPath("workflow-invocation-error.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await source.getByRole("button", { name: "Production", exact: true }).click();
  await entity.focus();
  await expect(preview).toBeVisible();
  await expect(invoke).toHaveCount(0);

  await source.getByRole("button", { name: "Development", exact: true }).click();
  await expect(page.locator("[data-ui=compose-preview]")).toHaveAttribute("data-scene", "running");
  await page.locator(`button[data-hover-id="${disabledTarget}"]`).focus();
  const disabledPreview = page.locator("[data-map-tooltip]").filter({ hasText: "local-disabled" });
  await expect(disabledPreview).toBeVisible();
  await expect(disabledPreview.getByRole("button", { name: "Invoke", exact: true })).toHaveCount(0);
  expect(studio.requests.filter(request => request.path === endpoint).map(request => request.body)).toEqual([
    { mode: "dev", revision: "browser-revision", target, input: {} },
  ]);
});
