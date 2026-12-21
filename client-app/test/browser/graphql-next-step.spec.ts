import type { GraphQLChain } from "aws-studio/contract-chain/graphql-chain";
import type { Page } from "@playwright/test";
import type { CodingTask } from "../../shared/agent-runtime";
import { contractTaskFixture } from "../support/contract-propagation";
import { graphqlChainFixture, uncheckedChainFixture, withChainLink } from "../support/graphql-chain";
import { test, expect, assertAccessible } from "./support/test";

const ready: GraphQLChain = { ...graphqlChainFixture(), inspection: { status: "ready" }, fingerprints: "ready" };
const changed = withChainLink(withChainLink(ready, { id: "prisma-pothos", kind: "reviewed", state: { status: "changed", diffs: [] }, models: { Project: { status: "changed", diffs: [] } }, actions: [] }),
  { ...ready.links[1]!, confidence: { status: "blocked", blockedBy: ["repository-pothos"], diagnostics: [] }, actions: [] });
const changedDatabase = { prisma: { fingerprint: { status: "available", value: "e".repeat(64) } } };
const run = (status: CodingTask["status"], contract: Partial<NonNullable<CodingTask["contract"]>> = {}): CodingTask => {
  const task = contractTaskFixture("client");
  return { ...task, status, contract: { ...task.contract!, run: "sequential", status: "working", ...contract } };
};
const apiReview = withChainLink(ready, { ...ready.links[0]!, confidence: { status: "stale", blockedBy: [], diagnostics: [] }, actions: [{ kind: "acknowledge", scope: { kind: "api" } }] });
const outdated = withChainLink(ready, { id: "pothos-generated", kind: "derived", state: { status: "out-of-date", reasons: ["schema-changed"], files: [] }, checks: { schema: { status: "passed" }, documents: { status: "passed" }, "generated-files": { status: "failed", diagnostics: [] } }, actions: [] });

/** The journey from everything out of sync to all approved, by agent and by hand. */
const journey: readonly { readonly name: string; readonly chain: GraphQLChain; readonly task?: CodingTask; readonly section?: string; readonly says: RegExp; readonly main: string | null }[] = [
  { name: "out of sync", chain: uncheckedChainFixture(changedDatabase), says: /database contract changed/, main: "Check again" },
  { name: "checked", chain: changed, says: /^Project changed/, main: "Propagate with agent" },
  { name: "agent working", chain: changed, task: run("running"), says: /working on client operations, stage 3 of 3/, main: "View agent progress" },
  { name: "agent ready", chain: changed, task: run("awaiting_review", { status: "ready" }), says: /passed its checks/, main: "Review agent update" },
  { name: "agent failed", chain: changed, task: run("failed"), says: /agent stopped/, main: "See what failed" },
  { name: "agent conflicted", chain: changed, task: run("conflicted"), says: /changed after the agent started/, main: "Open agent update" },
  { name: "review by hand", chain: apiReview, says: /ready for your review/, main: "Review API behavior" },
  { name: "regenerate by hand", chain: outdated, section: "explorer", says: /out of date/, main: "Regenerate GraphQL" },
  { name: "approved", chain: ready, says: /All stages approved/, main: null },
  { name: "approved, after a restart", chain: uncheckedChainFixture({}, true), says: /nothing has changed since/, main: "Check again" },
  { name: "matching, never approved", chain: uncheckedChainFixture(), says: /hashes match your files/, main: "Check again" },
];
async function open(page: Page, studio: { reply: Function; goto: (path: string) => Promise<void> }, state: typeof journey[number]) {
  studio.reply("GET", "/api/graphql/chain", (route: { fulfill: Function }) => route.fulfill({ json: state.chain }));
  studio.reply("GET", "/api/agent-tasks", (route: { fulfill: Function }) => route.fulfill({ json: { tasks: state.task ? [state.task] : [] } }));
  await studio.goto(`/graphql/${state.section ?? "schema"}`);
  await expect(page.locator('[data-ui="graphql-chain"] [role="status"]')).toHaveText(state.says);
}

for (const state of journey) test(`one sentence and one filled button lead: ${state.name}`, async ({ page, studio }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await open(page, studio, state);
  const actions = page.locator('[data-ui="graphql-chain"] [data-ui="workbench-actions"]');
  // Explorer's own Run belongs to its request form, not to the contract.
  const filled = page.locator('[data-ui="graphql-chain"], [aria-labelledby="graphql-chain-detail-heading"], [aria-label="Contract update"]').locator('[data-variant="primary"]');
  await expect(filled).toHaveCount(state.main ? 1 : 0);
  if (state.main) {
    const main = actions.getByRole("button", { name: state.main, exact: true });
    await expect(main).toHaveAttribute("data-variant", "primary");
    await expect(main).toBeEnabled();
    // The step sits at the header's trailing edge in every state, so the eye never has to hunt for it.
    const edges = await Promise.all([main, actions].map(async item => { const box = (await item.boundingBox())!; return box.x + box.width; }));
    expect(edges[0]).toBeCloseTo(edges[1]!, 0);
    await expect(page.getByRole("button", { name: state.main, exact: true })).toHaveCount(state.task ? 2 : 1);
  }
});

