import assert from "./support/assert";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { DatabaseWorkbenchService, compileDatabaseSource, databaseConfigurationRevision, databasePrismaConfig, databaseContractPath, databaseContractImpact } from "../server/database-workbench";
import type { DatabaseHistory } from "../shared/database-history";
import { CONTRACT_FILE } from "../server/database";
import { sha256 } from "../server/files";
import { ok } from "@prisma/orm-framework/utils/result";

const repository = path.resolve(__dirname, "../..");
const roots: string[] = [];
const source = `// use prisma-8
// Keep this authored comment.
model Entry {
  id Uuid @id(map: "entry_pk")
  title String @map("entry_title") // preserve the physical name
  updatedAt temporal.timestamptzString(6, onCreate: now, onUpdate: now)
  @@map("entries")
}
`;

function fixture(text = source): { root: string; file: string; service: DatabaseWorkbenchService } {
  const root = mkdtempSync(path.join(repository, ".cache/framework-studio/workbench-test-"));
  roots.push(root);
  mkdirSync(path.join(root, "packages/database/prisma"), { recursive: true });
  writeFileSync(path.join(root, "packages/database/prisma.config.ts"), `import { definePrismaConfig } from "@prisma/cli-engine";
import { defineConfig } from "@prisma/orm-postgres/config";
export default definePrismaConfig({orm: defineConfig({contract:"prisma/contract.prisma",output:"src/generated",migrations:{dir:"prisma/migrations"}})});
`);
  const file = path.join(root, CONTRACT_FILE);
  writeFileSync(file, text);
  return { root, file, service: new DatabaseWorkbenchService(root) };
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test("fixed contract authority accepts the native Windows path without allowing a different repository path", () => {
  const { root, file } = fixture();
  assert.equal(databaseContractPath(root), file);
});

test("real installed Prisma validates dialect semantics with exact UTF-16 source ranges without emitting", async () => {
  const { root, file, service } = fixture();
  const loaded = await service.loadSource();
  assert.equal(loaded.validation.valid, true);
  assert.equal(loaded.validation.schema?.tables[0]?.columns[1]?.column, "entry_title");
  const bad = source.replace("title String", "title UnknownType");
  const invalid = await service.validate(bad);
  assert.equal(invalid.valid, false);
  const finding = invalid.diagnostics.find(item => item.code === "PSL_UNRESOLVED_REFERENCE")!;
  assert.equal(bad.slice(finding.from, finding.to), "UnknownType");
  assert.equal(invalid.schema, undefined, "invalid drafts cannot silently publish partial diagrams");
  assert.equal(readFileSync(file, "utf8"), source);
  assert.deepEqual(readdirSync(path.join(root, "packages/database")), ["prisma", "prisma.config.ts"]);
});

test("canonical storage hashes distinguish optional storage changes from mapped logical renames", async () => {
  const { root } = fixture();
  const original = await compileDatabaseSource(root, source);
  const renamed = await compileDatabaseSource(root, source.replace("title String", "label String"));
  const optional = await compileDatabaseSource(root, source.replace("title String", "title String?"));
  assert.equal(renamed.validation.storageHash, original.validation.storageHash);
  assert.notEqual(optional.validation.storageHash, original.validation.storageHash);
  assert.equal(renamed.validation.schema?.tables[0]?.columns[1]?.name, "label");
  assert.equal(renamed.validation.schema?.tables[0]?.columns[1]?.column, "entry_title");
});

test("formatting uses installed formatter and retains comments, mappings, parameterized types and annotations", async () => {
  const { service, file } = fixture();
  const formatted = await service.format(source);
  assert.ok(formatted.source.includes("Keep this authored comment."));
  assert.ok(formatted.source.includes("preserve the physical name"));
  assert.ok(formatted.source.includes('@map("entry_title")'));
  assert.ok(formatted.source.includes("temporal.timestamptzString(6, onCreate: now, onUpdate: now)"));
  assert.equal(formatted.sourceHash, sha256(source));
  assert.equal(readFileSync(file, "utf8"), source, "format is a draft operation");
  await assert.rejects(service.format(source + "model Broken {"), /diagnostics/);
});

test("review performs no writes and save consumes a single exact-source review", async () => {
  const { service, file } = fixture();
  const draft = source.replace("title String", "title String?");
  const review = await service.review(draft, sha256(source));
  assert.equal(review.before, source);
  assert.equal(review.after, draft);
  assert.equal(readFileSync(file, "utf8"), source);
  await assert.rejects(service.save("unknown"), /expired/);
  const saved = await service.save(review.reviewId);
  assert.equal(saved.saved, true);
  assert.equal(saved.revision, sha256(draft));
  assert.equal(saved.contractImpact?.beforeRevision, sha256(source));
  assert.equal(saved.contractImpact?.revision, saved.revision);
  assert.equal(saved.contractImpact?.earliestStage, "api");
  assert.equal(saved.contractImpact?.storageChanged, true);
  assert.deepEqual(saved.contractImpact?.models, ["Entry"]);
  assert.equal(saved.contractImpact?.diffs[0]?.path, "Entry.title");
  assert.equal(readFileSync(file, "utf8"), draft);
  await assert.rejects(service.save(review.reviewId), /expired/);
  // Returning to an older source is a new reviewed save, never a database rollback.
  const restoreReview = await service.review(source, saved.revision);
  await service.save(restoreReview.reviewId);
  assert.equal(readFileSync(file, "utf8"), source);
});

test("saved semantic impact detects private additions, mappings and execution changes without downstream validation", async () => {
  const { root, service } = fixture();
  const previous = await compileDatabaseSource(root, source);
  const privateField = source.replace("  title String", "  privateNote String?\n  title String");
  const review = await service.review(privateField, sha256(source));
  const saved = await service.save(review.reviewId);
  assert.equal(saved.contractImpact?.semantics, "changed");
  assert.equal(saved.contractImpact?.storageChanged, true);
  assert.deepEqual(saved.contractImpact?.stages, ["api", "codegen", "client"]);
  assert.equal(saved.contractImpact?.diffs[0]?.path, "Entry.privateNote");
  const mapped = source.replace('entry_title', 'entry_title_new');
  const current = await compileDatabaseSource(root, mapped);
  const impact = databaseContractImpact(source, mapped, previous.validation, current.validation);
  assert.equal(impact.semantics, "changed");
  assert.equal(impact.storageChanged, true);
  assert.equal(impact.earliestStage, "api");
  assert.deepEqual(impact.models, ["Entry"]);
  assert.deepEqual(impact.diffs, [], "storage semantics are independent from the readable field projection");
});

test("comment-only source saves do not manufacture downstream work and missing semantics remain conservative", async () => {
  const { service } = fixture();
  const changed = source + "\n// documentation only\n";
  const review = await service.review(changed, sha256(source));
  const saved = await service.save(review.reviewId);
  assert.equal(saved.contractImpact?.semantics, "unchanged");
  assert.equal(saved.contractImpact?.storageChanged, false);
  assert.equal(saved.contractImpact?.earliestStage, null);
  assert.deepEqual(saved.contractImpact?.stages, []);
  assert.equal(databaseContractImpact(source, changed).semantics, "unknown");
  assert.equal(databaseContractImpact(source, changed).storageChanged, undefined);
  assert.equal(databaseContractImpact(source, changed).earliestStage, "api");
});

test("an access protection is a contract change even though storage is unchanged, and a misplaced one fails validation", async () => {
  const governed = source.replace("model Entry {", "/// @access(read: authenticated)\nmodel Entry {");
  const { root, service } = fixture(governed);
  const readOnly = governed.replace('  title String @map("entry_title")', '  /// @access(readonly)\n  title String @map("entry_title")');
  const review = await service.review(readOnly, sha256(governed));
  const saved = await service.save(review.reviewId);
  assert.equal(saved.contractImpact?.semantics, "changed");
  assert.equal(saved.contractImpact?.storageChanged, false);
  assert.equal(saved.contractImpact?.earliestStage, "api");
  assert.deepEqual(saved.contractImpact?.diffs.map(diff => [diff.path, diff.before, diff.after]), [["Entry.title (access)", "managed in app code", "read-only"]]);
  assert.equal(review.validation.storageHash, (await compileDatabaseSource(root, governed)).validation.storageHash, "comments never change storage");
  const misplaced = governed.replace("  id Uuid", "  /// @access(secret)\n  id Uuid");
  const invalid = (await compileDatabaseSource(root, misplaced)).validation;
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.diagnostics.map(item => [item.code, misplaced.slice(0, item.from).split("\n").length, misplaced.slice(item.from, item.to)]), [["AG-FIELD-RULE", 5, "secret"]]);
  const retired = (await compileDatabaseSource(root, governed.replace('@id(map: "entry_pk")', '@id(map: "entry_pk") // @access read-only'))).validation;
  assert.deepEqual(retired.diagnostics.map(item => item.code), ["AG-LEGACY"], "the retired comment form is refused, not ignored");
  await assert.rejects(service.review(misplaced, saved.revision), /diagnostics/);
});

