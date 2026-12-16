import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { GRAPH_ACTIONS } from "aws-studio/database/access-graph";
import { readClientAccess, type AccessModules, type SourceDirective } from "aws-studio/database/client-access";
import { Button } from "../ui/Button";
import { accessDirectiveLine, roleHoldings, rolePermissionItems, toggleRoleHolding } from "./access-authoring";
import type { AccessRuleUndo } from "./AccessRuleForm";
import { cellKey, roleMatrixChanges, type CellChange, type GrantState, type RoleMatrixChanges, type RoleMatrixSource } from "./access-matrix-changes";

type ParsedAccess = ReturnType<typeof readClientAccess>;
const directGrant = "✓";
const inheritedGrant = "↳";

export { rolePermissionItems };

interface RoleMatrixProps {
  readonly source: string;
  readonly parsed: ParsedAccess;
  readonly directives: readonly SourceDirective[];
  readonly enumeration: string;
  readonly selected?: string;
  readonly modules?: AccessModules;
  /** The saved contract, read once per revision: cells that differ from it say how. */
  readonly saved?: RoleMatrixSource;
  readonly onApplySource?: (next: string) => AccessRuleUndo | void;
  readonly onMatrixEmptied?: (source: string, declarationLine: number) => void;
  readonly onNavigate: (line: number) => void;
  readonly inline?: boolean;
}

/** Both presentations stage the same validated, undoable edit to a role's authored rules. */
export function RolePermissionMatrix({ source, parsed, directives, enumeration, selected, modules, saved, onApplySource, onMatrixEmptied, onNavigate, inline }: RoleMatrixProps) {
  const [rejection, setRejection] = useState<{ source: string; message: string }>();
  const changes = useMemo(() => roleMatrixChanges(saved, { parsed, directives }, enumeration), [saved, parsed, directives, enumeration]);
  const toggle = onApplySource && ((role: string, item: string, control: HTMLButtonElement) => {
    const proposal = toggleRoleHolding(source, parsed, enumeration, role, item, modules);
    if (proposal.problem) {
      setRejection({ source, message: proposal.problem });
      return;
    }
    const focused = control.ownerDocument.activeElement === control;
    const close = focused && !inline && control.closest('[data-ui="prisma-access-inspector"]')
      ?.querySelector<HTMLButtonElement>('[data-ui="prisma-access-inspector-close"]');
    setRejection(undefined);
    const receipt = onApplySource(proposal.source);
    if (focused && (receipt || onMatrixEmptied) && rolePermissionItems(parsed.graph.enums[enumeration]!).length === 1) {
      const next = readClientAccess(proposal.source, modules);
      const remaining = next.graph.enums[enumeration];
      const declaration = next.index.enums[enumeration];
      if (declaration && (!remaining || rolePermissionItems(remaining).length === 0)) {
        if (onMatrixEmptied) onMatrixEmptied(proposal.source, declaration.line);
        else if (close) close.focus();
      }
    }
    return proposal.source;
  });
  const hasIncludes = directives.some(({ target, rule }) =>
    target.kind === "value" && target.enumeration === enumeration && rule?.kind === "role" && rule.includes.length > 0);
  const legend = <><span aria-hidden>{directGrant} </span>Direct grant{hasIncludes && <>
    <span aria-hidden> · {inheritedGrant} </span><span className="sr-only">. </span>Inherited grant
  </>}</>;
  const alert = rejection?.source === source && <p role="alert" className={inline ? "cm-inline-role-note" : "mb-2 text-caption text-refuse"}>{rejection.message}</p>;
  const table = <RoleTable source={source} directives={directives} parsed={parsed} enumeration={enumeration} selected={selected} changes={changes} onToggle={toggle} onNavigate={onNavigate} inline={inline} />;
  const since = <SinceSaved changes={changes} enumeration={enumeration} inline={inline} />;
  // Inline, the table stands where its directive lines were.
  if (inline) return <>
    {alert}
    {table}
    {hasIncludes && <p className="cm-inline-role-note">{legend}</p>}
    {since}
  </>;
  return <>
    <p className="m-0 text-label font-medium">Role permissions</p>
    <p className="mt-1 mb-2 text-caption text-graphite">{legend}</p>
    {since}
    {alert}
    {table}
    {toggle && <p className="mt-2 text-caption text-graphite">Arrow keys move. Space toggles direct grants in the draft.</p>}
  </>;
}

