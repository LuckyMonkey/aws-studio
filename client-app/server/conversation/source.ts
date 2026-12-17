import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import ts from "typescript";
import type { EntitySource, Snapshot } from "../../shared/model";
import { assertWritable, sha256 } from "../files";
import { parseOrigin } from "../model/origin";
import { declarationObject, expressionAt, lineAndColumn, parse, unwrap } from "../source/syntax";
import { stringField, type Evidence, type Tool, type ToolSource } from "./tools";

const limit = 512 * 1024;
const fields = new Set([
  "architecture",
  "auth",
  "authorizer",
  "bundling",
  "cloud",
  "cpu",
  "database",
  "deploy",
  "desiredCount",
  "directory",
  "gateways",
  "healthCheckPath",
  "localReplay",
  "memoryMiB",
  "memorySize",
  "methods",
  "packaging",
  "port",
  "protocol",
  "route",
  "runtime",
  "timeoutSeconds",
  "tools",
  "type",
  "userPool",
  "vpc",
]);

function publicConfig(file: string) {
  const denied =
    /(?:inputs?|private|secrets?|credentials?|environment|generated|node_modules)|(?:^|[/._-])(?:env|cache|stacks?|studio|templates?|cdk|lock)(?:[/._-]|$)/i;
  return (
    file === "framework.config.ts" ||
    (/^framework-config\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.ts$/.test(file) && !denied.test(file))
  );
}

/** A read-only subset of Studio's configuration path authority, bound to the accepted snapshot. */
function verifiedFile(snapshot: Snapshot, file: string) {
  const absolute = assertWritable(snapshot.repositoryRoot, file);
  const info = lstatSync(absolute);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) return;
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== info.dev ||
      opened.ino !== info.ino ||
      opened.size !== info.size
    )
      return;
    const bytes = Buffer.alloc(info.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== info.size) return;
    const after = fstatSync(fd);
    if (after.nlink !== 1 || after.size !== info.size || after.ctimeMs !== opened.ctimeMs) return;
    const text = bytes.subarray(0, info.size).toString("utf8");
    if (sha256(text) === snapshot.files[file]) return parse(file, text);
  } finally {
    closeSync(fd);
  }
}

// Render only allowlisted names and syntax. Redacting raw source lines would also
// expose sibling declarations, comments, private identifiers and computed keys.
function shape(expression: ts.Expression): string {
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node)) return '"…"';
  if (ts.isNumericLiteral(node)) return "<number>";
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return "<boolean>";
  if (ts.isArrayLiteralExpression(node)) return "[…]";
  if (ts.isObjectLiteralExpression(node)) return "{ … }";
  if (ts.isConditionalExpression(node)) return "… ? … : …";
  if (ts.isCallExpression(node)) return "…(…)";
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return "<reference>";
  return "…";
}

function excerpt(snapshot: Snapshot, entry: EntitySource): Evidence | undefined {
  const { file, start, end } = entry.value;
  const origin = parseOrigin(entry.origin);
  const source = verifiedFile(snapshot, file);
  if (!origin || !source) return;
  const value = expressionAt(source, start, end);
  if (!value) return;
  // The index has already descended into nested declarations such as an authorizer.
  const declaration = declarationObject(value, origin.section, []);
  if ("unsupported" in declaration) return;
  const rows: { line: number; excerpt: string }[] = [];
  const omitted = [
    "Only direct public fields and spreads shown. Values, comments and private names withheld.",
  ];
  for (const property of declaration.object.properties) {
    let snippet: string;
    if (ts.isSpreadAssignment(property)) snippet = "...…";
    else {
      if (!property.name || !ts.isIdentifier(property.name) || !fields.has(property.name.text)) continue;
      if (ts.isPropertyAssignment(property))
        snippet = `${property.name.text}: ${shape(property.initializer)}`;
      else if (ts.isShorthandPropertyAssignment(property)) snippet = property.name.text;
      else continue;
    }
    if (rows.length === 32) {
      omitted.push("Only the first 32 matching fields shown.");
      break;
    }
    rows.push({ line: lineAndColumn(source, property.getStart(source)).line, excerpt: snippet });
  }
  return { rows, omitted };
}

export function sourceTools({ snapshot, mode }: ToolSource): Tool[] {
  const model = snapshot.models[mode];
  if (model.stale || model.status !== "ok") return [];
  const entries = new Map<string, EntitySource>();
  for (const target of model.targets) {
    const entry = snapshot.source.entities[target.ref];
    if (
      entry &&
      entry.origin === target.origins[0] &&
      publicConfig(entry.value.file) &&
      Object.hasOwn(snapshot.files, entry.value.file)
    )
      entries.set(target.ref, entry);
  }
  if (!entries.size) return [];
  return [
    {
      name: "source",
      description:
        "Redacted declaration excerpts and line numbers for one canonical workload ID. Use describe for effective settings and file.",
      properties: { id: stringField() },
      required: ["id"],
      read: ({ id }) => {
        const entry = entries.get(id!);
        const result = entry && excerpt(snapshot, entry);
        return (
          result ?? { rows: [], omitted: ["No verified declaration excerpt available for this workload."] }
        );
      },
    },
  ];
}
