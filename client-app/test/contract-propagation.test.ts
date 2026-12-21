import assert from "./support/assert";
import { test } from "node:test";
import { ALL_AFFECTED_CONTRACT_CHANGES, buildContractCodingContext, contractDecisions, contractLinkForStage, contractStageForLink, nextContractStage, readContractCodingContext, readContractDecisions } from "../shared/contract-propagation";
import { graphqlChainFixture, withChainLink } from "./support/graphql-chain";
import { prepareContractRun, refreshContractRun, withContractInstructions } from "../src/graphql-chain-agent-request";
import { STUDIO_REQUEST_BYTES } from "../shared/protocol";

test("guided runs cover only the remaining stages and require explicit instructions before submission", () => {
  const chain = { ...graphqlChainFixture(), inspection: { status: "ready" as const }, fingerprints: "ready" as const };
  const api = { statement: "Withhold this field. Preserve write restrictions.", evidence: "Product owner request." };
  const client = { statement: "Preserve selections and cache keys.", evidence: "Existing operation tests." };
  assert.throws(() => prepareContractRun(chain));
  for (const link of chain.links) {
    const changed = withChainLink(chain, { ...link, confidence: { status: "stale", blockedBy: [], diagnostics: [] } });
    const draft = prepareContractRun(changed);
    assert.equal(draft.stage, contractStageForLink(link.id));
    assert.equal(draft.decisions.length, draft.stage === "api" ? 7 : 2);
    assert.equal(withContractInstructions(draft, { api }), undefined);
    assert.equal(withContractInstructions(draft, { api, client: { ...client, evidence: " " } }), undefined);
    if (draft.stage === "api") assert.equal(withContractInstructions(draft, { client }), undefined);
    const context = readContractCodingContext(withContractInstructions(draft, draft.stage === "api" ? { api, client } : { client }));
    assert.ok(context.decisions.every(item => item.status === "established" && item.value === (["selection", "cache"].includes(item.kind) ? client : api).statement));
    assert.ok(draft.decisions.every(item => item.status === "unresolved"));
    for (const status of ["checking", "failed", "stale"] as const) assert.throws(() => prepareContractRun({ ...changed, inspection: { status } }));
    assert.throws(() => prepareContractRun({ ...changed, record: "invalid" }));
    assert.throws(() => prepareContractRun({ ...changed, fingerprints: "failed" }));
  }
});

test("earliest stage uses chain confidence and preserves fully verified predecessors", () => {
  const chain = graphqlChainFixture();
  assert.equal(nextContractStage(chain), null);
  for (const stage of ["api", "codegen", "client"] as const) {
    const link = chain.links.find(link => link.id === contractLinkForStage(stage))!;
    const changed = withChainLink(chain, { ...link, confidence: { status: "stale", blockedBy: [], diagnostics: [] } });
    assert.equal(nextContractStage(changed), stage);
    assert.equal(contractStageForLink(link.id), stage);
  }
});

test("guided propagation preserves the full change list and fits explicit scoped instructions into bounded requests", () => {
  const chain = { ...graphqlChainFixture(), inspection: { status: "ready" as const }, fingerprints: "ready" as const };
  const api = chain.links[0]!;
  if (api.id !== "prisma-pothos") throw new Error("Missing API fixture");
  const diffs = Array.from({ length: 500 }, (_, at) => ({ surface: "prisma" as const, subject: "Project", path: `Project.field${at}`, change: "added" as const, before: null, after: "String?" }));
  const changed = withChainLink(chain, { ...api, state: { status: "changed", diffs }, confidence: { status: "stale", blockedBy: [], diagnostics: [] } });
  const context = prepareContractRun(changed);
  assert.equal(context.affected.length, diffs.length);
  assert.equal(context.decisions.length, 7);
  assert.ok(context.decisions.every(decision => decision.target === ALL_AFFECTED_CONTRACT_CHANGES && decision.status === "unresolved"));
  const apiNote = { statement: "Withhold private fields. ".repeat(80), evidence: "Developer-reviewed schema." };
  const clientNote = { statement: "Preserve existing selections.", evidence: "Reviewed client tests." };
  const established = readContractCodingContext(withContractInstructions(context, { api: apiNote, client: clientNote }));
  assert.deepEqual(established.affected, context.affected);
  assert.ok(new TextEncoder().encode(JSON.stringify(established)).byteLength < STUDIO_REQUEST_BYTES);
  assert.deepEqual(contractDecisions("client", context.affected, established.decisions), established.decisions);
  assert.throws(() => readContractCodingContext({ ...context, decisions: context.decisions.slice(1) }), /cannot be omitted/);
  assert.throws(() => readContractCodingContext({ ...context, decisions: [...context.decisions, { ...context.decisions[0], id: "unrelated:exposure", target: "unrelated" }] }), /Grouped/);
  const legacy = buildContractCodingContext(withChainLink(chain, { ...api, state: { status: "changed", diffs: diffs.slice(0, 3) } }), "api");
  assert.equal(legacy.decisions.length, 15);
  assert.deepEqual(readContractCodingContext(legacy), legacy);
  assert.equal(contractDecisions("client", legacy.affected, legacy.decisions).length, 21);
});

