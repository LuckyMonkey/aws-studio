import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { assertNoRetainedDatabaseWriter, assertPrimaryDatabaseWriterPresent, primaryDatabaseChangeProblem, primaryDatabaseWriter, readPrimaryDatabaseResourceId } from "../cli/database-deployment-guard";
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
  assert.equal(readPrimaryDatabaseResourceId(id, identity, aws, args => {
    assert.deepEqual(args, ["rds", "describe-db-instances", "--db-instance-identifier", id]);
    return { DBInstances: [instance] };
  }), evidence.databaseResourceId);
  for (const suspect of [
    { ...instance, DbiResourceId: "" },
    { ...instance, DBInstanceIdentifier: "some-writer" },
    { ...instance, DBInstanceArn: instance.DBInstanceArn.replace(identity.account, "111122223333") },
  ]) assert.throws(() => readPrimaryDatabaseResourceId(id, identity, aws, () => ({ DBInstances: [suspect] })), /immutable RDS identity/);
});
