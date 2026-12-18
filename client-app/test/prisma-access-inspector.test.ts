import assert from "./support/assert";
import { withUiWaits } from "./support/ui-harness";
import { createRequire } from "node:module";
import { after, afterEach, before, test } from "node:test";
import { createElement, useState } from "react";
import { accessFixture } from "./support/access-fixture";
const modules = undefined;
import { accessDirectives, readClientAccess } from "aws-studio/database/client-access";
import { parseRule, type Placement } from "aws-studio/database/access-syntax";
import { PrismaAccessInspector, type PrismaAccessInspectorProps } from "../src/views/PrismaAccessInspector";
import { personas, sampleReadAccess, sampleReadFields } from "../src/views/access-lens";
import { describeAuthoredRule } from "../src/views/access-inspector-summary";
import { placeAccessPopup } from "../src/views/access-presentation";

const source = accessFixture;
const parsed = readClientAccess(source, modules);
const require = createRequire(import.meta.url);
let ui: typeof import("@testing-library/react");
let dom: { window: Window & typeof globalThis };

before(() => {
  const { JSDOM } = require("jsdom");
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
  for (const name of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "MutationObserver"] as const) {
    Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  }
  ui = withUiWaits(require("@testing-library/react"));
});
afterEach(() => ui.cleanup());
after(() => dom.window.close());

function panel(line: number, props: Partial<PrismaAccessInspectorProps> = {}) {
  return ui.render(createElement(PrismaAccessInspector, {
    source, parsed, line, onNavigate: () => {}, onClose: () => {}, ...props,
  }));
}

test("popup placement reserves an unobstructed slot inside the viewport", () => {
  const mobile = { left: 0, top: 0, width: 320, height: 640 };
  const desktop = { left: 25, top: 40, width: 1512, height: 945 };
  assert.deepEqual(placeAccessPopup({ left: 30, right: 112, top: 467, bottom: 485 }, mobile, { width: 296, height: 538 }),
    { left: 12, top: 12, maxHeight: 447 });
  assert.deepEqual(placeAccessPopup({ left: 700, right: 820, top: 460, bottom: 500 }, desktop, { width: 448, height: 560 }),
    { left: 828, top: 413, maxHeight: 560 });
  assert.deepEqual(placeAccessPopup({ left: 920, right: 1440, top: 80, bottom: 108 }, desktop, { width: 448, height: 320 }),
    { left: 920, top: 116, maxHeight: 793.8 });
  assert.deepEqual(placeAccessPopup({ left: 104, top: 500, bottom: 520 }, mobile, { width: 296, height: 260 }),
    { left: 12, top: 232, maxHeight: 260 });
});

test("a replaced access opener matches only its own editor, rule, and source line", async () => {
  const { findAccessOpener } = await import("../src/views/access-decorations");
  const root = document.createElement("div");
  const origin = document.createElement("button");
  origin.className = "cm-access-pill";
  origin.setAttribute("aria-label", "Access for Task: from: project");
  origin.dataset.accessTarget = "Task";
  origin.dataset.accessLine = "14";
  const widget = (line: string, label: string) => {
    const button = origin.cloneNode() as HTMLButtonElement;
    button.dataset.accessLine = line;
    button.setAttribute("aria-label", label);
    root.append(button);
    return button;
  };

  root.append(origin);
  assert.equal(findAccessOpener(root, origin), origin);
  origin.remove();
  widget("13", "Access for Task: from: project");
  widget("14", "Access for Task: deny read: archived");
  assert.equal(findAccessOpener(root, origin), undefined);
  const replacement = widget("14", "Access for Task: from: project");
  assert.equal(findAccessOpener(root, origin), replacement);
  assert.equal(findAccessOpener(document.createElement("div"), origin), undefined);
});

test("rule outcomes describe the authored audience, restrictions, and values", () => {
  const cases: readonly [Placement, string, string][] = [
    ["model", "read, create: isMe(ownerId)", "Users can read and create when ownerId matches the signed-in user’s key."],
    ["model", "deny read: confidential == true && !seeConfidential", "Users can’t read when confidential and the user lacks seeConfidential."],
    ["model", "deny read: !(seeConfidential || createProject)", "Users can’t read when this condition is false (the user has seeConfidential or the user has createProject)."],
    ["model", "from: project, only: [read, delete]", "Access follows the related project row. Limits role actions to read and delete."],
    ["field", "read: isMe(ownerId), readonly", "Users can read when ownerId matches the signed-in user’s key. Clients can’t set this field."],
    ["field", "serverOnly", "The field stays on the server."],
    ["field", "PENDING -> ACCEPTED | DECLINED: email == auth.email", "Allows a change from PENDING to ACCEPTED or DECLINED when email matches the signed-in user’s email."],
    ["enum", "inviteMembers: [OWNER, ADMIN]", "Grants inviteMembers to OWNER and ADMIN."],
    ["value", "...CONTRIBUTOR, protected", "Inherits grants from CONTRIBUTOR. Clients can’t assign or replace this value."],
    ["value", "", "This rule grants no actions or permissions."],
  ];
  for (const [placement, rule, expected] of cases) {
    assert.equal(describeAuthoredRule(parseRule(rule, placement)), expected);
  }
});

