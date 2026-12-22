import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { canonicalPrisma, REVIEW_RECORD_FILE, sdlSurface, serializeReviewRecord } from "aws-studio/contract-chain/core";
import { PRIVATE_MODEL_TEST, privateModelPlan } from "../server/graphql-chain/private-models";
import assert from "./support/assert";
import { privateInventorySource } from "./support/private-models";

const file = "packages/database/prisma/contract.prisma";
const schema = (...names: string[]) => "// use prisma-8\n" + names.map(name => `model ${name} {\n  id Uuid @id\n}\n`).join("\n");
const starter = ["Project", "ProjectMember", "Task", "User"];

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "studio-private-models-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name: string, text: string) => {
    const target = path.join(root, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  put(file, schema(...starter, "Memo"));
  put(PRIVATE_MODEL_TEST, privateInventorySource());
  return { root, put };
}

test("preview adds only unclassified models to the starter's literal, in assertion sort order, without writing", t => {
  const { root, put } = fixture(t);
  const before = privateInventorySource() + "\n// Keep this unrelated developer change.\n";
  put(PRIVATE_MODEL_TEST, before);
  put(file, schema(...starter, "Zebra", "Audit"));
  const plan = privateModelPlan(root)!;
  assert.deepEqual(plan.models, ["Audit", "Zebra"]);
  assert.equal(plan.previousList, '["ProjectMember"]');
  assert.equal(plan.nextList, '["Audit", "ProjectMember", "Zebra"]');
  assert.equal(plan.before, before);
  assert.equal(plan.after, before.replace(plan.previousList, plan.nextList));
  assert.equal(readFileSync(path.join(root, PRIVATE_MODEL_TEST), "utf8"), before);
  assert.deepEqual(privateModelPlan(root), plan);
  put(PRIVATE_MODEL_TEST, plan.after);
  assert.equal(privateModelPlan(root), undefined);
});

test("a multiline inventory preserves CRLF, aliases and existing private write targets", t => {
  const { root, put } = fixture(t);
  const list = '[\n      "CaseDocument",\n      "ConversationReadState",\n    ]';
  const before = (privateInventorySource(list, '  CaseDraft: "Case",\n  CurrentUser: "User",\n  MessageSender: "User",') +
    '\nconst mutationWrites = { markRead: ["ConversationReadState", "update"] };\n').replaceAll("\n", "\r\n");
  put(PRIVATE_MODEL_TEST, before);
  put(file, schema("Case", "CaseDocument", "ConversationReadState", "User", "CaseRecord"));
  const plan = privateModelPlan(root)!;
  assert.deepEqual(plan.models, ["CaseRecord"]);
  assert.equal(plan.previousList, list.replaceAll("\n", "\r\n"));
  assert.equal(plan.nextList, '[\r\n      "CaseDocument",\r\n      "CaseRecord",\r\n      "ConversationReadState",\r\n    ]');
  assert.equal(plan.after, before.replace(plan.previousList, plan.nextList));
});

test("the preview binds exact source and review bytes and vetoes previously reviewed models or types", t => {
  const { root, put } = fixture(t);
  const initial = privateModelPlan(root)!.digest;
  put(file, schema(...starter, "Memo") + "// unrelated prose\n");
  const withComment = privateModelPlan(root)!.digest;
  assert.notEqual(withComment, initial);
  put(PRIVATE_MODEL_TEST, privateInventorySource() + "\n");
  const edited = privateModelPlan(root)!.digest;
  assert.notEqual(edited, withComment);
  const reviewed = { version: 1 as const, prisma: { models: canonicalPrisma(schema(...starter)).models }, client: null };
  put(REVIEW_RECORD_FILE, serializeReviewRecord(reviewed));
  assert.notEqual(privateModelPlan(root)!.digest, edited);
  for (const name of ["Memo", "RemovedModel"]) {
    put(REVIEW_RECORD_FILE, serializeReviewRecord({ ...reviewed, prisma: { models: canonicalPrisma(schema(...starter, name)).models } }));
    assert.equal(privateModelPlan(root), undefined);
  }
  put(REVIEW_RECORD_FILE, serializeReviewRecord({ ...reviewed, client: sdlSurface("type Query { memo: Memo } type Memo { id: ID! }") }));
  assert.equal(privateModelPlan(root), undefined);
  put(REVIEW_RECORD_FILE, "broken record");
  assert.equal(privateModelPlan(root), undefined);
});

test("custom, dynamic, ambiguous or weakened inventory assertions receive no automatic edits", t => {
  const { root, put } = fixture(t);
  const standard = privateInventorySource();
  for (const text of [
    standard.replace("assert.deepEqual(", "assert.notDeepEqual("),
    standard.replace("!exposed.has(model)", "true"),
    standard.replace("test(", "test.skip("),
    standard.replace("node:test", "./custom-runner"),
    standard + standard,
    standard + '\nconst inputTypes = { CreateMemoInput: "Memo" };',
    standard + "\nObject.assign(tableTypes, extra);",
    standard + "\nObject.assign(clientAccess, extra);",
    standard + '\nconst tableTypes = { Memo: "Memo" };',
    standard.replace('Project: "Project"', 'Project: "Project", ...extra'),
    standard.replace('Task: "Task"', 'Project: "Task"'),
    standard.replace('Task: "Task"', 'Memo: "Task"'),
    standard.replace('Task: "Task"', "Task: resolveModel()"),
    privateInventorySource('["ProjectMember", ...others]'),
    privateInventorySource('["ProjectMember", "ProjectMember"]'),
    privateInventorySource('["ProjectMember", "Project"]'),
    privateInventorySource('["Project", "ProjectMember"]'),
    privateInventorySource('[/* reviewed */ "ProjectMember"]'),
  ]) {
    put(PRIVATE_MODEL_TEST, text);
    assert.equal(privateModelPlan(root), undefined, text);
  }
});

test("no plan on a clean checkout, invalid schema, deletion, rename or linked input", t => {
  const { root, put } = fixture(t);
  for (const prisma of [schema(...starter), schema(...starter, "Memo", "Memo"), schema(...starter, "Memo") + "model Broken {",
    schema("Project", "User", "Task", "RenamedMember"), schema("ProjectMember", "User", "Task", "NewModel")]) {
    put(file, prisma);
    assert.equal(privateModelPlan(root), undefined);
  }
  put(file, schema(...starter, "Memo"));
  linkSync(path.join(root, PRIVATE_MODEL_TEST), path.join(root, "also-used.ts"));
  assert.equal(privateModelPlan(root), undefined);
});
