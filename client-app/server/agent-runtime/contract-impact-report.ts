import { writeFileSync } from "node:fs";
import path from "node:path";
import { readContractImpact, type ImpactReport } from "aws-studio/contract-chain/impact";

export const contractImpactReportPath = (scratch: string) => path.join(scratch, "contract-impact.json");

/**
 * For a client-stage turn: trace the candidate's API changes to operations and
 * consumers, write the report where the agent can read it, and say what to do
 * with it. Advisory only; an unreadable checkout yields no report, not a
 * failed turn.
 */
export function contractImpactPrompt(candidateRoot: string, scratchDir: string): string {
  let report: ImpactReport | null;
  try { report = readContractImpact(candidateRoot); } catch { return ""; }
  if (!report?.changes.length) return "";
  const file = contractImpactReportPath(scratchDir);
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  const count = (kind: ImpactReport["changes"][number]["class"]) => report!.changes.filter(change => change.class === kind).length;
  const consumers = new Set(report.changes.filter(change => change.class !== "safe").flatMap(change => change.consumers));
  return `\nStudio traced the API changes since the approved client surface; the report is ${file}: ${count("breaking")} breaking, ${count("dangerous")} dangerous, ${count("safe")} safe and ${count("unclassified")} unclassified. Each entry names the operations that use the change and the application files that import them. Update the operations where no product decision is needed, and never edit the listed consumers. In your final report, list each consumer of a breaking, dangerous or unclassified change (${consumers.size} file${consumers.size === 1 ? "" : "s"}) with the change that affects it, for the developer to decide.`;
}
