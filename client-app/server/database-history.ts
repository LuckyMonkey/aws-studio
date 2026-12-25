import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { createSnapshotContentVerifier, readContractSnapshotJson } from "@prisma/orm-postgres/migration-tools/contract-snapshot-store";
import { readMigrationsDir } from "@prisma/orm-postgres/migration-tools/io";
import postgresTarget from "@prisma/orm-postgres/target/control";
import type {
  DatabaseHistory, DatabaseHistoryIssue, DatabaseMigration,
  DatabaseMigrationOperation,
} from "../shared/database-history";
import { CONTRACT_FILE } from "./database";
import { databaseConfigurationSourceFiles } from "./database-workbench";
import { EditError } from "aws-studio/source/io";
import { sha256 } from "./files";
import { databaseMigrationSourceFiles } from "aws-studio/database/studio-migrations";

export const MIGRATIONS_DIRECTORY = "packages/database/prisma/migrations";
const CONFIG_FILE = "packages/database/prisma.config.ts";
const HASH = /^[a-f0-9]{64}$/;
const verifier = createSnapshotContentVerifier(postgresTarget.contractSerializer.hashCanonicalizationHooks);
const HISTORY_LIMIT = 4000;
const FILE_LIMIT = 5 * 1024 * 1024;

function issue(code: string, message: string, file?: string): DatabaseHistoryIssue {
  return { code, message, ...(file ? { path: file } : {}) };
}

/** Never traverse links in historical packages or install through a linked parent. */
function assertPath(root: string, relative: string, allowMissing = false): string {
  if (relative.includes("\\") || relative.split("/").includes("..") || path.isAbsolute(relative)) throw new EditError(400, "Invalid migration path.");
  const absoluteRoot = realpathSync(root);
  let current = absoluteRoot;
  for (const segment of relative.split("/")) {
    current = path.join(current, segment);
    if (!existsSync(current)) {
      if (allowMissing) continue;
      throw new EditError(409, `${relative} is missing. Refresh history before continuing.`);
    }
    if (lstatSync(current).isSymbolicLink()) throw new EditError(409, `${relative} uses a symbolic link. Studio does not read or write migration history through links.`);
  }
  return current;
}

function readText(root: string, relative: string): string {
  const absolute = assertPath(root, relative);
  if (lstatSync(absolute).size > FILE_LIMIT) throw new EditError(413, `${relative} is too large for Studio history review.`);
  return readFileSync(absolute, "utf8");
}

/** Identity includes every migration/snapshot/ref byte and the config; not directory timestamps. */
export function databaseHistoryFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (relative: string): void => {
    const absolute = assertPath(root, relative);
    for (const entry of readdirSync(absolute, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = `${relative}/${entry.name}`;
      if (files.size >= HISTORY_LIMIT) throw new EditError(413, "Migration history is too large for one Studio review.");
      if (entry.isSymbolicLink()) throw new EditError(409, `${file} uses a symbolic link. Remove the link before reviewing migration history in Studio.`);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.set(file, readText(root, file));
    }
  };
  if (existsSync(path.join(root, MIGRATIONS_DIRECTORY))) walk(MIGRATIONS_DIRECTORY);
  files.set(CONFIG_FILE, readText(root, CONFIG_FILE));
  for (const file of ["package.json", "package-lock.json", "packages/database/package.json"]) if (existsSync(path.join(root, file))) files.set(file, readText(root, file));
  // The same dependency closure used by validation belongs to the offline
  // planner and its review identity. Never copy private dotenv inputs.
  for (const absolute of [...databaseConfigurationSourceFiles(root), ...databaseMigrationSourceFiles(root)]) {
    const relative = path.relative(root, absolute).replaceAll("\\", "/");
    if (/(?:^|\/)\.env(?:\.|$)/.test(relative)) continue;
    if (!relative || relative.startsWith("../") || path.isAbsolute(relative)) throw new EditError(422, "Prisma configuration imports outside this checkout. Move its authored helpers into the checkout before planning in Studio.");
    if (existsSync(absolute)) files.set(relative, readText(root, relative));
  }
  return files;
}

function historyRevision(files: ReadonlyMap<string, string>): string {
  return sha256(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b)).map(([file, contents]) => [file, sha256(contents)])));
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function migrationOperation(value: unknown): DatabaseMigrationOperation {
  const op = object(value);
  const statements: DatabaseMigrationOperation["statements"] = [];
  for (const phase of ["precheck", "execute", "postcheck"] as const) {
    for (const statement of Array.isArray(op[phase]) ? op[phase] : []) {
      const entry = object(statement);
      if (typeof entry.sql === "string") statements.push({ phase, sql: entry.sql,
        ...(typeof entry.description === "string" ? { description: entry.description } : {}),
        ...(Array.isArray(entry.params) ? { params: entry.params } : {}),
      });
    }
  }
  return { id: String(op.id ?? "operation"), label: String(op.label ?? "Migration operation"),
    operationClass: String(op.operationClass ?? "unknown"),
    ...(typeof op.summary === "string" ? { summary: op.summary } : {}), statements };
}

