import { setTimeout as delay } from "node:timers/promises";
import { identityFromOutputs, identityFromTags, type ObservedStack } from "../src/deploy/index.js";
import { repositoryTargets } from "../src/deploy/node.js";
import { buildTaskOverrides } from "../src/runtime/aws.js";
import { parseInvocationDescriptor, type AwsTaskDescriptor } from "../src/runtime/descriptor.js";
import { EditError } from "../scripts/source/io.js";
import { DATABASE_REVIEW_PROTOCOL, decodeDatabaseEnvelope, digest } from "../database/studio-migrations.js";
import type { DatabaseCloudEnvelope, DatabaseCloudIdentity, DatabaseCloudRequest, DatabaseCloudWriter } from "../database/studio-migrations-types.js";

export const PRODUCTION_DATABASE_REVIEW_CAPABILITY = "production-database-review";

export interface ProductionDatabaseDestination {
  identity: DatabaseCloudIdentity & { writer: DatabaseCloudWriter };
  descriptor: AwsTaskDescriptor;
  logGroup: string;
  streamPrefix: string;
  image: string;
  stackId: string;
}

export type DatabaseAwsCall = (region: string, args: string[]) => Promise<any>;

export function databaseDestinationBinding(destination: ProductionDatabaseDestination): string {
  const { identity, descriptor, logGroup, streamPrefix, image, stackId } = destination;
  return digest({ identity, descriptor, logGroup, streamPrefix, image, stackId });
}

