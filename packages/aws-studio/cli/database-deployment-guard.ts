import { FRAMEWORK_OWNER, IDENTITY_TAGS, type DeploymentIdentity } from "../src/deploy/identity";
import { AwsCliError, runAwsSync, type AwsTarget } from "./aws-cli";
import type { ResourceChange } from "./deployment-plan";
import { readRetainedResources, type RetainedResourceEvidence } from "./retained-resources";

const databaseType = "AWS::RDS::DBInstance";
const primaryLogicalId = /^PostgresDatabase(?:[A-F0-9]{8})?$/;

type AwsReader = (args: readonly string[], aws: AwsTarget) => any;
type StackLineage = { readonly appId?: string; readonly stage?: string };

/** The framework factory and its native predecessor use this stable writer scope. */
export function primaryDatabaseWriter(stack: string, template: Record<string, any> | undefined): string | undefined {
  const role = template?.Metadata?.["framework:deployment"]?.stack;
  if (role === undefined ? !stack.endsWith("-RdsStack") : role !== "RdsStack") return;
  const writers = Object.entries<any>(template?.Resources ?? {}).filter(([id, resource]) =>
    resource?.Type === databaseType && !resource.Properties?.SourceDBInstanceIdentifier &&
    !resource.Properties?.SourceDBClusterIdentifier && !resource.Properties?.DBClusterIdentifier &&
    (primaryLogicalId.test(id) || /(?:^|\/)PostgresDatabase\/Resource$/.test(resource.Metadata?.["aws:cdk:path"] ?? "")));
  if (writers.length > 1) throw new Error(`Cannot establish one primary database writer in ${stack}. Resolve the writer identity before proceeding.`);
  return writers[0]?.[0];
}

export function assertPrimaryDatabaseWriterPresent(stack: string, previous: Record<string, any> | undefined, next: Record<string, any>): string | undefined {
  const writer = primaryDatabaseWriter(stack, previous);
  if (writer && primaryDatabaseWriter(stack, next) !== writer) {
    throw new Error(`Ordinary deployment cannot remove or replace the primary database writer in ${stack}. Use a separately reviewed database lifecycle or migration operation.`);
  }
  return writer;
}

export function primaryDatabaseChangeProblem(stack: string, writer: string | undefined, changes: readonly ResourceChange[]): string | undefined {
  if (!writer || !changes.some(change => change.logicalId === writer &&
    (change.type !== databaseType || change.action !== "modify" || change.replacement !== "False"))) return;
  return `The change set removes, replaces, or cannot rule out replacement of the primary database writer in ${stack}. Use a separately reviewed database lifecycle or migration operation.`;
}

function isStandalonePostgresWriter(instance: any): boolean {
  return instance?.Engine === "postgres" && !instance.DBClusterIdentifier &&
    !instance.ReadReplicaSourceDBInstanceIdentifier && !instance.ReadReplicaSourceDBClusterIdentifier;
}

function databaseTags(instance: any, aws: AwsTarget, read: AwsReader): ReadonlyMap<string, string> {
  const tags = instance.TagList ?? read(["rds", "list-tags-for-resource", "--resource-name", instance.DBInstanceArn], aws).TagList;
  if (!Array.isArray(tags) || tags.some(tag => typeof tag?.Key !== "string" || typeof tag.Value !== "string")) {
    throw new Error("Cannot verify RDS ownership tags.");
  }
  return new Map(tags.map(tag => [tag.Key, tag.Value]));
}