/** Tolerant, read-only discovery: no imports/evaluation of migration.ts and no ref writes. */
export async function readDatabaseHistory(root: string): Promise<DatabaseHistory> {
  const files = databaseHistoryFiles(root);
  const revision = historyRevision(files);
  const migrations: DatabaseMigration[] = [];
  const issues: DatabaseHistoryIssue[] = [];
  const refs: DatabaseHistory["refs"] = [];
  const migrationsDir = path.join(root, MIGRATIONS_DIRECTORY);
  const spaces = existsSync(migrationsDir) ? readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "snapshots").map((entry) => entry.name).sort() : [];
  for (const space of spaces) {
    const { packages, problems } = await readMigrationsDir(path.join(migrationsDir, space), { migrationsDir, verifySnapshotContent: verifier });
    for (const problem of problems) {
      const message = problem.kind === "hashMismatch" ? "Emitted operations or metadata differ from the recorded migration hash. This package is modified."
        : problem.kind === "providedInvariantsMismatch" ? "The migration's data transformation invariants disagree with its metadata."
          : "The migration package is incomplete or has invalid JSON/metadata. Inspect its files before planning.";
      issues.push(issue(problem.kind, message, `${MIGRATIONS_DIRECTORY}/${space}/${problem.dirName}`));
    }
    for (const pkg of packages) {
      const id = `${space}/${pkg.dirName}`;
      const sourcePath = `${MIGRATIONS_DIRECTORY}/${id}/migration.ts`;
      const source = files.get(sourcePath) ?? null;
      const problemsForPackage = issues.filter((entry) => entry.path === `${MIGRATIONS_DIRECTORY}/${id}`);
      if (source === null) problemsForPackage.push(issue("sourceMissing", "Migration source is missing; emitted metadata and operations are still shown.", sourcePath));
      migrations.push({ id, space, name: pkg.dirName, from: pkg.metadata.from, to: pkg.metadata.to,
        createdAt: pkg.metadata.createdAt, migrationHash: pkg.metadata.migrationHash,
        integrity: problems.some((problem) => problem.dirName === pkg.dirName) ? "modified" : "verified",
        operations: pkg.ops.map(migrationOperation), source, sourcePath, sourceVerification: "not-executed",
        pendingPlaceholders: /\bplaceholder\s*\(/.test(source ?? ""), issues: problemsForPackage });
    }
    const prefix = `${MIGRATIONS_DIRECTORY}/${space}/refs/`;
    for (const [file, contents] of files) {
      if (!file.startsWith(prefix) || !file.endsWith(".json")) continue;
      try {
        const ref = object(JSON.parse(contents));
        if (typeof ref.hash !== "string" || !HASH.test(ref.hash) || !Array.isArray(ref.invariants) || !ref.invariants.every((value) => typeof value === "string")) throw new Error("invalid");
        refs.push({ space, name: path.basename(file, ".json"), hash: ref.hash, invariants: ref.invariants });
      } catch { issues.push(issue("invalidRef", "This migration ref is invalid. It has not been changed.", file)); }
    }
  }
  const hashes = new Set(migrations.flatMap((migration) => migration.from ? [migration.from, migration.to] : [migration.to]));
  for (const [file] of files) {
    const match = new RegExp(`^${MIGRATIONS_DIRECTORY}/snapshots/([a-f0-9]{64})/contract\\.json$`).exec(file);
    if (match) hashes.add(match[1]!);
  }
  const snapshots: DatabaseHistory["snapshots"] = [];
  for (const hash of [...hashes].sort()) {
    const file = `${MIGRATIONS_DIRECTORY}/snapshots/${hash}/contract.json`;
    try {
      const contract = await readContractSnapshotJson(migrationsDir, hash, verifier);
      postgresTarget.contractSerializer.deserializeContract(contract);
      snapshots.push({ hash, path: file, available: true, provenance: "semantic-contract", contract, issues: [] });
    } catch {
      const snapshotIssue = issue("snapshotUnavailable", "The semantic snapshot is missing, invalid, or does not reproduce its content address. Historical source cannot be reconstructed from it.", file);
      snapshots.push({ hash, path: file, available: false, provenance: "semantic-contract", issues: [snapshotIssue] });
      issues.push(snapshotIssue);
    }
  }
  for (const ref of refs) if (!hashes.has(ref.hash)) issues.push(issue("refOutsideHistory", `${ref.space}/${ref.name} points outside the known migration graph. A ref alone is not database evidence.`));
  const app = migrations.filter((migration) => migration.space === "app");
  const nodes = new Set(app.flatMap((migration) => migration.from ? [migration.from, migration.to] : [migration.to]));
  const produced = new Set(app.map((migration) => migration.to));
  for (const migration of app) if (migration.from && !produced.has(migration.from)) issues.push(issue("unexplainedOrigin", `${migration.name} starts at a contract with no producing migration in this checkout.`, migration.sourcePath));
  const outgoing = new Map<string | null, DatabaseMigration[]>();
  for (const migration of app) outgoing.set(migration.from, [...outgoing.get(migration.from) ?? [], migration]);
  for (const [hash, edges] of outgoing) if (edges.length > 1) issues.push(issue("branch", `${edges.length} migrations share ${hash ? `origin ${hash.slice(0, 12)}` : "the empty origin"}. Branches are supported: review the path to the saved contract explicitly; creation times do not select a route.`));
  const heads = [...nodes].filter((hash) => !outgoing.has(hash)).sort();
  if (historyRevision(databaseHistoryFiles(root)) !== revision) throw new EditError(409, "Migration history changed while it was being read. Refresh to load one consistent graph; nothing was written.");
  return { revision, sourceHash: sha256(readText(root, CONTRACT_FILE)), migrations, snapshots, heads, refs, issues, observedAt: new Date().toISOString() };
}
