import { realpathSync } from "node:fs";
import path from "node:path";
import { readGraphQLWorkspace } from "../graphql-workspace/inventory";
import type { GraphQLWorkspace } from "../../shared/graphql-workspace";
import { publicIdentifier } from "./domain";
import type { ToolSource } from "./tools";

const kinds = ["query", "mutation", "subscription"] as const;
type Roots = Partial<Record<(typeof kinds)[number], string[]>>;

/** Read the workspace only when the user has enabled and the agent has requested the brief. */
function inventory({ snapshot, mode }: ToolSource) {
  const model = snapshot.models[mode];
  if (model.status !== "ok" || model.stale) return;
  const routed = model.routes.some((route) => route.kind === "http" && /\/graphql\/?$/i.test(route.path));
  const named = model.targets.some(
    (target) => target.role === "http" && /(^|[-_])graphql($|[-_])/i.test(target.id),
  );
  if (!routed && !named) return;

  let workspace: GraphQLWorkspace;
  try {
    const root = snapshot.repositoryRoot;
    if (!path.isAbsolute(root) || path.relative(root, realpathSync(root))) return;
    workspace = readGraphQLWorkspace(root);
  } catch {
    return;
  }
  const { schema, client } = workspace;
  if (schema.status !== "available" || client.diagnostics.some((d) => d.code === "SOURCE_CHANGED")) return;

  const roots = kinds.map((kind) => {
    // The workspace expands fragments and returns actual field paths, irrespective of aliases.
    const selections = new Set<string>();
    for (const doc of client.documents) {
      if (
        doc.kind !== kind ||
        doc.diagnostics.length ||
        /(?:\.(?:test|spec)\.ts$|\/__tests__\/)/.test(doc.file)
      )
        continue;
      for (const field of doc.selections) if (!field.includes(".")) selections.add(field);
    }
    const root = schema.types.find((type) => type.name === schema.roots[kind] && type.kind === "object");
    const fields = root?.fields ?? [];
    const names = fields
      .filter((f) => f.deprecationReason === null && publicIdentifier(f.name))
      .map((f) => f.name);
    return {
      kind,
      selectedInClient: names.filter((name) => selections.has(name)),
      schemaOnly: names.filter((name) => !selections.has(name)),
      total: fields.length,
    };
  });
  return { roots, complete: client.status === "available" };
}

/** Capture the first set of names for the request. Later topic searches use the same contract. */
export function savedOperations(source: ToolSource) {
  let indexed: ReturnType<typeof inventory> | null;
  return (query?: string) => {
    if (indexed === undefined) indexed = inventory(source) ?? null;
    if (indexed) return apiSummary(indexed, query);
  };
}

function apiSummary(indexed: NonNullable<ReturnType<typeof inventory>>, query?: string) {
  const needle = query?.toLowerCase().replace(/[ _-]/g, "");
  if (query && !needle) return;
  const matches = (name: string) => !needle || name.toLowerCase().replace(/_/g, "").includes(needle);
  const roots = indexed.roots.map((root) => ({
    ...root,
    selectedInClient: root.selectedInClient.filter(matches),
    schemaOnly: root.schemaOnly.filter(matches),
  }));
  const summary = {
    basis: "Saved generated GraphQL schema. Live availability unverified.",
    selectedInClient: {} as Roots,
    schemaOnly: {} as Roots,
    partial: false,
  };
  let shown = 0;
  // Rotate through operation kinds so a long query list cannot crowd out all mutations.
  for (const group of ["selectedInClient", "schemaOnly"] as const) {
    for (let i = 0; i < 6; i++) {
      for (const root of roots) {
        const name = root[group][i];
        if (!name) continue;
        const names = (summary[group][root.kind] ??= []);
        names.push(name);
        if (JSON.stringify(summary).length < 480) shown++;
        else {
          names.pop();
          if (!names.length) delete summary[group][root.kind];
        }
      }
    }
  }
  if (!shown) return;
  summary.partial = !indexed.complete || shown < roots.reduce((sum, root) => sum + root.total, 0);
  return summary;
}
