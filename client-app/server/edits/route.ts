import path from "node:path";
import ts from "typescript";
import { locateConfigSource, type LocatedConfigSource } from "aws-studio/source-index";
import type { PreflightResult } from "../../shared/api";
import type { ModeModel, ModelRoute } from "../../shared/model";
import type { StudioState } from "../snapshot";
import { EvaluatorPool, type EvaluatorLifetime } from "../evaluator/pool";
import { sha256, toRelative } from "../files";
import { SourceFiles, entryValue, findEntry } from "../source";
import { parseOrigin } from "../model/origin";
import { declarationObject, propertyAt, unwrap } from "../source/syntax";
import { formatLiteral } from "./splice";
import { diffOf } from "./plan";

export interface RouteChange {
  readonly before: string;
  readonly after: string;
  readonly target: string;
  readonly gateway?: string;
}

export function httpRoutePathSpan(files: SourceFiles, located: LocatedConfigSource, route: ModelRoute): {
  readonly file: string; readonly start: number; readonly end: number; readonly quote: '"' | "'";
} {
  const origin = parseOrigin(route.origin);
  const entry = origin && findEntry(located, origin);
  const expression = entry && entryValue(files, entry);
  const declaration = origin && expression && declarationObject(expression, origin.section, origin.chain);
  if (!entry || !declaration || "unsupported" in declaration) throw new Error("This route could not be located in source.");
  const binding = propertyAt(declaration.object, ["route"]);
  const node = binding.property && unwrap(binding.property.initializer);
  if (binding.editability.kind !== "absent" && (!node || !ts.isStringLiteralLike(node))) throw new Error("Computed route paths must be edited in source.");
  const span = node ? { start: node.getStart(), end: node.end } : entry.keySpan;
  const quote = files.text(entry.file)[span.start];
  if (quote !== '"' && quote !== "'") throw new Error("Computed route keys must be edited in source.");
  return { file: entry.file, ...span, quote };
}

export function planHttpRoute(root: string, state: StudioState, id: string, nextPath: string) {
  const route = state.snapshot.models.dev.routes.find((route) => route.id === id) ?? state.snapshot.models.prod.routes.find((route) => route.id === id);
  if (!route || route.kind !== "http") throw new Error("Select an HTTP Lambda route.");
  if (!nextPath.startsWith("/") || nextPath.trim() !== nextPath || /[\r\n\0]/.test(nextPath)) throw new Error("A route is a literal path beginning with /, without whitespace at its ends.");
  if (route.path === nextPath) throw new Error("This route already has that path.");
  if ([state.snapshot.models.dev, state.snapshot.models.prod].some((model) => model.routes.some((other) => other.id !== id && other.kind === "http" && other.gateway === route.gateway && other.path === nextPath))) throw new Error("An HTTP route already uses that path on this gateway.");
  const located = locateConfigSource(path.join(root, "framework.config.ts"), { repositoryRoot: root });
  const files = new SourceFiles();
  const span = httpRoutePathSpan(files, located, route);
  const before = files.text(span.file);
  const relativeFile = toRelative(root, span.file);
  if (sha256(before) !== state.snapshot.files[relativeFile]) throw new Error("This route's source changed. Wait for refresh before previewing it again.");
  const after = before.slice(0, span.start) + formatLiteral(nextPath, span.quote) + before.slice(span.end);
  return { file: span.file, relativeFile, before, after, beforeHash: sha256(before), afterHash: sha256(after), diff: diffOf(relativeFile, before, after), change: { before: route.path, after: nextPath, target: route.target, gateway: route.gateway } satisfies RouteChange };
}

/** Validate the real candidate source in two isolated module graphs. Lambda identities
 * must match the current graph exactly; changing a public path must not replace a function. */
export async function validateHttpRoute(root: string, state: StudioState, file: string, text: string, change: RouteChange, lifetime?: EvaluatorLifetime): Promise<{ dev: PreflightResult; prod: PreflightResult }> {
  const pool = new EvaluatorPool(root, undefined, lifetime);
  try {
    const evaluation = await pool.evaluate({ [file]: text });
    const result = (model: ModeModel): PreflightResult => {
      const previous = state.snapshot.models[model.mode];
      const diagnostics = [...model.diagnostics];
      const identity = (model: ModeModel) => model.targets.map((target) => [target.ref, target.constructId]).sort((a, b) => a[0]!.localeCompare(b[0]!));
      if (JSON.stringify(identity(previous)) !== JSON.stringify(identity(model))) diagnostics.push({ severity: "error", stage: "validate", message: "Renaming a public route must preserve Lambda target and construct identities." });
      if (!model.routes.some((route) => route.kind === "http" && route.gateway === change.gateway && route.path === change.after && route.target === change.target)) diagnostics.push({ severity: "error", stage: "validate", message: "The renamed route no longer reaches the same Lambda." });
      return { mode: model.mode, ok: !diagnostics.some((diagnostic) => diagnostic.severity === "error"), diagnostics };
    };
    return { dev: result(evaluation.dev), prod: result(evaluation.prod) };
  } finally { await pool.dispose(); }
}
