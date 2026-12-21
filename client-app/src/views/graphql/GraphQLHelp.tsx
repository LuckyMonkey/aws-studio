import { dialogPrimaryActionClasses } from "../../inspector-ui";
import { buttonClasses } from "../../ui/Button";
import { cx } from "../../ui/classes";
import { WorkbenchDialog } from "../WorkbenchUI";

/** The workspace's "How this works", composed like Database's. */
export function GraphQLHelp({ onClose }: { readonly onClose: () => void }) {
  return <WorkbenchDialog id="graphql-workbench-help" size="help" title="How this works" onClose={onClose} footer={
    <button data-variant="primary" className={cx(dialogPrimaryActionClasses, buttonClasses({ variant: "primary" }))} onClick={onClose}>Got it</button>
  }>
    <p data-ui="workbench-help-flow" className="m-0 text-label leading-[1.65] font-medium text-graphite">Database contract → Pothos schema → generated GraphQL → client operations</p>
    <p className="m-0 text-label leading-[1.65]">The chain header says where the contract stands, and its filled button is the next step. On each stage, a green check is approved, an amber triangle needs you, a grey ring is waiting or not yet approved, and a red cross failed.</p>
    <p className="m-0 text-label leading-[1.65]">For the first approval, choose <strong>Check again</strong>. When all checks pass, choose <strong>Record reviewed baseline</strong>, enter your API and client decisions and their evidence, then choose <strong>Review evidence</strong>. Inspect the changes before choosing <strong>Record review</strong>.</p>
    <p className="m-0 text-label leading-[1.65]">After saving a database change, choose <strong>Continue contract update</strong> in Database, then <strong>Propagate with agent</strong> when the check completes. Enter your API and client instructions in Coding and choose <strong>Start propagation</strong>. Studio runs generation and checks in one private copy. Review the candidate before choosing <strong>Approve and apply</strong>. Studio then checks saved source and records the completed stages.</p>
    <p className="m-0 text-label leading-[1.65]">For storage changes, use <strong>Plan migration</strong> to review an offline migration package from the intended historical baseline. The storage migration plan indicator checks package coverage separately from contract approval. Run <code>npm run verify</code> in the application to include migration-based tests. Applying migrations requires its own review.</p>
    <p className="m-0 text-label leading-[1.65]"><strong>Draft full contract task</strong>, <strong>Draft Pothos task</strong> and <strong>Draft client task</strong> open ordinary editable requests in Coding. Choose <strong>Start coding task</strong> to begin. Review each affected stage separately in GraphQL.</p>
    <ol className="m-0 grid gap-3 pl-5 text-body leading-[1.65]">
      <li className="pl-1"><strong>Pothos review</strong> checks the database artifacts, repository behavior, and API implementation. Studio keeps private fields private and asks for evidence if a change needs a new application decision.</li>
      <li className="pl-1"><strong>Regenerate GraphQL</strong> runs the project’s generator using the saved GraphQL schema, operations and fragments. When the API is approved and the generated files already pass their checks, choose <strong>Renew Codegen proof</strong> to approve that stage without running generation again.</li>
      <li className="pl-1"><strong>Client review</strong> checks selections, query options, cache behavior, and consumer compatibility before recording approval.</li>
    </ol>
    <p className="m-0 text-label leading-[1.65]">Studio saves reviews in <code>graphql-chain.review.json</code> and records who approved each stage in <code>graphql-chain.approvals.json</code>. <strong>Check again</strong> reads saved source without contacting a running API, AWS or a database.</p>
    <p className="m-0 text-label leading-[1.65]"><strong>Hashes match</strong> means the recorded input and output match current files. <strong>Saved approval</strong> means those exact files were approved and have not changed since. It keeps its green check after a restart or in another checkout. Choose Check again to verify it here. <strong>Approved</strong> also requires current independent checks and approved predecessors. When Codegen needs regeneration, the client waits for the generated files.</p>
    <p className="m-0 text-label leading-[1.65]"><strong>Proof lineage</strong> shows each stage’s current and historical receipts, predecessor bindings, validation policy, checks and accepted decisions. Stored receipts cannot replace current verification. CI independently runs the required checks; a recorded CI comparison is an observation, not a signature.</p>
    <p className="m-0 text-label leading-[1.65] text-graphite">Candidate receipts describe the private workspace. Recorded approvals require passing saved-source checks. Explorer runs an operation against this checkout’s local API only when you press Run.</p>
  </WorkbenchDialog>;
}
