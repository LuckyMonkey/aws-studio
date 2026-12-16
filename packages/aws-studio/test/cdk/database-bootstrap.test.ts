import assert from "node:assert/strict";
import test from "node:test";
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as rds from "aws-cdk-lib/aws-rds";
import { Match, Template } from "aws-cdk-lib/assertions";
import {
  DATABASE_LOGIN, DATABASE_RUNTIME_LOGIN, DATABASE_PRODUCTION_SETTINGS_V1, defineDatabase, defineFrameworkConfig, defineNetwork, defineInputs, defineStacks,
  getFrameworkTargets, input as authoredInput, stack as nativeStack, cdk as nativeResource, resolveDatabaseSettings, runsTask, type CloudMode, type FrameworkNetwork,
} from "aws-studio/config";
import { defaults } from "./support/declarations";
import { bindPostgresDatabase, connectDatabase } from "aws-studio/cdk/framework-database";
import { frameworkVpc, isPlacedInNetwork } from "aws-studio/cdk/framework-network";
import { finalizeFrameworkResources, initializeFrameworkResources, linkResource } from "aws-studio/cdk/framework-resources";
import { createFrameworkDatabase, RdsStack } from "aws-studio/cdk/rds-stack";
import { resolveStatefulResources } from "aws-studio/deploy/stateful-resources";

const env = { account: "111122223333", region: "eu-west-2" };
const sealed = defineNetwork({ id: "sealed", cidr: "10.10.0.0/16", zones: 2, egressOnlyInternetGateway: false });
const sibling = defineNetwork({ id: "sibling", cidr: "10.11.0.0/16", zones: 2, egressOnlyInternetGateway: false, interfaceEndpoints: ["secretsmanager"] });

function nativeProxy(network: FrameworkNetwork, networks: readonly FrameworkNetwork[], engine = rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 })) {
  const resources = defineStacks({ data: nativeStack<{ database: rds.DatabaseInstance }>() });
  // The declaration disables Proxy; an explicit deployment override enables it.
  const database = defineDatabase({ id: "application", resource: resources.data.database, vpc: network, settings: { proxyEnabled: false } });
  const resolved = resolveDatabaseSettings({ defaults: database.settings, env: { DATABASE_PROXY_ENABLED: "true" }, getContext: () => undefined });
  const config = defineFrameworkConfig({ networks, stacks: resources, database, defaults, http: [], webSocket: [], events: [], services: [] });
  const app = new cdk.App();
  initializeFrameworkResources(app, { config, mode: "prod", deployment: "example", readers: { env: {} } });
  const stack = new cdk.Stack(app, "Data", { env });
  const vpc = frameworkVpc(stack, network);
  const instance = new rds.DatabaseInstance(stack, "Database", {
    engine,
    vpc, vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
    publiclyAccessible: false, storageEncrypted: true, iamAuthentication: true,
    databaseName: "app_db", credentials: rds.Credentials.fromGeneratedSecret("postgres"),
  });
  const role = new iam.Role(stack, "ProxyRole", { assumedBy: new iam.ServicePrincipal("rds.amazonaws.com") });
  instance.grantConnect(role, DATABASE_LOGIN);
  const proxy = resolved.proxyEnabled ? new rds.DatabaseProxy(stack, "Proxy", {
    proxyTarget: rds.ProxyTarget.fromInstance(instance), vpc,
    vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
    role, defaultAuthScheme: rds.DefaultAuthScheme.IAM_AUTH, requireTLS: true,
  }) : undefined;
  linkResource(stack, resources.data.database, instance);
  bindPostgresDatabase(stack, resources.data.database, { instance, proxy });
  return { app, stack };
}

test("Proxy bootstrap without workload consumers rejects a sealed database VPC and cannot borrow sibling endpoints", () => {
  for (const networks of [[sealed], [sealed, sibling]]) {
    const { app, stack } = nativeProxy(sealed, networks);
    assert.throws(() => finalizeFrameworkResources(app), /IAM login bootstrap runs in VPC "sealed".*add "secretsmanager" to interfaceEndpoints/);
    assert.equal(stack.node.tryFindChild("FrameworkDatabaseLogin"), undefined, "reject before building an unusable bootstrap function");
    assert.equal(app.node.tryFindChild("example-SiblingNetworkStack"), undefined, "an unrelated endpoint VPC stays unused");
  }
});

