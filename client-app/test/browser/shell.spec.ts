import { test, expect, assertAccessible } from "./support/test";
import { writeFile } from "node:fs/promises";
import type { JobView } from "../../shared/operations";

const destinations = [
  { name: "Map", path: "/", ready: "Search isometric map" },
  { name: "Database", path: "/database/schema", ready: "Database workspace" },
  { name: "Deploy", path: "/deploy", ready: "AWS profile" },
  { name: "Cognito", path: "/cognito/user-pools", ready: "Cognito sections" },
  { name: "Domains", path: "/domains", ready: "DNS / Domains" },
  { name: "WebSockets", path: "/websockets", ready: "WebSockets" },
] as const;

test("primary destinations preserve shared navigation and source context", async ({ page, studio }) => {
  await studio.goto();
  const navigation = page.getByRole("navigation", { name: "Views", exact: true });
  await expect(navigation.getByRole("link")).toHaveText(["Map", "Database", "Deploy", "GraphQL", "Cognito", "Domains", "WebSockets"]);
  for (const { name, path: pathname } of [...destinations, { name: "GraphQL", path: "/graphql/schema" }]) {
    await navigation.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${pathname === "/" ? "/" : pathname}$`));
    await expect(page.getByRole("group", { name: "Source environment", exact: true })).toHaveCount(1);
    await expect(navigation.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
    if (name === "Map" || name === "WebSockets") {
      await expect(page.getByRole("heading", { name, exact: true, level: 1 })).toHaveCount(1);
    }
    if (name === "GraphQL") {
      await expect(page.getByRole("heading", { name: "GraphQL", exact: true, level: 1 })).toHaveCount(1);
      await expect(page.getByRole("region", { name: "Contract chain layers", exact: true })).toBeVisible();
    }
    await studio.settle();
    expect(await page.evaluate(() => (window as unknown as { __studioBrowserEvents: { active(): number } }).__studioBrowserEvents.active())).toBe(1);
  }
  await assertAccessible(page);
});

test("legacy redirects preserve the shared inspector selection", async ({ page }) => {
  const selection = "select=lambda%3Afixture-0";
  const redirects = [
    [`/isometric?${selection}`, "/"],
    [`/database?${selection}`, "/database/schema"],
    [`/database?${selection}#status`, "/database/status"],
    [`/graphql?${selection}`, "/graphql/schema"],
    [`/cognito?${selection}`, "/cognito/user-pools"],
    [`/identity-pools?${selection}`, "/cognito/identity-pools"],
    [`/identity?${selection}`, "/cognito/identity-pools"],
  ] as const;
  for (const [legacy, destination] of redirects) {
    await page.goto(legacy);
    await expect(page).toHaveURL(url => url.pathname === destination && url.searchParams.get("select") === "lambda:fixture-0");
  }
});

test("document titles name each workspace and follow client-side history", async ({ page, studio }) => {
  studio.reply("GET", "/api/database/sql", route => route.fulfill({ json: { directory: "packages/database/sql", commands: [], history: [], targets: [], issues: [] } }));
  const titles = [
    ["/", "Map"],
    ["/database/schema", "Schema · Database"],
    ["/database/history", "History & migrations · Database"],
    ["/database/status", "Database status · Database"],
    ["/database/sql", "Saved SQL · Database"],
    ["/database/retention", "Data retention · Database"],
    ["/deploy", "Deploy"],
    ["/graphql/schema", "Schema · GraphQL"],
    ["/graphql/explorer", "Explorer · GraphQL"],
    ["/graphql/client", "Client · GraphQL"],
    ["/cognito/user-pools", "User Pools · Cognito"],
    ["/cognito/identity-pools", "Identity Pools · Cognito"],
    ["/cognito/providers", "Providers · Cognito"],
    ["/cognito/permissions", "Permissions & RBAC · Cognito"],
    ["/domains", "Domains"],
    ["/websockets", "WebSockets"],
  ] as const;
  const appTitle = `${studio.response.snapshot.application?.name} — AWS Studio`;
  for (const [pathname, title] of titles) {
    await page.goto(pathname);
    await expect(page).toHaveTitle(`${title} · ${appTitle}`);
  }
  await page.getByRole("navigation", { name: "Views", exact: true }).getByRole("link", { name: "GraphQL", exact: true }).click();
  await expect(page).toHaveTitle(`Schema · GraphQL · ${appTitle}`);
  await page.goBack();
  await expect(page).toHaveTitle(`WebSockets · ${appTitle}`);
});

test("a background job title keeps its status prefix after navigation", async ({ page, studio }) => {
  const job: JobView = {
    id: "fixture-check",
    kind: "framework-check",
    title: "Check configuration",
    params: {},
    status: "running",
    startedAt: studio.response.snapshot.generatedAt,
    lastSeq: 0,
  };
  studio.reply("GET", "/api/operations", route => route.fulfill({ json: { jobs: [job] } }));
  await page.addInitScript(() => Object.defineProperty(document, "hidden", { configurable: true, value: true }));
  const appTitle = `${studio.response.snapshot.application?.name} — AWS Studio`;
  await studio.goto("/deploy");
  await expect(page).toHaveTitle(`(1) Running · Deploy · ${appTitle}`);
  await page.getByRole("navigation", { name: "Views", exact: true }).getByRole("link", { name: "GraphQL", exact: true }).click();
  await expect(page).toHaveTitle(`(1) Running · Schema · GraphQL · ${appTitle}`);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page).toHaveTitle(`Schema · GraphQL · ${appTitle}`);
});