test("an existing rule leads with its outcome and keeps its expression available to edit", () => {
  const line = parsed.index.enums.ProjectRole!.values.OWNER!;
  const mounted = panel(line, { activeLine: line, onApplySource: () => {} });
  const configure = mounted.getByRole("button", { name: "Configure access" });
  assert.equal(configure.getAttribute("aria-expanded"), "false");
  assert.ok(mounted.getByText("Clients can’t assign or replace this value."));
  assert.equal(mounted.queryByLabelText("Access expression"), null);
  ui.fireEvent.click(configure);
  assert.equal(configure.getAttribute("aria-expanded"), "true");
  assert.equal((mounted.getByLabelText("Access expression") as HTMLTextAreaElement).value, "protected");
  assert.ok(mounted.getByText("Clients can’t assign or replace this value."));
  assert.equal(mounted.queryByRole("combobox", { name: /^Rule$/ }), null);
  ui.fireEvent.click(mounted.getByRole("button", { name: "Add a rule" }));
  assert.ok(mounted.getByText("New rule"));
  assert.equal((mounted.getByLabelText("Access expression") as HTMLTextAreaElement).value, "");
  ui.fireEvent.click(mounted.getByRole("button", { name: "Edit existing rule" }));
  assert.equal(mounted.queryByText("New rule"), null);
  assert.equal((mounted.getByLabelText("Access expression") as HTMLTextAreaElement).value, "protected");
});

test("a model's first rule offers separate owner read and read-and-create presets", () => {
  const initial = source.replace("/// @access(read: isMe(ownerId))\nmodel Note", "model Note");
  const access = readClientAccess(initial, modules);
  const expected = initial.replace("model Note", "/// @access(read, create: isMe(ownerId))\nmodel Note");
  const staged: string[] = [];
  const mounted = panel(access.index.models.Note!.line, { source: initial, parsed: access,
    onApplySource: (next) => { staged.push(next); } });
  const presets = mounted.getByLabelText("Suggested rules");
  assert.ok(mounted.getByRole("option", { name: "Read when ownerId is me" }));
  assert.ok(mounted.getByRole("option", { name: "Own rows: read and create (ownerId)" }));
  ui.fireEvent.change(presets, { target: { value: "read, create: isMe(ownerId)" } });
  assert.ok(mounted.getByText("Users can read and create when ownerId matches the signed-in user’s key."));
  assert.deepEqual(staged, []);
  ui.fireEvent.click(mounted.getByRole("button", { name: "Apply to draft" }));
  assert.deepEqual(staged, [expected]);
});

test("a first field preset keeps the expression available to customize before applying", () => {
  const line = parsed.index.models.Note!.fields.name!;
  const staged: string[] = [];
  const mounted = panel(line, { onApplySource: (next) => { staged.push(next); } });
  const presets = mounted.getByLabelText("Suggested rules");
  const apply = mounted.getByRole("button", { name: "Apply to draft" }) as HTMLButtonElement;
  assert.ok(mounted.getByRole("option", { name: "Choose or write a rule" }));
  assert.equal(mounted.queryByLabelText("Access expression"), null);
  assert.equal(mounted.queryByRole("button", { name: "Edit expression" }), null);
  assert.ok(apply.disabled);

  ui.fireEvent.change(presets, { target: { value: "readonly" } });
  assert.equal(mounted.queryByLabelText("Access expression"), null);
  assert.ok(mounted.getByText("Clients can’t set this field."));
  assert.ok(!apply.disabled);
  assert.deepEqual(staged, []);

  ui.fireEvent.click(mounted.getByRole("button", { name: "Edit expression" }));
  const expression = mounted.getByLabelText("Access expression") as HTMLTextAreaElement;
  assert.equal(expression.value, "readonly");
  ui.fireEvent.change(expression, { target: { value: "serverOnly" } });
  assert.ok(mounted.getByText("The field stays on the server."));
  ui.fireEvent.click(apply);
  assert.deepEqual(staged, [source.replace("  name String\n", "  name String /// @access(serverOnly)\n")]);
});