test("Proxy bootstrap uses its database VPC's own endpoint or declared private egress", () => {
  const configurations = [
    { egressOnlyInternetGateway: false, interfaceEndpoints: ["secretsmanager"] as const },
    { egressOnlyInternetGateway: true },
    { egressOnlyInternetGateway: false, natGateway: true },
  ];
  for (const [index, settings] of configurations.entries()) {
    const network = defineNetwork({ id: `reachable-${index}`, cidr: `10.${20 + index}.0.0/16`, zones: 2, ...settings });
    const { app, stack } = nativeProxy(network, [network, sibling]);
    finalizeFrameworkResources(app);
    Template.fromStack(stack).resourceCountIs("Custom::DatabaseLogin", 1);
    assert.equal(app.node.tryFindChild("example-SiblingNetworkStack"), undefined);
  }
});

const reachable = defineNetwork({ id: "application", cidr: "10.20.0.0/16", zones: 2, egressOnlyInternetGateway: true });

test("the native framework connection refuses a known non-PostgreSQL engine", () => {
  const engine = rds.DatabaseInstanceEngine.mysql({ version: rds.MysqlEngineVersion.of("8.0.43", "8.0") });
  const { app } = nativeProxy(reachable, [reachable], engine);
  assert.throws(() => finalizeFrameworkResources(app), /requires a PostgreSQL RDS instance/);
});

test("strict readers require a replica in the selected production assembly", () => {
  for (const readReplicaCount of [0, 1]) {
    const database = defineDatabase({ id: "application", vpc: reachable, settings: { readReplicaCount } });
    const config = defineFrameworkConfig({
      database, defaults, networks: [reachable], webSocket: [], events: [], services: [],
      http: [{ "/database": { methods: ["GET"], directory: "compute/http/database", vpc: reachable, database: { readers: true, readerFallback: "refuse" } } }],
    });
    const app = new cdk.App({ context: { "aws:cdk:bundling-stacks": [] } });
    initializeFrameworkResources(app, { config, mode: "prod", deployment: "example", env });
    const settings = resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: database.settings });
    createFrameworkDatabase(app, {
      env, mode: "prod", stackId: role => `example-${role}`, database,
      deployment: { database: settings, databaseBackupRetentionDays: settings.backupRetentionDays, databaseRetention: false,
        stateful: resolveStatefulResources(undefined, "prod", false) },
    });
    const stack = new cdk.Stack(app, "Reader", { env });
    const role = new iam.Role(stack, "Caller", { assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com") });
    const [target] = getFrameworkTargets(config);
    assert.ok(target);
    if (!readReplicaCount) {
      assert.throws(() => connectDatabase(stack, role, target), /requires a database read replica/);
      continue;
    }
    const environment = connectDatabase(stack, role, target);
    assert.equal(environment.PRIMARY_DATABASE_READER_FALLBACK, "refuse");
    assert.match(JSON.stringify(stack.resolve(environment.PRIMARY_DATABASE_READ_URLS)), /ReadReplica/);
  }
});

