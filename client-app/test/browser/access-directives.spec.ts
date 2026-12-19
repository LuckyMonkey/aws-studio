import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { parse } from "@prisma/orm-framework/psl-parser/syntax";
import { test, expect, type StudioFixture } from "./support/test";
import { workbenchSource } from "./support/scenarios";
import { parseDeclaredSchema } from "../../server/database";
import { accessFixture } from "../support/access-fixture";
import { graphqlWorkspaceFixture } from "../support/graphql-workspace";
import { accessDiagnostics } from "../../src/views/prisma-access-language";
const modules = undefined;
import { readClientAccess } from "aws-studio/database/client-access";

/** A standalone generic schema exercises access editing without adopting a policy. */
const contract = accessFixture;
const evidence = path.resolve(__dirname, "../../../output/playwright/access-editor");

// CodeMirror measures pointer dwell with Date.now() and schedules it with timers.
test.use({ fixedClock: false });

function serve(studio: StudioFixture, initial = contract) {
  const saved = workbenchSource(), schema = parseDeclaredSchema(initial);
  let draft = initial;
  studio.reply("GET", "/api/database/workbench/source", (route) => route.fulfill({ json: { ...saved, source: initial, accessModules: modules, revision: schema.hash, validation: { ...saved.validation, sourceHash: schema.hash, schema } } }));
  studio.reply("POST", "/api/database/workbench/validate", (route) => {
    draft = route.request().postDataJSON().source as string;
    const diagnostics = accessDiagnostics(draft, readClientAccess(draft, modules).problems);
    const valid = parse(draft, "contract.prisma").diagnostics.length === 0 && diagnostics.length === 0;
    return route.fulfill({ json: { ...saved.validation, sourceHash: draft, valid, schema: parseDeclaredSchema(draft), diagnostics } });
  });
  return () => draft;
}

async function openSchema(page: Page, studio: StudioFixture, width: number) {
  await page.setViewportSize({ width, height: 1000 });
  await studio.goto("/database/schema");
  const editor = page.getByRole("textbox", { name: "Prisma schema source" });
  await expect(editor).toBeVisible();
  return editor;
}

async function jumpTo(page: Page, symbol: string) {
  await page.getByRole("combobox", { name: "Jump to model or enum" }).selectOption(symbol);
}

/** The colours a reader sees on one directive after syntax highlighting settles. */
function directiveColours(line: Locator) {
  return line.evaluate((element) => {
    const colours = new Set<string>();
    for (const category of ["identity", "role", "path", "keyword"]) {
      let token = element.querySelector(`.cm-access-${category}`);
      if (!token) continue;
      while (token.firstElementChild) token = token.firstElementChild;
      colours.add(getComputedStyle(token).color);
    }
    return colours.size;
  });
}

function pill(page: Page, target: string, rule: string) {
  return page.getByRole("button", { name: `Access for ${target}: ${rule}`, exact: true });
}

async function revealRule(page: Page, target: string, rule: string) {
  const badge = pill(page, target, rule);
  const line = await badge.getAttribute("data-access-line");
  await badge.click();
  const popup = page.getByRole("dialog", { name: `Access for ${target}`, exact: true });
  await popup.getByRole("button", { name: `Show line ${line} in source`, exact: true }).click();
  await expect(popup).toHaveCount(0);
  return page.locator(".cm-line", { hasText: `/// @access(${rule})` });
}

function screenshot(page: Page, name: string) {
  mkdirSync(evidence, { recursive: true });
  return page.screenshot({ path: path.join(evidence, `${test.info().project.name}-${name}.png`) });
}

for (const width of [1440, 390]) {
  test(`pills preserve model scope and inline enum rules at ${width}px`, async ({ page, studio }) => {
    serve(studio);
    await openSchema(page, studio, width);
    await jumpTo(page, "TeamInvitation");
    const rule = "read: email == auth.email || team.inviteMembers";
    await expect(pill(page, "TeamInvitation", rule)).toBeVisible();
    const chip = page.locator('.cm-access-scope-chip[data-access-model="TeamInvitation"]');
    await expect(chip).toHaveText("owner · email · Team inviteMembers");
    await expect(chip.locator(".cm-access-scope-dot")).toHaveCount(2);
    await expect(page.locator(".cm-line.cm-access-rail", { hasText: "model TeamInvitation {" })).toHaveAttribute("data-access-rail", "identity role");
    await expect(page.locator(".cm-line", { hasText: "/// @access(read: email == auth.email" })).toHaveCount(0);
    await screenshot(page, `${width}-invitation-pills`);
    const line = await revealRule(page, "TeamInvitation", rule);
    await expect.poll(() => directiveColours(line)).toBe(4);
    await expect(line.locator(".cm-access-path", { hasText: "team" })).toBeVisible();
    await expect(line.locator(".cm-access-role", { hasText: "inviteMembers" })).toBeVisible();
    await jumpTo(page, "ProjectRole");
    // A jump shows the declaration's rows above it, starting with read.
    await expect(pill(page, "ProjectRole", "read: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR, READONLY]")).toBeInViewport();
    await expect(pill(page, "ProjectRole", "uploadFiles: [OWNER, ADMIN, MANAGER]")).toBeVisible();
    const owner = pill(page, "ProjectRole.OWNER", "protected");
    await expect(owner).toHaveClass(/cm-access-annotation/);
    await expect(page.locator(".cm-line", { has: owner })).toContainText('OWNER       = "OWNER"');
    await expect(page.locator(".cm-line", { hasText: 'ADMIN       = "ADMIN"' }).locator(".cm-access-annotation")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Role permissions for ProjectRole" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await screenshot(page, `${width}-membership-pills`);
    await owner.click();
    const popup = page.getByRole("dialog", { name: "Access for ProjectRole.OWNER" });
    await expect(popup.locator('[data-ui="access-rule-outcome"]')).toHaveText("Clients can’t assign or replace this value.");
    await expect(popup.getByLabel("Access expression")).toHaveCount(0);
    await popup.getByRole("button", { name: "Configure access", exact: true }).click();
    await expect(popup.locator('[data-ui="access-rule-outcome"]')).toHaveText("Clients can’t assign or replace this value.");
    await expect(popup.getByRole("button", { name: "Add a rule", exact: true })).toBeVisible();
    const expression = popup.getByLabel("Access expression");
    await expect(expression).toHaveValue("protected");
    await expect(expression).toBeInViewport();
    await popup.getByRole("button", { name: "Add a rule", exact: true }).press("Enter");
    await expect(popup.getByText("New rule", { exact: true })).toBeVisible();
    await expect(expression).toHaveValue("");
    await popup.getByRole("button", { name: "Edit existing rule", exact: true }).press("Enter");
    await expect(popup.getByText("New rule", { exact: true })).toHaveCount(0);
    await expect(expression).toHaveValue("protected");
  });
}

test("a role value's annotation starts in one column after the enum's widest value", async ({ page, studio }) => {
  serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "ProjectRole");
  const owner = pill(page, "ProjectRole.OWNER", "protected");
  const widest = page.locator(".cm-line", { hasText: 'CONTRIBUTOR = "CONTRIBUTOR"' });
  const columns = await page.evaluate(([annotation, line]) => {
    const text = annotation!.querySelector("span")!.getBoundingClientRect().left;
    const range = document.createRange();
    range.selectNodeContents(line!);
    const content = line!.getBoundingClientRect().left + parseFloat(getComputedStyle(line!).paddingLeft);
    const ch = range.getBoundingClientRect().width / line!.textContent!.length;
    return { column: (text - content) / ch, widest: line!.textContent!.trimEnd().length };
  }, [await owner.elementHandle(), await widest.elementHandle()] as const);
  expect(Math.abs(columns.column - (columns.widest + 2))).toBeLessThan(0.5);
});

