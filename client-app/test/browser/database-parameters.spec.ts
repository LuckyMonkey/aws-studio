import { resolveDatabaseSettings } from "aws-studio/config/database";
import { FRAMEWORK_INPUT_GROUPS } from "../../shared/deployment-inputs";
import type { DatabaseSettingInputMappings, ManagedDatabaseModel } from "../../shared/managed-database";
import type { ModelResource } from "../../shared/model";
import { expect, test, type StudioFixture } from "./support/test";

const group = FRAMEWORK_INPUT_GROUPS.database;
const writerSize = "resource:database.writerSize";
const allocatedStorage = "resource:deployment.productionStorage";
const publicParameters: readonly ModelResource[] = [
  { id: writerSize, kind: "input", parent: "resource:database", path: ["database", "writerSize"], absent: false, authoredValue: "db.t4g.small" },
  { id: allocatedStorage, kind: "input", parent: "resource:deployment", path: ["deployment", "productionStorage"], absent: false, fromEnv: "PRODUCTION_STORAGE", default: "30" },
];

function fixture(studio: StudioFixture, settingsInputs: DatabaseSettingInputMappings, resources: readonly ModelResource[] = []) {
  const database: ManagedDatabaseModel = {
    id: "application", resource: "resource:rds.database", networkId: "application", subnet: "isolated", engine: "postgres",
    databaseName: "app_db", provisioning: "framework", settings: resolveDatabaseSettings({ getContext: () => undefined, env: {} }),
    authored: {}, settingsInputs,
  };
  for (const model of Object.values(studio.response.snapshot.models)) {
    const parameters: ModelResource = { id: group.id, path: [group.title], kind: "group", frameworkInput: "database", absent: model.mode === "dev" };
    Object.assign(model, { managedDatabase: database, resources: [...model.resources, parameters, ...resources],
      ownership: { ...model.ownership, [group.id]: { managedBy: "framework", basis: "catalog" } } });
  }
}

test("database parameters offer overrides and link to the canonical inline settings editor", async ({ page, studio }) => {
  fixture(studio, {});
  await studio.goto(`/?select=${encodeURIComponent(group.id)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByRole("heading", { name: "Database parameters", exact: true })).toBeVisible();
  await expect(inspector.getByRole("region", { name: "Read by", exact: true })).toHaveCount(0);
  await inspector.locator("summary").filter({ hasText: /^Deployment overrides$/ }).click();
  await expect(inspector.getByText("Deployment review uses the selected target’s CDK context and input file.", { exact: false })).toBeVisible();
  await expect(inspector.getByRole("button", { name: "Open cdk-app/.env.prod", exact: true })).toBeVisible();
  await inspector.getByRole("combobox", { name: "Setting to override", exact: true }).selectOption("instanceClass");
  await expect(inspector.getByRole("button", { name: /DATABASE_INSTANCE_CLASS/ })).toBeVisible();
  await expect(inspector.getByRole("textbox", { name: "Instance class", exact: true })).toHaveCount(0);
  // The database is a header fact of its parameter group.
  await inspector.getByRole("button", { name: "Application database", exact: true }).click();
  const production = inspector.locator('[data-slot="database-production-settings"]');
  await production.locator("summary").filter({ hasText: /^Settings$/ }).click();
  await production.locator("summary").filter({ hasText: /^Capacity and storage$/ }).click();
  const instanceClass = production.getByRole("textbox", { name: "Instance class", exact: true });
  await expect(instanceClass).toHaveValue("db.t3.micro");
  await instanceClass.fill("db.t4g.small");
  await inspector.getByRole("button", { name: "Review Changes", exact: true }).click();
  await expect.poll(() => studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({
    edits: [{ kind: "database", database: "application", settings: { instanceClass: "db.t4g.small" } }],
  });
});

test("add a database source parameter with the shared input creator", async ({ page, studio }) => {
  fixture(studio, {});
  await studio.goto(`/?select=${encodeURIComponent(group.id)}`);
  await page.getByRole("button", { name: "Add parameter", exact: true }).click();
  const creator = page.getByRole("dialog", { name: "Create input parameter or secret", exact: true });
  await expect(creator.getByRole("switch", { name: "Link to .env file", exact: true })).toHaveAttribute("aria-checked", "false");
  await expect(creator).toContainText("inputs.database");
  await creator.getByRole("textbox", { name: "Stable identifier", exact: true }).fill("writerClass");
  await creator.getByRole("textbox", { name: "Value", exact: true }).fill("db.t4g.small");
  await creator.getByRole("button", { name: "Review generated changes", exact: true }).click();
  await expect.poll(() => studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({
    edits: [{ kind: "create", request: { kind: "input", group: "database", linkedToEnv: false, value: "db.t4g.small" } }],
  });
});

test("shows both public sources and their exact RDS mappings from the database parameters page", async ({ page, studio }) => {
  fixture(studio, { instanceClass: writerSize, allocatedStorage }, publicParameters);
  await studio.goto(`/?select=${encodeURIComponent(group.id)}`);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const list = inspector.getByRole("region", { name: "Public parameters", exact: true });
  const writer = list.getByRole("listitem").filter({ hasText: "writerSize" });
  await expect(writer).toContainText("Source value · db.t4g.small");
  await expect(writer).toContainText("Maps to Instance class");
  const storage = list.getByRole("listitem").filter({ hasText: "productionStorage" });
  await expect(storage).toContainText("Maps to Allocated storage");
  await expect(storage.getByRole("button", { name: "Edit PRODUCTION_STORAGE in cdk-app/.env.prod", exact: true })).toBeVisible();
  await writer.getByRole("button", { name: "writerSize", exact: true }).click();
  await expect(page).toHaveURL(/select=resource%3Adatabase\.writerSize$/);
});

test("selects target settings and creates an input mapping in one review", async ({ page, studio }) => {
  fixture(studio, {});
  Object.assign(studio.response.snapshot.models.prod.managedDatabase!, { settingsTargets: [
    { name: "fixture-stage", inputFile: "cdk-app/.env.stage", sources: { instanceClass: { kind: "literal" } }, values: { instanceClass: "db.t3.micro" } },
    { name: "fixture-prod", inputFile: "cdk-app/.env.release", sources: { instanceClass: { kind: "override", variable: "DATABASE_INSTANCE_CLASS" } }, values: {} },
  ] });
  await studio.goto("/?select=database%3Aapplication");
  const production = page.locator('[data-slot="database-production-settings"]');
  await production.locator("summary").filter({ hasText: /^Settings$/ }).click();
  await production.locator("summary").filter({ hasText: /^Capacity and storage$/ }).click();
  await expect(production.getByText("Effective db.t3.micro · Inline fallback", { exact: true })).toBeVisible();
  await production.getByRole("combobox", { name: "Production target" }).selectOption("fixture-prod");
  await expect(production.getByText("Effective value hidden · DATABASE_INSTANCE_CLASS in cdk-app/.env.release", { exact: true })).toBeVisible();
  await production.getByRole("button", { name: "Create and map input for Instance class", exact: true }).click();
  const creator = page.getByRole("dialog", { name: "Create and map database input", exact: true });
  await expect(creator).toContainText("settings.instanceClass");
  await expect(creator.getByRole("switch", { name: "Secret", exact: true })).toHaveCount(0);
  await creator.getByRole("button", { name: "Review generated changes", exact: true }).click();
  await expect.poll(() => studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({
    edits: [{ kind: "create", request: { kind: "input", id: "instanceClass", group: "database", databaseId: "application", databaseField: "instanceClass" } }],
  });
});
