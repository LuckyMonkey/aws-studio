import { randomUUID } from "node:crypto";
import { DATABASE_REVIEW_PROTOCOL, databaseInputsDigest, digest, type DatabaseCloudEnvelope, type DatabaseCloudRequest } from "aws-studio/database/studio-migrations";
import { databaseDestinationBinding, PRODUCTION_DATABASE_REVIEW_CAPABILITY, readProductionDatabaseDestination, runProductionDatabaseTask, type ProductionDatabaseDestination } from "aws-studio/database/production-migrations";
import type { DatabaseCloudApproval, DatabaseCloudDestination } from "../shared/database-cloud";
import type { DatabaseApplicationResult, DatabaseOperationRecord } from "../shared/database-application";
import { EditError } from "aws-studio/source/io";
import { DatabaseOperationStore } from "./database-operations";
import { runCommand, studioEnvironment, Tools, type Runner } from "./deploy/process";
import { isAwsProfileName } from "../shared/aws-connections";
import { readProjectRelease, resolveProjectInstallation } from "./project-release";

type Destination = ProductionDatabaseDestination & { profile: string };

/** Operator adapter to the declared VPC task with private-database IAM/TLS access. Preparation/application are
 * explicit billed task launches; no ingress, credentials or alternate DB path.
 */
export class DatabaseCloudService {
  private readonly approvals = new Map<string, DatabaseCloudApproval>();
  private readonly preparations = new Map<string, DatabaseCloudDestination>();
  private readonly tools: Tools;
  private readonly store: DatabaseOperationStore;
  constructor(private readonly root: string, private readonly run: Runner = runCommand, private readonly env: NodeJS.ProcessEnv = process.env) { this.tools = new Tools(root, env); this.store = new DatabaseOperationStore(root); }

  private async aws(profile: string, region: string, args: string[], timeoutMs = 30_000): Promise<any> {
    const response = await this.run(this.tools.aws([...args, "--profile", profile, "--region", region, "--output", "json"], studioEnvironment(this.env, { profile })), { timeoutMs });
    if (response.code !== 0) throw new EditError(422, "The selected AWS operation could not be confirmed. Check profile permissions/session and the recorded task before retrying; private CLI errors were omitted.");
    try { return JSON.parse(response.stdout); } catch { throw new EditError(422, "AWS returned an incomplete structured result. Inspect the recorded task before retrying."); }
  }

  private async destination(deployment: string, profile: string): Promise<Destination> {
    if (!isAwsProfileName(profile)) throw new EditError(400, "Choose a configured AWS profile.");
    const pin = readProjectRelease(this.root);
    if (pin && !resolveProjectInstallation(this.root).compatibility.capabilities.includes(PRODUCTION_DATABASE_REVIEW_CAPABILITY)) throw new EditError(422, `Framework ${pin.version} does not provide writer-bound production database review. Upgrade the project's framework and deploy the reviewed migration task before checking the destination.`);
    const destination = await readProductionDatabaseDestination(this.root, deployment, (region, args) => this.aws(profile, region, args));
    return { ...destination, profile };
  }

  async prepare(deployment: string, profile: string): Promise<DatabaseCloudDestination> {
    const destination = await this.destination(deployment, profile);
    const result: DatabaseCloudDestination = { id: randomUUID(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), identity: destination.identity, profile, protocol: DATABASE_REVIEW_PROTOCOL, binding: databaseDestinationBinding(destination), launch: destination.descriptor.launch, logs: { group: destination.logGroup, streamPrefix: destination.streamPrefix }, effects: ["Read-only AWS identity, stack, task-definition and immutable RDS writer inspection completed. No database task has started.", "Inspect starts one billed Fargate task using the declared VPC networking shown below. Public-IP assignment can be enabled; the database remains private and uses IAM/TLS. CloudWatch and network transport can also incur usage charges.", "Inspection reads schema metadata, marker and migration ledger. It does not apply SQL or query application rows.", "Applying SQL requires a second explicit approval after review. Infrastructure deployment remains separate."] };
    for (const [id, preparation] of this.preparations) if (Date.parse(preparation.expiresAt) <= Date.now()) this.preparations.delete(id);
    this.preparations.set(result.id, result);
    return result;
  }

