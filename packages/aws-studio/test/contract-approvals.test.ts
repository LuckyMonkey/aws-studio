import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractProofReceipt, ContractProofReceipts } from "../scripts/contract-chain/contract-proof";
import { APPROVALS_FILE, parseApprovals, serializeApprovals, stageAttribution, withStageApprovals } from "../scripts/contract-chain/approvals";

const receipt = (stage: ContractProofReceipt["stage"], id: string) => ({ id, stage }) as unknown as ContractProofReceipt;
const at = "2026-12-17T12:00:00.000Z";

test("an approval applies only to the exact receipt it accepted", () => {
  const approved = withStageApprovals(parseApprovals(null), {}, { api: receipt("api", "a1"), codegen: receipt("codegen", "c1") }, "Dev <dev@example.test>", at);
  assert.deepEqual(stageAttribution(approved, { api: receipt("api", "a1"), codegen: receipt("codegen", "c1") }).map(item => item.status), ["approved", "approved"]);
  const changed = stageAttribution(approved, { api: receipt("api", "a2"), codegen: receipt("codegen", "c1") });
  assert.equal(changed[0]!.status, "unattributed");
  assert.match((changed[0] as { reason: string }).reason, /changed after it was approved/);
  assert.equal(changed[1]!.status, "approved");
});

test("accepting a review attributes only the stages whose receipts it wrote", () => {
  const before: ContractProofReceipts = { database: receipt("database", "d1"), api: receipt("api", "a1") };
  const first = withStageApprovals(parseApprovals(null), {}, before, "First <first@example.test>", at);
  const second = withStageApprovals(first, before, { ...before, api: receipt("api", "a2") }, "Second <second@example.test>", "2026-12-18T12:00:00.000Z");
  assert.equal(second.stages.database?.by, "First <first@example.test>");
  assert.equal(second.stages.api?.by, "Second <second@example.test>");
  assert.equal(second.stages.api?.receipt, "a2");
  const removed = withStageApprovals(second, { ...before, api: receipt("api", "a2") }, { database: receipt("database", "d1") }, "Third", at);
  assert.equal(removed.stages.api, undefined);
});

test("a receipt written before attributed approvals is reported, not treated as approved", () => {
  const [item] = stageAttribution(parseApprovals(null), { client: receipt("client", "k1") });
  assert.equal(item!.status, "unattributed");
  assert.match((item as { reason: string }).reason, /No recorded approval/);
});

test("the approvals file round-trips and rejects anything but its fixed shape", () => {
  const record = withStageApprovals(parseApprovals(null), {}, { client: receipt("client", "k1"), api: receipt("api", "a1") }, "Dev", at);
  const text = serializeApprovals(record);
  assert.deepEqual(Object.keys(JSON.parse(text).stages), ["api", "client"], "stages serialize in dependency order");
  assert.deepEqual(parseApprovals(text), record);
  for (const bad of [
    "[]", '{"version":2,"stages":{}}', '{"version":1,"stages":{},"extra":1}',
    '{"version":1,"stages":{"deploy":{"receipt":"a","by":"x","channel":"studio","at":"2026-12-17T00:00:00Z"}}}',
    '{"version":1,"stages":{"api":{"receipt":"a","by":"x","channel":"agent","at":"2026-12-17T00:00:00Z"}}}',
    '{"version":1,"stages":{"api":{"receipt":"a","by":"x\\ny","channel":"studio","at":"2026-12-17T00:00:00Z"}}}',
    '{"version":1,"stages":{"api":{"receipt":"a","by":"x","channel":"studio","at":"yesterday"}}}',
  ]) assert.throws(() => parseApprovals(bad), new RegExp(APPROVALS_FILE.replace(/\./g, "\\.")), bad);
});