export async function readProductionDatabaseDestination(root: string, deployment: string, aws: DatabaseAwsCall): Promise<ProductionDatabaseDestination> {
  const target = repositoryTargets(root).find(target => target.name === deployment && target.mode === "prod");
  if (!target?.account || !target.region) throw new EditError(422, "Production database operations require a named production target with a pinned account and region.");
  const { account, region } = target;
  const caller = await aws(region, ["sts", "get-caller-identity"]);
  if (caller.Account !== account) throw new EditError(409, "The profile account differs from this production deployment. No database task was started.");
  const stackName = `${deployment}-EcsTasksStack`;
  const stack = (await aws(region, ["cloudformation", "describe-stacks", "--stack-name", stackName])).Stacks?.[0] as ObservedStack | undefined;
  const owner = stack && identityFromOutputs(stack);
  if (!stack?.StackId || !owner || owner.deployment !== deployment || owner.mode !== "prod" || owner.account !== account || owner.region !== region || !["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"].includes(stack.StackStatus ?? "")) throw new EditError(409, "The deployed tasks stack identity or state is not a stable match for this production target.");
  const lineage = identityFromTags(stack);
  if (target.appId && (!lineage || lineage.appId !== target.appId || lineage.stage !== target.stage || lineage.deployment !== deployment || lineage.account !== account || lineage.region !== region || lineage.mode !== "prod")) throw new EditError(409, "The deployed tasks stack belongs to a different project or stage. No database task was started.");
  const raw = stack.Outputs?.find(output => output.Description === "framework:task-launch:v1:db-migrate")?.OutputValue;
  if (!raw) throw new EditError(422, "This deployment has no db-migrate task descriptor. Deploy the reviewed task source before starting a production database review.");
  const descriptor = parseInvocationDescriptor(raw, { kind: "task", target: "db-migrate" }) as AwsTaskDescriptor;
  if (descriptor.transport !== "aws" || descriptor.launch.region !== region || descriptor.launch.cluster.split(":")[4] !== account) throw new EditError(409, "The declared migration task descriptor has a different AWS destination.");
  const resources = (await aws(region, ["cloudformation", "list-stack-resources", "--stack-name", stack.StackId])).StackResourceSummaries ?? [];
  const definitions = resources.filter((resource: { ResourceType?: string; PhysicalResourceId?: string }) => resource.ResourceType === "AWS::ECS::TaskDefinition" && typeof resource.PhysicalResourceId === "string" && resource.PhysicalResourceId.split("/").at(-1)?.split(":")[0] === descriptor.launch.taskDefinitionFamily);
  if (definitions.length !== 1) throw new EditError(409, "The deployed tasks stack does not own exactly one migration task definition matching its launch descriptor. No task was started.");
  const definition = (await aws(region, ["ecs", "describe-task-definition", "--task-definition", definitions[0].PhysicalResourceId])).taskDefinition;
  const arn = definition?.taskDefinitionArn;
  if (typeof arn !== "string" || arn !== definitions[0].PhysicalResourceId || arn.split(":")[3] !== region || arn.split(":")[4] !== account) throw new EditError(409, "Task definition destination changed.");
  const container = definition.containerDefinitions?.find((entry: { name?: string }) => entry.name === descriptor.launch.containerName);
  const environment = Object.fromEntries((container?.environment ?? []).map((entry: { name: string; value: string }) => [entry.name, entry.value]));
  if (environment.DATABASE_REVIEW_PROTOCOL !== String(DATABASE_REVIEW_PROTOCOL)) throw new EditError(422, "The deployed db-migrate task predates reviewed database protocol v1. Deploy the reviewed task update before using production database review.");
  if (environment.DATABASE_REVIEW_WRITER_IDENTITY !== "1" || typeof environment.PRIMARY_DATABASE_RESOURCE_ID !== "string" || !/^db-[a-z0-9]+$/i.test(environment.PRIMARY_DATABASE_RESOURCE_ID)) throw new EditError(422, "The deployed db-migrate task lacks a reviewed RDS writer identity. Update the project's framework and deploy its reviewed migration task before using production database review.");
  const logs = container?.logConfiguration;
  if (logs?.logDriver !== "awslogs" || !logs.options?.["awslogs-group"] || !logs.options?.["awslogs-stream-prefix"]) throw new EditError(422, "The migration task needs its declared CloudWatch log transport before review can be confirmed.");
  if (typeof container.image !== "string" || !container.image) throw new EditError(422, "The deployed migration task has no identified container image.");
  const resourceId = environment.PRIMARY_DATABASE_RESOURCE_ID;
  const invalidWriter = () => new EditError(409, "The deployed migration task does not match an available direct RDS PostgreSQL writer in this target. Check its immutable resource ID, endpoint, database name and IAM authentication before retrying.");
  let url: URL;
  let databaseName: string;
  try {
    url = new URL(String(environment.PRIMARY_DATABASE_URL));
    databaseName = decodeURIComponent(url.pathname.slice(1));
  } catch { throw invalidWriter(); }
  if (url.protocol !== "postgresql:" || !url.hostname || !url.username || url.password || url.search || url.hash || !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(databaseName) || environment.PRIMARY_DATABASE_AUTH !== "iam") throw invalidWriter();
  const inventory = await aws(region, ["rds", "describe-db-instances", "--filters", `Name=dbi-resource-id,Values=${resourceId}`]);
  const db = inventory.DBInstances?.[0];
  const arnParts = typeof db?.DBInstanceArn === "string" ? db.DBInstanceArn.split(":") : [];
  const port = Number(url.port || "5432");
  if (!db || inventory.DBInstances?.length !== 1 || inventory.Marker || db.DbiResourceId !== resourceId || arnParts[2] !== "rds" || arnParts[3] !== region || arnParts[4] !== account || arnParts[5] !== "db" || db.Engine !== "postgres" || db.DBClusterIdentifier || db.ReadReplicaSourceDBInstanceIdentifier || db.PubliclyAccessible !== false || db.IAMDatabaseAuthenticationEnabled !== true || db.Endpoint?.Address !== url.hostname || db.Endpoint?.Port !== port || db.DBName !== databaseName) throw invalidWriter();
  return { identity: { deployment, account, region, taskDefinitionArn: arn, writer: { resourceId, host: url.hostname, port, databaseName } }, descriptor, logGroup: logs.options["awslogs-group"], streamPrefix: logs.options["awslogs-stream-prefix"], image: container.image, stackId: stack.StackId };
}

