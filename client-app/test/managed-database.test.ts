import assert from "./support/assert";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readDatabaseDraft, readDatabasePlacementDraft, type DatabaseSettingInputMappings } from "../shared/managed-database";
import { planDatabaseSettings } from "../server/edits/database";
import { assessOwnership } from "../server/edits/ownership-guard";
import { SourceFiles } from "../server/source";
import { locateManagedDatabase } from "../server/source/database";
import type { StudioState } from "../server/snapshot";

const request = (settings: unknown = { multiAz: true }) => ({ kind: "database", database: "application", settings });
test("database placement requests require one registered identity and never accept public or absent placement", () => {
  const edit = { kind: "databasePlacement", database: "application", vpc: "analytics", subnet: "isolated" };
  assert.deepEqual(readDatabasePlacementDraft(edit), edit);
  for (const raw of [{ ...edit, subnet: "public" }, { ...edit, subnet: "none" }, { ...edit, vpc: null }, { ...edit, database: "../application" }, { ...edit, consumers: [] }, { ...edit, settings: {} }, { ...edit, file: "anything.ts" }]) assert.throws(() => readDatabasePlacementDraft(raw));
});
test("managed database HTTP drafts validate names, topology and typed settings", () => {
  assert.deepEqual(readDatabaseDraft(request()), request());
  const settings = { storageType: "gp3", allocatedStorage: 400, maxAllocatedStorage: 1000, iops: 12000, throughput: 500, readReplicaCount: 2, backupRetentionDays: 7 };
  assert.deepEqual(readDatabaseDraft(request(settings)), request(settings));
  assert.throws(() => readDatabaseDraft(request({ readReplicaCount: 1, backupRetentionDays: 0 })), /settings.readReplicaCount requires positive settings.backupRetentionDays/);
  assert.throws(() => readDatabaseDraft(request({ engineVersion: "latest" })), /settings.engineVersion must be a PostgreSQL/);
  for (const raw of [
    { ...request(), database: "../application" }, { ...request(), path: "cdk-app/database.ts" },
    { ...request(), networkId: "other" }, { ...request(), id: "other" },
    request({ multiAz: "true" }), request({ readReplicaCount: 1, backupRetentionDays: 0 }),
    request({ allocatedStorage: "20" }), request({ engineVersion: "latest" }),
    request({ engine: "mysql" }), request({ instanceClass: "t3.micro" }),
    request({ constructor: 1 }), request(JSON.parse('{"__proto__":true}')),
    request(Object.create({ multiAz: true })), Object.assign(Object.create({ kind: "database" }), request()),
  ]) assert.throws(() => readDatabaseDraft(raw));
  const binding = { ...request(), settingsInputs: { multiAz: "resource:databaseSizing.standby" } };
  assert.deepEqual(readDatabaseDraft(binding), binding);
  for (const settingsInputs of [{ arbitrary: "resource:databaseSizing.standby" }, { multiAz: "secret:abc" }, { multiAz: 42 }, []]) {
    assert.throws(() => readDatabaseDraft({ ...request(), settingsInputs }), /declared public input/);
  }
});

