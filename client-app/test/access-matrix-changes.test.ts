import assert from "./support/assert";
import { test } from "node:test";
import { readEditorAccess } from "aws-studio/database/client-access";
import { roleMatrixChanges, type RoleMatrixChanges } from "../src/views/access-matrix-changes";

// Each role includes the next: OWNER ⊃ MANAGER ⊃ CONTRIBUTOR ⊃ VIEWER.
const saved = `// use prisma-8
/// @access(seeSecrets: [OWNER, MANAGER])
enum CrewRole {
  /// @access(...MANAGER)
  OWNER = "OWNER"
  /// @access(...CONTRIBUTOR, delete)
  MANAGER = "MANAGER"
  /// @access(...VIEWER, create, update)
  CONTRIBUTOR = "CONTRIBUTOR"
  /// @access(read)
  VIEWER = "VIEWER"
}
model User {
  id String @id
}
`;

const parse = (source: string) => {
  const document = readEditorAccess(source);
  assert.deepEqual(document.parsed.problems, []);
  return document;
};
/** `null` stands for a saved contract that has not loaded. */
const compare = (draft: string, base: string | null = saved) =>
  roleMatrixChanges(base === null ? undefined : parse(base), parse(draft), "CrewRole");
const compared = (changes: RoleMatrixChanges) => {
  assert.equal(changes.status, "compared");
  return changes as Extract<RoleMatrixChanges, { status: "compared" }>;
};
const cells = (changes: RoleMatrixChanges) => Object.fromEntries([...compared(changes).cells].map(([key, cell]) => [key, {
  change: cell.change, cause: cell.cause, before: cell.before, after: cell.after,
}]));

test("a draft equal to the saved contract has no changes", () => {
  const changes = compared(compare(saved));
  assert.equal(changes.cells.size, 0);
  assert.deepEqual([changes.added, changes.removed, changes.kind], [false, false, false]);
  assert.deepEqual(changes.rows, ["read", "create", "update", "delete", "seeSecrets"]);
});

test("removing a direct grant marks the edited cell and every role that inherited it", () => {
  const draft = saved.replace("...VIEWER, create, update", "...VIEWER, update");
  assert.deepEqual(cells(compare(draft)), {
    "create:OWNER": { change: "removed", cause: "consequence", before: { held: "inherited", from: "CONTRIBUTOR" }, after: { held: "none" } },
    "create:MANAGER": { change: "removed", cause: "consequence", before: { held: "inherited", from: "CONTRIBUTOR" }, after: { held: "none" } },
    "create:CONTRIBUTOR": { change: "removed", cause: "edited", before: { held: "direct" }, after: { held: "none" } },
  });
  const changes = compared(compare(draft));
  // No role holds create any more, so its row stays where it was saved to show the loss.
  assert.deepEqual(changes.rows, ["read", "create", "update", "delete", "seeSecrets"]);
  assert.deepEqual(changes.removedRows, ["create"]);
  assert.deepEqual([changes.added, changes.removed, changes.kind], [false, true, false]);
});

test("adding a direct grant marks the roles that now inherit it as consequences", () => {
  const draft = saved.replace("/// @access(read)", "/// @access(read, delete)");
  assert.deepEqual(cells(compare(draft)), {
    "delete:CONTRIBUTOR": { change: "added", cause: "consequence", before: { held: "none" }, after: { held: "inherited", from: "VIEWER" } },
    "delete:VIEWER": { change: "added", cause: "edited", before: { held: "none" }, after: { held: "direct" } },
  });
  assert.deepEqual(compared(compare(draft)).removedRows, []);
});

test("a grant that moves between direct and inherited changes kind without gaining or losing access", () => {
  const draft = saved.replace("...CONTRIBUTOR, delete", "...CONTRIBUTOR, create, delete");
  assert.deepEqual(cells(compare(draft)), {
    "create:MANAGER": { change: "kind", cause: "edited", before: { held: "inherited", from: "CONTRIBUTOR" }, after: { held: "direct" } },
  });
  const changes = compared(compare(draft));
  assert.deepEqual([changes.added, changes.removed, changes.kind], [false, false, true]);
  // OWNER still inherits create, now from the nearer MANAGER: the same state, so no mark.
  assert.equal(changes.cells.get("create:OWNER"), undefined);
});

test("an ability row compares its direct grants like an action row", () => {
  const draft = saved.replace("seeSecrets: [OWNER, MANAGER]", "seeSecrets: [OWNER, CONTRIBUTOR]");
  assert.deepEqual(cells(compare(draft)), {
    "seeSecrets:MANAGER": { change: "removed", cause: "edited", before: { held: "direct" }, after: { held: "none" } },
    "seeSecrets:CONTRIBUTOR": { change: "added", cause: "edited", before: { held: "none" }, after: { held: "direct" } },
  });
});

test("a permission row that is new since saved is named and its grants are added", () => {
  const draft = saved.replace("enum CrewRole {", "/// @access(archive: [OWNER])\nenum CrewRole {");
  const changes = compared(compare(draft));
  assert.deepEqual(changes.addedRows, ["archive"]);
  assert.deepEqual(cells(changes), {
    "archive:OWNER": { change: "added", cause: "edited", before: { held: "none" }, after: { held: "direct" } },
  });
});

test("a role column that is new or removed since saved is named with what it held", () => {
  const withGuest = saved.replace('  VIEWER = "VIEWER"', '  VIEWER = "VIEWER"\n  GUEST = "GUEST" /// @access(read)');
  const added = compared(compare(withGuest));
  assert.deepEqual(added.addedRoles, ["GUEST"]);
  assert.deepEqual(cells(added), { "read:GUEST": { change: "added", cause: "edited", before: { held: "none" }, after: { held: "direct" } } });
  const removed = compared(compare(saved, withGuest));
  assert.deepEqual(removed.removedRoles, [{ role: "GUEST", held: ["read"] }]);
  assert.equal(removed.cells.size, 0);
  assert.equal(removed.removed, false, "the flags describe changed cells; a removed role is named on its own");
});

test("an enum that is new since saved has no cell changes", () => {
  const before = saved.replace(/\/\/\/ @access\(seeSecrets[^\n]*\nenum CrewRole \{[^}]*\}\n/, "");
  assert.equal(before.includes("CrewRole"), false);
  assert.deepEqual(compare(saved, before), { status: "new" });
});

test("a saved contract that is unavailable or does not parse gives no changes", () => {
  assert.deepEqual(compare(saved, null), { status: "unavailable" });
  const broken = readEditorAccess(saved.replace("/// @access(read)", "/// @access(raed)"));
  assert.notDeepEqual(broken.parsed.problems, []);
  assert.deepEqual(roleMatrixChanges(broken, parse(saved), "CrewRole"), { status: "unavailable" });
});

test("returning the draft to the saved bytes clears every change", () => {
  const toggled = saved.replace("...VIEWER, create, update", "...VIEWER, update");
  assert.equal(compared(compare(toggled)).cells.size, 3);
  const restored = toggled.replace("...VIEWER, update", "...VIEWER, create, update");
  assert.equal(restored, saved);
  assert.equal(compared(compare(restored)).cells.size, 0);
});
