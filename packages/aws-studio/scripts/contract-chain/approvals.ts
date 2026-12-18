import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { EditError } from "../source/io";
import type { ContractProofReceipts, ProofStage } from "./contract-proof";
import { APPROVALS_RECORD_FILE } from "./core";
import { PROOF_STAGES } from "./contract-proof";

/**
 * Who accepted each contract stage, kept beside the review record.
 *
 * A receipt is deterministic evidence that anyone can recompute; it says what
 * was checked, never who accepted it. An approval records the person and the
 * channel, and names the receipt it accepted by content id. Any relevant
 * change to the stage produces a different receipt, so the approval stops
 * applying without anyone revoking it.
 *
 * The approvals live in their own file so the review record keeps its format:
 * apps pinned to an earlier framework parse the record strictly and ignore
 * this file. It is in no contract stage, so writing an approval never changes
 * the receipt it names.
 *
 * Teams approve on the Git host instead (code-owner review of the exact head
 * commit); that approval is the Git host's record, not an entry here.
 */
export const APPROVALS_FILE = APPROVALS_RECORD_FILE;

/** `studio`: the developer accepted in Studio's app or its interactive terminal command. */
export type ApprovalChannel = "studio";
export interface StageApproval {
  /** Content id of the accepted receipt. */
  readonly receipt: string;
  /** The local Git identity, or the local account name: attributable, not authenticated. */
  readonly by: string;
  readonly channel: ApprovalChannel;
  readonly at: string;
}
export interface ApprovalRecord { readonly version: 1; readonly stages: Readonly<Partial<Record<ProofStage, StageApproval>>> }
export type StageAttribution =
  | { readonly stage: ProofStage; readonly status: "approved"; readonly by: string; readonly channel: ApprovalChannel; readonly at: string }
  | { readonly stage: ProofStage; readonly status: "unattributed"; readonly reason: string };

const EMPTY: ApprovalRecord = Object.freeze({ version: 1, stages: Object.freeze({}) });
const LIMIT = 64 * 1024;

function invalid(reason: string): never { throw new Error(`Invalid ${APPROVALS_FILE}: ${reason}`); }
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("expected an object.");
  const actual = Object.keys(value);
  if (actual.length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) invalid(`expected exactly ${keys.join(", ")}.`);
  return value as Record<string, unknown>;
}
function text(value: unknown, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) invalid("expected bounded single-line text.");
  return value;
}

/** The fixed root file, refusing links and oversized or shared files. */
export function approvalsPath(root: string): string {
  const canonical = realpathSync(root), file = path.join(canonical, APPROVALS_FILE);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > LIMIT) throw new EditError(422, `${APPROVALS_FILE} must be a bounded regular file without links.`);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return file;
}

export function approvalsContents(root: string): string | null {
  const file = approvalsPath(root);
  try { return readFileSync(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export function parseApprovals(source: string | null): ApprovalRecord {
  if (source === null) return EMPTY;
  if (Buffer.byteLength(source) > LIMIT) invalid("file exceeds its size limit.");
  let value: unknown;
  try { value = JSON.parse(source); } catch { invalid("expected JSON."); }
  const record = exact(value, ["version", "stages"]);
  if (record.version !== 1) invalid("unsupported version.");
  const stages: Partial<Record<ProofStage, StageApproval>> = {};
  const entries = exact(record.stages, Object.keys(record.stages ?? {}));
  for (const [stage, entry] of Object.entries(entries)) {
    if (!(PROOF_STAGES as readonly string[]).includes(stage)) invalid(`unknown stage ${stage}.`);
    const item = exact(entry, ["receipt", "by", "channel", "at"]);
    if (item.channel !== "studio") invalid("unsupported approval channel.");
    const at = text(item.at, 64);
    if (Number.isNaN(Date.parse(at))) invalid("expected an ISO time.");
    stages[stage as ProofStage] = { receipt: text(item.receipt, 128), by: text(item.by, 256), channel: "studio", at };
  }
  return { version: 1, stages };
}

export function serializeApprovals(record: ApprovalRecord): string {
  const stages = Object.fromEntries(PROOF_STAGES.filter(stage => record.stages[stage]).map(stage => [stage, record.stages[stage]]));
  return JSON.stringify({ version: 1, stages }, null, 2) + "\n";
}

/**
 * Record `by` as the approver of every stage whose receipt the accepted
 * review wrote or replaced. Stages the review left untouched keep their
 * approvals; a stage whose receipt was removed loses its approval.
 */
export function withStageApprovals(record: ApprovalRecord, before: ContractProofReceipts, after: ContractProofReceipts, by: string, at: string): ApprovalRecord {
  const stages: Partial<Record<ProofStage, StageApproval>> = { ...record.stages };
  for (const stage of PROOF_STAGES) {
    const receipt = after[stage];
    if (!receipt) { delete stages[stage]; continue; }
    if (before[stage]?.id !== receipt.id) stages[stage] = { receipt: receipt.id, by, channel: "studio", at };
  }
  return { version: 1, stages };
}

/** Whether each recorded receipt carries a Studio approval of exactly that receipt. */
export function stageAttribution(record: ApprovalRecord, recorded: ContractProofReceipts): readonly StageAttribution[] {
  return PROOF_STAGES.filter(stage => recorded[stage]).map(stage => {
    const approval = record.stages[stage], receipt = recorded[stage]!;
    if (!approval) return { stage, status: "unattributed", reason: "No recorded approval. Receipts written before attributed approvals, or approved on the Git host, carry none." } as const;
    if (approval.receipt !== receipt.id) return { stage, status: "unattributed", reason: "The recorded approval names a different receipt; the stage changed after it was approved." } as const;
    return { stage, status: "approved", by: approval.by, channel: approval.channel, at: approval.at } as const;
  });
}
