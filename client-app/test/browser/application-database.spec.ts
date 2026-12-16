import { DATABASE_SETTING_INPUTS, resolveDatabaseSettings } from "aws-studio/config/database";
import { FRAMEWORK_INPUT_GROUPS, type DeploymentInputDetails, type DeploymentInputEntry } from "../../shared/deployment-inputs";
import type { ModelEdge, ModelResource, NetworkModel } from "../../shared/model";
import type { ManagedDatabaseModel } from "../../shared/managed-database";
import { location } from "./support/scenarios";
import { expect, test, type StudioFixture } from "./support/test";

const databaseNode = "database:application";
const stackId = "resource:rds";
const writerId = "resource:rds.database";
const localId = "local:postgres";
const cloudBinding = `database:lambda:fixture-0->${writerId}#0`;
const network: NetworkModel = {
  id: "application", name: "Application VPC", constructId: "ApplicationNetworkStack", cidr: "10.0.0.0/16",
  zones: 2, egressOnlyInternetGateway: false, natGateway: false, gatewayEndpoints: [], interfaceEndpoints: [],
  builtInProd: true, monthlyCost: { natGateway: 0, interfaceEndpoints: 0 }, subnets: [],
};
const declaration: ManagedDatabaseModel = {
  id: "application", resource: writerId, networkId: network.id, subnet: "isolated", engine: "postgres", databaseName: "app_db",
  authored: {}, settings: resolveDatabaseSettings({ getContext: () => undefined, env: {} }),
  consumers: [{ target: "lambda:fixture-0", title: "Fixture handler 0", connection: "application", readers: false, maxConnections: 10 }],
};

function withDatabase(studio: StudioFixture) {
  for (const model of Object.values(studio.response.snapshot.models)) {
    const absent = model.mode === "dev";
    const stack: ModelResource = {
      id: stackId, kind: "stack", path: ["rds"], stackClass: "RdsStack", absent, frameworkManaged: "database",
      stackOutputs: [{ name: "RdsDatabaseEndpoint", envName: "RDS_DATABASE_ENDPOINT", symbol: "database.instanceEndpoint.hostname", source: location }],
    };
    const writer: ModelResource = {
      id: writerId, kind: "member", path: ["rds", "database"], parent: stack.id, absent, frameworkManaged: "database",
      typeText: "rds.DatabaseInstance", nativeKind: "resource", networkId: network.id, networkPlacement: "isolated",
    };
    const edges: ModelEdge[] = [
      { id: `contains:${stack.id}->${writer.id}`, relation: "contains", from: stack.id, to: writer.id, label: "Provides database", provenance: "derived" },
      { id: absent ? `${cloudBinding}:local` : cloudBinding, relation: "database", from: "lambda:fixture-0", to: absent ? localId : writer.id, label: "Connects to", provenance: absent ? "derived" : "declared" },
    ];
    Object.assign(model, {
      managedDatabase: declaration, databaseNetworkId: network.id, networks: [network],
      resources: [...model.resources, stack, writer], edges: [...model.edges, ...edges],
      localServices: [{ id: localId, title: "Local PostgreSQL", service: "postgres", image: "postgres:16", volumes: ["postgres_data"], source: location, enabled: absent }],
      ownership: {
        ...model.ownership,
        [stack.id]: { managedBy: "framework", basis: "declared" },
        [writer.id]: { managedBy: "framework", basis: "inherited", from: stack.id },
        [databaseNode]: { managedBy: "framework", basis: "catalog", projectOverride: true },
      },
    });
  }
}

