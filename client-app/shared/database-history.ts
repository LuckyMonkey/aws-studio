import type { DatabaseWorkbenchSource } from "./database-workbench";

/** Migration history is a graph of semantic contracts, not authored Prisma text. */
export interface DatabaseHistoryIssue {
  code: string;
  message: string;
  path?: string;
}

export interface DatabaseMigrationOperation {
  id: string;
  label: string;
  operationClass: string;
  summary?: string;
  /** SQL is read from emitted ops.json; historical migration code is never run. */
  statements: { phase: "precheck" | "execute" | "postcheck"; description?: string; sql: string; params?: unknown[] }[];
}

export interface DatabaseMigration {
  id: string;
  space: string;
  name: string;
  from: string | null;
  to: string;
  createdAt: string;
  migrationHash: string;
  integrity: "verified" | "modified";
  operations: DatabaseMigrationOperation[];
  source: string | null;
  sourcePath: string;
  /** The content hash attests metadata and ops, not correspondence with migration.ts. */
  sourceVerification: "not-executed";
  pendingPlaceholders: boolean;
  issues: DatabaseHistoryIssue[];
}

export interface DatabaseContractSnapshot {
  hash: string;
  path: string;
  available: boolean;
  provenance: "semantic-contract";
  /** Canonical emitted JSON. It does not preserve the historical authored PSL. */
  contract?: unknown;
  issues: DatabaseHistoryIssue[];
}

export interface DatabaseHistory {
  revision: string;
  sourceHash: string;
  migrations: DatabaseMigration[];
  snapshots: DatabaseContractSnapshot[];
  /** Terminal graph nodes are navigation hints, never implicit planning origins. */
  heads: string[];
  refs: { space: string; name: string; hash: string; invariants: string[] }[];
  issues: DatabaseHistoryIssue[];
  observedAt: string;
}

/** Offline evidence about a migration target for saved storage. */
export interface DatabaseMigrationCoverage {
  readonly status: "recorded" | "needed" | "review" | "unavailable";
  readonly sourceHash?: string;
  readonly storageHash?: string;
  readonly historyRevision?: string;
  readonly message: string;
}

export function databaseMigrationCoverage(history: DatabaseHistory, saved: Pick<DatabaseWorkbenchSource, "revision" | "validation">): DatabaseMigrationCoverage {
  const { validation, revision } = saved;
  if (revision !== validation.sourceHash || revision !== history.sourceHash) {
    return { status: "unavailable", message: "Saved schema changed while reading migration history. Refresh the saved source and history." };
  }
  if (!validation.valid || !validation.storageHash) {
    return { status: "unavailable", sourceHash: revision, message: "Validate the saved Prisma contract before checking its migration target." };
  }
  const storageHash = validation.storageHash;
  const identity = { sourceHash: revision, storageHash, historyRevision: history.revision };
  const targets = history.migrations.filter(migration => migration.space === "app" && migration.to === storageHash);
  const damagedPackages = history.issues.some(issue =>
    ["hashMismatch", "providedInvariantsMismatch", "packageUnloadable", "invalidRef"].includes(issue.code)
      && /(?:^|\/)migrations\/app(?:\/|$)/.test(issue.path ?? ""));
  if (damagedPackages) return { ...identity, status: "review", message: "App migration history contains integrity problems. Review the affected packages in History." };
  if (!targets.length) return { ...identity, status: "needed", message: "No app migration targets the saved storage contract. Review an offline migration plan in History. New empty databases can be initialized separately." };
  const snapshotAvailable = (hash: string) => history.snapshots.some(snapshot => snapshot.hash === hash && snapshot.available && !snapshot.issues.length);
  if (targets.some(migration => migration.integrity !== "verified" || migration.source === null || migration.issues.length || migration.pendingPlaceholders
    || !snapshotAvailable(migration.to) || migration.from !== null && !snapshotAvailable(migration.from))) {
    return { ...identity, status: "review", message: "The saved storage target has a migration package requiring review. Check its integrity, semantic snapshots and data-transform placeholders in History." };
  }
  return { ...identity, status: "recorded", message: "App migration history includes a checked package and snapshots for saved storage. Database application and migration-source behavior remain separate checks." };
}

export type DatabaseContractReference = "saved" | "empty" | string;

export interface DatabaseSemanticChange {
  kind: "added" | "removed" | "changed";
  plane: "storage" | "domain" | "execution";
  path: string[];
  entity: string;
  explanation?: string;
  before?: unknown;
  after?: unknown;
}

export interface DatabaseSchemaComparison {
  from: string;
  to: string;
  historyRevision: string;
  sourceHash: string;
  draftSourceHash?: string;
  fromStorageHash: string | null;
  toStorageHash: string | null;
  storageChanged: boolean;
  executionChanged: boolean;
  domainChanged: boolean;
  changes: DatabaseSemanticChange[];
  limitations: string[];
  observedAt: string;
}

export interface DatabaseMigrationArtifact {
  path: string;
  contents: string;
  hash: string;
}

export interface DatabaseMigrationReview {
  id: string;
  sourceHash: string;
  historyRevision: string;
  from: string | null;
  to: string;
  noOp: boolean;
  summary: string;
  operations: DatabaseMigrationOperation[];
  artifacts: DatabaseMigrationArtifact[];
  pendingPlaceholders: boolean;
  warnings: string[];
  createdAt: string;
  expiresAt: string;
  effects: { source: "unchanged"; migrations: "review-only"; database: "not-contacted" };
}

export interface DatabaseMigrationInstallResult {
  status: "installed" | "no-op" | "restored" | "unconfirmed";
  written: string[];
  message: string;
  effects: { source: "unchanged"; database: "not-contacted" };
}
