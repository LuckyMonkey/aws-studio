import assert from "./support/assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { defineDatabase, defineFrameworkConfig, defineInputs, defineNetwork, input } from "aws-studio/config";
import { DATABASE_SETTING_INPUTS } from "aws-studio/config/database";
import { withDeploymentInputs } from "../server/deployment-inputs";
import { creationCapability, planCreation } from "../server/edits/creation";
import { planDatabaseRemoval } from "../server/edits/database-removal";
import { projectModel } from "../server/model/project";
import { withOwnership } from "../server/model/ownership";
import { readDraftEdits } from "../server/server";
import { buildSourceIndex, SourceFiles } from "../server/source";
import type { StudioState } from "../server/snapshot";
import { readCreationRequest } from "../shared/creation";
import { presentConnectionHover } from "../src/connection-presentation";
import { indexModel } from "../src/lookup";
import { buildScene } from "../src/scene/build";
import { connectionStyle, connectionVisible } from "../src/scene/connections";

const vpc = defineNetwork({ id: "application", cidr: "10.0.0.0/16", zones: 2 });
const defaults = { lambda: { runtime: "nodejs24", packaging: "zip", architecture: "arm64", memorySize: 128, timeoutSeconds: 10, bundling: {} } } as const;

test("RDS creation and removal review only the application declaration and preserve the CDK composition", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-rds-operation-"));
  try {
    const write = (relative: string, text: string) => {
      const file = path.resolve(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    write("framework.config.ts", `import { defineFrameworkConfig } from "aws-studio/config";
import { applicationVpc } from "./framework-config/networks/application";
export default defineFrameworkConfig({ defaults: ${JSON.stringify(defaults)}, networks: [applicationVpc], http: [], webSocket: [], events: [], services: [] });
`);
    write("framework-config/networks/application.ts", 'import { defineNetwork } from "aws-studio/config";\nexport const applicationVpc = defineNetwork({ id: "application", cidr: "10.0.0.0/16", zones: 2 });\n');
    const request = readCreationRequest({ kind: "database", vpc: "application" });
    const state = (added: boolean) => {
      const database = added ? defineDatabase({ id: "application", vpc, subnet: "isolated", databaseName: "app_db" }) : undefined;
      const config = defineFrameworkConfig({ defaults, networks: [vpc], http: [], webSocket: [], events: [], services: [], ...(database ? { database } : {}) });
      const models = { dev: withOwnership(projectModel(config, { mode: "dev" })), prod: withOwnership(projectModel(config, { mode: "prod" })) };
      const built = buildSourceIndex(root, models.dev);
      return { snapshot: { models, source: built.index }, built } as unknown as StudioState;
    };
    assert.equal(creationCapability(request)?.feature, "application-database");
    assert.throws(() => planCreation(root, state(false), request), /database factory/);
    const composition = 'import { createFrameworkDatabase as database } from "aws-studio/cdk/rds-stack";\nexport const build = (app, settings) => database(app, settings);\n';
    write("cdk-app/lib/application.ts", composition);
    const created = planCreation(root, state(false), request);
    assert.deepEqual(created.expected.database, { id: "application", networkId: "application", subnet: "isolated", databaseName: "app_db" });
    assert.deepEqual([...created.overrides.keys()].map(file => path.relative(root, file).replaceAll("\\", "/")).sort(), ["framework-config/databases/application.ts", "framework.config.ts"]);
    for (const [file, text] of created.overrides) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }

    const createdState = state(true);
    assert.equal(createdState.snapshot.models.dev.ownership?.["database:application"]?.managedBy, "developer");
    assert.throws(() => planCreation(root, createdState, request), /already declares a primary database/);
    write("framework-config/other.ts", 'export { applicationDatabase } from "./databases/application";\n');
    assert.throws(() => planDatabaseRemoval(root, createdState, "application", new SourceFiles()), /framework-config\/other.ts/);
    const other = path.join(root, "framework-config/other.ts");
    writeFileSync(other, "export {};\n");
    const policy = "framework-config/deployment/stateful-resources.ts";
    write(policy, 'export const statefulResources = { prod: { database: { reference: { instanceIdentifier: "retained-fixture" } } } };\n');
    assert.throws(() => planDatabaseRemoval(root, createdState, "application", new SourceFiles()), /Clear the retained database reference/);
    write(policy, 'export const statefulResources = { prod: { database: { retention: "retain" } } };\n');
    write("framework-config/display-names.ts", 'export const displayNames = { "database:application": "Reporting", "island:vpc:application": "VPC" };\n');
    const removed = planDatabaseRemoval(root, createdState, "application", new SourceFiles());
    assert.equal(removed.find(change => change.file.endsWith("application.ts"))?.after, null);
    assert.doesNotMatch(removed.find(change => change.file.endsWith("framework.config.ts"))?.after ?? "", /applicationDatabase/);
    const names = removed.find(change => change.file.endsWith("display-names.ts"))?.after ?? "";
    assert.doesNotMatch(names, /database:application/);
    assert.match(names, /island:vpc:application/);
    assert.equal(readFileSync(path.join(root, "cdk-app/lib/application.ts"), "utf8"), composition);
    assert.deepEqual(readDraftEdits([{ kind: "removeDatabase", database: "application" }]), [{ kind: "removeDatabase", database: "application" }]);
    assert.throws(() => readDraftEdits([{ kind: "removeDatabase", database: "../application" }]));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a database input creation reviews the catalog and exact RDS mapping together", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-rds-create-mapping-"));
  try {
    const write = (relative: string, text: string) => {
      const file = path.join(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      return file;
    };
    write("framework.config.ts", `import { defineFrameworkConfig } from "aws-studio/config";
import { applicationDatabase } from "./framework-config/databases/application";
import { inputs } from "./framework-config/inputs";
export default defineFrameworkConfig({ defaults: ${JSON.stringify(defaults)}, database: applicationDatabase, inputs, http: [], webSocket: [], events: [], services: [] });
`);
    write("framework-config/inputs/index.ts", 'import { defineInputs } from "aws-studio/config";\nexport const inputs = defineInputs({});\n');
    const source = 'import { defineDatabase } from "aws-studio/config";\nexport const applicationDatabase = defineDatabase({ id: "application", vpc: applicationVpc, settings: { instanceClass: "db.t3.micro" } });\n';
    const file = write("framework-config/databases/application.ts", source);
    const config = defineFrameworkConfig({ defaults, networks: [vpc], database: defineDatabase({ id: "application", vpc, settings: { instanceClass: "db.t3.micro" } }), http: [], webSocket: [], events: [], services: [] });
    const models = { dev: withOwnership(projectModel(config, { mode: "dev" })), prod: withOwnership(projectModel(config, { mode: "prod" })) };
    const built = buildSourceIndex(root, models.dev);
    const state = { snapshot: { models, source: built.index }, built } as unknown as StudioState;
    const request = readCreationRequest({ kind: "input", id: "writerClass", group: "database", linkedToEnv: true, envName: "APP_DB_INSTANCE_CLASS", databaseId: "application", databaseField: "instanceClass" });
    const proposal = planCreation(root, state, request);
    assert.deepEqual(proposal.expected.databaseInput, { id: "application", field: "instanceClass", input: "resource:database.writerClass" });
    assert.match(proposal.overrides.get(file) ?? "", /settingsInputs: \{ instanceClass: inputs\.database\.writerClass \}/);
    assert.match(proposal.overrides.get(file) ?? "", /instanceClass: "db\.t3\.micro"/);
    assert.match(proposal.overrides.get(path.join(root, "framework-config/inputs/database-writer-class.ts")) ?? "", /input\.fromEnv\("APP_DB_INSTANCE_CLASS"\)/);
    assert.equal(readFileSync(file, "utf8"), source);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("production parameter wiring preserves canonical sources and the addressable group in both maps", () => {
  const root = mkdtempSync(path.join(tmpdir(), "studio-rds-parameter-wiring-"));
  try {
    mkdirSync(path.join(root, "cdk-app"));
    writeFileSync(path.join(root, "cdk-app/.env.dev"), "DATABASE_INSTANCE_CLASS=dev-fixture-value\n");
    writeFileSync(path.join(root, "cdk-app/.env.prod"), "DATABASE_INSTANCE_CLASS=prod-fixture-value\nDATABASE_MAX_STORAGE_GIB=\n");
    const topology = { defaults, networks: [vpc], http: [], webSocket: [], events: [], services: [] };
    const inputs = defineInputs({ sizing: { databaseClass: input.fromEnv("APP_DB_CLASS") } });
    const database = defineDatabase({ id: "application", vpc, subnet: "isolated", settingsInputs: { instanceClass: inputs.sizing.databaseClass } });
    const config = defineFrameworkConfig({ ...topology, inputs, database });
    const declared = { dev: projectModel(config, { mode: "dev" }), prod: projectModel(config, { mode: "prod" }) };
    const dev = withDeploymentInputs(root, declared.dev, declared);
    const prod = withDeploymentInputs(root, declared.prod, declared);
    const group = "framework:database", parameter = "resource:sizing.databaseClass", destination = "database:application";
    const links = prod.edges.filter(edge => edge.relation === "databaseSetting");
    assert.deepEqual(links.map(edge => [edge.from, edge.to, edge.provenance]), [
      [parameter, destination, "declared"], [`${group}.instanceClass`, destination, "source"],
    ]);
    assert.equal(prod.resources.find(resource => resource.id === parameter)?.parent, "resource:sizing");
    assert.match(links[0]!.detail ?? "", /override takes precedence/);
    assert.equal(links[1]!.source?.file, "cdk-app/.env.prod");
    assert.doesNotMatch(JSON.stringify(links), /fixture-value/);
    assert.equal(dev.edges.some(edge => edge.relation === "databaseSetting"), false);
    const stale = withDeploymentInputs(root, { ...prod, stale: true }, { dev, prod });
    assert.equal(stale.resources.filter(resource => resource.id === group).length, 1);
    assert.equal(stale.resources.filter(resource => resource.id === `${group}.instanceClass`).length, 1);

    for (const model of [dev, prod]) {
      const scene = buildScene(model, { layoutModels: [dev, prod] });
      const node = scene.nodes.find(node => node.id === group)!;
      assert.equal(node.label, "Database parameters");
      assert.equal(node.presenceText, "Settings for production RDS.");
      const connection = scene.edges.find(edge => edge.edge.relation === "databaseSetting")!;
      assert.deepEqual([connection.from, connection.to, connection.categories], [group, destination, ["inputs"]]);
      assert.deepEqual(connection.availability, { dev: false, prod: true });
      assert.equal(connection.otherLens, model.mode === "dev" ? "prod" : undefined);
      assert.ok(scene.routes[connection.id]?.points.length);
      assert.equal(connectionStyle(connection.edge, "inputs", node, undefined).dashed, true);
      assert.equal(connectionVisible(connection, new Set(), parameter), true, "selection retains links to a source outside the synthetic group");
      assert.ok(presentConnectionHover(connection, { dev: indexModel(dev), prod: indexModel(prod) }).rows.some(row => row.label.includes("sizing.databaseClass")));
    }

    writeFileSync(path.join(root, "cdk-app/.env.prod"), "");
    const aliases = defineInputs(Object.fromEntries(Object.entries(DATABASE_SETTING_INPUTS).map(([key, name]) => [key, input.fromEnv(name)])));
    const shadowed = defineFrameworkConfig({ ...topology, inputs: aliases, database: defineDatabase({ id: "application", vpc }) });
    const noMappings = { dev: projectModel(shadowed, { mode: "dev" }), prod: projectModel(shadowed, { mode: "prod" }) };
    for (const model of Object.values(noMappings)) {
      const graph = withDeploymentInputs(root, model, noMappings);
      assert.ok(graph.resources.some(resource => resource.id === group));
      assert.ok(!graph.resources.some(resource => resource.parent === group), "catalog aliases keep their original identity");
      assert.ok(!graph.edges.some(edge => edge.relation === "databaseSetting"));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
