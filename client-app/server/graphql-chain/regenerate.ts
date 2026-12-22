import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { changedAgentSourceFiles, readSourceManifest } from "aws-studio/source/workspace";
import { EditError, writeSourceChange } from "aws-studio/source/io";
import { SourceJournal } from "../edits/journal";
import { readEvaluationArtifact } from "aws-studio/source/result-artifact";
import { assertCapturedAuthoredDocuments } from "aws-studio/contract-chain/authored-documents";
import { PRIVATE_MODEL_TEST, unlinkedFile, assertContractOutputPath, assertCodegenWritePath, CODEGEN_ARTIFACT_MARKER, GRAPHQL_GENERATED_FILES } from "./codegen-files";
import { currentReviewRecord, parseReviewRecord, REVIEW_RECORD_FILE, serializeReviewRecord } from "aws-studio/contract-chain/core";
import { runtimeContractHash } from "aws-studio/contract-chain/evaluation";
import { withLedgerEntries } from "aws-studio/contract-chain/ledger";
import { contractFileGroup, fixedContractBytes, portableFileDigest } from "aws-studio/contract-chain/portable-identity";
import { sourceFingerprints, sourceFingerprintsFromFiles } from "aws-studio/contract-chain/source-fingerprints";

type Change = { relative: string; before: string | null; after: string };

export function ledgerText(record: ReturnType<typeof withLedgerEntries>): string {
  const text = serializeReviewRecord(record);
  if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new EditError(422, "The GraphQL review record exceeds its 2 MiB limit.");
  return text;
}

export function readCodegenOutputs(file: string, output: string): Map<string, string> {
  const lines = output.split(/\r?\n/).filter(line => line.startsWith(CODEGEN_ARTIFACT_MARKER));
  if (lines.length !== 1 || lines[0]!.length > 512) throw new Error("Codegen returned no complete output receipt.");
  const payload: unknown = JSON.parse(readEvaluationArtifact(file, JSON.parse(lines[0]!.slice(CODEGEN_ARTIFACT_MARKER.length))));
  if (!Array.isArray(payload) || payload.length !== GRAPHQL_GENERATED_FILES.length) throw new Error("Codegen must produce all fixed GraphQL files.");
  const result = new Map<string, string>();
  for (const item of payload) {
    if (!item || !GRAPHQL_GENERATED_FILES.includes(item.filename) || result.has(item.filename) || typeof item.content !== "string" || !item.content.length || item.content.includes("\0")) throw new Error("Codegen returned an invalid generated file.");
    result.set(item.filename, item.content);
  }
  return result;
}

