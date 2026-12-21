import assert from "./support/assert";
import { test } from "node:test";
import { databaseMigrationCoverage, type DatabaseHistory, type DatabaseMigration } from "../shared/database-history";
import type { DatabaseWorkbenchSource } from "../shared/database-workbench";

const sourceHash = "1".repeat(64), storageHash = "2".repeat(64), previousHash = "3".repeat(64), historyRevision = "4".repeat(64);
const time = "2026-09-20T12:00:00.000Z";
const saved: Pick<DatabaseWorkbenchSource, "revision" | "validation"> = {
  revision: sourceHash, validation: { sourceHash, storageHash, executionHash: "5".repeat(64), valid: true, diagnostics: [], validatedAt: time },
};
const migration: DatabaseMigration = {
  id: "app/add_field", name: "add_field", space: "app", from: previousHash, to: storageHash, createdAt: time, migrationHash: "6".repeat(64),
  integrity: "verified", operations: [], source: "// Migration", sourcePath: "packages/database/prisma/migrations/app/add_field/migration.ts",
  sourceVerification: "not-executed", issues: [], pendingPlaceholders: false,
};
const history: DatabaseHistory = {
  revision: historyRevision, sourceHash, migrations: [migration], snapshots: [previousHash, storageHash].map(hash => ({
    hash, path: `packages/database/prisma/migrations/snapshots/${hash}/contract.json`, available: true, provenance: "semantic-contract", issues: [],
  })), heads: [storageHash], refs: [], issues: [], observedAt: time,
};

test("offline migration coverage identifies an intact app package for saved physical storage", () => {
  const result = databaseMigrationCoverage(history, saved);
  assert.equal(result.status, "recorded");
  assert.equal(result.sourceHash, sourceHash);
  assert.equal(result.storageHash, storageHash);
  assert.equal(result.historyRevision, historyRevision);
  assert.match(result.message, /Database application.*separate/);
  const executionOnly = { ...saved, validation: { ...saved.validation, executionHash: "7".repeat(64) } };
  assert.equal(databaseMigrationCoverage(history, executionOnly).status, "recorded");
  assert.equal(databaseMigrationCoverage({ ...history, migrations: [{ ...migration, from: null }], snapshots: [history.snapshots[1]!] }, saved).status, "recorded");
});

test("no app target requires a plan, including a snapshot alone or another migration space", () => {
  for (const migrations of [[], [{ ...migration, to: previousHash }], [{ ...migration, space: "examples" }]]) {
    assert.equal(databaseMigrationCoverage({ ...history, migrations }, saved).status, "needed");
  }
});

test("migration coverage calls out altered packages and pending data-transform placeholders", () => {
  for (const target of [
    { ...migration, integrity: "modified" as const }, { ...migration, pendingPlaceholders: true },
    { ...migration, source: null }, { ...migration, issues: [{ code: "sourceMissing", message: "Missing source" }] },
  ]) {
    assert.equal(databaseMigrationCoverage({ ...history, migrations: [target] }, saved).status, "review");
  }
  assert.equal(databaseMigrationCoverage({ ...history, migrations: [], issues: [{ code: "packageUnloadable", message: "Invalid metadata", path: "packages/database/prisma/migrations/app/add_field" }] }, saved).status, "review");
  assert.equal(databaseMigrationCoverage({ ...history, issues: [{ code: "branch", message: "Another path exists" }] }, saved).status, "recorded");
});

test("migration coverage requires healthy snapshots at both bookends", () => {
  assert.equal(databaseMigrationCoverage({ ...history, snapshots: [history.snapshots[0]!] }, saved).status, "review");
  assert.equal(databaseMigrationCoverage({ ...history, snapshots: [history.snapshots[1]!] }, saved).status, "review");
  assert.equal(databaseMigrationCoverage({ ...history, snapshots: history.snapshots.map(snapshot => ({ ...snapshot, available: false })) }, saved).status, "review");
});

test("migration coverage remains unavailable for stale observations or invalid storage validation", () => {
  assert.equal(databaseMigrationCoverage({ ...history, sourceHash: "8".repeat(64) }, saved).status, "unavailable");
  assert.equal(databaseMigrationCoverage(history, { ...saved, revision: "8".repeat(64) }).status, "unavailable");
  assert.equal(databaseMigrationCoverage(history, { ...saved, validation: { ...saved.validation, valid: false } }).status, "unavailable");
  assert.equal(databaseMigrationCoverage(history, { ...saved, validation: { ...saved.validation, storageHash: undefined } }).status, "unavailable");
});