test("refreshing a draft requests one explicit check and observes the current source before binding its revision", async () => {
  const chain = graphqlChainFixture(), api = chain.links[0]!;
  const updated = { ...withChainLink(chain, { ...api, confidence: { status: "stale", blockedBy: [], diagnostics: [] } }), revision: "c".repeat(64), inspection: { status: "ready" as const }, fingerprints: "ready" as const };
  const reads: (string | undefined)[] = [], progress: string[] = [];
  const refreshed = await refreshContractRun(async (_signal, freshness) => {
    reads.push(freshness);
    return reads.length === 1 ? { ...updated, inspection: { status: "checking", message: "Independently checking source." } } : updated;
  }, new AbortController().signal, message => progress.push(message));
  assert.deepEqual(reads, ["fresh", undefined]);
  assert.deepEqual(progress, ["Independently checking source."]);
  assert.equal(refreshed.sourceRevision, updated.revision);
  assert.ok(refreshed.decisions.every(item => item.status === "unresolved"));
});

test("locally current artifacts cannot skip stale or unavailable API evidence", () => {
  const chain = graphqlChainFixture(), api = chain.links[0]!;
  for (const status of ["blocked", "failed", "unavailable"] as const) assert.equal(nextContractStage(withChainLink(chain, { ...api, confidence: { status, blockedBy: [], diagnostics: [] } })), "api");
  assert.equal(nextContractStage({ ...chain, inspection: { status: "stale" } }), "api");
  assert.equal(buildContractCodingContext({ ...chain, inspection: { status: "checking" } }, "client").predecessors[0]?.status, "unavailable");
});

test("context carries implementation-only diagnostics without fabricating model ownership", () => {
  const chain = graphqlChainFixture(), api = chain.links[0]!;
  const context = buildContractCodingContext(withChainLink(chain, { ...api, confidence: { status: "stale", blockedBy: [], diagnostics: [{ code: "API_IMPLEMENTATION_CHANGED", message: "Resolver changed", file: "schema/project.ts" }] } }), "api");
  assert.deepEqual(context.affected, []);
  assert.equal(context.diagnostics[0]?.code, "API_IMPLEMENTATION_CHANGED");
  assert.equal(context.diagnostics[0]?.message, "Resolver changed");
  assert.deepEqual(readContractCodingContext(context), context);
});

test("private/no-op decisions survive codegen and client transitions with explicit evidence", () => {
  const previous = [{ id: "Project.private:exposure", target: "Project.private", kind: "exposure" as const, status: "established" as const, value: "Private database field; no public API change", evidence: "Developer request; schema/project.ts omits this field" }];
  const codegen = buildContractCodingContext(graphqlChainFixture(), "codegen", previous);
  assert.deepEqual(codegen.decisions, previous);
  const client = buildContractCodingContext(graphqlChainFixture(), "client", codegen.decisions);
  assert.deepEqual(client.decisions[0], previous[0]);
  assert.equal(client.decisions.filter(decision => decision.status === "unresolved").length, 2);
  assert.deepEqual(contractDecisions("codegen", [], previous), previous);
  assert.deepEqual(readContractDecisions(previous), previous);
});

test("fixed policies refuse caller commands, paths, validators and foreign scopes", () => {
  const context = buildContractCodingContext(graphqlChainFixture(), "api");
  for (const override of [{ sourceRoots: ["/"] }, { validators: [] }, { artifacts: [".env"] }, { reviewScopes: [{ kind: "client" }] }, { commands: ["touch /tmp/escape"] }]) assert.throws(() => readContractCodingContext({ ...context, ...override }));
  assert.throws(() => readContractCodingContext({ ...context, predecessors: [{ id: "typed-documents", status: "verified", digest: null }] }));
  assert.throws(() => readContractCodingContext({ ...context, inputs: [] }));
  assert.throws(() => readContractCodingContext({ ...context, inputs: context.inputs.map(input => ({ ...input, digest: "not-a-content-digest" })) }));
  assert.throws(() => readContractCodingContext({ ...context, decisions: [] }));
  assert.throws(() => readContractCodingContext({ ...context, reviewScopes: [] }));
  assert.throws(() => readContractCodingContext({ ...buildContractCodingContext(graphqlChainFixture(), "codegen"), reviewScopes: [{ kind: "none" }] }));
  assert.throws(() => readContractDecisions([{ id: "same", target: "Project", kind: "exposure", status: "established", value: "expose" }]));
  assert.throws(() => readContractDecisions([...context.decisions, context.decisions[0]]));
});

test("unreviewed canonical model shapes appear in stage context without fabricating an accepted baseline", () => {
  const chain = graphqlChainFixture(), api = chain.links[0]!;
  if (api.id !== "prisma-pothos") throw new Error("Missing API fixture");
  const addition = { surface: "prisma" as const, subject: "PrivateEntry", path: "PrivateEntry", change: "added" as const, before: null, after: '{"fields":{"id":{"type":"Uuid"},"privateNote":{"type":"String"}}}' };
  const context = buildContractCodingContext(withChainLink(chain, { ...api, state: { status: "no-review" }, models: { ...api.models, PrivateEntry: { status: "no-review", diffs: [addition] } }, confidence: { status: "stale", blockedBy: [], diagnostics: [] } }), "api");
  assert.deepEqual(context.affected, [addition]);
  assert.ok(context.decisions.some(decision => decision.target === "PrivateEntry" && decision.kind === "exposure" && decision.status === "unresolved"));
});