test("split-v1 gives runtime and direct migration tasks separate IAM login grants", () => {
  const database = defineDatabase({ id: "application", vpc: reachable, rolePolicy: "split-v1", settings: { proxyEnabled: true } });
  const config = defineFrameworkConfig({
    database, defaults, networks: [reachable], webSocket: [], events: [], services: [],
    http: [{ "/database": { methods: ["GET"], directory: "compute/http/database", vpc: reachable, database: true } }],
    tasks: { "db-migrate": { deploy: "cloud-only", cloud: { vpc: reachable }, database: { role: "migrator" } } },
  });
  const app = new cdk.App({ context: { "aws:cdk:bundling-stacks": [] } });
  initializeFrameworkResources(app, { config, mode: "prod", deployment: "example", env, readers: { env: {} } });
  const settings = resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: database.settings });
  const stack = createFrameworkDatabase(app, {
    env, mode: "prod", stackId: role => `example-${role}`, database,
    deployment: { database: settings, databaseBackupRetentionDays: settings.backupRetentionDays, databaseRetention: false,
      stateful: resolveStatefulResources(undefined, "prod", false) },
  });
  assert.ok(stack);
  const runtime = getFrameworkTargets(config).find(target => target.kind === "lambda")!;
  const migrator = getFrameworkTargets(config).find(target => target.kind === "task")!;
  const runtimeStack = new cdk.Stack(app, "Runtime", { env });
  const migrationStack = new cdk.Stack(app, "Migrator", { env });
  const runtimeRole = new iam.Role(runtimeStack, "Caller", { assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com") });
  const migrationRole = new iam.Role(migrationStack, "Caller", { assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com") });
  const runtimeEnv = connectDatabase(runtimeStack, runtimeRole, runtime);
  const migrationEnv = connectDatabase(migrationStack, migrationRole, migrator);
  finalizeFrameworkResources(app);

  assert.match(JSON.stringify(runtimeStack.resolve(runtimeEnv)), /postgresql:\/\/app_runtime@.*DatabaseProxy/);
  assert.ok(!runtimeEnv.PRIMARY_DATABASE_RESOURCE_ID);
  assert.match(JSON.stringify(migrationStack.resolve(migrationEnv)), /postgresql:\/\/app_user@.*PostgresDatabase/);
  assert.ok(migrationEnv.PRIMARY_DATABASE_RESOURCE_ID);
  const runtimePolicy = JSON.stringify(Template.fromStack(runtimeStack).findResources("AWS::IAM::Policy"));
  const migrationPolicy = JSON.stringify(Template.fromStack(migrationStack).findResources("AWS::IAM::Policy"));
  assert.match(runtimePolicy, /rds-db:connect.*app_runtime/);
  assert.doesNotMatch(runtimePolicy, /app_user/);
  assert.match(migrationPolicy, /rds-db:connect.*app_user/);
  assert.doesNotMatch(migrationPolicy, /app_runtime/);
  const databaseTemplate = Template.fromStack(stack);
  databaseTemplate.hasResourceProperties("Custom::DatabaseLogin", Match.objectLike({ Login: DATABASE_LOGIN, RuntimeLogin: DATABASE_RUNTIME_LOGIN, RolePolicy: "split-v1", PermissionsVersion: 3 }));
  const proxyPolicy = JSON.stringify(databaseTemplate.findResources("AWS::IAM::Policy"));
  assert.match(proxyPolicy, /rds-db:connect.*app_runtime/);
  assert.doesNotMatch(proxyPolicy, /rds-db:connect.*app_user/);
});

test("split-v1 accepts only managed PostgreSQL 16+ and operator-only migration bindings", () => {
  const database = defineDatabase({ id: "application", vpc: reachable, rolePolicy: "split-v1" });
  const legacy = defineDatabase({ id: "application", vpc: reachable });
  const base = { defaults, networks: [reachable], http: [], webSocket: [], events: [], services: [] } as const;
  const task = { deploy: "cloud-only", cloud: { vpc: reachable }, database: { role: "migrator" } } as const;
  assert.throws(() => defineDatabase({ id: "application", vpc: reachable, rolePolicy: "split-v1", settings: { engineVersion: "15" } }), /requires PostgreSQL 16/);
  assert.throws(() => defineFrameworkConfig({ ...base, database: legacy, tasks: { "db-migrate": task } }), /without a split-v1 managed database/);
  assert.throws(() => defineFrameworkConfig({ ...base, database, tasks: { "db-migrate": { ...task, deploy: "both" } } }), /cloud-only operator task/);
  assert.throws(() => defineFrameworkConfig({ ...base, database, tasks: { "db-migrate": { ...task, database: { role: "migrator", readers: true } } } }), /only the direct writer/);
  assert.throws(() => defineFrameworkConfig({
    ...base, database,
    http: [{ "/database": { methods: ["GET"], directory: "compute/http/database", vpc: reachable, cloud: { bindings: [runsTask("db-migrate")] } } }],
    tasks: { "db-migrate": task },
  }), /names a database migrator/);
  assert.throws(() => defineFrameworkConfig({ ...base, database, tasks: {
    "db-migrate": { ...task, environment: { DATABASE_REVIEW_WRITER_IDENTITY: "1" }, database: { connection: "direct" } },
  } }), /needs database.role "migrator"/);
  assert.throws(() => defineFrameworkConfig({
    ...base, database,
    http: [{ "/database": { methods: ["GET"], directory: "compute/http/database", vpc: reachable, database: { role: "migrator" } } }],
  }), /cloud-only operator task/);
});

test("the application database factory preserves native stack, writer, network and retained dependency templates", () => {
  for (const retain of [false, true]) {
    function capture(provisioned: boolean) {
      const stacks = defineStacks({ rds: nativeStack<RdsStack>({ tags: { area: "database" } }) });
      const database = defineDatabase({
        id: "application", vpc: reachable, tags: { area: "database" },
        ...(provisioned ? {} : { resource: stacks.rds.database }),
      });
      const config = defineFrameworkConfig({ networks: [reachable], ...(provisioned ? {} : { stacks }), database, defaults, http: [], webSocket: [], events: [], services: [] });
      const app = new cdk.App({ context: { "aws:cdk:bundling-stacks": [] } });
      initializeFrameworkResources(app, { config, mode: "prod", deployment: "example", env });
      const settings = resolveDatabaseSettings({ getContext: () => undefined, env: {} });
      const stack = provisioned ? createFrameworkDatabase(app, {
        env, mode: "prod", stackId: role => `example-${role}`, database,
        deployment: { database: settings, databaseBackupRetentionDays: settings.backupRetentionDays, databaseRetention: retain,
          stateful: resolveStatefulResources(undefined, "prod", retain) },
      }) : new RdsStack(app, "example-RdsStack", { env, definition: database, catalog: stacks.rds, retainStatefulResources: retain });
      assert.ok(stack);
      finalizeFrameworkResources(app);
      const template = Template.fromStack(stack);
      template.hasResourceProperties("AWS::RDS::DBInstance", { DBName: "app_db", DeletionProtection: retain, EnableIAMDatabaseAuthentication: true });
      template.hasOutput("RdsDatabaseEndpoint", { Export: { Name: "example-RdsStack:RdsDatabaseEndpoint" } });
      return app.node.children.filter(cdk.Stack.isStack).map(item => [item.stackName, Template.fromStack(item).toJSON()]);
    }
    assert.deepEqual(capture(true), capture(false));
  }
});

test("a declared database needs a production factory hook and contributes no AWS database connection in development", () => {
  const database = defineDatabase({ id: "application", vpc: reachable });
  const config = defineFrameworkConfig({
    database, networks: [reachable], defaults, webSocket: [], events: [], services: [],
    http: [{ "/database": { methods: ["GET"], directory: "compute/http/database", vpc: reachable, database: true } }],
  });
  function appFor(mode: CloudMode) {
    const app = new cdk.App();
    initializeFrameworkResources(app, { config, mode, deployment: "example", env });
    return app;
  }
  assert.throws(() => finalizeFrameworkResources(appFor("prod")), /Call createFrameworkDatabase/);
  const development = appFor("dev");
  const stack = new cdk.Stack(development, "Example", { env });
  const role = new iam.Role(stack, "Caller", { assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com") });
  const [target] = getFrameworkTargets(config);
  assert.ok(target);
  assert.equal(isPlacedInNetwork(stack, target), false);
  assert.deepEqual(connectDatabase(stack, role, target), {});
  finalizeFrameworkResources(development);
  assert.equal(development.node.tryFindChild("example-RdsStack"), undefined);
  assert.equal(development.node.tryFindChild("example-NetworkStack"), undefined);
});

test("opt-in production settings protect the writer and preserve the final snapshot pathway", () => {
  const topic = `arn:aws:sns:${env.region}:${env.account}:database-on-call`;
  const database = defineDatabase({
    id: "application", vpc: reachable, settings: { ...DATABASE_PRODUCTION_SETTINGS_V1, maxAllocatedStorage: 0 },
    monitoring: { alarmTopicArn: topic, lowStorageGiB: 15, lowMemoryMiB: 512, maxConnections: 250 },
  });
  const config = defineFrameworkConfig({ networks: [reachable], database, defaults, http: [], webSocket: [], events: [], services: [] });
  const app = new cdk.App();
  initializeFrameworkResources(app, { config, mode: "prod", deployment: "example", env });
  const settings = resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: database.settings });
  const stack = createFrameworkDatabase(app, {
    env, mode: "prod", stackId: role => `example-${role}`, database,
    deployment: { database: settings, databaseBackupRetentionDays: settings.backupRetentionDays, databaseRetention: false,
      stateful: resolveStatefulResources({ prod: { database: { retention: "remove", deletionProtection: true } } }, "prod", false) },
  });
  assert.ok(stack);
  finalizeFrameworkResources(app);
  const template = Template.fromStack(stack);
  const writer = template.toJSON().Resources.PostgresDatabase0A8A7373;
  assert.equal(writer.DeletionPolicy, "Snapshot");
  assert.equal(writer.UpdateReplacePolicy, "Snapshot");
  assert.equal(writer.Properties.DeletionProtection, true);
  assert.equal(writer.Properties.ApplyImmediately, false);
  assert.equal(writer.Properties.MaxAllocatedStorage, undefined);
  assert.equal(writer.Properties.StorageType, "gp3");
  assert.equal(writer.Properties.BackupRetentionPeriod, 14);
  assert.equal(writer.Properties.MultiAZ, true);
  assert.deepEqual(writer.Properties.EnableCloudwatchLogsExports, ["postgresql", "upgrade", "iam-db-auth-error"]);
  template.resourceCountIs("AWS::CloudWatch::Alarm", 4);
  template.resourceCountIs("AWS::SNS::Topic", 0);
  for (const [metric, threshold] of [["CPUUtilization", 80], ["FreeStorageSpace", 15 * 1024 ** 3], ["FreeableMemory", 512 * 1024 ** 2], ["DatabaseConnections", 250]] as const) {
    template.hasResourceProperties("AWS::CloudWatch::Alarm", { Namespace: "AWS/RDS", MetricName: metric, Threshold: threshold, AlarmActions: [topic] });
  }
});