test("one application database keeps its connections and linked infrastructure in both environments", async ({ page, studio }) => {
  withDatabase(studio);
  await studio.goto();
  const map = page.getByRole("list", { name: "Entities in the landscape" });
  const database = map.getByRole("button", { name: /^Application database,/ });
  const databaseConnection = map.getByRole("button", { name: /^Connection: HTTP: Fixture handler 0 to Database: Application database,/ });
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const environments = page.getByRole("group", { name: "Source environment" });
  for (const mode of ["Development", "Production"]) {
    await environments.getByRole("button", { name: mode, exact: true }).click();
    await expect(database).toHaveCount(1);
    await expect(database).toHaveAttribute("data-hover-id", databaseNode);
    for (const id of [stackId, writerId, localId]) await expect(map.locator(`[data-hover-id="${id}"]`)).toHaveCount(0);
    await expect(map.locator('[data-hover-id="resource:fixture0"]')).toHaveCount(1);
    await expect(databaseConnection).toHaveCount(1);
  }

  await databaseConnection.focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Connects to: Application database", exact: true })).toBeVisible();
  const connectionDetail = panel.locator('[data-slot="connection-map-member"]');
  await expect(connectionDetail).toHaveCount(1);
  await connectionDetail.locator(":scope > summary").click();
  await expect(connectionDetail.getByRole("heading", { name: "Development" })).toBeVisible();
  await expect(connectionDetail.getByRole("button", { name: "Database: Local PostgreSQL" })).toBeVisible();
  await expect(connectionDetail.getByRole("heading", { name: "Production" })).toBeVisible();
  await expect(connectionDetail.getByRole("button", { name: "Database: rds.database" })).toBeVisible();

  await database.focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Application database", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/select=database%3Aapplication$/);
  await expect(panel.locator('[data-slot="entity-name"] [data-entity-icon]')).toHaveAttribute("src", "/icons/aws/rds.svg");
  // Each environment's implementation, the shared schema and the owning stack are header facts.
  const implementations = panel.locator('[data-slot="database-environments"]');
  await expect(implementations).toContainText("Local PostgreSQL");
  await expect(implementations).toContainText("Amazon RDS");
  await expect(implementations.locator("[data-entity-icon]")).toHaveCount(0);
  await expect(implementations.locator('[data-slot="schema-link"]')).toBeVisible();
  await expect(implementations.getByText("postgres_data", { exact: true })).toBeVisible();
  const production = panel.locator('[data-slot="database-production-settings"]');
  await production.getByText("Settings", { exact: true }).click();
  await production.getByText("Proxy and connections", { exact: true }).click();
  await expect(production.locator('[data-slot="database-paths"]')).toContainText("Migrations connect directly to the writer");
  await implementations.getByRole("button", { name: "RdsStack", exact: true }).press("Enter");
  await expect(panel.getByRole("heading", { name: "RdsStack", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/select=infrastructure%3Ards$/);
  const exports = panel.locator('[data-slot="stack-exports"]');
  await exports.locator("summary").click();
  await expect(exports.getByText("RdsDatabaseEndpoint", { exact: true }).first()).toBeVisible();
  await panel.getByRole("button", { name: /^Configure application (PostgreSQL|database)$/i }).click();
  await expect(panel.getByRole("heading", { name: "Application database", exact: true })).toBeVisible();
  await page.goBack();
  await expect(panel.getByRole("heading", { name: "RdsStack", exact: true })).toBeVisible();

  await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Database", exact: true }).click();
  await page.getByRole("link", { name: "Configure PostgreSQL", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Application database", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/select=database%3Aapplication$/);
});

test("legacy managed database links reuse the canonical inspector on a narrow map", async ({ page, studio }) => {
  withDatabase(studio);
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.getByRole("complementary", { name: "Inspector" });
  for (const id of [stackId, writerId, localId]) {
    await studio.goto(`/?select=${encodeURIComponent(id)}`);
    await expect(panel.getByRole("heading", { name: "Application database", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/select=database%3Aapplication$/);
    const width = await page.evaluate(() => ({ actual: document.documentElement.scrollWidth, available: innerWidth }));
    expect(width.actual).toBeLessThanOrEqual(width.available);
  }
});

test("database retention reviews the production policy from the development inspector", async ({ page, studio }) => {
  withDatabase(studio);
  studio.reply("POST", "/api/stateful-resources/retention/plan", route => route.fulfill({ json: {
    planId: "database-inspector-retention", expiresAt: "2099-01-01T00:00:00Z",
    effects: ["Deploy the reviewed source before production teardown."],
    changes: [{ file: "framework-config/deployment/stateful-resources.ts", diff: { unified: "+ prod.database.retention = retain" } }],
  } }));
  await studio.goto(`/?select=${encodeURIComponent(databaseNode)}`);
  await page.getByRole("group", { name: "Source environment" }).getByRole("button", { name: "Development", exact: true }).click();
  const production = page.getByRole("complementary", { name: "Inspector" }).locator('[data-slot="database-production-settings"]');
  // Retention is one of the database Settings groups, closed on a fresh inspector like its siblings.
  await production.getByText("Settings", { exact: true }).click();
  await production.getByText("Retention and recovery", { exact: true }).click();
  const retention = production.getByRole("combobox", { name: "Production database retention" });
  await expect(retention).toBeEnabled();
  await expect(production.getByRole("link", { name: "Database recovery" })).toHaveAttribute("href", "/database/retention#production");
  await retention.selectOption("retain");
  await expect(page.getByRole("dialog", { name: "Review lifecycle source" })).toBeVisible();
  expect(studio.requests.find(request => request.path === "/api/stateful-resources/retention/plan")?.body).toMatchObject({
    kind: "database", mode: "prod", retention: "retain",
  });
  expect(studio.requests.filter(request => request.path.startsWith("/api/stateful-resources/")).every(request =>
    request.path === "/api/stateful-resources/source?mode=prod" || request.path === "/api/stateful-resources/retention/plan",
  )).toBe(true);
  await page.getByRole("dialog", { name: "Review lifecycle source" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await production.getByRole("link", { name: "Database recovery" }).click();
  await expect(page).toHaveURL(/\/database\/retention#production$/);
  await expect(page.getByRole("heading", { name: "When the deployment is deleted", exact: true })).toBeVisible();
});

test("reviews deletion protection independently of the final snapshot policy", async ({ page, studio }) => {
  withDatabase(studio);
  studio.reply("GET", "/api/stateful-resources/source", route => route.fulfill({ json: {
    file: "framework-config/deployment/stateful-resources.ts", hash: "fixture", mode: "prod", editDatabaseDeletionProtection: true,
    resources: { database: { retention: "remove" }, cognito: {} }, legacy: { file: "cdk-app/.env.prod", retain: false, configured: false }, problems: [],
  } }));
  studio.reply("POST", "/api/stateful-resources/retention/plan", route => route.fulfill({ json: {
    planId: "protect-writer", expiresAt: "2099-01-01T00:00:00Z", effects: ["A separate deployment is required."],
    changes: [{ file: "framework-config/deployment/stateful-resources.ts", diff: { unified: "+ deletionProtection: true" } }],
  } }));
  await studio.goto(`/?select=${encodeURIComponent(databaseNode)}`);
  const production = page.locator('[data-slot="database-production-settings"]');
  await production.getByText("Settings", { exact: true }).click();
  await production.getByText("Retention and recovery", { exact: true }).click();
  await expect(production.getByRole("combobox", { name: "Production database retention" })).toHaveValue("remove");
  await production.getByRole("combobox", { name: "Production database deletion protection" }).selectOption("on");
  await expect(page.getByRole("dialog", { name: "Review lifecycle source" })).toBeVisible();
  expect(studio.requests.find(request => request.path === "/api/stateful-resources/retention/plan")?.body).toMatchObject({
    kind: "database", mode: "prod", deletionProtection: "on",
  });
});

test("a mode without a database declaration can still inspect its local service", async ({ page, studio }) => {
  withDatabase(studio);
  Object.assign(studio.response.snapshot.models.dev, { managedDatabase: undefined });
  await studio.goto(`/?select=${encodeURIComponent(localId)}`);
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await expect(panel.getByRole("heading", { name: "Local PostgreSQL", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/select=local%3Apostgres$/);
});

test("database recovery offers only retained writers as reference candidates", async ({ page, studio }) => {
  withDatabase(studio);
  studio.reply("GET", "/api/deploy/teardown", route => route.fulfill({ json: { ok: true, value: { remains: [] } } }));
  studio.reply("POST", "/api/stateful-resources/inventory", route => route.fulfill({ json: {
    account: "123456789012",
    region: "us-east-1",
    ledgers: [{
      deployment: "browser-prod",
      mode: "prod",
      observations: [{
        createdAt: "2026-11-28T12:00:00Z",
        phase: "teardown-completed",
        resources: [
          { stack: "browser-prod-RdsStack", logicalId: "PostgresDatabaseAA123456", type: "AWS::RDS::DBInstance", policy: "Retain", physicalId: "snapshot-source", databaseResourceId: "db-OLDWRITER" },
        ],
      }, {
        createdAt: "2026-11-29T12:00:00Z",
        phase: "teardown-completed",
        resources: [
          { stack: "browser-prod-RdsStack", logicalId: "PostgresDatabaseAA123456", type: "AWS::RDS::DBInstance", policy: "Retain", physicalId: "retained-writer", databaseResourceId: "db-WRITER" },
          { stack: "browser-prod-RdsStack", logicalId: "PostgresDatabaseAA123456", type: "AWS::RDS::DBInstance", policy: "Snapshot", physicalId: "snapshot-source" },
          { stack: "browser-prod-RdsStack", logicalId: "ReadReplica156A09E4", type: "AWS::RDS::DBInstance", policy: "Retain", physicalId: "retained-replica" },
        ],
      }],
    }],
  } }));
  await studio.goto("/database/retention#production");
  const recovery = page.getByRole("region", { name: "Retained resource references" });
  await recovery.getByText("Inspect deployed protection", { exact: true }).click();
  await recovery.getByRole("combobox", { name: "Lifecycle destination" }).selectOption("browser-prod");
  await recovery.getByRole("button", { name: "Inspect deployed protection and inventory" }).click();
  await recovery.getByText("Advanced retained-resource recovery", { exact: true }).click();
  await expect(recovery.getByRole("button", { name: "retained-writer", exact: true })).toBeVisible();
  await expect(recovery.getByRole("button", { name: "snapshot-source", exact: true })).toHaveCount(0);
  await expect(recovery.getByRole("button", { name: "retained-replica", exact: true })).toHaveCount(0);
  await recovery.getByText("Snapshots and advanced database resources", { exact: true }).click();
  await expect(recovery.getByText(/Final snapshot policy · snapshot-source/)).toBeVisible();
  await expect(recovery.getByText(/Read replica · retained-replica/)).toBeVisible();
});

test("database input mappings stage symbolic production sources with literal fallbacks", async ({ page, studio }) => {
  withDatabase(studio);
  const sizing = "resource:sizing.productionClass";
  for (const model of Object.values(studio.response.snapshot.models)) {
    Object.assign(model, { managedDatabase: { ...declaration, provisioning: "framework", authored: { instanceClass: "db.t3.micro" }, settingsInputs: {} }, resources: [
      ...model.resources,
      { id: FRAMEWORK_INPUT_GROUPS.database.id, kind: "group", path: [FRAMEWORK_INPUT_GROUPS.database.title], absent: false, frameworkInput: "database" },
      { id: sizing, kind: "input", path: ["sizing", "productionClass"], absent: model.mode === "dev", fromEnv: "PRODUCTION_DB_CLASS" },
      { id: "resource:sizing.dev", kind: "input", path: ["sizing", "dev"], absent: model.mode === "prod", fromEnv: "DEV_CLASS" },
      { id: "resource:sizing.secret", kind: "secret", path: ["sizing", "secret"], absent: false, fromEnv: "DB_TOKEN" },
    ] });
  }
  await studio.goto(`/?select=${encodeURIComponent(databaseNode)}`);
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await panel.locator('[data-slot="database-production-settings"] summary').filter({ hasText: /^Settings$/ }).click();
  await panel.getByRole("button", { name: "Database parameters", exact: true }).click();
  const section = panel.locator('[data-slot="database-setting-inputs"]');
  await section.locator("summary").click();
  await section.getByRole("combobox", { name: "Add input mapping" }).selectOption("instanceClass");
  const inputs = section.getByRole("combobox", { name: "Public input" });
  await expect(inputs.getByRole("option", { name: "sizing.dev", exact: true })).toHaveCount(0);
  await expect(inputs.getByRole("option", { name: "sizing.secret", exact: true })).toHaveCount(0);
  await inputs.selectOption(sizing);
  await expect(section.getByRole("combobox", { name: "Instance class input" })).toHaveValue(sizing);
  await expect(panel.getByRole("textbox", { name: "Instance class", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Review Changes", exact: true }).click();
  await expect.poll(() => studio.requests.find(request => request.path === "/api/edits/batch/plan")?.body).toMatchObject({
    edits: [{ kind: "database", database: "application", settings: { instanceClass: "db.t3.micro" }, settingsInputs: { instanceClass: sizing } }],
  });
});

test("RDS keeps inline fallback editable and links its parameter group and exact CDK override", async ({ page, studio }) => {
  withDatabase(studio);
  const input = "resource:sizing.productionClass";
  const name = DATABASE_SETTING_INPUTS.instanceClass;
  const file = (mode: "dev" | "prod") => `cdk-app/.env.${mode}`;
  const entry = (mode: "dev" | "prod"): DeploymentInputEntry => ({
    name,
    status: mode === "prod" ? "configured" : "missing",
    counterpart: mode === "prod" ? "missing" : "configured",
    sensitive: false, defaulted: false, targets: [],
    owner: "database",
  });
  for (const model of Object.values(studio.response.snapshot.models)) {
    const environmentFiles: ModelResource[] = (["dev", "prod"] as const).map(mode => ({
      id: `envfile:${mode}`, kind: "envFile", path: [file(mode)], absent: mode !== model.mode,
      deploymentFile: { mode, path: file(mode), template: `${file(mode)}.template`, exists: true, entries: [entry(mode)] },
    }));
    Object.assign(model, {
      managedDatabase: { ...declaration, provisioning: "framework", authored: { instanceClass: "db.t3.micro" }, settingsInputs: { instanceClass: input } },
      resources: [
        ...model.resources,
        { id: FRAMEWORK_INPUT_GROUPS.database.id, kind: "group", path: [FRAMEWORK_INPUT_GROUPS.database.title], absent: model.mode === "dev", frameworkInput: "database" },
        { id: input, kind: "input", path: ["sizing", "productionClass"], absent: model.mode === "dev" },
        { id: "envfile:cdk", kind: "envFile", path: ["CDK environment"], absent: false, deploymentFiles: { dev: "envfile:dev", prod: "envfile:prod" } },
        ...environmentFiles,
      ],
    });
  }
  studio.reply("GET", "/api/deployment-inputs/details", async (route, url) => {
    const mode = url.searchParams.get("mode") === "prod" ? "prod" : "dev";
    const details: DeploymentInputDetails = {
      file: file(mode), hash: `browser-file-${mode}`,
      entries: mode === "prod" ? [{ name, value: "db.m7g.large", sensitive: false }] : [],
    };
    await route.fulfill({ json: details });
  });
  await studio.goto(`/?select=${encodeURIComponent(databaseNode)}`);
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const production = panel.locator('[data-slot="database-production-settings"]');
  await production.getByText("Settings", { exact: true }).click();
  await production.getByRole("button", { name: "Database parameters", exact: true }).click();
  await expect(page).toHaveURL(/select=framework%3Adatabase$/);
  await page.goBack();
  await expect(page).toHaveURL(/select=database%3Aapplication$/);
  await production.getByText("Capacity and storage", { exact: true }).click();
  const inline = production.getByRole("textbox", { name: "Instance class", exact: true });
  await expect(inline).toBeEnabled();
  await expect(inline).toHaveValue("db.t3.micro");
  const provenance = production.locator('[data-slot="database-setting-source"]');
  await expect(provenance.getByRole("button", { name: "sizing.productionClass", exact: true })).toBeVisible();
  await provenance.getByRole("button", { name, exact: true }).click();
  await expect(page).toHaveURL(/select=envfile%3Acdk$/);
  await expect(panel.getByRole("textbox", { name: `Value for ${name} in Production`, exact: true })).toBeFocused();
  expect(studio.requests.some(request => request.method === "POST" && request.path.startsWith("/api/edits/"))).toBe(false);
});

test("missing production factory appears once on RDS while workload access stays inspectable", async ({ page, studio }) => {
  withDatabase(studio);
  const { dev, prod } = studio.response.snapshot.models;
  for (const model of [dev, prod]) Object.assign(model, { managedDatabase: { ...declaration, provisioning: "framework" } });
  Object.assign(prod, {
    readinessIssues: [{
      code: "database-factory-missing", severity: "error", entity: databaseNode, related: [writerId], blocksDeployment: true,
      message: "Call createFrameworkDatabase in the application's CDK composition before building its workloads.",
      source: { ...location, file: "cdk-app/lib/application.ts" },
    }],
  });
  await studio.goto(`/?select=${encodeURIComponent(databaseNode)}`);
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const map = page.getByRole("list", { name: "Entities in the landscape" });
  const workloadWire = map.getByRole("button", { name: /^Connection: HTTP: Fixture handler 0 to Database: Application database,/ });
  const sourceEnvironments = page.getByRole("group", { name: "Source environment" });
  for (const mode of ["Development", "Production"]) {
    await sourceEnvironments.getByRole("button", { name: mode, exact: true }).click();
    await expect(panel.getByRole("alert").filter({ hasText: "Production database factory is missing" })).toHaveCount(1);
    await expect(panel.getByRole("link", { name: /Open cdk-app\/lib\/application\.ts/ })).toBeVisible();
    await expect(workloadWire).toHaveCount(1);
  }
  await panel.locator("summary").filter({ hasText: /^Access to this resource/ }).click();
  await expect(panel.getByRole("button", { name: /Fixture handler 0/ })).toBeVisible();
});