/** Read the immutable RDS ID while the reviewed deployed stack still owns the writer. */
export function readPrimaryDatabaseWriter(physicalId: string, identity: DeploymentIdentity & StackLineage, aws: AwsTarget, read: AwsReader = runAwsSync) {
  const instances = read(["rds", "describe-db-instances", "--db-instance-identifier", physicalId], aws).DBInstances;
  const writer = Array.isArray(instances) && instances.length === 1 ? instances[0] : undefined;
  if (!isStandalonePostgresWriter(writer) || writer.DBInstanceIdentifier !== physicalId ||
      typeof writer.DBInstanceArn !== "string" || writer.DBInstanceArn.split(":")[3] !== identity.region ||
      writer.DBInstanceArn.split(":")[4] !== identity.account || !/^db-[A-Z0-9]+$/i.test(writer.DbiResourceId ?? "")) {
    throw new Error("Cannot bind immutable RDS identity to the deployed primary writer. Verify the instance before preparing teardown.");
  }
  const tags = databaseTags(writer, aws, read);
  if (tags.get(IDENTITY_TAGS.owner) !== FRAMEWORK_OWNER || tags.get(IDENTITY_TAGS.deployment) !== identity.deployment ||
      tags.get(IDENTITY_TAGS.mode) !== identity.mode || (identity.appId && tags.get(IDENTITY_TAGS.appId) !== identity.appId) ||
      (identity.stage && tags.get(IDENTITY_TAGS.stage) !== identity.stage)) {
    throw new Error("The live RDS writer belongs to a different deployment or its ownership is uncertain. Verify its identity before preparing teardown.");
  }
  return {
    resourceId: writer.DbiResourceId as string,
    deletionProtection: typeof writer.DeletionProtection === "boolean" ? writer.DeletionProtection : undefined,
    allocatedStorage: typeof writer.AllocatedStorage === "number" ? writer.AllocatedStorage as number : undefined,
    maxAllocatedStorage: typeof writer.MaxAllocatedStorage === "number" ? writer.MaxAllocatedStorage as number : undefined,
  };
}

function mayBeRetainedWriter(resource: RetainedResourceEvidence): boolean {
  return resource.type === databaseType && resource.policy !== "Snapshot" &&
    (resource.databaseResourceId !== undefined ||
      (resource.stack.endsWith("-RdsStack") && !/^ReadReplica\d/.test(resource.logicalId)));
}

/** Check both local teardown evidence and AWS, including when this checkout has no ledger. */
export function assertNoRetainedDatabaseWriter(
  root: string, identity: DeploymentIdentity, lineage: StackLineage | undefined, aws: AwsTarget, read: AwsReader = runAwsSync,
): void {
  const unavailable = "Cannot verify whether this deployment has a retained primary writer. Inspect Database recovery and restore evidence before creating a new database.";
  const exists = "This deployment already has a primary RDS writer outside the selected stack. Review its ownership and use Database recovery to reconnect the retained writer before deploying.";
  let retainedWriter: boolean;
  let uncertain: boolean;
  try {
    const history = readRetainedResources(root, identity.account, identity.region, identity.deployment);
    if (history.some(ledger => ledger.mode !== identity.mode)) throw new Error(unavailable);
    const retained = history.flatMap(ledger => ledger.observations.flatMap(observation => observation.resources.filter(mayBeRetainedWriter)));
    // The AWS CLI automatically fetches all pages. A truncated or unreadable inventory cannot prove absence.
    const inventory = read(["rds", "describe-db-instances"], aws);
    if (!Array.isArray(inventory?.DBInstances) || inventory.Marker || inventory.NextToken) throw new Error(unavailable);
    const instances: any[] = inventory.DBInstances;
    if (instances.some(instance => typeof instance?.DBInstanceIdentifier !== "string" || typeof instance.Engine !== "string")) throw new Error(unavailable);
    const matchesLedger = instances.some(instance => retained.some(resource =>
      (resource.databaseResourceId && resource.databaseResourceId === instance.DbiResourceId) ||
      (resource.physicalId && resource.physicalId === instance.DBInstanceIdentifier)));
    uncertain = retained.some(resource => !resource.physicalId && !resource.databaseResourceId);
    retainedWriter = matchesLedger || instances.filter(isStandalonePostgresWriter).some(instance => {
      const arn = instance.DBInstanceArn;
      if (typeof arn !== "string" || arn.split(":")[3] !== identity.region || arn.split(":")[4] !== identity.account) throw new Error(unavailable);
      const tags = databaseTags(instance, aws, read);
      const sameTarget = tags.get(IDENTITY_TAGS.deployment) === identity.deployment;
      const sameLineage = !!lineage?.appId && !!lineage.stage && tags.get(IDENTITY_TAGS.appId) === lineage.appId &&
        tags.get(IDENTITY_TAGS.stage) === lineage.stage;
      return tags.get(IDENTITY_TAGS.owner) === FRAMEWORK_OWNER && (sameTarget || sameLineage) &&
        (tags.get(IDENTITY_TAGS.mode) === identity.mode || !tags.has(IDENTITY_TAGS.mode));
    });
  } catch (error) {
    const reason = error instanceof AwsCliError ? error.kind : "incomplete evidence";
    throw new Error(`${unavailable} Evidence status: ${reason}.`);
  }
  if (retainedWriter) throw new Error(exists);
  if (uncertain) throw new Error(unavailable);
}
