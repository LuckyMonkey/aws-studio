import { GRAPH_ACTIONS } from "aws-studio/database/access-graph";
import type { readClientAccess, SourceDirective } from "aws-studio/database/client-access";
import { roleHoldings, rolePermissionItems } from "./access-authoring";

type Parsed = ReturnType<typeof readClientAccess>;

/** One side of the comparison: a parsed schema and its directives, as the editor reads them. */
export interface RoleMatrixSource {
  readonly parsed: Parsed;
  readonly directives: readonly SourceDirective[];
}

/** What one role holds of one action or ability: the matrix's ✓, ↳ and ·. */
export type GrantState =
  | { readonly held: "direct" }
  | { readonly held: "inherited"; readonly from: string }
  | { readonly held: "none" };

export interface CellChange {
  readonly role: string;
  readonly item: string;
  readonly before: GrantState;
  readonly after: GrantState;
  /** Added or removed access, or the same access now held directly or through a role it includes. */
  readonly change: "added" | "removed" | "kind";
  /**
   * `edited`: the role's own grant changed. `consequence`: it follows from a role
   * it includes. Only a direct grant is edited in a cell, so this tracks it.
   */
  readonly cause: "edited" | "consequence";
}

export type RoleMatrixChanges =
  /** No saved contract, or it does not parse: show no marks. */
  | { readonly status: "unavailable" }
  /** The enum is new since saved: every grant is new, so cells carry no marks. */
  | { readonly status: "new" }
  | {
    readonly status: "compared";
    /** Rows to show: the draft's, with each removed row back at its saved place. */
    readonly rows: readonly string[];
    readonly addedRows: readonly string[];
    readonly removedRows: readonly string[];
    readonly addedRoles: readonly string[];
    /** Roles deleted from the enum, with what each held when saved. */
    readonly removedRoles: readonly { readonly role: string; readonly held: readonly string[] }[];
    /** Keyed by `cellKey(item, role)`. */
    readonly cells: ReadonlyMap<string, CellChange>;
    /** Whether any cell is added, removed or held differently: the marks a legend explains. */
    readonly added: boolean;
    readonly removed: boolean;
    readonly kind: boolean;
  };

export const cellKey = (item: string, role: string) => `${item}:${role}`;

const none: GrantState = { held: "none" };
const isAction = (item: string) => (GRAPH_ACTIONS as readonly string[]).includes(item);

function grants({ parsed, directives }: RoleMatrixSource, enumeration: string) {
  const graph = parsed.graph.enums[enumeration];
  const roles = parsed.policy.enums[enumeration]?.values ?? Object.keys(parsed.index.enums[enumeration]?.values ?? {});
  const holdings = roleHoldings(directives, parsed, enumeration);
  const state = (role: string, item: string): GrantState => {
    const holding = holdings[role];
    if (!holding) return none;
    if (holding.own.includes(item)) return { held: "direct" };
    const from = holding.inherited[item];
    return from ? { held: "inherited", from } : none;
  };
  return { roles, items: graph ? rolePermissionItems(graph) : [], state };
}

/** Actions keep their fixed order; a removed ability returns after the ability saved before it. */
function displayRows(draft: readonly string[], saved: readonly string[]) {
  const actions = GRAPH_ACTIONS.filter((action) => draft.includes(action) || saved.includes(action));
  const abilities = draft.filter((item) => !isAction(item));
  const savedAbilities = saved.filter((item) => !isAction(item));
  savedAbilities.forEach((item, index) => {
    if (abilities.includes(item)) return;
    const previous = savedAbilities.slice(0, index).reverse().find((earlier) => abilities.includes(earlier));
    abilities.splice(previous === undefined ? 0 : abilities.indexOf(previous) + 1, 0, item);
  });
  return [...actions, ...abilities];
}

/**
 * Each cell whose ✓, ↳ or · differs between the saved contract and the draft.
 * The draft's matrix toggles and hand edits count alike, and a draft that
 * returns to the saved contract compares equal.
 */
export function roleMatrixChanges(saved: RoleMatrixSource | undefined, draft: RoleMatrixSource, enumeration: string): RoleMatrixChanges {
  if (!saved || saved.parsed.problems.length) return { status: "unavailable" };
  if (!saved.parsed.index.enums[enumeration]) return { status: "new" };
  const before = grants(saved, enumeration);
  const after = grants(draft, enumeration);
  const rows = displayRows(after.items, before.items);
  const cells = new Map<string, CellChange>();
  for (const item of rows) {
    for (const role of after.roles) {
      const was = before.roles.includes(role) ? before.state(role, item) : none;
      const now = after.state(role, item);
      if (was.held === now.held) continue;
      const change = was.held === "none" ? "added" : now.held === "none" ? "removed" : "kind";
      const cause = (was.held === "direct") !== (now.held === "direct") ? "edited" : "consequence";
      cells.set(cellKey(item, role), { role, item, before: was, after: now, change, cause });
    }
  }
  const removedRoles = before.roles.filter((role) => !after.roles.includes(role)).map((role) => ({
    role, held: before.items.filter((item) => before.state(role, item).held !== "none"),
  }));
  const changes = [...cells.values()];
  return {
    status: "compared",
    rows,
    addedRows: after.items.filter((item) => !before.items.includes(item)),
    removedRows: before.items.filter((item) => !after.items.includes(item)),
    addedRoles: after.roles.filter((role) => !before.roles.includes(role)),
    removedRoles,
    cells,
    added: changes.some(({ change }) => change === "added"),
    removed: changes.some(({ change }) => change === "removed"),
    kind: changes.some(({ change }) => change === "kind"),
  };
}