export async function runProductionDatabaseTask(destination: ProductionDatabaseDestination, request: DatabaseCloudRequest, aws: DatabaseAwsCall, options: { readonly pollMs?: number; readonly onStarted?: (taskArn: string, logStream: string) => void } = {}): Promise<DatabaseCloudEnvelope> {
  const { identity, descriptor } = destination;
  if (digest(request.identity) !== digest(identity)) throw new Error("DATABASE_TASK_DESTINATION_CHANGED");
  const { launch } = descriptor;
  const response = await aws(identity.region, ["ecs", "run-task", "--cluster", launch.cluster, "--task-definition", identity.taskDefinitionArn, "--launch-type", launch.launchType, "--platform-version", launch.platformVersion, "--count", "1", "--client-token", request.requestId, "--started-by", request.requestId, "--propagate-tags", "TASK_DEFINITION", "--network-configuration", JSON.stringify({ awsvpcConfiguration: { subnets: launch.subnets, securityGroups: launch.securityGroups, assignPublicIp: launch.assignPublicIp ? "ENABLED" : "DISABLED" } }), "--overrides", JSON.stringify(buildTaskOverrides(launch.containerName, JSON.stringify(request)))]);
  const taskArn = response.tasks?.[0]?.taskArn;
  if (typeof taskArn !== "string" || response.failures?.length) throw new Error("DATABASE_TASK_START_UNCONFIRMED");
  return observeProductionDatabaseTask(destination, request, taskArn, aws, options);
}

export async function observeProductionDatabaseTask(destination: ProductionDatabaseDestination, request: DatabaseCloudRequest, taskArn: string, aws: DatabaseAwsCall, options: { readonly pollMs?: number; readonly onStarted?: (taskArn: string, logStream: string) => void } = {}): Promise<DatabaseCloudEnvelope> {
  const { identity, descriptor: { launch }, logGroup, streamPrefix } = destination;
  if (digest(request.identity) !== digest(identity)) throw new Error("DATABASE_TASK_DESTINATION_CHANGED");
  if (taskArn.split(":")[3] !== identity.region || taskArn.split(":")[4] !== identity.account) throw new Error("DATABASE_TASK_DESTINATION_CHANGED");
  const stream = `${streamPrefix}/${launch.containerName}/${taskArn.split("/").at(-1)}`;
  options.onStarted?.(taskArn, stream);
  const timeout = Date.now() + 15 * 60_000;
  let stopped = false;
  let exitCode: number | undefined;
  while (Date.now() < timeout) {
    const tasks = await aws(identity.region, ["ecs", "describe-tasks", "--cluster", launch.cluster, "--tasks", taskArn]);
    const task = tasks.tasks?.[0];
    if (task && task.taskDefinitionArn !== identity.taskDefinitionArn) throw new Error("DATABASE_TASK_IDENTITY_CHANGED");
    if (task?.lastStatus === "STOPPED") {
      stopped = true;
      exitCode = task.containers?.find((container: { name?: string }) => container.name === launch.containerName)?.exitCode;
      break;
    }
    await delay(options.pollMs ?? 2000);
  }
  if (!stopped) throw new Error("DATABASE_TASK_OUTCOME_TIMEOUT");
  let envelope: DatabaseCloudEnvelope | undefined;
  for (let attempt = 0; attempt < 10 && !envelope; attempt++) {
    try {
      const messages: string[] = [];
      let token: string | undefined;
      let bytes = 0;
      for (let page = 0; page < 100; page++) {
        const result = await aws(identity.region, ["logs", "get-log-events", "--log-group-name", logGroup, "--log-stream-name", stream, "--start-from-head", ...(token ? ["--next-token", token] : [])]);
        for (const event of result.events ?? []) {
          if (typeof event.message !== "string") continue;
          bytes += Buffer.byteLength(event.message);
          if (bytes > 6 * 1024 * 1024) throw new Error("DATABASE_TASK_OUTPUT_TOO_LARGE");
          messages.push(event.message);
        }
        if (!result.nextForwardToken || result.nextForwardToken === token) break;
        token = result.nextForwardToken;
      }
      envelope = decodeDatabaseEnvelope(messages, request.requestId);
    } catch { if (attempt < 9) await delay(options.pollMs ?? 1500); }
  }
  if (!envelope) throw new Error("DATABASE_TASK_OUTPUT_UNCONFIRMED");
  if (["reviewed", "applied", "unchanged"].includes(envelope.status) && exitCode !== 0) throw new Error("DATABASE_TASK_EXIT_UNCONFIRMED");
  if (envelope.status === "reviewed" && (request.mode !== "review" || !envelope.review) || request.mode === "review" && ["applied", "unchanged"].includes(envelope.status)) throw new Error("DATABASE_TASK_MODE_CHANGED");
  if (envelope.review && (digest(envelope.review.identity) !== digest(identity) || envelope.review.inputsDigest !== request.inputsDigest)) throw new Error("DATABASE_REVIEW_IDENTITY_CHANGED");
  return envelope;
}
