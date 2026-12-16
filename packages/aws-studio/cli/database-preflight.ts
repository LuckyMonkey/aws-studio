import type { DeploymentIdentity } from "../src/deploy/identity";
import { runAwsSync, type AwsTarget } from "./aws-cli";
import { primaryDatabaseWriter, readPrimaryDatabaseWriter } from "./database-deployment-guard";

type Properties = Readonly<Record<string, unknown>>;
type Resource = { readonly Type: string; readonly Properties?: Properties };
type DatabaseTemplate = { readonly Resources?: Readonly<Record<string, Resource>>; readonly Metadata?: Record<string, unknown> };
type AwsReader = typeof runAwsSync;

const orderabilityFields = [
  "Engine", "EngineVersion", "DBInstanceClass", "StorageType", "AllocatedStorage", "MaxAllocatedStorage",
  "Iops", "StorageThroughput", "MultiAZ", "EnableIAMDatabaseAuthentication", "StorageEncrypted",
];
const storageFields = ["AllocatedStorage", "MaxAllocatedStorage", "StorageType", "Iops", "StorageThroughput"];
const maintenanceFields = [...orderabilityFields, "ApplyImmediately", "PreferredMaintenanceWindow", "DBSubnetGroupName", "DBParameterGroupName", "BackupRetentionPeriod"];
const changed = (fields: readonly string[], before: Properties | undefined, after: Properties): boolean =>
  !before || fields.some(field => JSON.stringify(before[field]) !== JSON.stringify(after[field]));

function physicalWriter(stack: string, logicalId: string, aws: AwsTarget, read: AwsReader): string {
  const detail = read(["cloudformation", "describe-stack-resource", "--stack-name", stack, "--logical-resource-id", logicalId], aws).StackResourceDetail;
  if (detail?.ResourceType !== "AWS::RDS::DBInstance" || typeof detail.PhysicalResourceId !== "string" || !detail.PhysicalResourceId) {
    throw new Error(`Cannot establish the physical writer for ${stack}/${logicalId}. Nothing was changed.`);
  }
  return detail.PhysicalResourceId;
}

function number(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return typeof value === "string" && /^\d+$/.test(value) ? Number(value) : undefined;
}

function within(value: unknown, minimum: unknown, maximum: unknown): boolean {
  const requested = number(value);
  const low = number(minimum);
  const high = number(maximum);
  return requested !== undefined && (low === undefined || requested >= low) && (high === undefined || requested <= high);
}

function orderable(option: Properties, props: Properties, writer: Properties): boolean {
  const version = props.EngineVersion ?? writer.EngineVersion;
  return option.Engine === "postgres" && option.DBInstanceClass === props.DBInstanceClass && option.StorageType === props.StorageType
    && typeof version === "string" && typeof option.EngineVersion === "string"
    && (version.includes(".") ? option.EngineVersion === version : option.EngineVersion.split(".")[0] === version)
    && option.Vpc !== false && (props.MultiAZ !== true || option.MultiAZCapable === true)
    && (props.EnableIAMDatabaseAuthentication !== true || option.SupportsIAMDatabaseAuthentication === true)
    && (writer.StorageEncrypted !== true || option.SupportsStorageEncryption === true)
    && within(props.AllocatedStorage ?? writer.AllocatedStorage, option.MinStorageSize, option.MaxStorageSize)
    && (!number(props.MaxAllocatedStorage) || option.SupportsStorageAutoscaling === true
      && within(props.MaxAllocatedStorage, option.MinStorageSize, option.MaxStorageSize))
    && (props.Iops === undefined || option.SupportsIops === true && within(props.Iops, option.MinIopsPerDbInstance, option.MaxIopsPerDbInstance))
    && (props.StorageThroughput === undefined || option.SupportsStorageThroughput === true
      && within(props.StorageThroughput, option.MinStorageThroughputPerDbInstance, option.MaxStorageThroughputPerDbInstance));
}

