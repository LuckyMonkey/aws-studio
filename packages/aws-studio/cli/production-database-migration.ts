import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { frameworkRepositoryRoot } from "../src/config/source.js";
import { databaseDestinationBinding, observeProductionDatabaseTask, readProductionDatabaseDestination, runProductionDatabaseTask, type DatabaseAwsCall, type ProductionDatabaseDestination } from "./production-database-tasks.js";
import { DATABASE_REVIEW_PROTOCOL, databaseInputsDigest, digest, readDatabaseCloudRequest } from "../database/studio-migrations.js";
import type { DatabaseCloudRequest, DatabaseCloudReview } from "../database/studio-migrations-types.js";
import { runAws } from "./aws-cli.js";
import { ensurePrivateDirectory, writePrivateFileSync } from "./private-files.js";

const USAGE = `Usage:
  npm run db:migrate:cloud -- plan --deployment <name> --out <file> --confirm "Inspect <name>" [--profile <profile>]
  npm run db:migrate:cloud -- apply --plan <file> --confirm "Apply <name>" [--profile <profile>]
  npm run db:migrate:cloud -- status --plan <file> [--profile <profile>]
For a reviewed empty database, use "Initialize <name>" to apply.`;

const MAX_APPROVAL_AGE_MS = 30 * 60_000;
const planVersion = 1;

interface MigrationPlan {
  version: typeof planVersion;
  applyRequestId: string;
  reviewedAt: number;
  destinationBinding: string;
  review: DatabaseCloudReview;
  planDigest: string;
}

function readRecord<T>(file: string): T {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024) throw new Error("Choose a regular production database plan or receipt file within the supported size.");
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch { throw new Error("The production database plan or receipt could not be read as JSON."); }
}

function validatePlan(file: string): MigrationPlan {
  const plan = readRecord<MigrationPlan>(file);
  if (plan?.version !== planVersion || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(plan.applyRequestId) || !Number.isSafeInteger(plan.reviewedAt) || !/^[a-f0-9]{64}$/.test(plan.destinationBinding) || plan.review?.version !== DATABASE_REVIEW_PROTOCOL || ![undefined, "migrate", "initialize"].includes(plan.review.kind)) throw new Error("The production database plan is invalid. Create a new reviewed plan.");
  const { planDigest, ...body } = plan;
  const { digest: reviewDigest, ...review } = plan.review;
  if (digest(body) !== planDigest || digest(review) !== reviewDigest) throw new Error("The production database plan changed. Create a new reviewed plan.");
  readDatabaseCloudRequest(JSON.stringify(applyRequest(plan)));
  if (!plan.review.identity.writer) throw new Error("The production database plan lacks a writer identity. Create a new reviewed plan.");
  return plan;
}

function applyRequest(plan: MigrationPlan): DatabaseCloudRequest {
  return { version: DATABASE_REVIEW_PROTOCOL, requestId: plan.applyRequestId, mode: "apply", identity: plan.review.identity, inputsDigest: plan.review.inputsDigest, expectedDigest: plan.review.digest };
}

