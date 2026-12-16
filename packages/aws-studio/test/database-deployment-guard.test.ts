import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { assertNoRetainedDatabaseWriter, assertPrimaryDatabaseWriterPresent, primaryDatabaseChangeProblem, primaryDatabaseWriter, readPrimaryDatabaseWriter } from "../cli/database-deployment-guard";
import { checkManagedDatabaseChanges } from "../cli/database-preflight";
import type { ResourceChange } from "../cli/deployment-plan";
import { recordRetainedResources, type RetainedResourceEvidence } from "../cli/retained-resources";

const identity = { deployment: "retained-prod", account: "222233334444", region: "us-east-1", mode: "prod" as const };
const aws = { region: identity.region };
const stackName = `${identity.deployment}-RdsStack`;
const writer = "PostgresDatabase1A2B3C4D";
const writerType = "AWS::RDS::DBInstance";
const deployedWriter = { Type: writerType, Properties: { DBInstanceClass: "db.t3.micro" } };
const deployed = { Resources: { [writer]: deployedWriter, ReadReplica1: { Type: writerType, Properties: { SourceDBInstanceIdentifier: { Ref: writer } } } } };
const evidence: RetainedResourceEvidence = {
  stack: stackName, stackId: `arn:aws:cloudformation:${aws.region}:${identity.account}:stack/${stackName}/reviewed-stack`,
  logicalId: writer, type: writerType, policy: "Retain", physicalId: "original-writer", databaseResourceId: "db-ORIGINAL1",
  templateDigest: "reviewed-template",
};
const tags = [
  { Key: "framework:owner", Value: "matts-aws-framework" },
  { Key: "framework:deployment", Value: identity.deployment },
  { Key: "framework:mode", Value: "prod" },
];
const instance = {
  DBInstanceIdentifier: evidence.physicalId, DbiResourceId: evidence.databaseResourceId,
  DBInstanceArn: `arn:aws:rds:${aws.region}:${identity.account}:db:${evidence.physicalId}`,
  Engine: "postgres", TagList: tags,
};

function inventory(...instances: unknown[]) {
  return (args: readonly string[]) => {
    assert.deepEqual(args, ["rds", "describe-db-instances"]);
    return { DBInstances: instances };
  };
}

function withEvidence(run: (root: string) => void) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(path.join(parent, "aws-studio-db-guard-"));
  try { run(root); }
  finally {
    const target = realpathSync(root);
    assert.equal(path.dirname(target), parent);
    assert.match(path.basename(target), /^aws-studio-db-guard-/);
    rmSync(target, { recursive: true });
  }
}

function record(root: string, resource: RetainedResourceEvidence) {
  recordRetainedResources(root, identity, {
    reviewDigest: "reviewed-delete", createdAt: "2026-11-30T00:00:00Z", phase: "teardown-completed",
    resources: [resource], completedStackIds: [resource.stackId],
  });
}

test("primary writer protection preserves the framework or predecessor scope and leaves replicas outside that identity", () => {
  assert.equal(primaryDatabaseWriter(stackName, deployed), writer);
  assert.equal(primaryDatabaseWriter("unrelated-stack", deployed), undefined);
  assert.equal(primaryDatabaseWriter(stackName, { Resources: { [writer]: deployed.Resources.ReadReplica1 } }), undefined);
  assert.equal(assertPrimaryDatabaseWriterPresent(stackName, deployed, deployed), writer);
  assert.throws(() => assertPrimaryDatabaseWriterPresent(stackName, deployed, { Resources: {} }), /remove or replace/);
  assert.throws(() => assertPrimaryDatabaseWriterPresent(stackName, deployed, { Resources: { PostgresDatabaseD4C3B2A1: deployedWriter } }), /remove or replace/);
});

test("existing primary writer changes must have an explicit in-place result", () => {
  const change = (replacement: ResourceChange["replacement"], action: ResourceChange["action"] = "modify", logicalId = writer): ResourceChange =>
    ({ logicalId, type: writerType, action, replacement, stateful: true });
  assert.equal(primaryDatabaseChangeProblem(stackName, writer, [change("False"), change("True", "modify", "ReadReplica1")]), undefined);
  assert.equal(primaryDatabaseChangeProblem(stackName, writer, []), undefined);
  for (const risky of [change("True"), change("Conditional"), change("Unknown"), change("False", "remove")]) {
    assert.match(primaryDatabaseChangeProblem(stackName, writer, [risky]) ?? "", /cannot rule out replacement/);
  }
});

test("fresh writer creation uses live lineage even when this checkout has no teardown evidence", () => withEvidence(root => {
  assert.doesNotThrow(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, inventory()));
  assert.throws(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, inventory(instance)), /Database recovery/);
  assert.doesNotThrow(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, inventory(
    { ...instance, ReadReplicaSourceDBInstanceIdentifier: "old-writer" },
    { ...instance, DBClusterIdentifier: "existing-cluster" },
    { ...instance, TagList: [] },
  )));
  assert.throws(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, () => ({ DBInstances: [], NextToken: "next" })), /Cannot verify/);
  assert.throws(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, () => { throw new Error("read denied"); }), /Cannot verify/);
}));

