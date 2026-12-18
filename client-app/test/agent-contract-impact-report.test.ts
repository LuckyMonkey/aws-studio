import assert from "./support/assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sdlSurface, serializeReviewRecord } from "aws-studio/contract-chain/core";
import { contractImpactPrompt, contractImpactReportPath } from "../server/agent-runtime/contract-impact-report";

test("a client-stage turn gets the traced impact report and is told to report consumers, not edit them", t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "studio-impact-")), scratch = mkdtempSync(path.join(os.tmpdir(), "studio-impact-scratch-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); });
  const put = (name: string, text: string) => { mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); writeFileSync(path.join(root, name), text); };
  assert.equal(contractImpactPrompt(root, scratch), "", "nothing to compare yields no report");
  put("graphql-chain.review.json", serializeReviewRecord({ version: 3, prisma: null, client: sdlSurface("type Project { id: ID! name: String! } type Query { projects: [Project!]! }"), bindings: { api: null, client: null }, proofs: {} }));
  put("client-app/src/api/generated/schema.graphql", "type Project { id: ID! name: String } type Query { projects: [Project!]! }");
  put("client-app/src/api/projects/operations.ts", "export const projectsQuery = graphql(`query Projects { projects { id name } }`);\n");
  put("client-app/src/components/ProjectList.tsx", 'import { projectsQuery } from "../api/projects/operations";\n');
  const prompt = contractImpactPrompt(root, scratch);
  assert.match(prompt, /1 breaking, 0 dangerous, 0 safe and 0 unclassified/);
  assert.match(prompt, /never edit the listed consumers/);
  assert.match(prompt, /\(1 file\)/);
  const report = JSON.parse(readFileSync(contractImpactReportPath(scratch), "utf8"));
  assert.deepEqual(report.changes[0].consumers, ["client-app/src/components/ProjectList.tsx"]);
});