test("the confirmed draft selects the staged rule and offers Undo for only its revision", () => {
  const line = parsed.index.models.Project!.line;
  const deny = accessDirectives(source).find(({ target, rule }) => target.kind === "model" && target.model === "Project" && rule?.kind === "deny")!;
  const expression = "command reviseProjectDraft, update(title): createProject && status == DRAFT";
  let next = "";
  const onApplySource = (value: string) => {
    next = value;
    return { version: 8, undo: () => true };
  };
  const mounted = panel(line, { activeLine: deny.line, draftVersion: 7, onApplySource });
  ui.fireEvent.click(mounted.getByRole("button", { name: "Configure access" }));
  ui.fireEvent.change(mounted.getByLabelText("Rule"), { target: { value: "-1" } });
  ui.fireEvent.change(mounted.getByLabelText("Access expression"), { target: { value: expression } });
  ui.fireEvent.click(mounted.getByRole("button", { name: "Apply to draft" }));
  assert.equal((mounted.getByLabelText("Access expression") as HTMLTextAreaElement).value, expression);
  assert.ok(next.includes(`@access(${expression})`));
  assert.equal(mounted.queryByRole("button", { name: "Undo" }), null);

  const nextParsed = readClientAccess(next, modules);
  const nextLine = nextParsed.index.models.Project!.line;
  const applied = {
    source: next, parsed: nextParsed, line: nextLine, activeLine: nextLine + deny.line - line,
    onApplySource, onNavigate: () => {}, onClose: () => {},
  };
  mounted.rerender(createElement(PrismaAccessInspector, { ...applied, draftVersion: 8 }));

  assert.equal(mounted.queryByLabelText("Access expression"), null);
  assert.match(mounted.container.querySelector('[data-ui="access-rule-outcome"]')?.textContent ?? "", /^reviseProjectDraft can edit title/);
  assert.equal(document.activeElement, mounted.getByRole("button", { name: "Configure access" }));
  assert.ok(mounted.getByRole("button", { name: "Undo" }));
  assert.equal(mounted.getByRole("status").textContent, "Applied to draft.");
  mounted.rerender(createElement(PrismaAccessInspector, { ...applied, draftVersion: 9 }));
  assert.equal(mounted.queryByRole("button", { name: "Undo" }), null);
  assert.equal(mounted.getByRole("status").textContent, "");
});

test("keeping a rule leaves the draft unchanged and explicit removal stages the source once", () => {
  const protectedSource = source.replace("  name String\n", "  name String /// @access(readonly)\n");
  const protectedAccess = readClientAccess(protectedSource, modules);
  const line = protectedAccess.index.models.Note!.fields.name!;
  const staged: string[] = [];
  const mounted = ui.render(createElement(PrismaAccessInspector, {
    source: protectedSource, parsed: protectedAccess, line, activeLine: line,
    onApplySource: (next) => { staged.push(next); }, onNavigate: () => {}, onClose: () => {},
  }));
  ui.fireEvent.click(mounted.getByRole("button", { name: "Configure access" }));
  const remove = mounted.getByRole("button", { name: /^Remove rule$/ });
  assert.equal(mounted.queryByRole("button", { name: /^Remove from draft$/ }), null);
  ui.fireEvent.click(remove);
  assert.ok(mounted.getByRole("button", { name: /^Remove from draft$/ }));
  assert.deepEqual(staged, []);
  ui.fireEvent.click(mounted.getByRole("button", { name: "Keep rule" }));
  assert.equal((mounted.getByLabelText("Access expression") as HTMLTextAreaElement).value, "readonly");
  assert.deepEqual(staged, []);
  ui.fireEvent.click(remove);
  ui.fireEvent.click(mounted.getByRole("button", { name: /^Remove from draft$/ }));
  assert.deepEqual(staged, [source]);
});


test("a scope model traces its path to exact declarations and shows the deny rule it inherits", () => {
  assert.deepEqual(parsed.problems, []);
  const opened: number[] = [];
  const mounted = panel(parsed.graph.provenance.models.ProjectFile!.line, {
    exposure: { status: "available", typesByModel: {} },
    onNavigate: (line) => opened.push(line),
  });
  assert.ok(mounted.getByRole("heading", { name: "ProjectFile" }));
  assert.ok(mounted.getByText("Access · In a role scope"));
  const path = ui.within(mounted.getByRole("list", { name: "Access path" }));
  assert.deepEqual(path.getAllByRole("listitem").map((item) => item.textContent), ["ProjectFile", "Project", "Team"]);
  ui.fireEvent.click(path.getByRole("button", { name: "Project" }));
  assert.deepEqual(opened, [parsed.graph.provenance.models.Project!.line]);
  assert.ok(mounted.getByText("Deny always wins"));
  const outcome = "Users can’t read when status is DRAFT and the user lacks createProject.";
  assert.equal(mounted.getAllByText(outcome).length, 1);
  const inherited = mounted.getByText("Inherited from", { exact: false });
  assert.equal(inherited.textContent, "Inherited from Project");
  const denyLine = accessDirectives(source).find(({ rule }) => rule?.kind === "deny")!.line;
  ui.fireEvent.click(mounted.getByRole("button", { name: `Show line ${denyLine} in source` }));
  assert.deepEqual(opened, [parsed.graph.provenance.models.Project!.line, denyLine]);
  assert.ok(mounted.getByText("No registered GraphQL table type"));
  assert.ok(mounted.getByText("Role actions here · Read only"));
});