test("teardown ledger binds live writer identity and distinguishes final snapshots and uncertain retention", () => {
  withEvidence(root => {
    record(root, evidence);
    assert.throws(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, inventory({
      ...instance, DBInstanceIdentifier: "renamed-writer", TagList: [],
    })), /Database recovery/);
  });
  withEvidence(root => {
    record(root, { ...evidence, policy: "Snapshot" });
    assert.doesNotThrow(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, inventory()));
  });
  withEvidence(root => {
    record(root, { ...evidence, physicalId: undefined, databaseResourceId: undefined });
    assert.throws(() => assertNoRetainedDatabaseWriter(root, identity, undefined, aws, inventory()), /Cannot verify/);
  });
});

test("teardown identity must bind the exact regional standalone writer before deletion", () => {
  const id = evidence.physicalId!;
  const observed = readPrimaryDatabaseWriter(id, identity, aws, args => {
    assert.deepEqual(args, ["rds", "describe-db-instances", "--db-instance-identifier", id]);
    return { DBInstances: [{ ...instance, DeletionProtection: true, AllocatedStorage: 40, MaxAllocatedStorage: 100 }] };
  });
  assert.deepEqual(observed, { resourceId: evidence.databaseResourceId, deletionProtection: true, allocatedStorage: 40, maxAllocatedStorage: 100 });
  for (const suspect of [
    { ...instance, DbiResourceId: "" },
    { ...instance, DBInstanceIdentifier: "some-writer" },
    { ...instance, DBInstanceArn: instance.DBInstanceArn.replace(identity.account, "111122223333") },
  ]) assert.throws(() => readPrimaryDatabaseWriter(id, identity, aws, () => ({ DBInstances: [suspect] })), /immutable RDS identity/);
});

const settings = {
  Engine: "postgres", EngineVersion: "16", DBInstanceClass: "db.t3.micro", StorageType: "gp3", AllocatedStorage: "20",
  MaxAllocatedStorage: 100, EnableIAMDatabaseAuthentication: true, StorageEncrypted: true, MultiAZ: true,
};
const orderable = {
  Engine: "postgres", EngineVersion: "16.4", DBInstanceClass: "db.t3.micro", StorageType: "gp3", MinStorageSize: 20,
  MaxStorageSize: 1000, SupportsStorageAutoscaling: true, SupportsIAMDatabaseAuthentication: true,
  SupportsStorageEncryption: true, MultiAZCapable: true,
};
const template = (properties: Record<string, unknown>) => ({ Resources: { [writer]: { Type: writerType, Properties: properties } } });

test("production RDS preflight requires regional options for changed database properties only", () => {
  const assembly = template(settings);
  const read = (args: readonly string[]) => {
    assert.deepEqual(args, ["rds", "describe-orderable-db-instance-options", "--engine", "postgres", "--db-instance-class", "db.t3.micro"]);
    return { OrderableDBInstanceOptions: [orderable] };
  };
  assert.deepEqual(checkManagedDatabaseChanges(stackName, undefined, assembly, identity, aws, read), []);
  assert.deepEqual(checkManagedDatabaseChanges(stackName, assembly, assembly, identity, aws, () => assert.fail("unchanged database")), []);
  for (const incompatible of [{ ...orderable, MultiAZCapable: false }, { ...orderable, EngineVersion: "17.1" }, { ...orderable, MinStorageSize: 100 }]) {
    assert.throws(() => checkManagedDatabaseChanges(stackName, undefined, assembly, identity, aws,
      () => ({ OrderableDBInstanceOptions: [incompatible] })), /does not report an orderable PostgreSQL/);
  }
  assert.throws(() => checkManagedDatabaseChanges(stackName, undefined, assembly, identity, aws, () => ({ OrderableDBInstanceOptions: [orderable], Marker: "next" })), /complete RDS orderability/);
  assert.match(checkManagedDatabaseChanges(stackName, assembly, template({ ...settings, EngineVersion: "16.4" }), identity, aws, read).join(" "), /defaults to true in CloudFormation/);
  assert.match(checkManagedDatabaseChanges(stackName, assembly, template({ ...settings, ApplyImmediately: false }), identity, aws, () => assert.fail("scheduling only")).join(" "), /maintenance window/);
});

test("storage changes respect existing live allocations and disable autoscaling separately", () => {
  const read = (args: readonly string[]) => {
    if (args[1] === "describe-stack-resource") return { StackResourceDetail: { ResourceType: writerType, PhysicalResourceId: instance.DBInstanceIdentifier } };
    assert.equal(args[1], "describe-db-instances");
    return { DBInstances: [{ ...instance, AllocatedStorage: 80, MaxAllocatedStorage: 100 }] };
  };
  const before = template(settings);
  for (const [after, reason] of [[{ ...settings, MaxAllocatedStorage: undefined }, /separately reviewed RDS change/],
    [{ ...settings, AllocatedStorage: 25 }, /cannot be reduced/], [{ ...settings, MaxAllocatedStorage: 70 }, /at least 10% above/]] as const) {
    assert.throws(() => checkManagedDatabaseChanges(stackName, before, template(after), identity, aws, read), reason);
  }
});