test("a caret directly after a pill shows the rule's source, and leaving folds it again", async ({ page, studio }) => {
  serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "TeamMember");
  const rule = "write: team.changeMemberRoles && !isMe(userId) && membershipStatus == ACTIVE";
  await expect(pill(page, "TeamMember.role", rule)).toBeVisible();
  const field = page.locator(".cm-line", { has: pill(page, "TeamMember.role", rule) });
  await field.click({ position: { x: 24, y: 8 } });
  await expect(pill(page, "TeamMember.role", rule)).toBeVisible();
  await page.keyboard.press("End");
  await expect(pill(page, "TeamMember.role", rule)).toHaveCount(0);
  await expect(page.locator(".cm-line", { hasText: `/// @access(${rule})` })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await expect(pill(page, "TeamMember.role", rule)).toBeVisible();
});

test("hovering raw policy tokens explains the compiled rule", async ({ page, studio }) => {
  serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "TeamInvitation");
  const raw = await revealRule(page, "TeamInvitation", "create: team.inviteMembers && email != auth.email");
  const token = raw.locator(".cm-access-role", { hasText: "inviteMembers" });
  // CodeMirror replaces its unhighlighted text node after the jump.
  await token.locator(".prisma-token-comment").hover();
  const card = page.locator(".cm-access-hover");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-category", "role");
  await expect(card).toContainText("inviteMembers in that Team");
  await expect(card).toContainText("OWNER, ADMIN");
});

test("a shared billing rule links both the model and the field to one source declaration", async ({ page, studio }) => {
  serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "User");
  await page.locator('.cm-access-scope-chip[data-access-model="User"]').click();
  const inspector = page.getByRole("region", { name: "Prisma access inspector" });
  const groups = inspector.getByRole("region", { name: "Grouped field rules" });
  const billingRule = groups.getByRole("listitem").filter({ hasText: "privateStatus" });
  await expect(billingRule).toContainText("read: isMe(id), readonly");
  const sourceLink = billingRule.getByRole("button", { name: /^Show line \d+ in source$/ });
  const sourceLinkName = (await sourceLink.getAttribute("aria-label"))!;
  await sourceLink.click();

  await expect(inspector).toHaveCount(0);
  await page.locator(".cm-access-column").filter({ hasText: /^privateStatus$/ }).click();
  await page.keyboard.press("F12");
  await expect(page.locator(".cm-activeLine")).toContainText("PrivateStatus @default(INACTIVE)");
  await page.keyboard.press("Control+.");
  await expect(inspector.getByRole("heading", { name: "User.privateStatus" })).toBeVisible();
  await expect(inspector.getByText("Clients cannot edit it")).toBeVisible();
  await expect(inspector.getByRole("button", { name: sourceLinkName })).toBeVisible();
});

test("a role matrix opens in one click, stages independent grants and dismisses back to the editor", async ({ page, studio }) => {
  const draft = serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "Team");
  const chip = page.locator('.cm-access-scope-chip[data-access-model="Team"]');
  const source = page.locator('[data-ui="workbench-source-pane"]');
  const initialWidth = (await source.boundingBox())!.width;
  await chip.click();
  const scope = page.getByRole("dialog", { name: "Access for Team", exact: true });
  await expect(scope.getByText("Access · Role scope")).toBeVisible();
  expect((await source.boundingBox())!.width).toBe(initialWidth);
  await page.keyboard.press("Escape");
  await expect(chip).toBeFocused();

  await jumpTo(page, "ProjectRole");
  const trigger = page.getByRole("button", { name: "Role permissions for ProjectRole" });
  await trigger.click();
  const popup = page.getByRole("dialog", { name: "Access for ProjectRole" });
  const table = popup.getByRole("table", { name: "ProjectRole roles" });
  await expect(table.getByRole("button", { name: "MANAGER holds acceptChange. Toggle" })).toHaveAttribute("aria-pressed", "true");
  const axe = await new AxeBuilder({ page }).include('[data-ui="access-rule-popup"]').withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.failureSummary).join(", ")}`)).toEqual([]);
  await screenshot(page, "1440-role-matrix");
  await expect(popup.locator("[data-matrix-since-saved]")).toHaveCount(0);
  await table.getByRole("button", { name: "CONTRIBUTOR does not hold acceptChange. Toggle" }).click();
  // The new grant says it differs from the saved contract, in its name and in the legend.
  await expect(table.getByRole("button", { name: "CONTRIBUTOR acceptChange: added since saved, direct grant. Toggle" })).toHaveAttribute("aria-pressed", "true");
  await expect(popup.locator("[data-matrix-since-saved=changed]")).toContainText("Added");
  await expect(table.getByRole("button", { name: "READONLY does not hold acceptChange. Toggle" })).toHaveAttribute("aria-pressed", "false");
  const changedAxe = await new AxeBuilder({ page }).include('[data-ui="access-rule-popup"]').withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(changedAxe.violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.failureSummary).join(", ")}`)).toEqual([]);
  await page.mouse.click(2, 2);
  await expect(popup).toHaveCount(0);
  await expect(pill(page, "ProjectRole", "acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR]")).toBeVisible();
  await page.getByRole("button", { name: "Validate draft", exact: true }).click();
  await expect.poll(draft).toContain("/// @access(acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR])");
  await expect(page.getByRole("button", { name: "Review changes to source", exact: true })).toBeEnabled();
  expect(studio.requests.filter((request) => /\/(save|install|execute|apply)$/.test(request.path))).toEqual([]);
});

