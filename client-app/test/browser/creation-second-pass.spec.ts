import { test, expect, assertAccessible } from "./support/test";
import { gatewaysOf } from "../../shared/gateways";

const creators = ["Function", "Stack", "VPC", "Workflow", "Container service", "Container task", "API", "Agent", "Input parameter or secret", "Authentication provider"] as const;

test("Custom Resource creation exposes lifecycle switches only in Production", async ({ page, studio }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await studio.goto();
  const source = page.getByRole("group", { name: "Source environment", exact: true });
  const dialog = page.getByRole("dialog", { name: "Create function", exact: true });
  const start = async () => {
    await page.getByRole("button", { name: "Add to application", exact: true }).click();
    await page.getByRole("dialog", { name: "Add to application", exact: true }).getByRole("button", { name: "Function", exact: true }).click();
    await dialog.getByRole("combobox", { name: "Function category", exact: true }).selectOption("customResource");
    await expect(dialog.getByRole("combobox", { name: "Gateway (optional)", exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("switch", { name: "Local replay", exact: true })).toHaveCount(0);
  };
  const postCreate = dialog.getByRole("switch", { name: "Post create", exact: true });
  await start();
  await expect(postCreate).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel creation", exact: true }).click();
  await source.getByRole("button", { name: "Production", exact: true }).click();
  await start();
  await expect(postCreate).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByRole("switch", { name: "Post modify", exact: true })).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByRole("switch", { name: "Pre delete", exact: true })).toHaveAttribute("aria-checked", "false");
  await postCreate.focus();
  await postCreate.press("Space");
  await expect(postCreate).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("textbox", { name: "Stable identifier", exact: true }).fill("stack-lifecycle");
  await assertAccessible(page);
  await dialog.getByRole("button", { name: "Review generated changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Back to Editing", exact: true })).toBeVisible();
  expect(studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({
    edits: [{ kind: "create", request: { id: "stack-lifecycle", category: "customResource", postCreate: true, postModify: false, preDelete: false } }],
  });
});