test("a plain inherited scope names its relation and links the exact written rule beside the path", () => {
  const opened: number[] = [];
  const line = parsed.graph.provenance.models.ProjectFile!.line;
  const field = panel(parsed.index.models.ProjectFile!.fields.projectId!, { onEditSource: (target) => opened.push(target) });
  const path = field.getByRole("list", { name: "Access path" });
  const link = field.getByRole("button", { name: `Show line ${line} in source` });
  assert.equal(link.previousElementSibling?.textContent, "via project");
  assert.equal(link.textContent, `Line ${line}`);
  assert.equal(link.parentElement?.previousElementSibling, path);
  assert.equal(ui.within(path).queryByRole("button", { name: "ProjectFile" }), null);
  assert.equal(field.queryByText("from: project"), null);
  ui.fireEvent.click(link);
  assert.deepEqual(opened, [line]);
  assert.equal(source.split("\n")[line - 1]!.trim(), "/// @access(from: project)");
  field.unmount();

  const capped = panel(parsed.index.models.Project!.line);
  assert.ok([...capped.container.querySelectorAll("[data-ui=access-code]")].some((rule) => rule.textContent === "from: team, only: [read]"));
});

test("a role scope states the membership condition with its enum and membership source actions", () => {
  const destinations: number[] = [];
  const view = panel(parsed.index.models.ProjectFile!.line, { onNavigate: (line) => destinations.push(line) });
  const role = view.getByRole("button", { name: "ProjectRole" });
  const membership = view.getByRole("button", { name: "TeamMember" });
  assert.equal(role.closest("p")?.textContent, "Your ProjectRole comes from TeamMember when membershipStatus is ACTIVE.");
  assert.equal(role.closest("p"), membership.closest("p"));
  ui.fireEvent.click(role);
  ui.fireEvent.click(membership);
  assert.deepEqual(destinations, [parsed.index.enums.ProjectRole!.line, parsed.index.models.TeamMember!.line]);
  view.unmount();

  const unfiltered = source.replace(" && membershipStatus == ACTIVE].role", "].role");
  const unfilteredAccess = readClientAccess(unfiltered);
  assert.deepEqual(unfilteredAccess.problems, []);
  const withoutCondition = panel(unfilteredAccess.index.models.ProjectFile!.line, { source: unfiltered, parsed: unfilteredAccess });
  assert.equal(withoutCondition.getByRole("button", { name: "ProjectRole" }).closest("p")?.textContent, "Your ProjectRole comes from TeamMember.");
});

test("a direct denial replaces both raw copies with one effective outcome and source jump", () => {
  const denyLine = accessDirectives(source).find(({ rule }) => rule?.kind === "deny")!.line;
  const opened: number[] = [];
  const mounted = panel(parsed.index.models.Project!.line, { onEditSource: (line) => opened.push(line) });
  assert.equal(mounted.getAllByText("Users can’t read when status is DRAFT and the user lacks createProject.").length, 1);
  assert.ok([...mounted.container.querySelectorAll("[data-ui=access-code]")].every((code) => code.textContent !== "deny read: status == DRAFT && !createProject"));
  assert.equal(mounted.queryByText("Inherited from", { exact: false }), null);
  ui.fireEvent.click(mounted.getByRole("button", { name: `Show line ${denyLine} in source` }));
  assert.deepEqual(opened, [denyLine]);
});

test("the inherited sample evaluates the project status for the selected role with the runtime", async () => {
  const choices = personas(parsed);
  const reviewer = choices.find(({ persona }) => persona.kind === "role" && persona.role === "REVIEWER")!.persona;
  const admin = choices.find(({ persona }) => persona.kind === "role" && persona.role === "ADMIN")!.persona;
  assert.deepEqual(sampleReadFields(parsed, "ProjectFile").map(({ model, field }) => `${model}.${field}`), ["Project.status"]);
  assert.deepEqual(await sampleReadAccess(parsed, "ProjectFile", reviewer, { Project: { status: "DRAFT" } }), {
    allowed: false, reason: "Project’s deny rule hides this sample.",
  });
  assert.deepEqual(await sampleReadAccess(parsed, "ProjectFile", reviewer, { Project: { status: "ACTIVE" } }), { allowed: true });
  assert.deepEqual(await sampleReadAccess(parsed, "ProjectFile", admin, { Project: { status: "DRAFT" } }), { allowed: true });
  assert.deepEqual(await sampleReadAccess(parsed, "ProjectFile", { kind: "stranger" }, { Project: { status: "DRAFT" } }), {
    allowed: false, reason: "Team’s row access rule rejected this sample.",
  });
});

