import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronRight } from "lucide-react";
import { accessDirectives, type AccessModules, type readClientAccess, type SourceDirective } from "aws-studio/database/client-access";
import { parseRule } from "aws-studio/database/access-syntax";
import type { DeclaredSchema } from "../../shared/database";
import { Button } from "../ui/Button";
import { Select, Textarea, TextInput } from "../ui/FormControls";
import { setAccessRule } from "./access-authoring";
import { describeAuthoredRule } from "./access-inspector-summary";

type Target = SourceDirective["target"];
type Parsed = ReturnType<typeof readClientAccess>;

export interface AccessRuleUndo {
  readonly version: number;
  undo(): boolean;
}

interface StagedRule {
  readonly target: Target;
  readonly source: string;
  readonly args: string | null;
  readonly index?: number;
  readonly receipt: AccessRuleUndo | void;
}

interface Props {
  source: string;
  parsed: Parsed;
  modules?: AccessModules;
  target: Target;
  activeLine?: number;
  draftVersion?: number;
  validatedSchema?: DeclaredSchema;
  onApplySource: (source: string) => AccessRuleUndo | void;
}

function matches(a: Target, b: Target): boolean {
  switch (a.kind) {
    case "model": return b.kind === "model" && b.model === a.model;
    case "enum": return b.kind === "enum" && b.enumeration === a.enumeration;
    case "field": return b.kind === "field" && b.model === a.model && b.field === a.field;
    case "value": return b.kind === "value" && b.enumeration === a.enumeration && b.value === a.value;
  }
}

/** Common rules built from this declaration's actual Prisma keys and relations. */
function suggestions({ parsed, target, modules, validatedSchema }: Pick<Props, "parsed" | "target" | "modules" | "validatedSchema">, firstRule: boolean) {
  const options = new Map<string, string>();
  if (target.kind === "value") return new Map([
    ["protected", "Server-assigned value"], ["read", "Scoped read"], ["read, protected", "Scoped read and server-assigned value"],
  ]);
  if (target.kind === "enum") return options;
  const model = parsed.policy.models[target.model];
  if (!model) return options;
  const isField = target.kind === "field";
  if (isField) {
    options.set("readonly", "Read-only field");
    options.set("serverOnly", "Server-only field");
  }
  const principal = parsed.rows.userModel ?? modules?.principal ?? "User";
  const firstModelRule = target.kind === "model" && firstRule;
  // An ungoverned principal has no row policy yet. Its validated table still has a key.
  const schemaKey = firstModelRule ? validatedSchema?.tables.find((table) => table.model === principal)?.columns
    .filter((column) => column.primaryKey).map((column) => column.name) : undefined;
  const key = parsed.rows.models[principal]?.key ?? schemaKey;
  const identities = new Set<string>();
  if (target.model === principal && key?.length === 1) identities.add(key[0]!);
  for (const [name, relation] of Object.entries(model.fields)) {
    if (!relation.relation) continue;
    if (!relation.list && relation.type === principal && relation.local?.length === 1 && key?.length === 1 && relation.target?.[0] === key[0]) {
      identities.add(relation.local[0]!);
    }
    const related = parsed.graph.models[relation.type];
    if (!isField && !relation.list && related) options.set(`from: ${name}`, `Inherit access from ${name}`);
    if (!isField && parsed.rows.models[relation.type]) options.set(`read: ${name}.read`, `Allow readers of ${name}`);
    if (relation.list || !related?.enumeration) continue;
    for (const permission of Object.keys(parsed.policy.enums[related.enumeration]?.grants ?? {})) {
      const action = isField ? "write" : "update";
      options.set(`${action}: ${name}.${permission}`, `${isField ? "Write" : "Update"} with ${name}.${permission}`);
    }
  }
  for (const field of identities) {
    options.set(`read: isMe(${field})`, `Read when ${field} is me`);
    if (firstModelRule) options.set(`read, create: isMe(${field})`, `Own rows: read and create (${field})`);
  }
  return options;
}