test("a laptop viewport fits every role column and keeps the selected policy in its popup", async ({ page, studio }) => {
  serve(studio);
  await openSchema(page, studio, 1024);
  await page.setViewportSize({ width: 1024, height: 768 });
  await jumpTo(page, "ProjectRole");
  const trigger = page.getByRole("button", { name: "Role permissions for ProjectRole" });
  await trigger.focus();
  await trigger.press("Enter");
  const popup = page.getByRole("dialog", { name: "Access for ProjectRole" });
  const table = popup.getByRole("table", { name: "ProjectRole roles" });
  await expect(table).toBeVisible();
  const bounds = (await popup.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(768);
  const lastGrant = table.getByRole("button", { name: "READONLY does not hold uploadFiles. Toggle" });
  await lastGrant.focus();
  await expect(lastGrant).toBeFocused();
  const lastCell = (await lastGrant.boundingBox())!;
  expect(lastCell.y + lastCell.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  await expect(popup.getByRole("button", { name: "Close access inspector", exact: true })).toBeInViewport();
  expect(await table.evaluate(element => element.parentElement!.scrollWidth <= element.parentElement!.clientWidth)).toBe(true);
  await screenshot(page, "1024-role-matrix");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("the inspector separates row policy from GraphQL table registration", async ({ page, studio }) => {
  serve(studio, `${contract}\nmodel Audit {\n  id String @id\n}\n`);
  const workspace = graphqlWorkspaceFixture();
  studio.reply("GET", "/api/graphql/workspace", (route) => route.fulfill({ json: {
    ...workspace, schema: { ...workspace.schema, tableTypes: { Audit: ["AuditRecord"] } },
  } }));
  const editor = await openSchema(page, studio, 390);
  await page.setViewportSize({ width: 390, height: 844 });
  await jumpTo(page, "Audit");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Control+.");
  const popup = page.getByRole("dialog", { name: "Access for Audit", exact: true });
  await expect(popup.getByRole("heading", { name: "Audit", exact: true })).toBeVisible();
  await expect(popup.getByRole("button", { name: "Configure access", exact: true })).toBeVisible();
  await expect(popup.getByText("This model has no Prisma AG row policy.", { exact: true })).toBeVisible();
  await expect(popup.getByText("GraphQL types · AuditRecord", { exact: true })).toBeVisible();
  await expect(popup.getByText(/not in the (client )?API/i)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
});

test("the inspector explains an inherited exclusion and reveals its exact authored line at 320px", async ({ page, studio }) => {
  serve(studio);
  const editor = await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "ProjectFile");
  await pill(page, "ProjectFile", "from: project").click();
  const popup = page.getByRole("dialog", { name: "Access for ProjectFile", exact: true });
  const rule = "deny read: status == DRAFT && !createProject";
  await expect(popup.getByText("Users can’t read when status is DRAFT and the user lacks createProject.", { exact: true })).toHaveCount(1);
  await expect(popup.getByText("Inherited from Project", { exact: true })).toBeVisible();
  await expect(popup.locator('[data-ui="access-code"]').filter({ hasText: rule })).toHaveCount(0);
  const line = contract.split("\n").findIndex((text) => text.includes(`@access(${rule})`)) + 1;
  const sourceLink = popup.getByRole("button", { name: `Show line ${line} in source`, exact: true });
  await expect(sourceLink).toHaveCount(1);
  await sourceLink.press("Enter");
  await expect(popup).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(page.locator(".cm-activeLine", { hasText: `/// @access(${rule})` })).toBeVisible();
});

test("a role scope names the membership source and its condition in one place", async ({ page, studio }) => {
  serve(studio);
  const editor = await openSchema(page, studio, 390);
  await page.setViewportSize({ width: 390, height: 844 });
  await jumpTo(page, "ProjectFile");
  await pill(page, "ProjectFile", "from: project").click();
  const popup = page.getByRole("dialog", { name: "Access for ProjectFile", exact: true });
  const membership = popup.getByRole("button", { name: "TeamMember", exact: true });
  await expect(membership.locator("..")).toHaveText("Your ProjectRole comes from TeamMember when membershipStatus is ACTIVE.");
  await membership.press("Enter");
  await expect(popup).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(page.locator(".cm-activeLine", { hasText: "model TeamMember {" })).toBeVisible();
});

test("the inherited access path shows its relation and a keyboard source jump at 320px", async ({ page, studio }) => {
  const draft = serve(studio);
  const editor = await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "ProjectFile");
  const rule = "from: project";
  const badge = pill(page, "ProjectFile", rule);
  const line = await badge.getAttribute("data-access-line");
  await badge.press("Enter");
  const popup = page.getByRole("dialog", { name: "Access for ProjectFile", exact: true });
  const sourceLink = popup.getByRole("button", { name: `Show line ${line} in source`, exact: true });
  await expect(sourceLink.locator("..").getByText("via project", { exact: true })).toBeVisible();
  await expect(sourceLink).toBeInViewport({ ratio: 1 });
  for (let tab = 0; tab < 12 && !await sourceLink.evaluate((button) => button === document.activeElement); tab++) {
    await page.keyboard.press("Tab");
  }
  await expect(sourceLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(popup).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(page.locator(".cm-activeLine", { hasText: `/// @access(${rule})` })).toBeVisible();
  expect(draft()).toBe(contract);
});

test("a protected field shows its own source action before model context at 320px", async ({ page, studio }) => {
  serve(studio);
  const editor = await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "Project");
  const badge = pill(page, "Project.status", "readonly");
  await badge.click();
  const popup = page.getByRole("dialog", { name: "Access for Project.status", exact: true });
  await expect(popup.getByText("Clients can’t set this field.", { exact: true })).toBeInViewport();
  const declaration = popup.getByRole("button", { name: "Show field declaration", exact: true });
  await expect(declaration).toBeInViewport();
  await declaration.press("Enter");
  await expect(popup).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(page.locator(".cm-activeLine", { hasText: "status ProjectStatus /// @access(readonly)" })).toBeVisible();
});

test("field protection source links meet their target size and work by keyboard at 320px", async ({ page, studio }) => {
  const draft = serve(studio);
  const editor = await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "ProjectFile");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Control+.");

  const popup = page.getByRole("dialog", { name: "Access for ProjectFile", exact: true });
  const inspector = popup.locator('[data-ui="prisma-access-inspector"]');
  const disclosure = inspector.locator("summary", { hasText: "Field protections" });
  await expect(disclosure).toHaveCount(1);
  for (let tab = 0; tab < 20 && !await disclosure.evaluate((summary) => summary === document.activeElement); tab++) {
    await page.keyboard.press("Tab");
  }
  await expect(disclosure).toBeFocused();
  await page.keyboard.press("Enter");
  const details = disclosure.locator("..");
  await expect(details).toHaveAttribute("open", "");
  await expect.poll(() => disclosure.evaluate((summary) => {
    const body = summary.closest('[data-ui="prisma-access-inspector"] > div')!;
    const bounds = body.getBoundingClientRect();
    const row = summary.parentElement!.querySelector('[data-slot="section-content"] li')!.getBoundingClientRect();
    return summary === document.activeElement && row.top >= bounds.top && row.bottom <= bounds.bottom;
  })).toBe(true);

  const link = details.getByRole("button", { name: "projectId", exact: true });
  const directiveLine = contract.split("\n").findIndex((line) => line === "/// @access(from: project)") + 1;
  const directive = inspector.getByRole("button", { name: `Show line ${directiveLine} in source`, exact: true });
  for (const target of [link, directive]) {
    const box = await target.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(24);
    expect(box?.height).toBeGreaterThanOrEqual(24);
  }

  const axe = await new AxeBuilder({ page }).include('[data-ui="prisma-access-inspector"]').withRules(["target-size"]).analyze();
  expect(axe.violations).toEqual([]);

  for (let tab = 0; tab < 10 && !await link.evaluate((button) => button === document.activeElement); tab++) {
    await page.keyboard.press("Tab");
  }
  await expect(link).toBeFocused();
  await expect.poll(() => link.evaluate((button) => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return button.matches(":focus-visible") && button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await page.keyboard.press("Enter");
  await expect(popup).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(page.locator(".cm-activeLine")).toHaveText("projectId String");
  expect(draft()).toBe(contract);
  expect(studio.requests.filter(({ method, path }) => method === "POST" && path.startsWith("/api/database/workbench/"))).toEqual([]);
});

for (const [width, height] of [[320, 640], [390, 844], [1512, 945]] as const) {
  test(`the rule popup leaves its anchor visible when authoring expands at ${width}px`, async ({ page, studio }) => {
    serve(studio);
    await openSchema(page, studio, width);
    await page.setViewportSize({ width, height });
    await jumpTo(page, "ProjectFile");
    const anchor = pill(page, "ProjectFile", "from: project");
    await anchor.scrollIntoViewIfNeeded();
    const origin = (await anchor.boundingBox())!;
    await anchor.click();
    const popup = page.getByRole("dialog", { name: "Access for ProjectFile", exact: true });
    await expect(popup).toBeVisible();
    const initial = (await popup.boundingBox())!;
    await popup.getByRole("button", { name: "Configure access", exact: true }).click();
    const expression = popup.getByLabel("Access expression");
    await expression.scrollIntoViewIfNeeded();
    await expect(expression).toBeInViewport();
    const expanded = (await popup.boundingBox())!;

    expect(expanded.x).toBe(initial.x);
    expect(expanded.y).toBe(initial.y);
    for (const box of [initial, expanded]) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      const overlapWidth = Math.min(box.x + box.width, origin.x + origin.width) - Math.max(box.x, origin.x);
      const overlapHeight = Math.min(box.y + box.height, origin.y + origin.height) - Math.max(box.y, origin.y);
      expect(overlapWidth <= 0 || overlapHeight <= 0).toBe(true);
    }
    await expect(popup.getByRole("button", { name: "Close access inspector", exact: true })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
    await expect(anchor).toBeFocused();
  });
}

test("a caret at the end of a validated uncommented field offers presets", async ({ page, studio }) => {
  const draft = serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "Note");
  const hint = page.getByRole("button", { name: "Configure access for Note.name" });
  const line = page.locator(".cm-line").filter({ hasText: /^\s*name\s+String\s*$/ }).first();
  await line.hover();
  await expect(hint).toHaveCount(0);
  await line.click({ position: { x: 16, y: 10 } });
  await expect(hint).toHaveCount(0);
  await page.keyboard.press("End");
  await expect(hint).toBeVisible();
  expect((await hint.boundingBox())?.height).toBeGreaterThanOrEqual(24);
  await page.keyboard.insertText(" // ordinary comment");
  await expect(page.getByText("Valid Prisma 8", { exact: true }).first()).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("End");
  await expect(hint).toBeVisible();
  await page.keyboard.insertText(" @map(");
  await expect(page.getByText("Invalid draft", { exact: true }).first()).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("End");
  await expect(hint).toBeVisible();
  await hint.click();
  const popup = page.getByRole("dialog", { name: "Access for Note.name" });
  const configure = popup.getByRole("button", { name: "Configure access", exact: true });
  await expect(configure).toHaveAttribute("aria-expanded", "true");
  const presets = popup.getByLabel("Suggested rules");
  const expression = popup.getByLabel("Access expression");
  await expect(presets.getByRole("option", { name: "Choose or write a rule" })).toBeAttached();
  await expect(expression).toHaveCount(0);
  await presets.selectOption({ label: "Read-only field" });
  await expect(expression).toHaveCount(0);
  await presets.press("c");
  await expect(presets).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(expression).toBeFocused();
  await expect(expression).toHaveValue("readonly");
  await presets.selectOption("readonly");
  await popup.getByRole("button", { name: "Edit expression", exact: true }).click();
  await expect(expression).toBeFocused();
  await expect(expression).toHaveValue("readonly");
  await expect(popup.locator('[data-ui="access-rule-outcome"]')).toHaveText("Clients can’t set this field.");
  await popup.getByRole("button", { name: "Apply to draft" }).click();
  await page.keyboard.press("Escape");
  const field = pill(page, "Note.name", "readonly");
  await expect(page.locator(".cm-line", { has: field })).toContainText("String");
  await field.click();
  await expect(popup.locator('[data-ui="access-rule-outcome"]')).toHaveText("Clients can’t set this field.");
  await configure.click();
  await expect(popup.getByLabel("Access expression")).toHaveValue("readonly");
  await popup.getByRole("button", { name: "Close access inspector" }).click();
  await page.getByRole("button", { name: "Validate draft", exact: true }).click();
  await expect.poll(draft).toMatch(/^  name\s+String\s+\/\/\/ @access\(readonly\)$/m);
  expect(studio.requests.filter((request) => /\/(save|install|execute|apply)$/.test(request.path))).toEqual([]);
});

const longMatrixRoles = ["FINANCIAL_REVIEWER", "PRIVACY_REVIEW_COORDINATOR", "INTEGRATION_OPERATOR", "EXTERNAL_AUDIT_CONTRIBUTOR"];

function addLongMatrixRoles(source: string) {
  return source.replace(/^(  READONLY\s*= "READONLY")$/m,
    ["$1", ...longMatrixRoles.map((role) => `  ${role} = "${role}"`)].join("\n"));
}

function matrixTargetVisible(locator: Locator) {
  return locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(element.ownerDocument.elementFromPoint(x + width / 2, y + height / 2));
  });
}

for (const width of [1440, 390, 320]) {
  test(`an inline matrix replaces only its permission pills and edits the draft at ${width}px`, async ({ page, studio }) => {
    const documented = contract.replace("/// @access(inviteMembers:", "/// Invites are managed inside the team.\n/// @access(inviteMembers:");
    const source = width === 320 ? addLongMatrixRoles(documented) : documented;
    const draft = serve(studio, source);
    await openSchema(page, studio, width);
    if (width === 320) await page.setViewportSize({ width, height: 640 });
    await jumpTo(page, "ProjectRole");
    const toggle = page.getByRole("switch", { name: "Show role permissions inline for ProjectRole" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const matrix = page.getByRole("region", { name: "ProjectRole inline role permissions" });
    const tables = matrix.getByRole("table", { name: /^ProjectRole roles/ });
    const table = tables.first();
    await expect(table).toBeInViewport();
    await expect(page.locator('.cm-access-pill[data-access-target="ProjectRole"]')).toHaveCount(0);
    await expect(page.locator(".cm-line", { hasText: "Invites are managed inside the team." })).toBeVisible();
    await expect(pill(page, "ProjectRole.OWNER", "protected")).toBeAttached();
    const targets = await matrix.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
      const { width, height } = button.getBoundingClientRect();
      return { width, height };
    }));
    expect(targets.length).toBeGreaterThan(0);
    for (const { width: targetWidth, height } of targets) {
      expect(targetWidth).toBeGreaterThanOrEqual(24);
      expect(height).toBeGreaterThanOrEqual(24);
    }
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await expect(table.getByRole("rowheader", { name: "read" })).toBeVisible();
    const panel = matrix.locator("[data-role-matrix]");
    await expect.poll(() => panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    if (width === 320) {
      expect(await tables.count()).toBeGreaterThan(1);
      await expect(matrix.getByRole("columnheader")).toHaveCount(10 + await tables.count());
      await expect(matrix.getByRole("button", { name: "acceptChange", exact: true })).toHaveCount(1);
      for (const role of longMatrixRoles) {
        await expect(matrix.getByRole("button", { name: role, exact: true })).toHaveCount(1);
      }
      const last = table.locator('[data-ladder-cell^="0:"]').last();
      const next = tables.nth(1).locator('[data-ladder-cell^="0:"]').first();
      await last.focus();
      await page.keyboard.press("ArrowRight");
      await expect(next).toBeFocused();
      await expect.poll(() => matrixTargetVisible(next)).toBe(true);
      await page.keyboard.press("ArrowLeft");
      await expect(last).toBeFocused();
      await expect(panel.locator('[data-ladder-cell][tabindex="0"]')).toHaveCount(1);
      const farRole = matrix.getByRole("button", { name: "EXTERNAL_AUDIT_CONTRIBUTOR", exact: true });
      await farRole.focus();
      await page.setViewportSize({ width: 1440, height: 945 });
      await expect(tables).toHaveCount(1);
      await expect(farRole).toBeFocused();
      await page.setViewportSize({ width, height: 640 });
      await expect.poll(() => tables.count()).toBeGreaterThan(1);
      await expect(farRole).toBeFocused();
    }
    const axe = await new AxeBuilder({ page }).include(".cm-inline-role-matrix, .cm-inline-role-switch")
      .withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze();
    expect(axe.violations.map(({ id }) => id)).toEqual([]);
    await screenshot(page, `${width}-inline-role-matrix`);

    const cell = matrix.getByRole("button", { name: "CONTRIBUTOR does not hold acceptChange. Toggle", exact: true });
    await cell.press("Space");
    const granted = matrix.getByRole("button", { name: "CONTRIBUTOR acceptChange: added since saved, direct grant. Toggle", exact: true });
    await expect(granted).toBeFocused();
    await expect.poll(() => matrixTargetVisible(granted)).toBe(true);
    await expect(granted).toHaveAttribute("aria-pressed", "true");
    await expect(granted.locator("[data-change=added]")).toBeVisible();
    await expect(matrix.locator("[data-matrix-since-saved=changed]")).toContainText("Added");
    const changedAxe = await new AxeBuilder({ page }).include(".cm-inline-role-matrix").withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze();
    expect(changedAxe.violations.map(({ id }) => id)).toEqual([]);
    // Back at the saved bytes, the cell and legend return to their unchanged state.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(cell).toHaveAttribute("aria-pressed", "false");
    await expect(cell).toBeFocused();
    await expect(matrix.locator("[data-matrix-since-saved], [data-change]")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(granted).toHaveAttribute("aria-pressed", "true");

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Validate draft", exact: true }).click();
    await expect.poll(draft).toBe(source.replace("acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER]", "acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR]"));
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(matrix).toHaveCount(0);
    // Collapsing keeps the enum header in view. Jump to its leading rules so
    // CodeMirror renders the edited pill even after a tall, wrapped matrix.
    await jumpTo(page, "ProjectRole");
    await expect(pill(page, "ProjectRole", "acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR]")).toBeVisible();
  });
}

test("Comments shows highlighted source and restores inline choices when switching back", async ({ page, studio }) => {
  serve(studio);
  await openSchema(page, studio, 1440);
  await jumpTo(page, "ProjectRole");
  const toggle = page.getByRole("switch", { name: "Show role permissions inline for ProjectRole" });
  await toggle.click();
  const matrix = page.getByRole("region", { name: "ProjectRole inline role permissions" });
  await expect(matrix).toBeVisible();
  const controls = page.getByRole("group", { name: "Access display" });
  const comments = controls.getByRole("button", { name: "Comments", exact: true });
  await comments.click();
  await expect(comments).toHaveAttribute("aria-pressed", "true");
  await expect(matrix).toHaveCount(0);
  await expect(page.locator(".cm-access-pill, .cm-access-hint, .cm-access-scope-chip, .cm-access-rail")).toHaveCount(0);
  await expect(toggle).toHaveCount(0);
  const directive = page.locator(".cm-line", { hasText: "/// @access(acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER])" });
  await expect(directive.locator(".cm-access-role", { hasText: "acceptChange" })).toBeVisible();
  await directive.click();
  await page.keyboard.press("Control+.");
  await expect(page.getByRole("dialog", { name: "Access for ProjectRole", exact: true })).toHaveCount(0);
  await screenshot(page, "1440-highlighted-comments");
  await controls.getByRole("button", { name: "Interactive", exact: true }).click();
  await jumpTo(page, "Note");
  await jumpTo(page, "ProjectRole");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(matrix).toBeAttached();
  await expect(page.getByRole("button", { name: "Review changes to source" })).toBeDisabled();
  await comments.click();
  await page.reload();
  await expect(comments).toHaveAttribute("aria-pressed", "true");
});

test("a diagram field opens the same popup by context menu and keyboard", async ({ page, studio }) => {
  serve(studio, "model User {\n  id String @id\n  name String\n}\n");
  await openSchema(page, studio, 1440);
  const mode = page.getByRole("button", { name: "Focus diagram", exact: true });
  await mode.click();
  const field = page.getByRole("button", { name: "Locate User.name" });
  await field.click({ button: "right" });
  const popup = page.getByRole("dialog", { name: "Access for User.name" });
  await expect(popup.getByLabel("Suggested rules")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  await expect(field).toBeFocused();
  await field.press("Control+.");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "Close access inspector" }).click();
  await expect(field).toBeFocused();
});

test("applying a new rule shows its outcome and keeps keyboard focus in the popup", async ({ page, studio }) => {
  const draft = serve(studio);
  await openSchema(page, studio, 390);
  await jumpTo(page, "Project");
  await pill(page, "Project", "deny read: status == DRAFT && !createProject").click();
  const popup = page.getByRole("dialog", { name: "Access for Project", exact: true });
  const configure = popup.getByRole("button", { name: "Configure access", exact: true });
  await configure.click();
  await popup.getByRole("combobox", { name: "Rule", exact: true }).selectOption("-1");
  const expression = "command reviseProjectDraft, update(title): createProject && status == DRAFT";
  await popup.getByLabel("Access expression").fill(expression);
  await popup.getByRole("button", { name: "Apply to draft", exact: true }).press("Enter");
  await expect(popup.locator('[data-ui="access-rule-outcome"]')).toHaveText(/^reviseProjectDraft can edit title/);
  await expect(configure).toBeFocused();
  await expect(popup.getByLabel("Access expression")).toHaveCount(0);
  await expect.poll(draft).toContain(`@access(${expression})`);
});

test("a first model owner preset uses the validated key and stages one exact undo step", async ({ page, studio }) => {
  const source = `model User {
  id String @id
  notes Note[]
}

model Note {
  id String @id
  ownerId String
  owner User @relation(fields: [ownerId], references: [id])
}
`;
  const draft = serve(studio, source);
  await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "Note");
  await page.getByRole("button", { name: "Access", exact: true }).click();
  const popup = page.getByRole("dialog", { name: "Access for Note", exact: true });
  const presets = popup.getByLabel("Suggested rules");
  await expect(presets.getByRole("option", { name: "Read when ownerId is me" })).toBeAttached();
  await presets.press("o");
  await expect(presets).toHaveValue("read, create: isMe(ownerId)");
  await expect(popup.locator('[data-ui="access-rule-outcome"]')).toHaveText("Users can read and create when ownerId matches the signed-in user’s key.");
  expect(draft()).toBe(source);
  await popup.getByRole("button", { name: "Apply to draft", exact: true }).press("Enter");
  await expect.poll(draft).toBe(source.replace("model Note", "/// @access(read, create: isMe(ownerId))\nmodel Note"));
  await popup.getByRole("button", { name: "Undo", exact: true }).press("Enter");
  await expect.poll(draft).toBe(source);
});