test("execution-only validation changes propagate without signaling a storage migration", async () => {
  const { root } = fixture();
  const { validation } = await compileDatabaseSource(root, source);
  const impact = databaseContractImpact(source, source, validation, { ...validation, executionHash: "0".repeat(64) });
  assert.equal(impact.storageChanged, false);
  assert.equal(impact.semantics, "changed");
  assert.deepEqual(impact.stages, ["api", "codegen", "client"]);
});

test("source review compares Access Graph policy and inherited restrictions before saving", async () => {
  const authored = `// use prisma-8
enum WorkspaceRole {
  /// @access(read, update)
  EDITOR = "EDITOR"
  @@type("pg/text@1")
}
enum MemberState {
  ACTIVE = "ACTIVE"
  INACTIVE = "INACTIVE"
  @@type("pg/text@1")
}
/// @access(read: id == auth.id)
model User {
  id Uuid @id @default(uuid())
  memberships Member[]
  profiles Profile[]
  ledger LedgerEntry[]
}
/// @access(read: userId == auth.id)
model LedgerEntry {
  id Uuid @id @default(uuid())
  userId Uuid
  amount Int
  user User @relation(fields: [userId], references: [id])
}
/// @access(roles: members[state=ACTIVE].role)
model Workspace {
  id Uuid @id @default(uuid())
  members Member[]
  folders Folder[]
}
model Member {
  workspaceId Uuid
  userId Uuid
  role WorkspaceRole
  state MemberState
  workspace Workspace @relation(fields: [workspaceId], references: [id])
  user User @relation(fields: [userId], references: [id])
  @@id([workspaceId, userId])
}
/// @access(from: workspace)
model Folder {
  id Uuid @id @default(uuid())
  workspaceId Uuid
  archived Boolean
  workspace Workspace @relation(fields: [workspaceId], references: [id])
  entries Entry[]
}
/// @access(from: folder)
model Entry {
  id Uuid @id @default(uuid())
  folderId Uuid
  title String
  folder Folder @relation(fields: [folderId], references: [id])
}
model Profile {
  id Uuid @id @default(uuid())
  userId Uuid
  user User @relation(fields: [userId], references: [id])
}
`;
  const { file, service } = fixture(authored);
  const draft = authored
    .replace("@access(read, update)", "@access(read, publish, protected)")
    .replace("  amount Int", "  /// @access(read: userId == auth.id, readonly)\n  amount Int")
    .replace("members[state=ACTIVE].role)", "members[state=INACTIVE].role, only: [read])")
    .replace("from: workspace)", "from: workspace)\n/// @access(deny read: archived == true)")
    .replace("  title String", "  /// @access(serverOnly)\n  title String")
    .replace("model Profile", "/// @access(read: userId == auth.id)\nmodel Profile");
  const baseline = await service.validate(authored);
  const review = await service.review(draft, sha256(authored));
  assert.equal(review.validation.storageHash, baseline.storageHash);
  assert.equal(review.validation.executionHash, baseline.executionHash);
  assert.equal(review.contractImpact?.earliestStage, "api");
  const effects = Object.fromEntries(review.contractImpact?.accessChanges?.map(diff => [diff.path, diff]) ?? []);
  assert.equal(effects["WorkspaceRole · permission publish"]?.after, "EDITOR");
  assert.equal(effects["WorkspaceRole · protected values"]?.after, "EDITOR");
  assert.equal(effects["LedgerEntry · amount"]?.before, "Read eligible");
  assert.equal(effects["LedgerEntry · amount"]?.after, "Read eligible · Read only · LedgerEntry.userId == auth.id");
  assert.equal(effects["WorkspaceRole · EDITOR CRUD mask"]?.after, "read");
  assert.match(effects["Entry · scope"]?.after ?? "", /state = INACTIVE/);
  assert.match(effects["Entry · action caps"]?.after ?? "", /Workspace \[read\]/);
  assert.equal(effects["Entry · generic update"]?.before, "EDITOR");
  assert.equal(effects["Entry · generic update"]?.after, "None");
  assert.equal(effects["Entry · deny via Folder"]?.after, "Folder · not archived");
  assert.equal(effects["Folder · deny"]?.after, "Folder · not archived");
  assert.equal(effects["Entry · title"]?.after, "Server only");
  assert.equal(effects["Profile · row eligibility"]?.after, "Eligible under a scope");
  assert.equal(readFileSync(file, "utf8"), authored);
  const saved = await service.save(review.reviewId);
  assert.deepEqual(saved.contractImpact?.accessChanges, review.contractImpact?.accessChanges);
  const comment = await service.review(draft.replace("enum WorkspaceRole", "// An explanation.\nenum WorkspaceRole"), saved.revision);
  assert.equal(comment.contractImpact?.accessChanges, undefined);
});