for (const width of [1440, 768, 390, 320]) test(`every step fits its header at ${width}px`, async ({ page, studio }) => {
  await page.setViewportSize({ width, height: 1000 });
  const plate = page.getByRole("region", { name: "Contract chain layers", exact: true });
  for (const state of journey) {
    await open(page, studio, state);
    const fit = await page.locator('[data-ui="graphql-chain"]').evaluate(band => {
      const status = band.querySelector('[role="status"]')!, actions = band.querySelector('[data-ui="workbench-actions"]')!, main = actions.querySelector('[data-variant="primary"]');
      const text = document.createRange(); text.selectNodeContents(status);
      const plate = band.querySelector('[aria-label="Contract chain layers"]')!.getBoundingClientRect();
      // The page clips what overflows, so its scroll width cannot show a sentence or plate that runs past the edge.
      const edge = Math.max(text.getBoundingClientRect().right, actions.getBoundingClientRect().right, plate.right);
      return { edge, status: text.getBoundingClientRect().bottom, actions: actions.getBoundingClientRect(), main: main?.getBoundingClientRect(), stacked: actions.getBoundingClientRect().x < 40 };
    });
    expect(fit.edge, state.name).toBeLessThanOrEqual(width - 16);
    // A long sentence never runs under the buttons, and stacked buttons lead with the step.
    if (fit.stacked) { expect(fit.status, state.name).toBeLessThanOrEqual(fit.actions.y); if (fit.main) expect([fit.main.x, fit.main.y], state.name).toEqual([fit.actions.x, fit.actions.y]); }
    await expect(plate).toBeVisible();
  }
});

test("a restart keeps an approved chain green, and only a check calls it verified", async ({ page, studio }) => {
  await open(page, studio, journey.find(state => state.name === "approved, after a restart")!);
  const gates = page.locator("[data-chain-link] button");
  await expect(gates).toHaveCount(3);
  const accept = await page.evaluate(() => { const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(--accept)"; const color = getComputedStyle(probe).color; probe.remove(); return color; });
  for (const gate of await gates.all()) {
    await expect(gate).toHaveAccessibleName(/: Saved approval$/);
    await expect(gate.locator('[data-status-shape="passed"]')).toHaveCSS("color", accept);
  }
  await expect(page.getByRole("button", { name: /: Approved$/ })).toHaveCount(0);
  await assertAccessible(page);
});

test("the header opens the agent run it describes", async ({ page, studio }) => {
  const state = journey.find(item => item.name === "agent ready")!;
  await open(page, studio, state);
  await page.locator('[data-ui="graphql-chain"]').getByRole("button", { name: "Review agent update", exact: true }).press("Enter");
  await expect(page.getByRole("region", { name: "Coding", exact: true }).or(page.getByRole("tab", { name: "Coding", exact: true })).first()).toBeVisible();
});

test("a check started from the header keeps its button, fill and focus until the next step is known", async ({ page, studio }) => {
  let phase: "stale" | "checking" | "ready" = "stale";
  studio.reply("GET", "/api/graphql/chain", route => {
    if (new URL(route.request().url()).search.includes("check=")) phase = "checking";
    return route.fulfill({ json: phase === "stale" ? uncheckedChainFixture(changedDatabase) : phase === "checking" ? { ...uncheckedChainFixture(changedDatabase), inspection: { status: "checking", message: "Checking saved source." } } : changed });
  });
  await studio.goto("/graphql");
  const actions = page.locator('[data-ui="graphql-chain"] [data-ui="workbench-actions"]');
  const check = actions.getByRole("button", { name: "Check again", exact: true });
  await expect(check).toHaveAttribute("data-variant", "primary");
  const before = await check.boundingBox();
  await check.click();
  const busy = actions.getByRole("button", { name: "Checking…", exact: true });
  await expect(busy).toHaveAttribute("data-variant", "primary");
  expect(await busy.boundingBox()).toEqual(before);
  await expect(actions.locator('[data-variant="primary"]')).toHaveCount(1);
  phase = "ready";
  await expect(actions.getByRole("button", { name: "Propagate with agent", exact: true })).toHaveAttribute("data-variant", "primary");
  await expect(check).toHaveAttribute("data-variant", "quiet");
});

for (const elsewhere of [false, true]) test(`regenerating from the header ${elsewhere ? "never pulls focus from other work" : "hands keyboard focus to the header's next control"}`, async ({ page, studio }) => {
  let regenerated = false, release!: () => void;
  const running = new Promise<void>(resolve => { release = resolve; });
  studio.reply("GET", "/api/graphql/chain", route => route.fulfill({ json: regenerated ? ready : outdated }));
  studio.reply("POST", "/api/commands/graphql%3Aregenerate", async route => { await running; regenerated = true; return route.fulfill({ json: { command: "graphql:regenerate", exitCode: 0, output: "Generated", durationMs: 2 } }); });
  await studio.goto("/graphql/schema");
  const header = page.locator('[data-ui="graphql-chain"]');
  await header.getByRole("button", { name: "Regenerate GraphQL", exact: true }).press("Enter");
  await expect(header.getByRole("button", { name: "Regenerating GraphQL…", exact: true })).toHaveAttribute("data-variant", "primary");
  const search = page.getByPlaceholder("Find a type or field");
  if (elsewhere) await search.focus();
  release();
  await expect(header.getByText("All stages approved. Saved source and independent checks agree.")).toBeVisible();
  await expect(elsewhere ? search : header.getByRole("button", { name: "Check again", exact: true })).toBeFocused();
});