test("a validated model line offers a narrow caret-end Access hint", async ({ page, studio }) => {
  const source = contract.replace("/// @access(read: isMe(ownerId))\nmodel Note", "model Note");
  const draft = serve(studio, source);
  const editor = await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "Note");
  const declaration = page.locator(".cm-line").filter({ hasText: /^model Note \{/ });
  const hint = page.getByRole("button", { name: "Configure access for Note", exact: true });
  const chip = page.locator('.cm-access-scope-chip[data-access-model="Note"]');
  const popup = page.getByRole("dialog", { name: "Access for Note", exact: true });
  await declaration.click({ position: { x: 16, y: 10 } });
  await expect(hint).toHaveCount(0);
  await expect(chip).toBeVisible();
  await page.keyboard.press("End");
  await expect(hint).toBeInViewport();
  expect((await hint.boundingBox())?.height).toBeGreaterThanOrEqual(24);
  await expect(chip).toBeVisible();
  await hint.click();
  await expect(popup).toBeInViewport();
  await expect(page.locator('.cm-access-hint[data-access-target="Note"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(hint).toBeFocused();

  await editor.focus();
  await page.keyboard.press("Control+.");
  await expect(popup).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
  expect(draft()).toBe(source);

  await page.setViewportSize({ width: 390, height: 844 });
  await hint.click();
  await popup.getByLabel("Suggested rules").selectOption("read, create: isMe(ownerId)");
  await popup.getByRole("button", { name: "Apply to draft", exact: true }).click();
  await expect(pill(page, "Note", "read, create: isMe(ownerId)")).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(declaration).toBeInViewport();
  await expect(pill(page, "Note", "read, create: isMe(ownerId)")).toBeInViewport();
});

/** How far a control's box centre sits from the centre of the code text on its line, and the line's height. */
function centreAgainstCode(control: Locator) {
  return control.evaluate((element) => {
    const line = element.closest(".cm-line")!;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.textContent!.trim() && !node.parentElement!.closest("button, [contenteditable=false]") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    const range = document.createRange();
    range.selectNodeContents(walker.nextNode()!);
    const code = range.getClientRects()[0]!;
    const box = element.getBoundingClientRect();
    return { offset: box.top + box.height / 2 - (code.top + code.height / 2), line: line.getBoundingClientRect().height };
  });
}

test("every inline access control on a declaration shares the code's centreline", async ({ page, studio }) => {
  serve(studio, contract.replace("/// @access(read: isMe(ownerId))\nmodel Note", "model Note"));
  await openSchema(page, studio, 1440);
  await jumpTo(page, "Note");
  const declaration = page.locator(".cm-line").filter({ hasText: /^model Note \{/ });
  await declaration.click({ position: { x: 16, y: 10 } });
  await page.keyboard.press("End");
  const hint = page.getByRole("button", { name: "Configure access for Note", exact: true });
  await expect(hint).toBeVisible();
  const plain = await page.locator(".cm-line").filter({ hasText: /^\s*id String @id/ }).first().evaluate((line) => line.getBoundingClientRect().height);
  const unruled = await centreAgainstCode(page.locator('.cm-access-scope-chip[data-access-model="Note"]'));
  const offsets = [unruled.offset, (await centreAgainstCode(hint)).offset];
  await page.keyboard.press("Escape");
  await jumpTo(page, "TeamInvitation");
  const ruled = await centreAgainstCode(page.locator('.cm-access-scope-chip[data-access-model="TeamInvitation"]'));
  offsets.push(ruled.offset);
  await jumpTo(page, "ProjectRole");
  offsets.push((await centreAgainstCode(page.getByRole("button", { name: "Role permissions for ProjectRole", exact: true }))).offset);
  offsets.push((await centreAgainstCode(page.getByRole("switch", { name: "Show role permissions inline for ProjectRole" }))).offset);
  // One centreline: the dashed chip, a multi-dot chip, the hint, the matrix pill and the switch.
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThanOrEqual(0.5);
  // A chip adds no height to its line.
  expect(Math.abs(ruled.line - plain)).toBeLessThanOrEqual(0.01);
});

test("Undo in the rule popup restores exact source and preserves keyboard Redo at 320px", async ({ page, studio }) => {
  const draft = serve(studio);
  const editor = await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "Note");
  const line = page.locator(".cm-line").filter({ hasText: /^\s*name\s+String\s*$/ }).first();
  await line.click({ position: { x: 16, y: 10 } });
  await page.keyboard.press("End");
  const hint = page.getByRole("button", { name: "Configure access for Note.name", exact: true });
  await hint.click();
  const popup = page.getByRole("dialog", { name: "Access for Note.name", exact: true });
  const configure = popup.getByRole("button", { name: "Configure access", exact: true });
  const undo = popup.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toHaveCount(0);
  await popup.getByLabel("Suggested rules").selectOption("readonly");
  await popup.getByRole("button", { name: "Apply to draft", exact: true }).press("Enter");
  await expect(configure).toBeFocused();
  await expect(popup.getByRole("status")).toHaveText("Applied to draft.");
  await expect(undo).toBeInViewport();
  const undoBox = (await undo.boundingBox())!;
  expect(undoBox.height).toBeGreaterThanOrEqual(24);
  expect(undoBox.y).toBe((await configure.boundingBox())!.y);
  const axe = await new AxeBuilder({ page }).include('[data-ui="access-rule-form"]').withRules(["target-size"]).analyze();
  expect(axe.violations).toEqual([]);
  const staged = contract.replace("  name String\n", "  name String /// @access(readonly)\n");
  await expect.poll(draft).toBe(staged);

  await undo.press("Enter");
  await expect(popup).toBeVisible();
  await expect(configure).toBeFocused();
  await expect(configure).toBeInViewport();
  await expect(undo).toHaveCount(0);
  await expect.poll(draft).toBe(contract);
  await expect(page.getByText("Valid Prisma 8", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => editor.evaluate((element) => {
    const active = document.activeElement;
    const opener = element.querySelector('button.cm-access-hint[data-access-target="Note.name"]');
    return active === element || (opener !== null && active === opener);
  })).toBe(true);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(editor).toBeFocused();
  await expect.poll(draft).toBe(staged);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(hint).toBeVisible();
  await hint.focus();
  await page.getByRole("combobox", { name: "Jump to model or enum" }).focus();
  await expect(hint).toHaveCount(0);
});

test("rule removal offers explicit confirmation, keyboard cancellation and exact Undo", async ({ page, studio }) => {
  const protectedSource = contract.replace("  name String\n", "  name String /// @access(readonly)\n");
  const draft = serve(studio, protectedSource);
  await openSchema(page, studio, 390);
  await jumpTo(page, "Note");
  await pill(page, "Note.name", "readonly").click();
  const popup = page.getByRole("dialog", { name: "Access for Note.name", exact: true });
  await popup.getByRole("button", { name: "Configure access", exact: true }).press("Enter");
  const remove = popup.getByRole("button", { name: "Remove rule", exact: true });
  const confirm = popup.getByRole("button", { name: "Remove from draft", exact: true });
  const keep = popup.getByRole("button", { name: "Keep rule", exact: true });
  await remove.press("Enter");
  await expect(keep).toBeFocused();
  await expect(confirm).toBeEnabled();
  expect(draft()).toBe(protectedSource);
  await keep.press("Enter");
  await expect(remove).toBeFocused();
  await expect(popup.getByLabel("Access expression")).toHaveValue("readonly");
  await expect(confirm).toHaveCount(0);
  await remove.press("Enter");
  await confirm.press("Enter");
  await expect.poll(draft).toBe(contract);
  await popup.getByRole("button", { name: "Undo", exact: true }).press("Enter");
  await expect.poll(draft).toBe(protectedSource);
  await expect(popup.getByRole("button", { name: "Configure access", exact: true })).toBeFocused();
});

test("a mistake is underlined at the word the compiler names, as you type", async ({ page, studio }) => {
  const draft = serve(studio);
  const editor = await openSchema(page, studio, 1440);
  await jumpTo(page, "Note");
  const line = await revealRule(page, "Note", "read: isMe(ownerId)");
  await expect(line).toBeVisible();
  await expect(editor).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("x");
  await expect.poll(draft).toContain("read: isMe(ownerIdx)");
  const underline = page.locator(".cm-lintRange-error");
  await expect(underline).toHaveText("ownerIdx");
  await underline.hover();
  await expect(page.locator(".cm-tooltip-lint")).toContainText("ownerIdx");
});

test("an empty permission stays editable by keyboard on a narrow screen", async ({ page, studio }) => {
  serve(studio, contract.replace("enum ProjectRole {", "/// @access(exportNotes: [])\nenum ProjectRole {"));
  const editor = await openSchema(page, studio, 390);
  await jumpTo(page, "ProjectRole");
  await editor.focus();
  await page.keyboard.press("Control+.");
  const inspector = page.getByRole("region", { name: "Prisma access inspector" });
  const popup = page.getByRole("dialog", { name: "Access for ProjectRole" });
  await expect(popup).toBeVisible();
  await screenshot(page, "390-role-matrix");
  const cell = inspector.getByRole("button", { name: "READONLY does not hold exportNotes. Toggle" });
  await cell.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(inspector.getByRole("button", { name: "CONTRIBUTOR does not hold exportNotes. Toggle" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(cell).toBeFocused();
  await page.keyboard.press("Space");
  const granted = inspector.getByRole("button", { name: "READONLY exportNotes: added since saved, direct grant. Toggle" });
  await expect(granted).toBeFocused();
  await expect(granted).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(cell).toHaveAttribute("aria-pressed", "false");
  await expect(inspector.getByRole("rowheader", { name: "exportNotes" }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a ten-role popup keeps the focused grant visible as its columns reflow", async ({ page, studio }) => {
  const source = addLongMatrixRoles(contract);
  const draft = serve(studio, source);
  await openSchema(page, studio, 320);
  await page.setViewportSize({ width: 320, height: 640 });
  await jumpTo(page, "ProjectRole");
  await page.getByRole("button", { name: "Role permissions for ProjectRole" }).click();
  const popup = page.getByRole("dialog", { name: "Access for ProjectRole" });
  const matrix = popup.locator("[data-role-matrix]");
  const tables = matrix.getByRole("table");
  await expect.poll(() => tables.count()).toBeGreaterThan(1);
  await expect.poll(() => matrix.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  const near = matrix.getByRole("button", { name: "OWNER holds read. Toggle" });
  await near.focus();
  await expect.poll(() => matrixTargetVisible(near)).toBe(true);
  const cell = matrix.getByRole("button", { name: "EXTERNAL_AUDIT_CONTRIBUTOR does not hold uploadFiles. Toggle" });
  await cell.focus();
  await expect.poll(() => matrixTargetVisible(cell)).toBe(true);

  await page.setViewportSize({ width: 1512, height: 945 });
  await expect(tables).toHaveCount(1);
  await expect(cell).toBeFocused();
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => tables.count()).toBeGreaterThan(1);
  await expect(cell).toBeFocused();
  await expect.poll(() => matrixTargetVisible(cell)).toBe(true);
  await page.keyboard.press("Space");
  const granted = matrix.getByRole("button", { name: "EXTERNAL_AUDIT_CONTRIBUTOR uploadFiles: added since saved, direct grant. Toggle" });
  await expect(granted).toBeFocused();
  await expect.poll(() => matrixTargetVisible(granted)).toBe(true);
  await expect.poll(draft).toBe(source.replace(
    "@access(uploadFiles: [OWNER, ADMIN, MANAGER])",
    "@access(uploadFiles: [OWNER, ADMIN, MANAGER, EXTERNAL_AUDIT_CONTRIBUTOR])",
  ));
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(draft).toBe(source);
});

const roleWithRemovableRow = `// use prisma-8
enum AuditRole {
  /// @access(...MANAGER)
  OWNER = "OWNER"
  /// @access(...VIEWER, delete)
  MANAGER = "MANAGER"
  /// @access(read)
  VIEWER = "VIEWER"
}
model User {
  id String @id
}
`;

for (const inline of [false, true]) {
  const presentation = inline ? "inline matrix" : "role popup";
  test(`the ${presentation} keeps a saved row whose last grant is removed, with focus on that grant`, async ({ page, studio }) => {
    const source = inline ? roleWithRemovableRow.replace("enum AuditRole", "/// @access(reviewNotes: [OWNER])\nenum AuditRole") : roleWithRemovableRow;
    const staged = source.replace("...VIEWER, delete", "...VIEWER");
    const draft = serve(studio, source);
    const editor = await openSchema(page, studio, 320);
    await page.setViewportSize({ width: 320, height: 640 });
    await jumpTo(page, "AuditRole");
    if (inline) await page.getByRole("switch", { name: "Show role permissions inline for AuditRole" }).press("Space");
    else await page.getByRole("button", { name: "Role permissions for AuditRole" }).click();

    const matrix = page.locator("[data-role-matrix]");
    const lastGrant = matrix.getByRole("button", { name: "MANAGER holds delete. Toggle", exact: true });
    const removed = matrix.getByRole("button", { name: "MANAGER delete: removed since saved, was a direct grant. Toggle", exact: true });
    await lastGrant.focus();
    await page.keyboard.press("Space");
    await expect.poll(draft).toBe(staged);
    // The row is still in the saved contract, so it stays, struck, and shows what each role lost.
    await expect(matrix.getByRole("rowheader", { name: "delete, removed since saved", exact: true })).toBeVisible();
    await expect(removed).toBeFocused();
    await expect(removed).toHaveAttribute("tabindex", "0");
    await expect(matrix.locator('[data-ladder-cell][tabindex="0"]')).toHaveCount(1);
    await expect.poll(() => matrixTargetVisible(removed)).toBe(true);
    await expect(matrix.getByRole("button", { name: "OWNER delete: removed since saved, was inherited from MANAGER. Toggle", exact: true })).toHaveCount(1);
    await expect(matrix.locator("[data-change=removed][data-cause=edited]")).toHaveCount(1);
    await expect(matrix.locator("[data-change=removed][data-cause=consequence]")).toHaveCount(1);

    // Restoring the grant returns the exact saved bytes and the unchanged matrix.
    await page.keyboard.press("Space");
    await expect.poll(draft).toBe(source);
    await expect(lastGrant).toBeFocused();
    await expect(page.locator("[data-change], [data-matrix-since-saved]")).toHaveCount(0);
    await expect(matrix.getByRole("rowheader", { name: "delete", exact: true })).toBeVisible();

    if (!inline) {
      await page.keyboard.press("Escape");
      await editor.focus();
    }
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(draft).toBe(staged);
    if (inline) {
      await expect(removed).toBeFocused();
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(draft).toBe(source);
      await expect(lastGrant).toBeFocused();
    }
  });

  test(`the ${presentation} restores usable focus after its final permission row disappears`, async ({ page, studio }) => {
    const source = `// use prisma-8
enum AuditRole {
  /// @access(read)
  REVIEWER = "REVIEWER"
}
model User {
  id String @id
}
`;
    const draft = serve(studio, source);
    const editor = await openSchema(page, studio, 320);
    await page.setViewportSize({ width: 320, height: 640 });
    await jumpTo(page, "AuditRole");
    if (inline) await page.getByRole("switch", { name: "Show role permissions inline for AuditRole" }).press("Space");
    else await page.getByRole("button", { name: "Role permissions for AuditRole" }).click();

    await page.getByRole("button", { name: "REVIEWER holds read. Toggle", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(page.locator("[data-role-matrix]")).toHaveCount(0);
    await expect.poll(draft).toBe(source.replace("@access(read)", "@access()"));
    if (inline) {
      await expect(editor).toBeFocused();
      await expect(page.locator(".cm-line.cm-activeLine")).toContainText("enum AuditRole");
    } else {
      const close = page.getByRole("button", { name: "Close access inspector" });
      await expect(close).toBeFocused();
      await close.press("Enter");
      await editor.focus();
    }
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(draft).toBe(source);
  });
}