/** Read-only provider compatibility for changed framework-managed PostgreSQL. Template synthesis stays offline. */
export function checkManagedDatabaseChanges(
  stack: string, previous: DatabaseTemplate | undefined, next: DatabaseTemplate, identity: DeploymentIdentity & { appId?: string; stage?: string },
  aws: AwsTarget, read: AwsReader = runAwsSync,
): readonly string[] {
  const writerId = primaryDatabaseWriter(stack, next);
  if (!writerId) return [];
  const writer = next.Resources?.[writerId]?.Properties;
  if (writer?.Engine !== "postgres") return [];
  const priorWriter = previous?.Resources?.[writerId]?.Properties;
  if (priorWriter && changed(storageFields, priorWriter, writer)) {
    const physicalId = physicalWriter(stack, writerId, aws, read);
    const live = readPrimaryDatabaseWriter(physicalId, identity, aws, read);
    if (live.allocatedStorage === undefined) throw new Error(`Cannot establish live allocated storage for ${stack}/${writerId}. Nothing was changed.`);
    const allocation = number(writer.AllocatedStorage);
    if (changed(["AllocatedStorage"], priorWriter, writer) && (allocation === undefined || allocation < live.allocatedStorage)) {
      throw new Error(`RDS storage for ${stack}/${writerId} cannot be reduced below the live allocation. Review the changed settings and existing instance. Nothing was changed.`);
    }
    const ceiling = number(writer.MaxAllocatedStorage);
    if (ceiling !== undefined && ceiling < Math.ceil(Math.max(live.allocatedStorage, allocation ?? 0) * 1.1)) {
      throw new Error(`The RDS autoscaling ceiling for ${stack}/${writerId} must be at least 10% above the allocated storage. Review the live instance and selected settings. Nothing was changed.`);
    }
    if (!ceiling && live.maxAllocatedStorage !== undefined && live.maxAllocatedStorage > live.allocatedStorage) {
      throw new Error(`Disabling autoscaling on ${stack}/${writerId} requires a separately reviewed RDS change using the live allocated storage threshold before removing it from the template. Nothing was changed.`);
    }
  }

  const optionsByClass = new Map<string, readonly Properties[]>();
  const instances = Object.entries(next.Resources ?? {}).filter(([logicalId, resource]) => logicalId === writerId || (resource.Type === "AWS::RDS::DBInstance"
    && (resource.Properties?.SourceDBInstanceIdentifier as { Ref?: string } | undefined)?.Ref === writerId));
  for (const [logicalId, resource] of instances) {
    const props = resource.Properties ?? {};
    const prior = previous?.Resources?.[logicalId]?.Properties;
    const inheritedChanged = logicalId !== writerId && changed(["EngineVersion", "AllocatedStorage", "StorageEncrypted"], priorWriter, writer);
    if (!inheritedChanged && !changed(orderabilityFields, prior, props)) continue;
    const instanceClass = props.DBInstanceClass;
    if (typeof instanceClass !== "string" || !/^db\.[a-z][a-z0-9-]*\.(?:[a-z]+|\d+xlarge)$/.test(instanceClass)) {
      throw new Error(`Cannot verify the PostgreSQL instance class selected for ${stack}/${logicalId}. Nothing was changed.`);
    }
    let options = optionsByClass.get(instanceClass);
    if (!options) {
      let result: ReturnType<AwsReader>;
      try { result = read(["rds", "describe-orderable-db-instance-options", "--engine", "postgres", "--db-instance-class", instanceClass], aws); }
      catch (error) {
        throw new Error(`Cannot verify regional PostgreSQL orderability for ${stack}/${logicalId}. The deployment role needs rds:DescribeOrderableDBInstanceOptions. ${error instanceof Error ? error.message : "Provider read failed."} Nothing was changed.`);
      }
      if (!Array.isArray(result?.OrderableDBInstanceOptions) || result.Marker || result.NextToken) {
        throw new Error(`Cannot establish complete RDS orderability evidence for ${stack}/${logicalId} in ${aws.region}. Nothing was changed.`);
      }
      options = result.OrderableDBInstanceOptions as Properties[];
      optionsByClass.set(instanceClass, options);
    }
    if (!options.some(option => option && orderable(option, props, writer))) {
      throw new Error(`RDS does not report an orderable PostgreSQL engine, instance class, storage, availability and authentication combination for ${stack}/${logicalId} in ${aws.region}. Review the selected target's database settings. Nothing was changed.`);
    }
  }
  if (!priorWriter || !changed(maintenanceFields, priorWriter, writer)) return [];
  return [writer.ApplyImmediately === false
    ? `${stack}/${writerId} requests scheduling during the maintenance window. Some RDS changes are immediate. Verify pending modifications and plan any interruption.`
    : `${stack}/${writerId} can apply changes and pending RDS modifications immediately because ApplyImmediately is ${writer.ApplyImmediately === true ? "true" : "unset and defaults to true in CloudFormation"}. Review the maintenance impact before applying.`];
}