const actions = { read: "Read", create: "Create", update: "Update", delete: "Delete" } as const;

function SourceLink({ line, identity, onNavigate, children, inline }: { line: number; identity: string; onNavigate: (line: number) => void; children: ReactNode; inline?: boolean }) {
  // Inline, names read as source identifiers; the link shows itself on hover and focus.
  const link = { type: "button" as const, "data-role-matrix-source": identity, title: `Go to line ${line} in source`, onClick: () => onNavigate(line) };
  if (inline) return <button {...link} className="cm-inline-role-link">{children}</button>;
  return <Button {...link} variant="link" className="min-h-6 min-w-6 max-w-full font-mono wrap-anywhere">{children}</Button>;
}

const ladderMoves: Readonly<Record<string, readonly [number, number]>> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
const minimumPermissionColumnWidth = 80;
const maximumPermissionColumnWidth = 180;
// Keep room for the coarse-pointer target and spacing even in the narrowest band.
const minimumRoleColumnWidth = 36;
const inlineRoleColumnWidth = 72;

function revealBelowRoleHeadings(button: HTMLButtonElement) {
  const view = button.ownerDocument.defaultView;
  if (!view || button.ownerDocument.activeElement !== button) return;
  const editorScroll = button.closest<HTMLElement>(".cm-scroller");
  // The role table fits the source viewport. Restore its left edge if source was panned.
  if (editorScroll) editorScroll.scrollLeft = 0;
  button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  const cell = button.closest<HTMLTableCellElement>("td, th[scope=row]");
  const heading = cell && cell.closest("table")?.tHead?.rows[0]?.cells[cell.cellIndex];
  const bounds = button.getBoundingClientRect();
  for (let element = button.parentElement; element; element = element.parentElement) {
    if (element.scrollHeight <= element.clientHeight || !/^(auto|scroll)$/.test(view.getComputedStyle(element).overflowY)) continue;
    const scrollTop = element.getBoundingClientRect().top + element.clientTop;
    const topEdge = Math.max(scrollTop, heading?.getBoundingClientRect().bottom ?? scrollTop) + 4;
    const bottomEdge = scrollTop + element.clientHeight - 4;
    if (bounds.top < topEdge) element.scrollTop -= topEdge - bounds.top;
    else if (bounds.bottom > bottomEdge) element.scrollTop += bounds.bottom - bottomEdge;
    return;
  }
}

function focusWasLost(previous: HTMLElement) {
  const document = previous.ownerDocument;
  return !previous.isConnected && (document.activeElement === document.body || document.activeElement?.matches("dialog"));
}