export function AccessRuleForm(props: Props) {
  const { source, parsed, target, activeLine } = props;
  const [lastStage, setLastStage] = useState<StagedRule>();
  const configure = useRef<HTMLButtonElement>(null);
  const directives = useMemo(() => accessDirectives(source).filter((item) => matches(item.target, target)), [source, target]);
  if (target.kind === "field" && parsed.policy.models[target.model]?.fields[target.field]?.relation) return null;
  const clicked = directives.findIndex((item) => activeLine !== undefined && item.line <= activeLine && activeLine <= item.endLine);
  // The editor can normalize line endings when it accepts the shared draft.
  const staged = lastStage && matches(lastStage.target, target) &&
    (lastStage.source === source || lastStage.source.replaceAll("\r\n", "\n") === source.replaceAll("\r\n", "\n"))
    ? lastStage : undefined;
  let selected = clicked >= 0 ? clicked : directives.length === 1 ? 0 : -1;
  if (staged) {
    const args = staged.args;
    const stagedDirective = staged.index === undefined ? undefined : directives[staged.index];
    selected = args === null ? -1 : directives.map((item) => ruleArgs(item.args)).lastIndexOf(args);
    if (staged.index !== undefined && stagedDirective && ruleArgs(stagedDirective.args) === args) selected = staged.index;
  }
  const stageRule = (next: string, args: string | null, index?: number) => {
    const receipt = props.onApplySource(next);
    setLastStage({ target, source: next, args: args === null ? null : ruleArgs(args), index, receipt });
  };
  const receipt = staged?.receipt && staged.receipt.version === props.draftVersion ? staged.receipt : undefined;
  const undo = receipt && (() => {
    if (!receipt.undo()) return;
    setLastStage(undefined);
    window.requestAnimationFrame(() => configure.current?.focus());
  });
  // Also reset stale controls when another editor, such as the matrix, changed the rules.
  const key = JSON.stringify([target, selected, directives.map(({ args }) => args)]);
  return <section className="border-b border-rule px-4 py-2.5" data-ui="access-rule-form">
    <div role="status" className="sr-only">{undo ? "Applied to draft." : ""}</div>
    <RuleEditor key={key} {...props} directives={directives} selected={selected} staged={!!staged} stageRule={stageRule}
      configure={configure} undo={undo} />
  </section>;
}

const ruleArgs = (args: string) => args.trim().replace(/\s+/g, " ");
const customExpressionOption = "custom-expression";