test("external changes and config changes preserve external source and refuse stale review", async () => {
  const { root, service, file } = fixture();
  const draft = source.replace("title String", "title String?");
  const review = await service.review(draft, sha256(source));
  const external = source + "\n// External editor changed this file.\n";
  writeFileSync(file, external);
  await assert.rejects(service.save(review.reviewId), /changed after review/);
  assert.equal(readFileSync(file, "utf8"), external);
  await assert.rejects(service.review(draft, sha256(source)), /outside this draft/);
  const fresh = await service.review(draft, sha256(external));
  const config = path.join(root, "packages/database/prisma.config.ts");
  writeFileSync(config, readFileSync(config, "utf8") + "\n// Config changed.\n");
  await assert.rejects(service.save(fresh.reviewId), /configuration changed/);
  assert.equal(readFileSync(file, "utf8"), external);
});

test("invalid drafts and symlinked contracts cannot be saved", async () => {
  const { service, file } = fixture();
  await assert.rejects(service.review(source + "model Bad {", sha256(source)), /diagnostics/);
  assert.equal(readFileSync(file, "utf8"), source);
  const real = file + ".real";
  writeFileSync(real, source);
  rmSync(file); symlinkSync(real, file);
  await assert.rejects(service.review(source.replace("title String", "title String?"), sha256(source)), /symbolic link/);
  assert.equal(readFileSync(real, "utf8"), source);
});

