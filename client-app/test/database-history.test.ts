import { testProjectRoot } from "../../scripts/test-project";
import assert from "./support/assert";
import { studioProjectScratch } from "./support/source-fixture";
import { after, test } from "node:test";
import { cp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeMigrationHash } from "@prisma/orm-postgres/migration-tools/hash";
import postgresTarget from "@prisma/orm-postgres/target/control";
import { readDatabaseHistory } from "../server/database-history";
import { CONTRACT_FILE } from "../server/database";

const temporary: string[] = [];
after(async () => { for (const directory of temporary) await rm(directory, { recursive: true, force: true }); });

async function fixture(schema?: string): Promise<string> {
  const root = studioProjectScratch("history-test-");
  temporary.push(root);
  await mkdir(path.join(root, "packages/database"), { recursive: true });
  const registry = path.join(path.dirname(testProjectRoot), "node_modules");
  await symlink(registry, path.join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  if (schema !== undefined) {
    await mkdir(path.dirname(path.join(root, CONTRACT_FILE)), { recursive: true });
    await writeFile(path.join(root, CONTRACT_FILE), schema);
  } else {
    await cp(path.join(testProjectRoot, "packages/database/prisma"), path.join(root, "packages/database/prisma"), { recursive: true });
    // The application's policy module imports its matching framework helpers.
    await cp(path.join(testProjectRoot, "packages/database/scripts"), path.join(root, "packages/database/scripts"), { recursive: true });
  }
  for (const file of [".nvmrc", "package.json", "packages/database/package.json", "packages/database/prisma.config.ts"]) {
    await writeFile(path.join(root, file), await readFile(path.join(testProjectRoot, file)));
  }
  return root;
}

const migrationPath = (root: string, name: string) => path.join(root, "packages/database/prisma/migrations/app", name);

test("history reads the actual graph, SQL and bookend semantic contracts without evaluating migration code", async () => {
  const root = await fixture();
  const marker = path.join(root, "migration-was-executed");
  await writeFile(path.join(migrationPath(root, "20260916T1757_add_projects"), "migration.ts"), `throw new Error(${JSON.stringify(marker)});`);
  const history = await readDatabaseHistory(root);
  const migrationsDirectory = path.dirname(migrationPath(root, "unused"));
  const migrationNames = (await readdir(migrationsDirectory, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const snapshotNames = await readdir(path.join(migrationsDirectory, "../snapshots"));
  assert.deepEqual(history.migrations.map(migration => migration.name).sort(), migrationNames.sort());
  assert.deepEqual(history.snapshots.map(snapshot => snapshot.hash).sort(), snapshotNames.sort());
  assert.equal(history.heads.length, 1);
  assert.equal(history.issues.length, 0);
  assert.equal(history.migrations[0]!.from, null);
  assert.equal(history.migrations[2]!.from, history.migrations[1]!.to);
  assert.equal(history.migrations[2]!.sourceVerification, "not-executed");
  assert.equal(history.migrations[2]!.integrity, "verified", "hash integrity attests emitted bytes, not TypeScript correspondence");
  assert(history.migrations[2]!.operations.some((entry) => entry.statements.some((statement) => statement.sql.includes("CREATE TABLE"))));
  assert(history.snapshots.every((snapshot) => snapshot.provenance === "semantic-contract" && snapshot.available));
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});

test("branches, invalid metadata, missing snapshots and modified operations are explicit evidence", async () => {
  const root = await fixture();
  const history = await readDatabaseHistory(root);
  const original = history.migrations[2]!;
  const branch = migrationPath(root, "20000101T0000_branch_created_earlier");
  await cp(migrationPath(root, original.name), branch, { recursive: true });
  const metadata = JSON.parse(await readFile(path.join(branch, "migration.json"), "utf8"));
  metadata.createdAt = "2000-01-01T00:00:00.000Z";
  const operations = JSON.parse(await readFile(path.join(branch, "ops.json"), "utf8"));
  metadata.migrationHash = computeMigrationHash(metadata, operations);
  await writeFile(path.join(branch, "migration.json"), JSON.stringify(metadata));
  const invalid = migrationPath(root, "invalid_package");
  await mkdir(invalid);
  await writeFile(path.join(invalid, "migration.json"), "{ invalid metadata");
  await writeFile(path.join(migrationPath(root, original.name), "ops.json"), "[]");
  await rm(path.join(root, history.snapshots[0]!.path));
  const changed = await readDatabaseHistory(root);
  assert(changed.issues.some((entry) => entry.code === "branch"));
  assert(changed.issues.some((entry) => entry.code === "packageUnloadable"));
  assert(changed.issues.some((entry) => entry.code === "hashMismatch"));
  assert(changed.issues.some((entry) => entry.code === "snapshotUnavailable"));
  assert.equal(changed.migrations.find((entry) => entry.id === original.id)!.integrity, "modified");
  assert.notEqual(changed.revision, history.revision);
});