/** Each role's actions and abilities: held itself, from a role it includes, or not at all. */
function RoleTable({ source, directives, parsed, enumeration, selected, changes, onToggle, onNavigate, inline }: {
  source: string; directives: readonly SourceDirective[]; parsed: ParsedAccess; enumeration: string; selected?: string; changes: RoleMatrixChanges;
  onToggle?: (role: string, item: string, control: HTMLButtonElement) => string | undefined;
  onNavigate: (line: number) => void; inline?: boolean;
}) {
  const graph = parsed.graph.enums[enumeration]!;
  const roles = parsed.policy.enums[enumeration]!.values;
  const index = parsed.index.enums[enumeration]!;
  const holdings = useMemo(() => roleHoldings(directives, parsed, enumeration), [directives, parsed, enumeration]);
  const rowLines = new Map(directives.flatMap(({ target, rule, line }) =>
    target.kind === "enum" && target.enumeration === enumeration && rule?.kind === "permission" ? [[rule.name.text, line] as const] : []));
  // A row removed since saved stays where it was, so its cells can show what was lost.
  const items = changes.status === "compared" ? changes.rows : rolePermissionItems(graph);
  const uses = (item: string) => {
    const pattern = new RegExp(`\\b${item}\\b`);
    const models = Object.entries(parsed.graph.rules ?? {}).filter(([, rules]) => [...rules.model, ...Object.values(rules.fields).flat()].some((rule) => pattern.test(rule))).map(([name]) => name);
    const commands = Object.entries(parsed.graph.commands).filter(([, command]) => command.who === item).map(([name]) => name);
    return [...models, ...commands.map((name) => `command ${name}`)];
  };
  const [active, setActive] = useState<{ item: string; role: string }>();
  const previousItems = useRef(items);
  const priorRow = active ? previousItems.current.indexOf(active.item) : 0;
  const activeItem = active && items.includes(active.item) ? active.item : items[Math.max(0, Math.min(priorRow, items.length - 1))];
  const activeRole = active && roles.includes(active.role) ? active.role : roles[0];
  const matrix = useRef<HTMLDivElement>(null);
  const editedFocus = useRef<{ source: string; button: HTMLButtonElement }>(null);
  const focusedBeforeResize = useRef<HTMLElement>(null);
  const [{ columns, permissionColumnWidth }, setLayout] = useState({
    columns: roles.length, permissionColumnWidth: minimumPermissionColumnWidth,
  });
  useLayoutEffect(() => {
    previousItems.current = items;
    const moved = !!active && (active.item !== activeItem || active.role !== activeRole);
    if (moved) setActive(activeItem && activeRole ? { item: activeItem, role: activeRole } : undefined);
    const edit = editedFocus.current;
    if (edit?.source !== source) return;
    editedFocus.current = null;
    if (moved && focusWasLost(edit.button)) {
      matrix.current?.querySelector<HTMLButtonElement>('button[data-ladder-cell][tabindex="0"]')?.focus();
    }
  });
  useLayoutEffect(() => {
    const element = matrix.current!;
    const previous = focusedBeforeResize.current;
    focusedBeforeResize.current = null;
    if (!previous || !focusWasLost(previous)) return;
    const key = previous.dataset.roleMatrixGrant ?? previous.dataset.roleMatrixSource;
    if (!key) return;
    const buttons = element.querySelectorAll<HTMLButtonElement>("button[data-role-matrix-grant], button[data-role-matrix-source]");
    [...buttons].find((button) => (button.dataset.roleMatrixGrant ?? button.dataset.roleMatrixSource) === key)?.focus();
  }, [columns]);
  useLayoutEffect(() => {
    const element = matrix.current!;
    const update = () => {
      const width = element.clientWidth;
      if (!width) return;
      const nextPermissionWidth = Math.max(minimumPermissionColumnWidth, Math.min(maximumPermissionColumnWidth, Math.floor(width * 0.3)));
      const nextColumns = Math.max(1, Math.min(roles.length, Math.floor((width - nextPermissionWidth) / minimumRoleColumnWidth)));
      if (nextColumns === columns && nextPermissionWidth === permissionColumnWidth) return;
      if (nextColumns !== columns) {
        const focused = element.ownerDocument.activeElement;
        focusedBeforeResize.current = focused instanceof HTMLElement && element.contains(focused) ? focused : null;
      }
      setLayout({ columns: nextColumns, permissionColumnWidth: nextPermissionWidth });
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [columns, permissionColumnWidth, roles.length]);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const offset = ladderMoves[event.key];
    const cell = (event.target as HTMLElement).dataset.ladderCell;
    if (!offset || !cell) return;
    const [row, column] = cell.split(":").map(Number);
    const next = `${Math.max(0, Math.min(items.length - 1, row! + offset[0]))}:${Math.max(0, Math.min(roles.length - 1, column! + offset[1]))}`;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLButtonElement>(`button[data-ladder-cell="${next}"]`)?.focus();
  };
  const lines = source.split("\n");
  const bands = Math.max(1, Math.ceil(roles.length / Math.max(1, columns)));
  const bandSize = Math.floor(roles.length / bands);
  const extraRoles = roles.length % bands;
  // The popup is roomy. The inline table uses the editor's compact spacing.
  const style = inline ? {
    table: "cm-inline-role-table", head: "", corner: "", role: "", body: "", name: "", cell: "", toggle: "cm-inline-role-cell",
  } : {
    table: "w-full table-auto border-separate border-spacing-0 text-caption",
    head: "text-graphite",
    corner: "sticky top-0 z-1 border-b border-rule bg-sheet py-1 pr-1 text-left font-medium",
    role: "sticky top-0 z-1 border-b border-rule bg-sheet px-0.5 py-1 text-center font-medium data-selected:text-ink",
    body: "[&:not(:last-child)>*]:border-b [&:not(:last-child)>*]:border-rule",
    name: "py-1 pr-1 text-left font-mono font-normal wrap-anywhere",
    cell: "px-0.5 py-1 text-center",
    toggle: "inline-flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 font-medium text-ink hover:bg-wash focus-visible:outline-2 focus-visible:outline-dev aria-disabled:cursor-default",
  };
  return <div ref={matrix} data-role-matrix className="grid min-w-0 grid-cols-1 gap-3" onKeyDown={move} onFocusCapture={(event) => {
    const button = event.target;
    const view = button.ownerDocument.defaultView;
    if (view && button instanceof view.HTMLButtonElement) view.requestAnimationFrame?.(() => revealBelowRoleHeadings(button));
  }}>
    {Array.from({ length: bands }, (_, band) => {
      const first = band * bandSize + Math.min(band, extraRoles);
      const bandRoles = roles.slice(first, first + bandSize + Number(band < extraRoles));
      const tableLabel = bands === 1 ? `${enumeration} roles` : `${enumeration} roles (${band + 1} of ${bands})`;
      return <table key={first} className={style.table} aria-label={tableLabel}
        style={inline ? { width: `min(100%, ${permissionColumnWidth + bandRoles.length * inlineRoleColumnWidth}px)` } : undefined}>
        <colgroup><col style={{ width: permissionColumnWidth }} /><col span={bandRoles.length} /></colgroup>
        <thead><tr className={style.head}>
          <th scope="col" className={style.corner}>{inline ? <span className="sr-only">Permission</span> : "Permission"}</th>
          {bandRoles.map((role) => <th key={role} scope="col" data-selected={role === selected || undefined} className={style.role}>
            <SourceLink inline={inline} identity={`role:${role}`} line={accessDirectiveLine(lines, index.values[role]!) ?? index.values[role]!} onNavigate={onNavigate}>
              <span className="whitespace-normal wrap-anywhere">{changes.status === "compared" && changes.addedRoles.includes(role)
                ? <RowName change="added">{inline ? role : role.replaceAll("_", " ")}</RowName> : inline ? role : role.replaceAll("_", " ")}</span>
            </SourceLink>
          </th>)}
        </tr></thead>
        <tbody>{items.map((item, row) => {
          const ability = !(GRAPH_ACTIONS as readonly string[]).includes(item);
          const used = ability ? uses(item) : [];
          const line = rowLines.get(item);
          const rowChange = changes.status !== "compared" ? undefined
            : changes.addedRows.includes(item) ? "added" as const : changes.removedRows.includes(item) ? "removed" as const : undefined;
          const name = rowChange ? <RowName change={rowChange}>{item}</RowName> : item;
          return <tr key={item} className={style.body} data-row-change={rowChange}>
            <th scope="row" data-item={ability ? "ability" : "action"} className={inline ? undefined : `${style.name} ${ability ? "text-access-role" : "font-semibold text-ink"}`}
              title={ability ? (used.length ? `Used by ${used.join(", ")}` : "Not used by any rule or command yet") : `${actions[item as keyof typeof actions]} rows in every model of this role’s scopes`}>
              {band === 0 && line !== undefined
                ? <SourceLink inline={inline} identity={`permission:${item}`} line={line} onNavigate={onNavigate}>{name}</SourceLink>
                : name}
            </th>
            {bandRoles.map((role, column) => {
              const own = holdings[role]!.own.includes(item);
              const from = holdings[role]!.inherited[item];
              const cell = `${row}:${first + column}`;
              const change = changes.status === "compared" ? changes.cells.get(cellKey(item, role)) : undefined;
              const label = change ? changeLabel(change)
                : own ? `${role} holds ${item}` : from ? `${role} holds ${item} from ${from}` : `${role} does not hold ${item}`;
              return <td key={role} className={style.cell || undefined}>
                {onToggle ? <button type="button" data-ladder-cell={cell} data-role-matrix-grant={`${item}:${role}`}
                  tabIndex={activeItem === item && activeRole === role ? 0 : -1}
                  onFocus={() => setActive({ item, role })}
                  aria-label={`${label}${from ? "" : ". Toggle"}`} aria-pressed={own || !!from} aria-disabled={!!from || undefined}
                  title={from ? `${label}. Change it on ${from}.` : label}
                  className={style.toggle}
                  onClick={({ currentTarget }) => {
                    if (from) return;
                    const focused = currentTarget.ownerDocument.activeElement === currentTarget;
                    editedFocus.current = null;
                    const next = onToggle(role, item, currentTarget);
                    if (focused && next && next !== source) {
                      editedFocus.current = { source: next.replace(/\r\n?/g, "\n"), button: currentTarget };
                    }
                  }}>
                  <Mark own={own} inherited={!!from} change={change} />
                </button> : <span title={label}><span className="sr-only">{label}</span><Mark own={own} inherited={!!from} change={change} /></span>}
              </td>;
            })}
          </tr>;
        })}</tbody>
      </table>;
    })}
  </div>;
}

const held = (state: GrantState) => state.held === "direct" ? "a direct grant" : state.held === "inherited" ? `inherited from ${state.from}` : "not held";

/** The cell's name when it differs from the saved contract: what it is now and what it was. */
export function changeLabel({ role, item, change, before, after }: CellChange) {
  const phrase = change === "added" ? `added since saved, ${after.held === "direct" ? "direct grant" : held(after)}`
    : change === "removed" ? `removed since saved, was ${held(before)}`
      : `now ${held(after)}, was ${held(before)}`;
  return `${role} ${item}: ${phrase}`;
}

/**
 * Removed access keeps the lost mark (✓ or ↳) and crosses its box with a red
 * diagonal, so what was lost stays legible. A strike through the glyph merged
 * into its strokes, and a dash or a ringed dot hid what was lost.
 */
const slash = "bg-[linear-gradient(to_top_right,transparent_calc(50%_-_0.75px),currentColor_calc(50%_-_0.75px),currentColor_calc(50%_+_0.75px),transparent_calc(50%_+_0.75px))]";

const markBox = "inline-grid size-5 place-items-center rounded-[4px] border box-border leading-none";

/**
 * A changed cell's mark sits in a small box. Added access is green and removed
 * access red, never by colour alone: an edited cell has a solid border and a wash,
 * a cell that changes because of a role it includes has a dashed border, and a
 * grant now held another way (direct ↔ inherited) has a quiet dotted border.
 */
export function changeMarkClasses({ change, cause }: Pick<CellChange, "change" | "cause">) {
  const line = change === "kind" ? "border-dotted" : cause === "edited" ? "border-solid" : "border-dashed";
  const tone = change === "added" ? `border-accept-signal text-accept font-semibold${cause === "edited" ? " bg-accept-wash" : ""}`
    : change === "removed" ? `border-refuse-signal text-refuse ${slash}${cause === "edited" ? " bg-refuse-wash" : ""}`
      : "border-graphite text-ink";
  return `${markBox} ${line} ${tone}`;
}

/**
 * A row or role that is new since saved, or a row that no longer exists. Its name is
 * one hidden phrase: `sr-only` is absolutely positioned, so a split name would be
 * read with a break before its comma.
 */
function RowName({ change, children }: { change: "added" | "removed"; children: string }) {
  const said = `${children}, ${change === "added" ? "new" : "removed"} since saved`;
  if (change === "added") return <span title="New since saved"><span aria-hidden><span className="text-accept">+</span>{children}</span><span className="sr-only">{said}</span></span>;
  return <span title="Removed since saved"><span aria-hidden className="text-refuse line-through decoration-1">{children}</span><span className="sr-only">{said}</span></span>;
}

/** Held, held through an included role, or not held: the absent case stays quiet so the pattern of grants reads first. */
function Mark({ own, inherited, change }: { own: boolean; inherited: boolean; change?: CellChange }) {
  if (change) {
    const glyph = change.change === "removed" ? change.before.held === "inherited" ? inheritedGrant : directGrant : own ? directGrant : inheritedGrant;
    return <span aria-hidden data-mark={own ? "own" : inherited ? "inherited" : "none"} data-change={change.change} data-cause={change.cause}
      className={changeMarkClasses(change)}>{glyph}</span>;
  }
  if (own) return <span aria-hidden data-mark="own" className="font-semibold text-ink">{directGrant}</span>;
  if (inherited) return <span aria-hidden data-mark="inherited" className="text-graphite">{inheritedGrant}</span>;
  return <span aria-hidden data-mark="none" className="text-faint">·</span>;
}

/** What changed since saved, named only while something has. */
function SinceSaved({ changes, enumeration, inline }: { changes: RoleMatrixChanges; enumeration: string; inline?: boolean }) {
  const note = inline ? "cm-inline-role-note" : "mb-2 text-caption text-graphite";
  if (changes.status === "new") return <p className={note} data-matrix-since-saved="new">{enumeration} is new since saved.</p>;
  if (changes.status !== "compared") return null;
  // The legend explains cell marks only. A new or removed row or role names itself.
  const consequence = [...changes.cells.values()].some(({ cause, change }) => cause === "consequence" && change !== "kind");
  const marked = changes.added || changes.removed || changes.kind;
  if (!marked && !changes.removedRoles.length) return null;
  const sample = (glyph: string, change: CellChange["change"], cause: CellChange["cause"] = "edited") =>
    <span aria-hidden className={cause === "consequence" ? `${markBox} border-dashed border-graphite text-ink` : changeMarkClasses({ change, cause })}>{glyph}</span>;
  const entry = "inline-flex items-center gap-1";
  return <>
    {marked && <p className={`${note} flex flex-wrap items-center gap-x-3 gap-y-1`} data-matrix-since-saved="changed">
      <span>Since saved:</span>
      {changes.added && <span className={entry}>{sample(directGrant, "added")}Added</span>}
      {changes.removed && <span className={entry}>{sample(directGrant, "removed")}Removed</span>}
      {consequence && <span className={entry}>{sample(inheritedGrant, "kind", "consequence")}Through an included role</span>}
      {changes.kind && <span className={entry}>{sample(directGrant, "kind")}Held differently</span>}
    </p>}
    {changes.removedRoles.map(({ role, held: items }) => <p key={role} className={note} data-matrix-since-saved="removed-role">
      <span className="text-refuse line-through decoration-1">{role}</span> removed since saved{items.length ? `. It held ${items.join(", ")}.` : "."}
    </p>)}
  </>;
}