function writeRecord(file: string, value: unknown): void {
  writePrivateFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { deployment: { type: "string" }, profile: { type: "string" }, out: { type: "string" }, plan: { type: "string" }, confirm: { type: "string" } } });
  const [mode] = positionals;
  if (positionals.length !== 1 || !["plan", "apply", "status"].includes(mode)) throw new Error(USAGE);
  const root = frameworkRepositoryRoot();
  const profile = values.profile ?? process.env.AWS_PROFILE;
  const aws: DatabaseAwsCall = (region, args) => runAws(args, { profile, region });
  const pollMs = process.env.FRAMEWORK_POLL_MS ? Math.max(1, Number(process.env.FRAMEWORK_POLL_MS)) : undefined;
  if (mode === "plan") {
    const { deployment, out } = values;
    if (!deployment || !out || values.plan || values.confirm !== `Inspect ${deployment}`) throw new Error(USAGE);
    if (existsSync(out) || !lstatSync(path.dirname(path.resolve(out))).isDirectory()) throw new Error("Choose an unused plan file in an existing directory.");
    const destination = await readProductionDatabaseDestination(root, deployment, aws);
    const request: DatabaseCloudRequest = { version: DATABASE_REVIEW_PROTOCOL, requestId: randomUUID(), mode: "review", identity: destination.identity, inputsDigest: databaseInputsDigest(root) };
    const result = await runProductionDatabaseTask(destination, request, aws, { pollMs });
    if (result.status !== "reviewed" || !result.review) throw new Error(`${result.code ?? "DATABASE_REVIEW_REFUSED"}: The database task did not return a confirmed review.`);
    const body = { version: planVersion, applyRequestId: randomUUID(), reviewedAt: Date.now(), destinationBinding: databaseDestinationBinding(destination), review: result.review } as const;
    writeRecord(out, { ...body, planDigest: digest(body) });
    console.log(`Reviewed ${deployment} on the direct RDS writer ${destination.identity.writer.resourceId}. Inspect the plan file before applying it.`);
    return;
  }

  if (!values.plan || values.deployment || values.out || mode === "status" && values.confirm) throw new Error(USAGE);
  const plan = validatePlan(values.plan);
  const request = applyRequest(plan);
  const directory = path.join(root, ".cache/aws-studio/production-database");
  const receipt = path.join(directory, `${request.requestId}.json`);
  const started = path.join(directory, `${request.requestId}.task.json`);
  const { deployment, account, region } = plan.review.identity;
  if (mode === "status") {
    const record = readRecord<{ planDigest: string; destination: ProductionDatabaseDestination }>(receipt);
    if (record.planDigest !== plan.planDigest || databaseDestinationBinding(record.destination) !== plan.destinationBinding) throw new Error("The submission receipt belongs to a different reviewed plan.");
    const caller = await aws(region, ["sts", "get-caller-identity"]);
    if (caller.Account !== account) throw new Error("The current AWS credentials differ from the submitted task account.");
    const candidates: unknown[] = existsSync(started) ? [readRecord<{ taskArn: string }>(started).taskArn] :
      (await aws(region, ["ecs", "list-tasks", "--cluster", record.destination.descriptor.launch.cluster, "--started-by", request.requestId])).taskArns ?? [];
    const [taskArn] = candidates;
    if (candidates.length !== 1 || typeof taskArn !== "string") throw new Error(`Task start was unconfirmed. Inspect the recorded cluster and request ${request.requestId} in ECS before another write.`);
    const result = await observeProductionDatabaseTask(record.destination, request, taskArn, aws, { pollMs });
    console.log(JSON.stringify(result, null, 2));
    if (!["applied", "unchanged"].includes(result.status)) process.exitCode = 1;
    return;
  }

  const confirmation = `${plan.review.kind === "initialize" ? "Initialize" : "Apply"} ${deployment}`;
  if (values.confirm !== confirmation) throw new Error(`Pass --confirm ${JSON.stringify(confirmation)} after reviewing the production database plan.`);
  if (Date.now() - plan.reviewedAt > MAX_APPROVAL_AGE_MS || plan.reviewedAt > Date.now()) throw new Error("The production database plan expired. Create a new reviewed plan.");
  if (existsSync(receipt)) throw new Error("This production database plan was already submitted. Use status to inspect the original task before another write.");
  const destination = await readProductionDatabaseDestination(root, deployment, aws);
  if (databaseDestinationBinding(destination) !== plan.destinationBinding || digest(destination.identity) !== digest(plan.review.identity) || databaseInputsDigest(root) !== plan.review.inputsDigest) throw new Error("The source, migration task, or RDS writer changed after review. Create a new reviewed plan before applying.");
  ensurePrivateDirectory(directory);
  writeRecord(receipt, { planDigest: plan.planDigest, destination, submittedAt: new Date().toISOString() });
  try {
    const result = await runProductionDatabaseTask(destination, request, aws, { pollMs, onStarted: (taskArn, logStream) => writeRecord(started, { taskArn, logStream }) });
    console.log(JSON.stringify(result, null, 2));
    if (!["applied", "unchanged"].includes(result.status)) process.exitCode = 1;
  } catch {
    throw new Error(`The outcome of database request ${request.requestId} is unconfirmed. Use status and inspect the exact task before another write.`);
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : "Production database operation failed.");
  process.exitCode = 1;
});