function fixture(run: (root: string, file: string, before: string, state: StudioState) => void): void {
  const root = mkdtempSync(path.join(tmpdir(), "studio-managed-database-"));
  try {
    const file = path.join(root, "framework-config/databases/application.ts");
    mkdirSync(path.dirname(file), { recursive: true });
    const before = `import { defineDatabase as managedPostgres } from "aws-studio/config";
export const applicationDatabase = managedPostgres({
  id: "application", resource: resources.rds.database, vpc: applicationVpc,
  settings: {
    // Retain this operational explanation.
    instanceClass: 'db.t3.micro',
    multiAz: false,
    proxyEnabled: false,
  },
});\n`;
    writeFileSync(file, before);
    writeFileSync(path.join(root, "framework.config.ts"), 'import { applicationDatabase as primary } from "./framework-config/databases/application"; defineFrameworkConfig({ database: primary });');
    const managedDatabase = { id: "application", authored: { instanceClass: "db.t3.micro", multiAz: false, proxyEnabled: false } };
    const state = { snapshot: { models: { dev: { managedDatabase }, prod: { managedDatabase } } } } as unknown as StudioState;
    run(root, file, before, state);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("managed database source follows its imported declaration and changes only edited settings", () => fixture((root, file, before, state) => {
  const located = locateManagedDatabase(root, new SourceFiles());
  assert.equal(located?.id, "application");
  assert.equal(located?.file, file);
  const result = planDatabaseSettings(root, state, "application", { instanceClass: "db.t3.micro", multiAz: true, proxyEnabled: false }, new SourceFiles());
  assert.equal(result.after, before.replace("multiAz: false", "multiAz: true"));
  assert.equal(readFileSync(file, "utf8"), before, "planning writes no source");
  const removal = planDatabaseSettings(root, state, "application", { instanceClass: "db.t3.micro", multiAz: false }, new SourceFiles());
  assert.equal(removal.after, before.replace("    proxyEnabled: false,\n", ""));
}));

test("database input mappings stage exact catalog references and preserve fallback source", () => fixture((root, file, before, state) => {
  const inputsFile = path.join(root, "framework-config/inputs.ts");
  const configFile = path.join(root, "framework.config.ts");
  writeFileSync(inputsFile, 'import { defineInputs, input } from "aws-studio/config"; export const inputs = defineInputs({ sizing: { standby: input.value("true"), legacy: input.secret("LEGACY_TOKEN") } });');
  writeFileSync(configFile, 'import { applicationDatabase as primary } from "./framework-config/databases/application"; import { inputs } from "./framework-config/inputs"; defineFrameworkConfig({ database: primary, inputs });');
  const model = state.snapshot.models.dev;
  const authored = model.managedDatabase!.authored;
  const mapState = (settingsInputs: DatabaseSettingInputMappings, provisioning: "framework" | "native" = "framework") => {
    const graph = { ...model, managedDatabase: { ...model.managedDatabase!, provisioning, settingsInputs }, resources: [
      { kind: "input", absent: false, id: "resource:sizing.standby", path: ["sizing", "standby"], authoredValue: "true" },
      { kind: "secret", absent: false, id: "resource:sizing.legacy", path: ["sizing", "legacy"], fromEnv: "LEGACY_TOKEN" },
    ] };
    return { snapshot: { models: { dev: graph, prod: graph } } } as unknown as StudioState;
  };
  const wanted = { multiAz: "resource:sizing.standby" };
  const planned = planDatabaseSettings(root, mapState({}), "application", authored, new SourceFiles(), wanted);
  assert.match(planned.after, /import \{ inputs \} from "\.\.\/inputs";/);
  assert.match(planned.after, /settingsInputs: \{ multiAz: inputs\.sizing\.standby \}/);
  assert.match(planned.after, /\/\/ Retain this operational explanation\./);
  assert.match(planned.after, /multiAz: false/);
  assert.equal(readFileSync(file, "utf8"), before);
  const files = new SourceFiles(new Map([[file, planned.after]]));
  const removed = planDatabaseSettings(root, mapState(wanted), "application", authored, files, {});
  assert.doesNotMatch(removed.after, /import \{ inputs \}|inputs\.sizing\.standby/);
  assert.match(removed.after, /multiAz: false/);
  assert.throws(() => planDatabaseSettings(root, mapState({}), "application", authored, new SourceFiles(), { multiAz: "resource:sizing.legacy" }), /public input declared for production/);
  const computed = new SourceFiles(new Map([[file, planned.after.replace("inputs.sizing.standby", "chooseSizing()")]]));
  assert.throws(() => planDatabaseSettings(root, mapState(wanted), "application", authored, computed, {}), /computed/);
  assert.throws(() => planDatabaseSettings(root, state, "application", authored, new SourceFiles(), wanted), /framework upgrade/);
  assert.throws(() => planDatabaseSettings(root, mapState({}, "native"), "application", authored, new SourceFiles(), wanted), /provisioned RDS/);
}));

test("the catalog database keeps project settings editable and reviews changes to its owner separately", () => fixture((root, file, before, state) => {
  const id = "database:application";
  const model = { ...state.snapshot.models.dev, targets: [], resources: [], ownership: { [id]: { managedBy: "framework", basis: "catalog", projectOverride: true } } };
  const snapshot = { snapshot: { models: { dev: model, prod: model } }, built: {} } as unknown as StudioState;
  const assess = (after: string) => assessOwnership(root, snapshot, [{ file, before, after }]);
  assert.deepEqual(assess(before.replace("multiAz: false", "multiAz: true")), []);
  assert.deepEqual(assess(before.replace("vpc: applicationVpc", 'vpc: analyticsVpc, subnet: "isolated"')), []);
  assert.throws(() => assess(before.replace("resources.rds.database", "resources.other.database")), /platform maintains it/);
  const override = before.replace('id: "application"', 'id: "application", managedBy: "developer"');
  assert.deepEqual(assess(override).map(change => [change.entity, change.from, change.to]), [[id, "framework", "developer"]]);
  assert.throws(() => assess(override.replace("multiAz: false", "multiAz: true")), /both its ownership.*and its definition/);
  const explicitLock = override.replace('managedBy: "developer"', 'managedBy: "framework"');
  assert.throws(() => assess(explicitLock.replace("multiAz: false", "multiAz: true")), /both its ownership.*and its definition/);
  writeFileSync(file, override);
  assert.deepEqual(assessOwnership(root, snapshot, [{ file, before: override, after: before }]).map(change => [change.from, change.to]), [["developer", "framework"]]);
}));

test("managed database source refuses hidden, computed, stale and unsupported settings", () => fixture((root, file, before, state) => {
  for (const text of [
    before.replace('from "aws-studio/config"', 'from "./custom"'),
    before.replace("multiAz: false", "multiAz: shouldReplicate()"),
    before.replace("multiAz: false", "...defaults, multiAz: false"),
    before.replace("settings: {", "settings: computed({"),
    before.replace("proxyEnabled: false", "proxyEnabled: true"),
    before.replace('id: "application"', 'id: "other"'),
  ]) {
    const files = new SourceFiles(new Map([[file, text]]));
    assert.throws(() => planDatabaseSettings(root, state, "application", { instanceClass: "db.t3.micro", multiAz: true, proxyEnabled: false }, files));
  }
  assert.throws(() => planDatabaseSettings(root, state, "application", { instanceClass: "db.t3.micro", multiAz: false }, new SourceFiles(new Map([[file, before.replace("proxyEnabled: false", "// Preserve Proxy intent.\n    proxyEnabled: false")]]))), /comment/);
  const withLogs = before.replace("    proxyEnabled: false,", "    proxyEnabled: false,\n    logExports: [/* Keep audit context. */ 'postgresql'],");
  const managedDatabase = { id: "application", authored: { instanceClass: "db.t3.micro", multiAz: false, proxyEnabled: false, logExports: ["postgresql"] } };
  const logsState = { snapshot: { models: { dev: { managedDatabase }, prod: { managedDatabase } } } } as unknown as StudioState;
  assert.throws(() => planDatabaseSettings(root, logsState, "application", { ...managedDatabase.authored, logExports: ["postgresql", "upgrade"] }, new SourceFiles(new Map([[file, withLogs]]))), /contains a source comment/);
  assert.throws(() => planDatabaseSettings(root, state, "unknown", {}, new SourceFiles()), /Unknown managed database/);
}));
