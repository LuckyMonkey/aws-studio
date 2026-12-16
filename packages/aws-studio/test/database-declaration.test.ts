import assert from "node:assert/strict";
import test from "node:test";
import { inspectDatabaseSettings } from "../src/config/database";
import {
  databaseSettings,
  defineDatabase,
  defineFrameworkConfig,
  defineNetwork,
  defineInputs, defineStacks,
  getFrameworkTargets,
  isFrameworkDatabase,
  input, stack, cdk,
  resolveDatabaseSettings,
  type DatabaseDeclaration,
} from "../src/config";

const application = defineNetwork({ id: "application", cidr: "10.0.0.0/16", zones: 2 });
const analytics = defineNetwork({ id: "analytics", cidr: "10.1.0.0/16", zones: 2 });
const resources = defineStacks({ rds: stack<{ database: { readonly node: { readonly id: string; readonly path: string }; readonly connections: object } }>() });
const declaration: DatabaseDeclaration = { id: "application", resource: resources.rds.database, vpc: application };
const defaults = { lambda: { runtime: "nodejs24", packaging: "zip", architecture: "arm64", memorySize: 128, timeoutSeconds: 10, bundling: {} } } as const;
const config = (database = defineDatabase(declaration)) => ({
  stacks: resources, database, defaults, networks: [application, analytics],
  http: [{ "/database": { directory: "compute/http/database" as const, methods: ["GET"] as const, vpc: application, subnet: "isolated" as const, database: true as const } }],
  webSocket: [], events: [], services: [],
});

test("managed database declaration owns placement and preserves established defaults", () => {
  const database = defineDatabase(declaration);
  assert.equal(isFrameworkDatabase(database), true);
  assert.equal(database.resource, resources.rds.database);
  assert.equal(database.provisioning, "native");
  assert.equal(database.vpc, application);
  assert.equal(database.subnet, "isolated");
  assert.equal(database.engine, "postgres");
  assert.equal(database.databaseName, "app_db");
  assert.equal(Object.isFrozen(database), true);
  assert.equal(Object.isFrozen(database.settings), true);
  assert.deepEqual(databaseSettings(database), resolveDatabaseSettings({ getContext: () => undefined, env: {} }));
  assert.doesNotThrow(() => defineFrameworkConfig(config(database)));
});

test("a provisioned database supplies the established resource identity without a native declaration", () => {
  const database = defineDatabase({ id: "primary", vpc: application });
  const configuration = defineFrameworkConfig({ ...config(database), stacks: {} });
  assert.equal(database.provisioning, "framework");
  assert.deepEqual(database.resource.path, ["rds", "database"]);
  const [target] = getFrameworkTargets(configuration);
  const binding = target?.cloud.bindings.find(binding => binding.capability === "connectsTo");
  assert.deepEqual(binding?.resource.path, database.resource.path);
  assert.throws(() => defineFrameworkConfig(config(database)), /application database owns the catalog path "rds"/);
});

test("declared database settings use the same validation as deployment overrides", () => {
  const database = defineDatabase({ ...declaration, subnet: "private", databaseName: "another_db", settings: {
    instanceClass: "db.m7g.large", multiAz: true, readReplicaCount: 2, proxyEnabled: true,
    storageType: "gp3", allocatedStorage: 400, maxAllocatedStorage: 1000, iops: 12000, throughput: 500,
  } });
  const settings = databaseSettings(database);
  assert.equal(settings.multiAz, true);
  assert.equal(settings.readReplicaCount, 2);
  assert.equal(settings.readReplicaInstanceClass, "db.m7g.large");
  assert.equal(settings.proxyEnabled, true);
  assert.equal(settings.throughput, 500);
  assert.equal(database.subnet, "private");
  assert.equal(database.databaseName, "another_db");
  assert.throws(() => defineDatabase({ ...declaration, settings: { readReplicaCount: 1, backupRetentionDays: 0 } }), /positive settings.backupRetentionDays/);
  assert.throws(() => defineDatabase({ ...declaration, settings: { storageType: "gp2", iops: 1000 } }), /gp2/);
});