test("source save success remains explicit when framework graph refresh fails", async () => {
  const { root, file } = fixture();
  const service = new DatabaseWorkbenchService(root, async () => { throw new Error("Snapshot unavailable"); });
  const draft = source.replace("title String", "title String?");
  const review = await service.review(draft, sha256(source));
  const result = await service.save(review.reviewId);
  assert.equal(result.saved, true);
  assert.equal(result.refresh, "unavailable");
  assert.match(result.message, /schema saved/);
  assert.equal(readFileSync(file, "utf8"), draft);
});

test("aborted validation publishes no result and does not write source", async () => {
  const { service, file } = fixture();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(service.validate(source, controller.signal), error => error instanceof Error && error.name === "AbortError");
  assert.equal(readFileSync(file, "utf8"), source);
});

test("identical validation callers share compilation and cancel independently", async () => {
  const { service } = fixture();
  const controller = new AbortController();
  const cancelled = assert.rejects(service.validate(source, controller.signal), { name: "AbortError" });
  const first = service.validate(source);
  const second = service.validate(source);
  controller.abort();
  await cancelled;
  assert.equal(await first, await second);
  assert.equal((await first).valid, true);
});

test("an abandoned compilation does not cancel a new caller for the same source", async () => {
  const { service } = fixture();
  const controller = new AbortController();
  const cancelled = assert.rejects(service.validate(source, controller.signal), { name: "AbortError" });
  controller.abort();
  const next = service.validate(source);
  await cancelled;
  assert.equal((await next).valid, true);
});

test("transitive config edits invalidate public identity, canonical configuration and reviewed source", async () => {
  const { root, service } = fixture();
  const config = path.join(root, "packages/database/prisma.config.ts");
  const settings = path.join(root, "packages/database/studio-format.ts");
  writeFileSync(settings, "export const indent = 2;\n");
  writeFileSync(config, `import { definePrismaConfig } from "@prisma/cli-engine";
import { defineConfig } from "@prisma/orm-postgres/config";
import { indent } from "./studio-format.js";
export default definePrismaConfig({orm:{...defineConfig({contract:"prisma/contract.prisma",output:"src/generated",migrations:{dir:"prisma/migrations"}}),formatter:{indent}}});
`);
  const firstIdentity = databaseConfigurationRevision(root);
  // Formatter is part of the canonical config; the façade stores it through the ORM config.
  const first = await service.loadSource();
  assert.equal((await databasePrismaConfig(root)).formatter?.indent, 2);
  const review = await service.review(source.replace("title String", "title String?"), sha256(source));
  writeFileSync(settings, "export const indent = 4;\n");
  assert.notEqual(databaseConfigurationRevision(root), firstIdentity);
  const second = await service.loadSource();
  assert.equal((await databasePrismaConfig(root)).formatter?.indent, 4);
  assert.notEqual(second.configRevision, first.configRevision);
  await assert.rejects(service.save(review.reviewId), /configuration changed/);
});

test("valid native CHECK constraints remain valid with an explicit source-backed diagram capability note", async () => {
  const annotated = source.replace('  @@map("entries")', '  @@check(expression: "length(entry_title) > 0", name: "entry_title_present")\n  @@map("entries")');
  const { root } = fixture(annotated);
  const result = await compileDatabaseSource(root, annotated);
  assert.equal(result.validation.valid, true);
  assert.ok(result.validation.schema?.problems.some(item => item.includes("@@check") && item.includes("preserved in source")));
});