function RuleEditor({ source, parsed, modules, target, validatedSchema, directives, selected, staged, stageRule, configure, undo }: Omit<Props, "onApplySource"> & {
  directives: SourceDirective[];
  selected: number;
  staged: boolean;
  stageRule: (source: string, args: string | null, index?: number) => void;
  configure: RefObject<HTMLButtonElement | null>;
  undo?: () => void;
}) {
  const [index, setIndex] = useState(selected);
  const current = directives[index];
  const [text, setText] = useState(current?.args.trim() ?? "");
  const [permissionName, setPermissionName] = useState("");
  const [removing, setRemoving] = useState(false);
  const [editingExpression, setEditingExpression] = useState(false);
  const [open, setOpen] = useState(!staged && target.kind !== "enum" && directives.length === 0);
  const suggestionsId = useId();
  const expressionInput = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (staged) configure.current?.focus();
  }, [staged, configure]);
  const firstRule = directives.length === 0;
  const options = useMemo(() => suggestions({ parsed, target, modules, validatedSchema }, firstRule),
    [parsed, target, modules, validatedSchema, firstRule]);
  const firstFieldWithPresets = target.kind === "field" && firstRule && options.size > 0;
  const newPermission = target.kind === "enum" && !current;
  const rule = newPermission ? permissionName && `${permissionName}: []` : text.trim();
  const changed = removing || (!!rule && rule !== current?.args.trim());
  const proposed = useMemo(() => changed ? setAccessRule(source, target, current, removing ? null : rule, modules) : undefined,
    [source, target, current, changed, rule, removing, modules]);
  const pendingOutcome = proposed && !proposed.problem && !removing ? describeAuthoredRule(parseRule(rule, target.kind)) : undefined;
  const choose = (next: number) => {
    setIndex(next);
    setText(directives[next]?.args.trim() ?? "");
    setRemoving(false);
    setPermissionName("");
  };
  const apply = () => {
    if (!proposed || proposed.problem) return;
    const inline = directives.findIndex((item) => item.inline);
    // A new rule precedes any inline rule on the declaration.
    const nextIndex = current ? index : inline < 0 ? directives.length : inline;
    stageRule(proposed.source, removing ? null : rule, removing ? undefined : nextIndex);
  };
  return <>
    {(!open || directives.length === 1) && current?.rule && <p data-ui="access-rule-outcome" className="mb-1 wrap-anywhere text-label">{describeAuthoredRule(current.rule)}</p>}
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <button ref={configure} type="button" className="flex min-h-6 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-label font-medium text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} aria-hidden className={open ? "rotate-90" : ""} />Configure access
      </button>
      {!open && undo && <div className="flex flex-wrap items-center gap-x-2 text-caption text-graphite">
        <span aria-hidden="true">Applied to draft.</span>
        <Button type="button" variant="link" className="min-h-6 min-w-6" onClick={undo}>Undo</Button>
      </div>}
    </div>
    {open && <div className="mt-3 grid gap-2.5 text-caption">
      {directives.length === 1 && <div className="flex flex-wrap items-center gap-x-2">
        {!current && <span className="font-medium">New rule</span>}
        <Button type="button" variant="link" className="min-h-6" onClick={() => choose(current ? -1 : 0)}>
          {current ? "Add a rule" : "Edit existing rule"}
        </Button>
      </div>}
      {directives.length > 1 && <label className="grid min-w-0 gap-1">Rule
        <Select value={current ? index : -1} onChange={(e) => choose(Number(e.target.value))}>
          <option value={-1}>Add a rule</option>
          {directives.map((item, i) => <option key={item.line} value={i}>{item.rule ? describeAuthoredRule(item.rule) : `Rule on line ${item.line}`}</option>)}
        </Select>
      </label>}
      {!removing && (newPermission ? <label className="grid gap-1">Permission name
        <TextInput value={permissionName} placeholder="approveNotes" onChange={(e) => setPermissionName(e.target.value)} />
        <span className="text-graphite">Select its holders in the matrix after adding it.</span>
      </label> : <>
        {options.size > 0 && <div className="grid gap-1">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={suggestionsId}>Suggested rules</label>
            {firstFieldWithPresets && !editingExpression && options.has(text) && <Button type="button" variant="link" className="min-h-6" onClick={() => {
              setEditingExpression(true);
              window.requestAnimationFrame(() => expressionInput.current?.focus());
            }}>Edit expression</Button>}
          </div>
          <Select id={suggestionsId} value={editingExpression ? customExpressionOption : options.has(text) ? text : ""} onChange={(event) => {
            const choice = event.target.value;
            setEditingExpression(choice === customExpressionOption);
            if (choice !== customExpressionOption) setText(choice);
          }}>
            <option value="" disabled>{firstFieldWithPresets ? "Choose or write a rule" : "Choose a rule"}</option>
            {[...options].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {firstFieldWithPresets && <option value={customExpressionOption}>Custom expression</option>}
          </Select>
        </div>}
        {(!firstFieldWithPresets || editingExpression) && <label className="grid gap-1">Access expression
          <Textarea ref={expressionInput} spellCheck={false} value={text} rows={2} className="font-mono" onChange={(e) => setText(e.target.value)} />
        </label>}
      </>)}
      {proposed?.problem && <p role="status" className="text-refuse">{proposed.problem}</p>}
      {pendingOutcome && <p data-ui="access-rule-outcome" className="wrap-anywhere text-label">{pendingOutcome}</p>}
      <div className="flex items-center justify-between gap-2">
        {current ? <Button variant="link" className="min-h-6" tone={removing ? undefined : "danger"} onClick={() => setRemoving(!removing)}>
          {removing ? "Keep rule" : "Remove rule"}
        </Button> : <span />}
        <Button size="compact" variant="primary" tone={removing ? "danger" : undefined} disabled={!proposed || !!proposed.problem} onClick={apply}>
          {removing ? "Remove from draft" : "Apply to draft"}
        </Button>
      </div>
    </div>}
  </>;
}