test("explicit deployment settings override declaration settings before validation", () => {
  const defaults = { instanceClass: "db.m7g.large", multiAz: true, storageType: "io2" as const, allocatedStorage: 100, maxAllocatedStorage: 1000, iops: 1000 };
  const settings = resolveDatabaseSettings({
    defaults, env: { DATABASE_INSTANCE_CLASS: "db.r7g.large", DATABASE_MULTI_AZ: "false" },
    getContext: key => key === "databaseInstanceClass" ? "db.m7g.xlarge" : undefined,
  });
  assert.equal(settings.instanceClass, "db.m7g.xlarge");
  assert.equal(settings.readReplicaInstanceClass, "db.m7g.xlarge");
  assert.equal(settings.multiAz, false);
  assert.equal(settings.storageType, "io2");
  assert.equal(settings.iops, 1000);
});

test("database setting inputs resolve through the public catalog with literal fallbacks and legacy override precedence", () => {
  const inputs = defineInputs({ databaseSizing: {
    instance: input.fromEnv("APP_DATABASE_CLASS").default("db.r7g.large"),
    storage: input.fromEnv("APP_DATABASE_STORAGE"),
    standby: input.value("true").only("prod"),
  } }, { mode: "prod" });
  const database = defineDatabase({
    ...declaration,
    settings: { instanceClass: "db.t3.micro", allocatedStorage: 30 },
    settingsInputs: { instanceClass: inputs.databaseSizing.instance, allocatedStorage: inputs.databaseSizing.storage, multiAz: inputs.databaseSizing.standby },
  });
  assert.doesNotThrow(() => defineFrameworkConfig({ ...config(database), inputs }));
  const resolve = (env: Record<string, string> = {}, context: Record<string, unknown> = {}) =>
    resolveDatabaseSettings({ getContext: key => context[key], env, defaults: database.settings, inputs: database.settingsInputs });
  assert.equal(databaseSettings(database).instanceClass, "db.t3.micro", "Studio exposes the authored fallback");
  assert.equal(resolve().instanceClass, "db.r7g.large");
  assert.equal(resolve().allocatedStorage, 30);
  assert.equal(resolve().multiAz, true);
  assert.equal(resolve({ APP_DATABASE_STORAGE: "45" }).allocatedStorage, 45);
  assert.equal(resolve({ APP_DATABASE_STORAGE: "45" }, { appDatabaseStorage: "50" }).allocatedStorage, 50);
  assert.equal(resolve({ APP_DATABASE_STORAGE: "45", DATABASE_ALLOCATED_STORAGE_GIB: "60" }, { appDatabaseStorage: "50" }).allocatedStorage, 60);
  assert.equal(resolve({ DATABASE_ALLOCATED_STORAGE_GIB: "60" }, { databaseAllocatedStorageGib: "65" }).allocatedStorage, 65);
  assert.throws(() => resolve({ APP_DATABASE_STORAGE: "bad" }), /whole number/);
});

test("database settings accept registered public inputs and honor required and invalid mappings", () => {
  const inputs = defineInputs({ sizing: input.fromEnv("APP_DATABASE_CLASS").enum("db.t3.micro", "db.t4g.micro").required(), privateKey: input.secret("PRIVATE_KEY") });
  const shadow = defineInputs({ sizing: input.value("db.t3.micro") });
  const database = defineDatabase({ ...declaration, settingsInputs: { instanceClass: inputs.sizing } });
  assert.throws(() => defineFrameworkConfig({ ...config(database), inputs: shadow }), /registered at inputs.sizing/);
  assert.throws(() => defineDatabase({ ...declaration, settingsInputs: { instanceClass: inputs.privateKey.arn } }), /declared public input/);
  const native = defineStacks({ other: stack<{ endpoint: string }>() });
  assert.throws(() => defineDatabase({ ...declaration, settingsInputs: { instanceClass: native.other.endpoint } }), /declared public input/);
  const resolve = (env: Record<string, string>) => resolveDatabaseSettings({ getContext: () => undefined, env, inputs: database.settingsInputs });
  assert.throws(() => resolve({}), /settingsInputs.instanceClass: .*requires a value/);
  assert.throws(() => resolve({ APP_DATABASE_CLASS: "  " }), /settingsInputs.instanceClass: .*requires a value/);
  const optional = defineInputs({ sizing: input.fromEnv("APP_DATABASE_CLASS") });
  assert.equal(resolveDatabaseSettings({ getContext: () => undefined, env: { APP_DATABASE_CLASS: "  " }, inputs: { instanceClass: optional.sizing } }).instanceClass, "db.t3.micro");
  assert.throws(() => resolve({ APP_DATABASE_CLASS: "deny-this-value" }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /settingsInputs.instanceClass: .*does not match its allowed values/);
    assert.doesNotMatch(error.message, /deny-this-value/);
    return true;
  });
});

