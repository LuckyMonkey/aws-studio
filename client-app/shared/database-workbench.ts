import type { DatabaseDiagnostic, DatabaseValidation } from "aws-studio/contract-chain/declared-schema-model";
export type { DatabaseDiagnostic, DatabaseValidation };
import type { AccessModules } from "aws-studio/database/access-graph";
import type { ChainDiff } from "aws-studio/contract-chain/graphql-chain";
import type { ContractStage } from "./contract-propagation";

/** The generated identity cap compares any of these row columns to the verified application user ID. */
export function fieldReaderCondition(model: string, fields: readonly string[]): string {
  return [...fields].sort().map(field => `${model}.${field} == auth.id`).join(" or ");
}

export interface DatabaseWorkbenchSource {
  readonly file: string;
  readonly source: string;
  /** The compiled access policy module (Access Graph guards, permissions, commands), from the last generation. */
  readonly accessModules?: AccessModules;
  /** Content revision, independent from framework snapshot generations. */
  readonly revision: string;
  /** Opaque per-server identity of configuration, imported local modules and private inputs. */
  readonly configRevision: string;
  readonly validation: DatabaseValidation;
  readonly capabilities: {
    readonly dialect: string;
    readonly semanticValidation: boolean;
    readonly formatting: boolean;
    readonly languageServer: boolean;
    readonly notes: readonly string[];
  };
}


export interface DatabaseSourceReview {
  readonly reviewId: string;
  readonly file: string;
  readonly before: string;
  readonly after: string;
  readonly expectedRevision: string;
  readonly configRevision: string;
  readonly sourceHash: string;
  readonly expiresAt: string;
  readonly validation: DatabaseValidation;
  readonly effects: readonly string[];
  /** Source-only comparison shown before saving the reviewed draft. */
  readonly contractImpact?: DatabaseContractImpact;
}

export interface DatabaseSaveResult {
  readonly saved: true;
  readonly revision: string;
  readonly source: string;
  readonly file: string;
  /** Source success is reported independently from a graph-refresh failure. */
  readonly refresh: "complete" | "unavailable";
  readonly message: string;
  /** Immediate saved-source impact, not an expensive inspection or verification receipt. */
  readonly contractImpact?: DatabaseContractImpact;
}

export interface DatabaseContractImpact {
  readonly revision: string;
  readonly beforeRevision: string;
  readonly models: readonly string[];
  readonly diffs: readonly ChainDiff[];
  /** Effective Access Graph changes. Eligibility describes policy, independently of the GraphQL surface. */
  readonly accessChanges?: readonly ChainDiff[];
  readonly semantics: "changed" | "unchanged" | "unknown";
  /** The validated physical storage identity changed; omitted when either hash is unavailable. */
  readonly storageChanged?: boolean;
  readonly stages: readonly ContractStage[];
  readonly earliestStage: ContractStage | null;
}
