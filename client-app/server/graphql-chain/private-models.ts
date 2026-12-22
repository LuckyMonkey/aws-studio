import { createHash } from "node:crypto";
import ts from "typescript";
import { canonicalPrisma, parseReviewRecord, REVIEW_RECORD_FILE } from "aws-studio/contract-chain/core";
import { CONTRACT_SOURCE_PATHS, fixedContractBytes } from "aws-studio/contract-chain/portable-identity";
import { PRIVATE_MODEL_TEST } from "./codegen-files";

export { PRIVATE_MODEL_TEST };
const title = "models without a GraphQL type stay out of the API";
const prefix = `test("${title}", () => {
  const exposed = new Set(Object.values(tableTypes));
  assert.deepEqual(
    (Object.keys(clientAccess) as Model[]).filter((model) => !exposed.has(model)).sort(),
    `;
const suffix = `,
    "exposing a model needs its row rules and field settings reviewed here first",
  );
});`;
const identifier = /^[_A-Za-z][_0-9A-Za-z]*$/;

function source(bytes: Buffer, limit = 512 * 1024): string {
  const text = bytes.toString("utf8");
  if (bytes.length > limit || bytes.includes(0) || !Buffer.from(text).equals(bytes)) throw new Error("Unsupported contract source.");
  return text;
}

/** Recognize only the starter's two literal list formats and its exact inventory assertion. */
function inventory(before: string) {
  const file = ts.createSourceFile(PRIVATE_MODEL_TEST, before, ts.ScriptTarget.Latest, true);
  if ((file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) return;
  const statements = new Set(file.statements.map(item => item.getText(file)));
  if (!statements.has('import assert from "node:assert/strict";') || !statements.has('import { test } from "node:test";')
    || !statements.has('import { clientAccess } from "../../../../packages/database/src/generated/client-access";')
    || !statements.has("type Model = keyof typeof clientAccess;")) return;
  const test = file.statements.find(item => ts.isExpressionStatement(item) && item.getText(file).startsWith(`test("${title}"`));
  if (!test || before.indexOf(title) !== before.lastIndexOf(title)) return;
  const text = test.getText(file), eol = text.includes("\r\n") ? "\r\n" : "\n";
  const start = prefix.replaceAll("\n", eol), end = suffix.replaceAll("\n", eol);
  if (!text.startsWith(start) || !text.endsWith(end)) return;
  const previousList = text.slice(start.length, -end.length);
  const names = [...previousList.matchAll(/"([_A-Za-z][_0-9A-Za-z]*)"/g)].map(match => match[1]!);
  const format = (models: string[]) => previousList.includes("\n")
    ? ["[", ...models.map(name => `      "${name}",`), "    ]"].join(eol)
    : `[${models.map(name => `"${name}"`).join(", ")}]`;
  if (format(names) !== previousList || names.some((name, index) => index > 0 && names[index - 1]! >= name)) return;

  const table = file.statements.find(item => ts.isVariableStatement(item) && item.getText(file).startsWith("const tableTypes: Readonly<Record<string, Model>> = {"));
  if (!table || !ts.isVariableStatement(table) || table.declarationList.declarations.length !== 1) return;
  const declaration = table.declarationList.declarations[0]!, value = declaration.initializer;
  if (!value || !ts.isObjectLiteralExpression(value) || !value.properties.length) return;
  const types = new Set<string>(), exposed = new Set<string>();
  for (const property of value.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) || !ts.isStringLiteral(property.initializer)
      || !identifier.test(property.name.text) || types.has(property.name.text)) return;
    types.add(property.name.text);
    exposed.add(property.initializer.text);
  }
  if (names.some(name => exposed.has(name))) return;
  // Refuse aliases or mutation of the mapping. Also keep inputs, mutation bindings and
  // other references to a prospective model out of the automatic classification path.
  const referenced = new Set<string>();
  let ambiguous = false;
  function visit(node: ts.Node): void {
    if (ts.isStringLiteralLike(node) || ts.isIdentifier(node)) referenced.add(node.text);
    if (ts.isIdentifier(node) && node.text === "tableTypes" && node !== declaration.name
      && !["Object.keys(tableTypes)", "Object.values(tableTypes)", "Object.entries(tableTypes)", "name in tableTypes"].includes(node.parent.getText(file))) ambiguous = true;
    if (ts.isIdentifier(node) && node.text === "clientAccess") {
      const use = node.parent.getText(file);
      if (!["clientAccess", "typeof clientAccess", "Object.keys(clientAccess)"].includes(use)
        && !(use === "clientAccess[model]" && ts.isArrowFunction(node.parent.parent))) ambiguous = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (ambiguous) return;
  return { names, exposed, referenced, previousList, format, offset: test.getStart(file) + start.length };
}

/** Preview only. The caller must confirm the literal diff, recheck this digest and verify the generated schema. */
export function privateModelPlan(root: string): { digest: string; models: string[]; before: string; after: string; previousList: string; nextList: string } | undefined {
  try {
    const before = source(fixedContractBytes(root, PRIVATE_MODEL_TEST)!);
    const current = inventory(before);
    if (!current) return;
    const prisma = source(fixedContractBytes(root, CONTRACT_SOURCE_PATHS.database)!);
    const parsed = canonicalPrisma(prisma);
    const all = Object.keys(parsed.models);
    if (parsed.diagnostics.length || all.some(name => !identifier.test(name) || ["__proto__", "prototype", "constructor"].includes(name))) return;
    const { names, exposed, referenced, previousList, format, offset } = current;
    const classified = new Set([...exposed, ...names]);
    if ([...classified].some(name => !Object.hasOwn(parsed.models, name))) return;
    const models = all.filter(name => !classified.has(name)).sort();
    if (!models.length || models.some(name => referenced.has(name))) return;
    const recordBytes = fixedContractBytes(root, REVIEW_RECORD_FILE, true);
    const recordText = recordBytes && source(recordBytes, 2 * 1024 * 1024);
    const record = recordText === null ? null : parseReviewRecord(recordText);
    if (record?.prisma && Object.keys(record.prisma.models).some(name => !classified.has(name))) return;
    if (record?.client && models.some(name => Object.hasOwn(record.client!.types, name))) return;
    const nextList = format([...names, ...models].sort());
    const after = before.slice(0, offset) + nextList + before.slice(offset + previousList.length);
    const digest = createHash("sha256").update(JSON.stringify([before, prisma, recordText, nextList])).digest("hex");
    return { digest, models, before, after, previousList, nextList };
  } catch { return; } // Missing, linked, malformed or unsupported inputs require manual reconciliation.
}