for (const width of [1440, 390]) test(`event creation defaults to replay and preserves the synchronous choice with keyboard input at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 1000 });
  for (const model of Object.values(studio.response.snapshot.models)) {
    const gateways = gatewaysOf(model);
    const http = gateways.find(gateway => gateway.protocol === "http")!;
    Object.assign(model, { gateways: [...gateways, { ...http, id: "gateway:http:reports", title: "Reports API", routes: [], origin: 'apiGateways["reports"]' }] });
  }
  await studio.goto();
  await page.getByRole("button", { name: "Add to application", exact: true }).click();
  const chooser = page.getByRole("dialog", { name: "Add to application", exact: true });
  await expect(chooser.getByRole("button", { name: "Agent tool", exact: true })).toHaveCount(0);
  await chooser.getByRole("button", { name: "Function", exact: true }).click();
  const dialog = page.locator("dialog[open]"), replay = dialog.getByRole("switch", { name: "Local replay", exact: true });
  await expect(replay).toHaveAttribute("aria-checked", "true");
  await replay.focus(); await replay.press("Space");
  await expect(replay).toHaveAttribute("aria-checked", "false");
  const category = dialog.getByRole("combobox", { name: "Function category", exact: true });
  const review = dialog.getByRole("button", { name: "Review generated changes", exact: true });
  await expect(dialog.locator("select, input, [role=switch]").first()).toHaveAttribute("id", (await category.getAttribute("id"))!);
  await dialog.getByRole("textbox", { name: "Stable identifier", exact: true }).fill("gateway-function");
  await category.selectOption("http");
  await expect(replay).toHaveCount(0);
  const gateway = dialog.getByRole("combobox", { name: "Gateway (optional)", exact: true });
  const path = dialog.getByRole("textbox", { name: "Route path", exact: true });
  await expect(gateway.locator("option")).toHaveCount(3);
  await expect(gateway).toHaveValue("");
  await expect(path).toHaveCount(0);
  await expect(review).toBeEnabled();
  await gateway.selectOption("gateway:http");
  await expect(path).toBeVisible();
  await expect(review).toBeDisabled();
  await path.fill("/gateway-function");
  await expect(review).toBeEnabled();
  await category.selectOption("tool");
  await expect(dialog.getByRole("heading", { name: "Create function", exact: true })).toBeVisible();
  await expect(dialog.getByRole("switch", { name: "Act as the signed-in user", exact: true })).toBeVisible();
  await expect(gateway.locator("option")).toHaveCount(1);
  await category.selectOption("http");
  await expect(gateway).toHaveValue("gateway:http");
  await expect(path).toHaveValue("/gateway-function");
  await category.selectOption("event");
  await expect(replay).toHaveAttribute("aria-checked", "false");
  await category.selectOption("webSocket");
  await expect(gateway.locator("option")).toHaveCount(1);
  await expect(dialog.getByRole("textbox", { name: "WebSocket route key", exact: true })).toHaveCount(0);
  await expect(review).toBeEnabled();
  await review.click();
  const backToEditing = page.getByRole("button", { name: "Back to Editing", exact: true });
  await backToEditing.click();
  await category.selectOption("http");
  await gateway.selectOption("gateway:http:reports");
  await dialog.getByRole("textbox", { name: "Stable identifier", exact: true }).fill("reports-function");
  await expect(path).toHaveValue("");
  await expect(review).toBeDisabled();
  await path.fill("/reports");
  await assertAccessible(page);
  await review.click();
  await backToEditing.click();
  await dialog.getByRole("button", { name: "Cancel creation", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const writes = studio.requests.filter(request => request.method !== "GET");
  expect(writes.map(request => request.path)).toEqual(["/api/edits/batch/plan", "/api/edits/batch/plan"]);
  expect(writes[0]?.body).toMatchObject({ edits: [{ kind: "create", request: { kind: "function", category: "webSocket", gateway: "", path: "" } }] });
  expect(writes[1]?.body).toMatchObject({ edits: [{ kind: "create", request: { kind: "function", category: "http", gateway: "gateway:http:reports", path: "/reports" } }] });
});

for (const width of [1440, 390]) test(`all creation forms accept pointer input and keep expanded settings bounded at ${width}px`, async ({ page, studio }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height: 1000 });
  await studio.goto();
  for (const creator of creators) {
    await page.getByRole("button", { name: "Add to application", exact: true }).click();
    await page.getByRole("dialog", { name: "Add to application", exact: true }).getByRole("button", { name: creator, exact: true }).click();
    const dialog = page.locator("dialog[open]");
    const identifier = dialog.getByRole("textbox", { name: "Stable identifier", exact: true });
    // A real pointer click catches inherited pointer-events:none; fill alone would not.
    await identifier.click();
    await identifier.fill("second-pass-example");
    await expect(identifier).toBeFocused();
    while (await dialog.locator("details:visible:not([open]) > summary").count()) await dialog.locator("details:visible:not([open]) > summary").first().click();
    const branching = dialog.locator('select').filter({ has: page.locator('option[value="http"], option[value="identity-pool"], option[value="saml"], option[value="model"], option[value="existing"]') });
    const branchIds = await branching.evaluateAll(selects => selects.map(select => select.id));
    for (const id of branchIds) {
      const select = dialog.locator(`[id="${id}"]`);
      if (!await select.count()) continue;
      const values = await select.locator("option:not(:disabled)").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
      for (const value of values) { await select.selectOption(value); await expect(select).toHaveValue(value); }
    }
    if (creator === "Input parameter or secret") {
      const secret = dialog.getByRole("switch", { name: "Secret", exact: true });
      await secret.click(); await expect(secret).toHaveAttribute("aria-checked", "true");
      await secret.click(); await expect(secret).toHaveAttribute("aria-checked", "false");
    }
    const metrics = await dialog.evaluate(root => {
      const bounds = root.getBoundingClientRect();
      const controls = [...root.querySelectorAll<HTMLElement>("input, select, textarea, button")].filter(el => el.checkVisibility()).map(el => {
        const box = el.getBoundingClientRect();
        return { label: el.getAttribute("aria-label") ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent, left: box.left - bounds.left, right: box.right - bounds.right, width: box.width };
      });
      return { width: bounds.width, viewport: innerWidth, pointer: getComputedStyle(root).pointerEvents, controls };
    });
    expect(metrics.pointer).toBe("auto");
    expect(metrics.width).toBeLessThanOrEqual(width);
    for (const control of metrics.controls) {
      expect(control.left, `${creator}: ${control.label} left edge`).toBeGreaterThanOrEqual(0);
      expect(control.right, `${creator}: ${control.label} right edge`).toBeLessThanOrEqual(1);
      expect(control.width, `${creator}: ${control.label} width`).toBeGreaterThan(10);
    }
    await testInfo.attach(`${creator}-${width}-geometry`, { body: JSON.stringify(metrics, null, 2), contentType: "application/json" });
    const body = dialog.locator(":scope > div");
    const extent = await body.evaluate(el => ({ height: el.clientHeight, total: el.scrollHeight }));
    for (let top = 0, frame = 0; top < extent.total; top += Math.max(200, extent.height - 80), frame++) {
      await body.evaluate((el, top) => { el.scrollTop = top; }, top);
      await testInfo.attach(`${creator}-${width}-${frame}`, { body: await dialog.screenshot(), contentType: "image/png" });
      if (top + extent.height >= extent.total) break;
    }
    await dialog.getByRole("button", { name: "Cancel creation", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(studio.requests.filter(request => request.method !== "GET")).toEqual([]);
});
