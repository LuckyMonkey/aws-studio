import type { ReviewPlan, ReviewScope } from "aws-studio/contract-chain/graphql-chain";
import { PROOF_STAGES, REVIEW_DECISION_LIMIT, type ContractProofReceipt, type ReviewDecision, type ReviewDecisions } from "aws-studio/contract-chain/contract-proof";
import { isContractProofReceipt } from "aws-studio/contract-chain/contract-proof-response";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { sourceDiff } from "../../../shared/source-diff";
import { dialogPrimaryActionClasses } from "../../inspector-ui";
import { cx } from "../../ui/classes";
import { Button } from "../../ui/Button";
import { Notice } from "../../ui/Surface";
import { Textarea } from "../../ui/FormControls";
import { documentFieldsetClasses, documentLabelClasses, documentSupportClasses } from "../DocumentUI";
import { SourceDiff } from "../SourceDiff";
import { WorkbenchDialog } from "../WorkbenchUI";

export type ContractReviewDecisions = ReviewDecisions;

const reviewStageNames = { database: "Database contract", api: "Repository and API", codegen: "Generated GraphQL", client: "Client operations" } as const;

/** Display only the proposed saved receipts. The actual plan and its exact
 * bytes remain owned by the server and the approval request still binds its ID.
 */
function changedReceipts(plan: ReviewPlan): readonly ContractProofReceipt[] {
  try {
    const before = plan.before ? JSON.parse(plan.before) : null;
    const after = JSON.parse(plan.after);
    return PROOF_STAGES.flatMap(stage => {
      const receipt = after?.proofs?.[stage];
      return isContractProofReceipt(receipt) && receipt.scope === "saved" && receipt.stage === stage && receipt.id !== before?.proofs?.[stage]?.id ? [receipt] : [];
    });
  } catch { return []; }
}

/** Guided requests capture instructions before execution. Only the later approval accepts the result. */
export function ContractDecisionFields({ required, decisions, onChange, disabled, guided = false }: {
  readonly required: readonly ("api" | "client")[];
  readonly decisions: ReviewDecisions;
  readonly onChange: (next: ReviewDecisions) => void;
  readonly disabled: boolean;
  readonly guided?: boolean;
}) {
  const id = useId();
  const update = (kind: "api" | "client", field: keyof ReviewDecision, value: string) =>
    onChange({ ...decisions, [kind]: { statement: "", evidence: "", ...decisions[kind], [field]: value } });
  return <>
    {required.map(kind => <fieldset key={kind} className={documentFieldsetClasses} disabled={disabled}>
      <legend className="px-1 text-label font-semibold">{kind === "api" ? "Repository and API" : "Client operations"}</legend>
      <label className={documentLabelClasses} htmlFor={`${id}-${kind}-statement`}>{guided ? kind === "api" ? "Intended API behavior" : "Intended client behavior" : kind === "api" ? "Accepted API behavior" : "Accepted client behavior"}
        <Textarea id={`${id}-${kind}-statement`} className={guided ? "scroll-mb-10" : undefined} rows={3} required maxLength={guided ? 2000 : REVIEW_DECISION_LIMIT} value={decisions[kind]?.statement ?? ""} onChange={event => update(kind, "statement", event.target.value)} />
      </label>
      <label className={documentLabelClasses} htmlFor={`${id}-${kind}-evidence`}>Source or user evidence
        <Textarea id={`${id}-${kind}-evidence`} rows={2} required maxLength={guided ? 2000 : REVIEW_DECISION_LIMIT} value={decisions[kind]?.evidence ?? ""} onChange={event => update(kind, "evidence", event.target.value)} />
      </label>
      <p className={documentSupportClasses}>{kind === "api" ? "Include deliberate exposure or withholding, write behavior, ownership and validation choices." : "Include selections, operation behavior and cache invalidation choices."}</p>
    </fieldset>)}
  </>;
}