test("the settings inspector reports winning sources and only safe effective values", () => {
  const inputs = defineInputs({ sizing: { storage: input.fromEnv("APP_DB_STORAGE"), instance: input.value("db.t4g.micro") } });
  const settingsInputs = { allocatedStorage: inputs.sizing.storage, instanceClass: inputs.sizing.instance };
  const preview = (env: Record<string, string>, context: Record<string, unknown> = {}) => inspectDatabaseSettings({
    getContext: key => context[key], env, defaults: { allocatedStorage: 40 }, inputs: settingsInputs,
  });
  const fallback = preview({});
  assert.deepEqual(fallback.sources.allocatedStorage, { kind: "literal", input: "resource:sizing.storage" });
  assert.deepEqual(fallback.sources.instanceClass, { kind: "mapping", input: "resource:sizing.instance" });
  assert.deepEqual(fallback.sources.engineVersion, { kind: "default" });
  assert.equal(fallback.values?.allocatedStorage, 40);
  assert.equal(fallback.values?.instanceClass, "db.t4g.micro");
  assert.equal(fallback.values?.engineVersion, "16");
  assert.equal(fallback.issue, undefined);
  const invalid = preview({ APP_DB_STORAGE: "unpublished-fixture-value" });
  assert.deepEqual(invalid.sources.allocatedStorage, { kind: "mapping", input: "resource:sizing.storage", variable: "APP_DB_STORAGE" });
  assert.deepEqual(invalid.issue?.settings, ["allocatedStorage"]);
  assert.match(invalid.issue?.message ?? "", /settings\.allocatedStorage.*inputs\.sizing\.storage.*APP_DB_STORAGE/);
  assert.doesNotMatch(JSON.stringify(invalid), /unpublished-fixture-value/);
  const overridden = preview({ APP_DB_STORAGE: "unpublished-fixture-value", DATABASE_ALLOCATED_STORAGE_GIB: "50" });
  assert.deepEqual(overridden.sources.allocatedStorage, { kind: "override", variable: "DATABASE_ALLOCATED_STORAGE_GIB" });
  assert.equal(overridden.values?.allocatedStorage, undefined);
  assert.equal(overridden.issue, undefined);
  const context = preview({ DATABASE_ALLOCATED_STORAGE_GIB: "another-invalid-fixture-value" }, { databaseAllocatedStorageGib: "45" });
  assert.deepEqual(context.sources.allocatedStorage, { kind: "context", contextKey: "databaseAllocatedStorageGib" });
  assert.equal(context.values?.allocatedStorage, undefined);
  assert.equal(context.issue, undefined);
  const writerOverride = preview({ DATABASE_INSTANCE_CLASS: "db.r7g.large" });
  assert.equal(writerOverride.values?.readReplicaInstanceClass, undefined);
  assert.doesNotMatch(JSON.stringify(writerOverride), /db\.r7g\.large/);
});

test("malformed settings and unsafe database placement fail with an authoring fix", () => {
  for (const patch of [
    { id: "Wrong ID" }, { subnet: "public" }, { engine: "mysql" }, { databaseName: "123bad" },
    { settings: { multiAz: "true" } }, { settings: { allocatedStorage: "20" } },
    { settings: { unknownOption: true } }, { settings: { constructor: 123 } }, { settings: Object.create({ multiAz: true }) }, { settings: { logExports: "postgresql" } },
    { public: true },
  ]) assert.throws(() => defineDatabase({ ...declaration, ...patch } as DatabaseDeclaration));
  assert.throws(() => defineFrameworkConfig({ ...config(), networks: [analytics] }), /not the declaration registered/);
  assert.throws(() => defineFrameworkConfig({ ...config(), http: [{ "/database": { directory: "compute/http/database" as const, methods: ["GET"] as const, vpc: analytics, subnet: "isolated", database: true } }] }), /Cross-VPC database access/);
});

test("declared arrays cannot mutate after a database has been validated", () => {
  const logs = ["postgresql"];
  const database = defineDatabase({ ...declaration, settings: { logExports: logs } });
  logs.push("upgrade");
  assert.deepEqual(database.settings.logExports, ["postgresql"]);
  assert.equal(Object.isFrozen(database.settings.logExports), true);
});