  private async execute(destination: Destination, mode: "review" | "apply", inputsDigest: string, expectedDigest?: string, kind?: "migrate" | "initialize", reviewedMigrations: readonly string[] = []): Promise<DatabaseCloudEnvelope & { result?: DatabaseApplicationResult }> {
    const { identity, profile, descriptor } = destination;
    const request: DatabaseCloudRequest = { version: 1, requestId: randomUUID(), mode, identity, inputsDigest, ...(expectedDigest ? { expectedDigest } : {}) };
    let record: DatabaseOperationRecord = { id: randomUUID(), requestId: request.requestId, ownerPid: process.pid, kind: mode === "review" ? "inspect-production" : kind === "initialize" ? "initialize" : "migrate", targetLabel: `${identity.deployment} · ${identity.account} · ${identity.region}`, targetIdentity: digest(identity), sourceHash: inputsDigest, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: "running", stage: mode === "review" ? "inspecting" : "executing", migrations: [], cloudRecovery: { profile, region: identity.region, cluster: descriptor.launch.cluster, logGroup: destination.logGroup, logStream: "Determine from task ARN before inspecting logs" } };
    record = { ...record, ...(expectedDigest ? { reviewDigest: expectedDigest } : {}), migrations: reviewedMigrations };
    this.store.write(record);
    try {
      const envelope = await runProductionDatabaseTask(destination, request, (region, args) => this.aws(profile, region, args), {
        pollMs: this.env.FRAMEWORK_POLL_MS ? Math.max(1, Number(this.env.FRAMEWORK_POLL_MS)) : undefined,
        onStarted: (taskArn, logStream) => {
          record = { ...record, taskArn, cloudRecovery: { profile, region: identity.region, cluster: descriptor.launch.cluster, logGroup: destination.logGroup, logStream }, updatedAt: new Date().toISOString() };
          this.store.write(record);
        },
      });
      const result: DatabaseApplicationResult = { status: envelope.status === "applied" ? "applied" : ["reviewed", "unchanged"].includes(envelope.status) ? "unchanged" : envelope.status === "refused" ? "failed" : "unconfirmed", database: envelope.status === "applied" ? "applied" : envelope.status === "unconfirmed" ? "unconfirmed" : "unchanged", targetId: "production", source: "unchanged", artifacts: "unchanged", applied: (envelope.applied ?? []).map(name => ({ name, from: "reviewed", to: "reviewed" })), operationId: record.id, stage: "complete", message: mode === "review" ? envelope.status === "reviewed" ? "The VPC task returned a read-only database review. No database changes were authorized." : "The VPC task refused database review; inspect its stable diagnostic and deployed task version." : envelope.status === "applied" ? kind === "initialize" ? "The VPC task confirmed reviewed empty database initialization. Inspect application behavior and database state separately." : "The VPC task confirmed reviewed migrations applied. Inspect application behavior and database state separately." : envelope.status === "unchanged" ? "The reviewed task found no pending migrations. No database changes were applied." : "Database application was refused or could not be confirmed. Inspect this exact task and database before retrying.", ...(envelope.code ? { diagnostic: { code: envelope.code, action: "Inspect the recorded task, database marker and migration ledger before another review. Do not retry an unconfirmed write automatically." } } : {}) };
      let outcome = result;
      try { this.store.write({ ...record, migrations: envelope.review?.migrations.map(migration => `${migration.spaceId}/${migration.dirName}`) ?? envelope.applied ?? [], status: envelope.status === "reviewed" ? "reviewed" : result.status, stage: "complete", updatedAt: new Date().toISOString(), result, message: result.message }); }
      catch { outcome = { ...result, message: `${result.message} The local operation journal could not record this confirmed result. Preserve this result and inspect the exact task before another operation.` }; }
      return { ...envelope, operationId: record.id, result: outcome };
    } catch {
      const result: DatabaseApplicationResult = { operationId: record.id, stage: record.stage, status: mode === "apply" ? "unconfirmed" : "failed", database: mode === "apply" ? "unconfirmed" : "unchanged", targetId: "production", source: "unchanged", artifacts: "unchanged", applied: [], message: "Task transport or outcome could not be confirmed. Review the recorded task ARN/client token and CloudWatch logs; a submitted task may continue even without a returned ARN. Never repeat an unconfirmed database write merely to refresh status.", diagnostic: { code: "DATABASE_CLOUD_OUTCOME_UNCONFIRMED", action: "Inspect the exact recorded task and database marker/ledger before requesting another review." } };
      this.store.write({ ...record, status: result.status, updatedAt: new Date().toISOString(), result });
      throw new EditError(422, result.message);
    }
  }

  async review(deployment: string, profile: string, confirmation: string, preparationId: string): Promise<DatabaseCloudApproval> {
    if (confirmation !== `Inspect ${deployment}`) throw new EditError(400, `Type Inspect ${deployment} to authorize a billed read-only task. It will not apply database changes.`);
    const destination = await this.destination(deployment, profile);
    const preparation = this.preparations.get(preparationId);
    if (!preparation || Date.parse(preparation.expiresAt) <= Date.now() || preparation.profile !== profile || preparation.binding !== databaseDestinationBinding(destination)) throw new EditError(409, "The prepared production destination expired or changed, including its launch/network/log descriptor and RDS writer. Check its exact destination again; no task was started.");
    this.preparations.delete(preparationId);
    const envelope = await this.execute(destination, "review", databaseInputsDigest(this.root));
    if (envelope.status !== "reviewed" || !envelope.review) throw new EditError(422, `${envelope.code ?? "DATABASE_REVIEW_REFUSED"}: production database review was refused. Check the recorded task, source/image currency and physical database history.`);
    const approval: DatabaseCloudApproval = { id: randomUUID(), profile, destination: preparation, review: envelope.review, confirmation: `${envelope.review.kind === "initialize" ? "Initialize" : "Apply"} ${deployment}`, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() };
    this.approvals.set(approval.id, approval);
    return approval;
  }

  async apply(id: string, confirmation: string): Promise<DatabaseApplicationResult> {
    const approval = this.approvals.get(id);
    if (!approval || Date.parse(approval.expiresAt) <= Date.now()) throw new EditError(409, "Production database review expired. Request a new read-only review before applying.");
    if (confirmation !== approval.confirmation) throw new EditError(400, `Type ${approval.confirmation} to authorize these reviewed production database changes.`);
    const release = this.store.lock(); if (!release) throw new EditError(409, "A database operation lock exists. Inspect operation history and its owning process before recovery or retry.");
    try {
      const destination = await this.destination(approval.review.identity.deployment, approval.profile);
      if (databaseDestinationBinding(destination) !== approval.destination.binding || databaseInputsDigest(this.root) !== approval.review.inputsDigest) throw new EditError(409, "Source, account, region, task definition or launch/network/log descriptor changed after review. The reviewed RDS writer must also match. No database task was started; review again.");
      this.approvals.delete(id);
      const envelope = await this.execute(destination, "apply", approval.review.inputsDigest, approval.review.digest, approval.review.kind, approval.review.migrations.map(migration => `${migration.spaceId}/${migration.dirName}`));
      return envelope.result!;
    } finally { release(); }
  }
}