/** Meaningful decisions are explicit inputs to the existing concrete record review. */
export function GraphQLChainDecisionReview({ scope, expectedRevision, currentRevision, pending, problem, onBack, onPrepare }: {
  readonly scope: Exclude<ReviewScope, { readonly kind: "model" }>;
  readonly expectedRevision: string;
  readonly currentRevision?: string;
  readonly pending: "idle" | "reading" | "checking" | "reviewing";
  readonly problem?: string;
  readonly onBack: () => void;
  readonly onPrepare: (decisions: ContractReviewDecisions) => void;
}) {
  const [decisions, setDecisions] = useState<ContractReviewDecisions>({});
  const required = scope.kind === "baseline" ? ["api", "client"] as const : [scope.kind];
  const stale = currentRevision !== expectedRevision;
  const complete = required.every(kind => decisions[kind]?.statement.trim() && decisions[kind]?.evidence.trim());
  const error = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problem) error.current?.focus(); }, [problem]);
  return <WorkbenchDialog title="Review contract decisions" onClose={onBack} busy={pending === "reviewing"} footer={<>
    <Button type="button" disabled={pending === "reviewing"} onClick={onBack}>Back</Button>
    <Button type="button" variant="primary" className={cx(dialogPrimaryActionClasses, "forced-colors:bg-[ButtonFace] forced-colors:text-[ButtonText] forced-colors:border-[ButtonText]")} disabled={pending !== "idle" || stale || !complete} aria-busy={pending !== "idle"} onClick={() => onPrepare(decisions)}>{pending === "reviewing" ? "Preparing review…" : pending !== "idle" ? "Checking…" : "Review evidence"}</Button>
  </>}>
    <p className={documentSupportClasses}>Record the application behavior you deliberately accept and the source or user evidence supporting it. A private field can require no public API or client change. Candidate decisions are not accepted automatically.</p>
    {/* Disabling a fieldset on each background poll blurs its active textarea. Only pause submission during a read. */}
    <ContractDecisionFields required={required} decisions={decisions} onChange={setDecisions} disabled={pending === "checking" || pending === "reviewing"} />
    {stale ? <Notice role="alert">Source changed or current evidence is unavailable. Check saved source before preparing this review.</Notice> : null}
    {problem ? <Notice ref={error} role="alert" tabIndex={-1}>{problem}</Notice> : null}
    <p className={documentSupportClasses}>The next step shows the exact record changes. These statements are unsigned review declarations; validation must still independently pass.</p>
  </WorkbenchDialog>;
}

/** Reviewing is read-only; the second action accepts exactly this server-owned plan. */
export function GraphQLChainReview({ review, pending, problem, currentRevision, onBack, onAccept }: {
  readonly review: ReviewPlan;
  readonly pending: "idle" | "checking" | "recording";
  readonly problem?: string;
  readonly currentRevision?: string;
  readonly onBack: () => void;
  readonly onAccept: () => void;
}) {
  const stale = pending !== "checking" && currentRevision !== review.expectedRevision;
  const error = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problem) error.current?.focus(); }, [problem]);
  const receipts = useMemo(() => changedReceipts(review), [review]);
  const largeRecord = review.after.length + (review.before?.length ?? 0) > 32_768;
  const [expanded, setExpanded] = useState(false);
  const lines = useMemo(() => !largeRecord || expanded ? sourceDiff(review.file, review.before ?? "", review.after).lines : undefined, [review, largeRecord, expanded]);
  return <WorkbenchDialog title="Review contract chain record" onClose={onBack} busy={pending === "recording"} footer={<>
    <Button type="button" disabled={pending === "recording"} onClick={onBack}>Back</Button>
    <Button type="button" variant="primary" className={cx(dialogPrimaryActionClasses, "forced-colors:bg-[ButtonFace] forced-colors:text-[ButtonText] forced-colors:border-[ButtonText]")} disabled={pending !== "idle" || stale} aria-busy={pending !== "idle"} onClick={onAccept}>{pending === "recording" ? "Recording review…" : pending === "checking" ? "Checking…" : "Record review"}</Button>
  </>}>
    <ul className="m-0 grid gap-1 pl-5 text-label">{review.effects.map(effect => <li key={effect}>{effect}</li>)}</ul>
    {receipts.length ? <section aria-label="Proposed stage evidence" className="grid gap-3">
      <h3 className="text-label font-semibold">Stage evidence to record</h3>
      {receipts.map(receipt => <div key={receipt.stage} className="grid gap-2 rounded-md border border-rule p-3 text-caption">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><strong>{reviewStageNames[receipt.stage]}</strong>
          <span>{receipt.checks.filter(check => check.outcome === "passed").length} of {receipt.checks.length} checks passed</span></div>
        {receipt.review ? <><p className="m-0 whitespace-pre-wrap wrap-anywhere">{receipt.review.decision.statement}</p>
          <p className="m-0 whitespace-pre-wrap wrap-anywhere text-graphite">{receipt.review.decision.evidence}</p></> : null}
      </div>)}
    </section> : null}
    {stale ? <Notice role="alert">Source changed. Check again before recording this review.</Notice> : null}
    {problem ? <Notice ref={error} role="alert" tabIndex={-1}>{problem}</Notice> : null}
    {largeRecord ? <details className={documentSupportClasses} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Inspect exact record changes</summary>
      {lines ? <div className="mt-2"><SourceDiff file={review.file} lines={lines} note="Review evidence" /></div> : null}
    </details> : lines ? <SourceDiff file={review.file} lines={lines} note={review.before === null ? "New review record" : "Review evidence"} /> : null}
  </WorkbenchDialog>;
}