test("a field of a scope model shows its commands and the effective exclusion", () => {
  const jumps: number[] = [];
  const mounted = panel(parsed.index.models.Project!.fields.title!, {
    exposure: { status: "available", typesByModel: { Project: ["ProjectDraft"] } },
    onEditSource: line => jumps.push(line),
  });
  assert.ok(mounted.getByRole("heading", { name: "Project.title" }));
  assert.ok(mounted.getByText("Role actions here · Read only"));
  assert.equal(mounted.queryByText(/GraphQL types/), null);
  const command = mounted.getByRole("button", { name: "saveProjectDraft" });
  assert.match(command.closest("li")!.textContent!, /createProject.*status is DRAFT.*title/);
  ui.fireEvent.click(command);
  assert.match(source.split("\n")[jumps[0]! - 1]!, /command saveProjectDraft, update\(title/);
  const outcome = mounted.getByText("Users can’t read when status is DRAFT and the user lacks createProject.");
  const fieldSource = mounted.getByRole("button", { name: "Show field declaration" });
  assert.ok(outcome.compareDocumentPosition(fieldSource) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
});

test("a model with rules shows who sees its rows, its rules as written and its writes", () => {
  const jumps: number[] = [];
  const mounted = panel(parsed.index.models.TeamInvitation!.line, { onEditSource: (line) => jumps.push(line) });
  assert.ok(mounted.getByText("Access · Rules"));
  const readers = mounted.getByRole("list", { name: "Who sees rows" });
  assert.deepEqual(ui.within(readers).getAllByRole("listitem").map((item) => item.textContent), ["The user whose email it is", "inviteMembers of the related Team"]);
  const rules = [...readers.closest("section")!.querySelectorAll("[data-ui=access-code]")].map((code) => code.textContent);
  assert.deepEqual(rules, ["read: email == auth.email || team.inviteMembers", "create: team.inviteMembers && email != auth.email"]);
  assert.match(mounted.getByText("Create").nextElementSibling!.textContent!, /inviteMembers.*excluding the row’s owner/);
  ui.fireEvent.click(mounted.getAllByRole("button", { name: /^Show line \d+ in source$/ })[0]!);
  assert.equal(source.split("\n")[jumps[0]! - 1]!.trim(), "/// @access(read: email == auth.email || team.inviteMembers)");
  mounted.unmount();

  const status = panel(parsed.index.models.TeamInvitation!.fields.status!);
  assert.deepEqual([...status.container.querySelectorAll("[data-ui=access-code]")].map((code) => code.textContent), [
    "PENDING -> ACCEPTED | DECLINED: email == auth.email", "PENDING -> REVOKED: team.inviteMembers", ...rules,
  ]);
});

test("the permission matrix grants each role independently and links to the declaration", () => {
  const changes: string[] = [];
  const jumps: number[] = [];
  const enumeration = parsed.index.enums.ProjectRole!;
  const mounted = panel(enumeration.line, { modules, onApplySource: (next) => { changes.push(next); }, onNavigate: (line) => jumps.push(line) });
  assert.ok(mounted.getByText("Role permissions"));
  assert.deepEqual(mounted.getAllByRole("rowheader").map((header) => header.textContent), [
    "read", "manageTeam", "inviteMembers", "changeMemberRoles", "removeMembers", "createProject", "createChange",
    "acceptChange", "answerQuestion", "setTaskStatus", "markReviewed", "uploadFiles",
  ]);
  const own = mounted.getByRole("button", { name: "REVIEWER holds acceptChange. Toggle" });
  const manager = mounted.getByRole("button", { name: "MANAGER holds acceptChange. Toggle" });
  const none = mounted.getByRole("button", { name: "CONTRIBUTOR does not hold acceptChange. Toggle" });
  assert.equal(manager.getAttribute("aria-pressed"), "true");
  own.focus();
  ui.fireEvent.keyDown(own, { key: "ArrowRight" });
  assert.equal(document.activeElement, none);
  ui.fireEvent.click(none);
  assert.equal(changes.length, 1);
  const changed = changes[0]!.split("\n").filter((line, index) => line !== source.split("\n")[index]);
  assert.deepEqual(changed, ["/// @access(acceptChange: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR])"]);
  assert.deepEqual(readClientAccess(changes[0]!, modules).policy.enums.ProjectRole!.grants.acceptChange, ["OWNER", "ADMIN", "MANAGER", "REVIEWER", "CONTRIBUTOR"]);
  ui.fireEvent.click(ui.within(mounted.getByRole("table")).getByRole("button", { name: "OWNER" }));
  assert.deepEqual(jumps, [enumeration.values.OWNER!]);
  assert.match(source.split("\n")[jumps[0]! - 1]!, /^\s*OWNER\b.*@access\(protected\)/);
  ui.fireEvent.click(mounted.getByRole("button", { name: /^acceptChange$/ }));
  assert.match(source.split("\n")[jumps.at(-1)! - 1]!, /@access\(acceptChange: \[OWNER, ADMIN, MANAGER, REVIEWER\]\)/);
  // read is a row like any ability: its header links to the row, and a cell edits that row's list.
  ui.fireEvent.click(mounted.getByRole("button", { name: /^read$/ }));
  assert.equal(source.split("\n")[jumps.at(-1)! - 1], "/// @access(read: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR, READONLY])");
  ui.fireEvent.click(mounted.getByRole("button", { name: "READONLY holds read. Toggle" }));
  assert.deepEqual(changes.at(-1)!.split("\n").filter((line, index) => line !== source.split("\n")[index]),
    ["/// @access(read: [OWNER, ADMIN, MANAGER, REVIEWER, CONTRIBUTOR])"]);
  assert.match(mounted.getByText(/Clients never assign or replace/).textContent!, /OWNER.*protected/);
  ui.fireEvent.click(mounted.getByRole("button", { name: "TeamMember.role" }));
  assert.deepEqual(jumps.at(-1), parsed.index.models.TeamMember!.fields.role!);
});

test("the matrix distinguishes direct and inherited grants and names their source", () => {
  const withInheritance = source.replace('  REVIEWER    = "REVIEWER"', '  REVIEWER    = "REVIEWER" /// @access(delete)')
    .replace('  READONLY    = "READONLY"', '  READONLY    = "READONLY" /// @access(...REVIEWER)');
  const policy = readClientAccess(withInheritance, modules);
  assert.deepEqual(policy.problems, []);
  const line = policy.index.enums.ProjectRole!.line;
  const changes: string[] = [];
  const mounted = panel(line, { source: withInheritance, parsed: policy, onApplySource: (next) => { changes.push(next); } });
  const direct = mounted.getByRole("button", { name: "REVIEWER holds delete. Toggle" });
  const inherited = mounted.getByRole("button", { name: "READONLY holds delete from REVIEWER" });
  assert.equal(direct.textContent, "✓");
  assert.equal(inherited.textContent, "↳");
  assert.equal(inherited.getAttribute("aria-disabled"), "true");
  ui.fireEvent.click(inherited);
  assert.deepEqual(changes, []);
  mounted.unmount();

  const readOnly = panel(line, { source: withInheritance, parsed: policy });
  assert.ok(readOnly.getByText("READONLY holds delete from REVIEWER"));
});

function editableRolePanel(initial: string, saved?: string) {
  const changes: string[] = [];
  const savedAccess = saved === undefined ? undefined : { parsed: readClientAccess(saved, modules), directives: accessDirectives(saved) };
  function Inspector() {
    const [draft, setDraft] = useState(initial);
    const policy = readClientAccess(draft, modules);
    return createElement(PrismaAccessInspector, {
      source: draft, parsed: policy, line: policy.index.enums.AuditRole!.line, savedAccess,
      onNavigate: () => {}, onClose: () => {},
      onApplySource(next) {
        changes.push(next);
        setDraft(next);
        return { version: changes.length, undo: () => false };
      },
    });
  }
  return { mounted: ui.render(createElement(Inspector)), changes };
}

for (const [direction, permission, replacement] of [
  ["next", "/// @access(reviewNotes: [OWNER])\n", "MANAGER does not hold reviewNotes. Toggle"],
  ["previous", "", "MANAGER holds read from VIEWER"],
] as const) {
  test(`removing a permission row focuses the same role in the ${direction} remaining row`, () => {
    const initial = `// use prisma-8
${permission}enum AuditRole {
  /// @access(...MANAGER)
  OWNER = "OWNER"
  /// @access(...VIEWER, delete)
  MANAGER = "MANAGER"
  /// @access(read)
  VIEWER = "VIEWER"
}
model User {
  id String @id
}
`;
    const { mounted, changes } = editableRolePanel(initial);
    const grant = mounted.getByRole("button", { name: "MANAGER holds delete. Toggle" });
    ui.act(() => grant.focus());
    assert.equal(document.activeElement, grant);
    ui.fireEvent.click(grant);

    assert.deepEqual(changes, [initial.replace("...VIEWER, delete", "...VIEWER")]);
    assert.equal(mounted.queryByRole("rowheader", { name: "delete" }), null);
    const next = mounted.getByRole("button", { name: replacement });
    assert.equal(document.activeElement, next);
    assert.deepEqual([...mounted.container.querySelectorAll('[data-ladder-cell][tabindex="0"]')], [next]);
  });
}

const auditRoles = `// use prisma-8
enum AuditRole {
  /// @access(...MANAGER)
  OWNER = "OWNER"
  /// @access(...VIEWER, delete)
  MANAGER = "MANAGER"
  /// @access(read)
  VIEWER = "VIEWER"
}
model User {
  id String @id
}
`;
const marks = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-change]")]
  .map((mark) => `${mark.closest("[data-role-matrix-grant]")?.getAttribute("data-role-matrix-grant")} ${mark.dataset.change} ${mark.dataset.cause}`).sort();

test("against the saved contract, a removed grant keeps its row, names what was lost and shows its consequence", () => {
  const { mounted, changes } = editableRolePanel(auditRoles, auditRoles);
  assert.equal(mounted.container.querySelector("[data-matrix-since-saved]"), null, "no legend entries until something changes");
  const grant = mounted.getByRole("button", { name: "MANAGER holds delete. Toggle" });
  ui.act(() => grant.focus());
  ui.fireEvent.click(grant);

  assert.deepEqual(changes, [auditRoles.replace("...VIEWER, delete", "...VIEWER")]);
  assert.ok(mounted.getByRole("rowheader", { name: "delete, removed since saved" }), "the removed row stays where it was");
  const edited = mounted.getByRole("button", { name: "MANAGER delete: removed since saved, was a direct grant. Toggle" });
  assert.equal(document.activeElement, edited);
  assert.ok(mounted.getByRole("button", { name: "OWNER delete: removed since saved, was inherited from MANAGER. Toggle" }));
  assert.deepEqual(marks(mounted.container), ["delete:MANAGER removed edited", "delete:OWNER removed consequence"]);
  const legend = mounted.container.querySelector("[data-matrix-since-saved=changed]")!.textContent!;
  assert.match(legend, /Since saved:.*Removed.*Through an included role/);
  assert.doesNotMatch(legend, /Added/);

  // Toggling back restores the saved bytes, and every mark and legend entry goes.
  ui.fireEvent.click(edited);
  assert.equal(changes.at(-1), auditRoles);
  assert.deepEqual(marks(mounted.container), []);
  assert.equal(mounted.container.querySelector("[data-matrix-since-saved]"), null);
  assert.ok(mounted.getByRole("button", { name: "MANAGER holds delete. Toggle" }));
});

test("against the saved contract, an added grant is marked and a grant now held another way is quieter", () => {
  const { mounted } = editableRolePanel(auditRoles, auditRoles);
  ui.fireEvent.click(mounted.getByRole("button", { name: "VIEWER does not hold delete. Toggle" }));
  assert.ok(mounted.getByRole("button", { name: "VIEWER delete: added since saved, direct grant. Toggle" }));
  assert.deepEqual(marks(mounted.container), ["delete:VIEWER added edited"]);
  assert.match(mounted.container.querySelector("[data-matrix-since-saved=changed]")!.textContent!, /Added/);

  // MANAGER still holds delete, now through VIEWER: the same access, held differently.
  ui.fireEvent.click(mounted.getByRole("button", { name: "MANAGER holds delete. Toggle" }));
  assert.ok(mounted.getByRole("button", { name: "MANAGER delete: now inherited from VIEWER, was a direct grant" }));
  assert.deepEqual(marks(mounted.container), ["delete:MANAGER kind edited", "delete:VIEWER added edited"]);
  assert.match(mounted.container.querySelector("[data-matrix-since-saved=changed]")!.textContent!, /Held differently/);
});

test("against the saved contract, a role deleted from the enum is named with what it held and adds no cell legend", () => {
  const withGuest = auditRoles.replace('  VIEWER = "VIEWER"\n', '  VIEWER = "VIEWER"\n  /// @access(read)\n  GUEST = "GUEST"\n');
  const { mounted } = editableRolePanel(auditRoles, withGuest);
  assert.deepEqual(marks(mounted.container), []);
  assert.equal(mounted.container.querySelector("[data-matrix-since-saved=changed]"), null, "no cell carries a mark, so the legend names none");
  assert.equal(mounted.container.querySelector("[data-matrix-since-saved=removed-role]")?.textContent, "GUEST removed since saved. It held read.");
});

test("removing the final role permission focuses the inspector close button", () => {
  const initial = `// use prisma-8
enum AuditRole {
  /// @access(read)
  REVIEWER = "REVIEWER"
}
model User {
  id String @id
}
`;
  const { mounted, changes } = editableRolePanel(initial);
  const grant = mounted.getByRole("button", { name: "REVIEWER holds read. Toggle" });
  const close = mounted.getByRole("button", { name: "Close access inspector" });
  ui.act(() => grant.focus());
  assert.equal(document.activeElement, grant);
  ui.fireEvent.click(grant);

  assert.deepEqual(changes, [initial.replace("@access(read)", "@access()")]);
  assert.equal(mounted.queryByRole("table"), null);
  assert.equal(document.activeElement, close);
});

test("a private field on the principal reads as the owner's, and the close action works", async () => {
  const line = parsed.index.models.User!.fields.privateStatus!;
  const actions: string[] = [];
  const exposure = { status: "available" as const, typesByModel: { User: ["CurrentUser", "MessageSender", "TeamUser"] } };
  const model = panel(parsed.index.models.User!.line, { exposure });
  assert.ok(model.getByText("GraphQL types · CurrentUser, MessageSender, TeamUser"));
  assert.deepEqual(ui.within(model.getByRole("list", { name: "Who sees rows" })).getAllByRole("listitem").map((item) => item.textContent)[0], "Each signed-in user, their own row");
  model.unmount();
  const mounted = panel(line, { exposure, onClose: () => actions.push("close") });
  assert.match(mounted.getByText("Read").nextElementSibling!.textContent!, /owner/i);
  assert.equal(mounted.getByText("Update").nextElementSibling!.textContent, "Clients cannot edit it");
  assert.equal(mounted.queryByText(/GraphQL types/), null);
  ui.fireEvent.click(mounted.getByRole("button", { name: "Close access inspector" }));
  assert.deepEqual(actions, ["close"]);
  const peer = personas(parsed).find(({ persona }) => persona.kind === "role" && persona.role === "ADMIN")!.persona;
  assert.deepEqual(await sampleReadAccess(parsed, "User", { kind: "owner" }, {}, "privateStatus"), { allowed: true });
  assert.deepEqual(await sampleReadAccess(parsed, "User", peer, {}, "firstName"), { allowed: true });
  assert.equal((await sampleReadAccess(parsed, "User", peer, {}, "privateStatus")).allowed, false);
});

test("a field and its model link to the same grouped declaration", () => {
  const source = `// use prisma-8
/// @access(read: id == auth.id)
/// @access(fields(email, phone),
///   serverOnly)
model User {
  id String @id
  email String
  phone String
  name String
}
`;
  const parsed = readClientAccess(source);
  assert.deepEqual(parsed.problems, []);
  const model = parsed.index.models.User!;
  const jumps: number[] = [];
  const props = { source, parsed, onEditSource: (line: number) => jumps.push(line) };
  const modelView = panel(model.line, props);
  const groups = modelView.getByRole("region", { name: "Grouped field rules" });
  assert.equal(groups.querySelector("[data-ui=access-code]")?.textContent, "fields(email, phone), serverOnly");
  ui.fireEvent.click(ui.within(groups).getByRole("button", { name: "Show line 3 in source" }));
  modelView.unmount();

  const field = panel(model.fields.phone!, props);
  assert.ok(field.getByText("Server only"));
  ui.fireEvent.click(field.getByRole("button", { name: "Show line 3 in source" }));
  assert.deepEqual(jumps, [3, 3]);
  field.unmount();

  const other = panel(model.fields.name!, props);
  assert.equal(other.queryByRole("button", { name: "Show line 3 in source" }), null);
});

const unruledSource = "// use prisma-8\n/// @access(read: id == auth.id)\nmodel User {\n  id String @id\n}\nmodel Audit {\n  id String @id\n}\n";

const exposureCases: readonly {
  name: string;
  exposure: NonNullable<PrismaAccessInspectorProps["exposure"]>;
  text: string;
}[] = [
  { name: "registered types", exposure: { status: "available", typesByModel: { Audit: ["AuditRecord", "AuditDetails"] } }, text: "GraphQL types · AuditRecord, AuditDetails" },
  { name: "no registered type", exposure: { status: "available", typesByModel: { User: ["CurrentUser"] } }, text: "No registered GraphQL table type" },
  { name: "loading", exposure: { status: "loading" }, text: "Checking GraphQL exposure…" },
  { name: "unavailable", exposure: { status: "unavailable" }, text: "GraphQL exposure unavailable" },
];

for (const { name, exposure, text } of exposureCases) {
  test(`an unruled model shows its Prisma AG policy separately from GraphQL exposure: ${name}`, () => {
    const parsed = readClientAccess(unruledSource);
    const mounted = panel(parsed.index.models.Audit!.line, { source: unruledSource, parsed, exposure });
    assert.ok(mounted.getByText("This model has no Prisma AG row policy."));
    assert.ok(mounted.getByText(text));
    assert.equal(mounted.queryByText(/not in the (?:client )?API/i), null);
  });
}

test("an unruled field keeps its field selection and omits model GraphQL metadata", () => {
  const parsed = readClientAccess(unruledSource);
  const mounted = panel(parsed.index.models.Audit!.fields.id!, {
    source: unruledSource, parsed,
    exposure: { status: "available", typesByModel: { Audit: ["AuditRecord"] } },
  });
  assert.ok(mounted.getByRole("heading", { name: "Audit.id" }));
  assert.ok(mounted.getByText("This model has no Prisma AG row policy."));
  assert.equal(mounted.queryByText(/GraphQL/), null);
});

test("an access module without schema directives still reports an unruled model", () => {
  const source = "model Person {\n  id String @id\n}\nmodel Audit {\n  id String @id\n}\n";
  const modules = { principal: "Person" };
  const parsed = readClientAccess(source, modules);
  assert.deepEqual(parsed.problems, []);
  const mounted = panel(parsed.index.models.Audit!.line, { source, parsed, modules });
  assert.ok(mounted.getByText("This model has no Prisma AG row policy."));
  assert.equal(mounted.queryByText("No Access Graph policy declared."), null);
});

test("a schema without Access Graph preserves application-owned API exposure", () => {
  const source = "model Project {\n  id String @id\n}\n";
  const mounted = panel(1, {
    source, parsed: readClientAccess(source),
    exposure: { status: "available", typesByModel: { Project: ["ProjectRecord"] } },
  });
  assert.ok(mounted.getByText("No Access Graph policy declared."));
  assert.ok(mounted.getByText("API exposure and authorization remain defined by the application's resolvers and repositories."));
  assert.ok(mounted.getByText("GraphQL types · ProjectRecord"));
  assert.equal(mounted.queryByText("This model has no Prisma AG row policy."), null);
  mounted.unmount();

  const noRegistration = panel(1, { source, parsed: readClientAccess(source), exposure: { status: "available", typesByModel: {} } });
  assert.equal(noRegistration.queryByText(/GraphQL/), null);
});