/** The command holds the checkout source-write gate throughout staging and publication. */
export function prepareCodegenRegeneration(root: string) {
  const baseline = readSourceManifest(root), database = runtimeContractHash(root);
  assertCapturedAuthoredDocuments(root, baseline.files);
  const journal = new SourceJournal(root);
  if (journal.pending().length) throw new EditError(409, "Resolve interrupted source writes before regenerating GraphQL files.");
  const working = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "studio-codegen-")));
  const artifact = path.join(working, "outputs.json");
  const captured = (name: string) => {
    const bytes = fixedContractBytes(root, name, true);
    if ((bytes && createHash("sha256").update(bytes).digest("hex") || undefined) !== baseline.files[name]?.hash) throw new EditError(409, "Saved source changed while regenerating GraphQL files. Try again.");
    return bytes;
  };
  return {
    artifact,
    publish(output: string): string {
      const result = readCodegenOutputs(artifact, output);
      const current = readSourceManifest(root);
      assertCapturedAuthoredDocuments(root, current.files);
      if (current.digest !== baseline.digest || runtimeContractHash(root) !== database) throw new EditError(409, "Saved source or database artifacts changed during Codegen. Try again to use the current files.");
      const files: Record<string, string> = {};
      const changes: Change[] = [];
      for (const name of Object.keys(baseline.files)) if (contractFileGroup(name) === "generated") files[name] = portableFileDigest(name, captured(name)!);
      for (const [relative, after] of result) {
        assertCodegenWritePath(root, relative);
        const before = captured(relative)?.toString("utf8") ?? null;
        files[relative] = portableFileDigest(relative, Buffer.from(after));
        if (before !== after) changes.push({ relative, before, after });
      }
      const recordText = captured(REVIEW_RECORD_FILE)?.toString("utf8") ?? null;
      if (recordText && Buffer.byteLength(recordText) > 2 * 1024 * 1024) throw new EditError(422, "The GraphQL review record exceeds its 2 MiB limit.");
      const record = currentReviewRecord(recordText === null ? null : parseReviewRecord(recordText));
      const pothos = sourceFingerprints(root).find(node => node.id === "pothos")!;
      const generated = sourceFingerprintsFromFiles(files).find(node => node.id === "generated")!;
      const next = withLedgerEntries(record, [pothos, generated], ["codegen"], new Date().toISOString());
      if (record.ledger?.codegen?.source !== next.ledger!.codegen!.source || record.ledger?.codegen?.output !== next.ledger!.codegen!.output) {
        changes.push({ relative: REVIEW_RECORD_FILE, before: recordText, after: ledgerText(next) });
      }
      if (!changes.length) return "Generated GraphQL files and their recorded hashes are current.";
      if (readSourceManifest(root).digest !== baseline.digest || runtimeContractHash(root) !== database) throw new EditError(409, "Saved source changed before publishing GraphQL files. Try again.");
      publishGeneratedFiles(root, journal, changes, "graphql-codegen", () => {
        const after = readSourceManifest(root);
        assertCapturedAuthoredDocuments(root, after.files);
        if (runtimeContractHash(root) !== database || changedAgentSourceFiles(baseline, after).some(change => !result.has(change.path))
          || [...result].some(([name, text]) => after.files[name]?.hash !== createHash("sha256").update(text).digest("hex"))) {
          throw new EditError(409, "Saved source changed while publishing GraphQL files. Try again to use current files.");
        }
      });
      return "GraphQL files regenerated and Codegen hashes recorded.";
    },
    cleanup: () => rmSync(working, { recursive: true, force: true }),
  };
}

/** Called under the checkout writer. A Codegen-only ledger, if present, is written last. */
export function publishGeneratedFiles(root: string, journal: SourceJournal, changes: readonly Change[], authority: "graphql-codegen" | "contract-output", validate: () => void): void {
  const inventory = (name: string) => authority === "contract-output" && name === PRIVATE_MODEL_TEST;
  const check = (root: string, name: string) => inventory(name) ? unlinkedFile(root, PRIVATE_MODEL_TEST)
    : authority === "graphql-codegen" ? assertCodegenWritePath(root, name) : assertContractOutputPath(root, name);
  const mutations = changes.map(({ relative, before, after }) => ({ file: check(root, relative), before, after, authority: inventory(relative) ? "private-models" as const : authority }));
  if (!mutations.length) return validate();
  const id = journal.begin(authority === "graphql-codegen" ? "Regenerate GraphQL files" : "Update contract outputs", mutations);
  let written = 0;
  const write = (index: number, restoring = false) => {
    const { before, after } = mutations[index]!;
    writeSourceChange(root, check(root, changes[index]!.relative), restoring ? after : before, restoring ? before : after, { restoring });
  };
  try {
    const count = changes.at(-1)?.relative === REVIEW_RECORD_FILE ? mutations.length - 1 : mutations.length;
    for (; written < count; written++) write(written);
    validate();
    if (written < mutations.length) write(written);
  } catch (error) {
    let conflicted = false;
    while (written > 0) try { write(--written, true); } catch { conflicted = true; }
    journal.finish(id, conflicted ? "conflicted" : "restored");
    if (conflicted) throw new EditError(409, "Generated files could not all be restored. Open Source recovery to review concurrent changes.");
    throw error;
  }
  journal.finish(id, "complete");
}