test("unknown URLs and selections offer recovery inside the workspace", async ({ page, studio }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  for (const [pathname, section] of [
    ["/does-not-exist", "Deploy"], ["/database/nope", "Database"], ["/cognito/nope", "Cognito"],
  ]) {
    await studio.goto(pathname);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Page not found", level: 1 })).toBeVisible();
    await expect(main).toContainText(pathname);
    await expect(main.getByRole("link", { name: "Map", exact: true })).toBeVisible();
    await expect(main.getByRole("link", { name: section, exact: true })).toBeVisible();
    await expect(page).toHaveTitle(/^Page not found · /);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole("main").getByRole("link", { name: "Cognito", exact: true }).click();
  await expect(page).toHaveURL(/\/cognito\/user-pools$/);
  await studio.goto("/?select=lambda%3Aunknown");
  await expect(page.getByText("This resource isn’t in the Development source.")).toBeVisible();
  const clear = page.getByRole("button", { name: "Clear selection", exact: true });
  await clear.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(url => url.pathname === "/" && !url.searchParams.has("select"));
  await expect(clear).toHaveCount(0);
});

for (const { name, path: pathname } of destinations) test(`baseline ${name} desktop`, async ({ page, studio }, testInfo) => {
  await studio.goto(pathname);
  if (name === "Map") await expect(page.getByRole("searchbox", { name: "Search isometric map" })).toBeVisible();
  if (name === "Database") await expect(page.getByRole("textbox", { name: "Prisma schema source" })).toBeVisible();
  if (name === "Deploy") await expect(page.getByRole("region", { name: "Machine readiness", exact: true })).toBeVisible();
  if (name === "Cognito") await expect(page.getByRole("navigation", { name: "Cognito sections" })).toBeVisible();
  if (name === "Domains") await expect(page.getByRole("heading", { name: "DNS / Domains" })).toBeVisible();
  if (name === "WebSockets") await expect(page.getByRole("button", { name: /^Connect/ }).first()).toBeVisible();
  await studio.settle();
  const metrics = await page.evaluate(() => [...document.querySelectorAll("body,header,nav,h1,h2,input,select,textarea,button")].filter(element => element.getBoundingClientRect().width && element.getBoundingClientRect().height).map(element => {
    const bounds = element.getBoundingClientRect(), style = getComputedStyle(element);
    return { tag: element.tagName, name: element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 70), x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
      font: style.font, color: style.color, background: style.backgroundColor, padding: style.padding, margin: style.margin, border: style.border, display: style.display, gap: style.gap };
  }));
  await writeFile(testInfo.outputPath("layout-metrics.json"), JSON.stringify(metrics, null, 2));
  await expect(page).toHaveScreenshot(`${name.toLowerCase()}-desktop.png`, { fullPage: true });
});

test("narrow navigation wraps without horizontal document overflow and reveals keyboard focus", async ({ page, studio }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await studio.goto();
  const nav = page.getByRole("navigation", { name: "Views", exact: true });
  await nav.getByRole("link", { name: "WebSockets", exact: true }).focus();
  await expect(nav.getByRole("link", { name: "WebSockets", exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page).toHaveScreenshot("map-320.png", { fullPage: true });
});

test("loading and error recovery are contained and keyboard actionable", async ({ page, studio }) => {
  let failed = true;
  studio.reply("GET", "/api/snapshot", route => route.fulfill(failed ? { status: 500, json: { error: "Fixture snapshot unavailable" } } : { json: studio.response }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Fixture snapshot unavailable");
  expect(await page.locator("body").evaluate(element => element.getBoundingClientRect().y)).toBe(0);
  failed = false;
  await page.getByRole("button", { name: "Try again", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("navigation", { name: "Views", exact: true })).toBeVisible();
});

test("shell and map accessibility", async ({ page, studio }) => {
  await studio.goto();
  await assertAccessible(page);
});

test("initial loading remains visible until a snapshot arrives", async ({ page, studio }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  studio.reply("GET", "/api/snapshot", async route => { await pending; await route.fulfill({ json: studio.response }); });
  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("Evaluating the repository");
  release();
  await expect(page.getByRole("navigation", { name: "Views", exact: true })).toBeVisible();
});

for (const width of [1440, 390]) test(`initial Deploy loading keeps the document anchored at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 900 });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  studio.reply("GET", "/api/snapshot", async route => {
    await pending;
    await route.fulfill({ json: studio.response });
  });
  await page.goto("/deploy");
  await expect(page.getByRole("status")).toContainText("Evaluating the repository");
  const bounds = () => page.evaluate(() => ({
    body: document.body.getBoundingClientRect().toJSON(),
    root: document.getElementById("root")!.getBoundingClientRect().toJSON(),
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
  const loading = await bounds();
  expect(loading.body.y).toBe(0);
  expect(loading.root.y).toBe(0);
  expect(loading.overflow).toBe(false);
  release();
  await expect(page.getByRole("navigation", { name: "Views", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^browser-dev/ })).toBeVisible();
  expect(await bounds()).toEqual(loading);
});

test("empty graph retains source navigation and a contained explanation", async ({ page, studio }) => {
  Object.assign(studio.response.snapshot.models.dev, { targets: [], resources: [], routes: [], edges: [] });
  await studio.goto();
  await expect(page.getByText(/The development graph did not load/)).toBeVisible();
  await page.getByRole("group", { name: "Source environment" }).getByRole("button", { name: "Production" }).click();
  await expect(page.getByRole("searchbox", { name: "Search isometric map" })).toBeVisible();
});
