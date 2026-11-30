import { resolveDatabaseSettings } from "aws-studio/config/database";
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
  await expect(panel.getByRole("region", { name: "Environments" })).toContainText("Local PostgreSQL");
  await expect(panel.getByRole("region", { name: "Environments" })).toContainText("Amazon RDS");
  const infrastructure = panel.locator("summary").filter({ hasText: /^Infrastructure$/ });
  await infrastructure.focus();
  await page.keyboard.press("Enter");
  await panel.getByRole("button", { name: "Inspect database stack", exact: true }).press("Enter");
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

test("a mode without a database declaration can still inspect its local service", async ({ page, studio }) => {
  withDatabase(studio);
  Object.assign(studio.response.snapshot.models.dev, { managedDatabase: undefined });
  await studio.goto(`/?select=${encodeURIComponent(localId)}`);
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await expect(panel.getByRole("heading", { name: "Local PostgreSQL", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/select=local%3Apostgres$/);
});
