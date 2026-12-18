import assert from "node:assert/strict";
import test from "node:test";
import SchemaBuilder from "@pothos/core";
import { GraphQLError, graphql, printSchema } from "graphql";
import { createAccessRuntime, type AccessRow } from "../database/access-runtime";
import { readClientAccess, type AccessPolicy, type ClientAccessSettings, type PolicyField, type RowAccessSettings } from "../database/client-access";
import { accessGraphBindingDiagnostics } from "../scripts/contract-chain/access-graph-binding";
import {
  accessGraphPlugin, authorizeGraphQLAccessWrite, createGraphQLAccessContext, visibleGraphQLRows, withGraphQLAccessMutation,
  type GraphQLAccessContext,
} from "../src/graphql/access";

type Entry = { id: string; ownerId: string; title: string; protectedState: string; privateNote: string; revision: number; internal: string };
const sample = [
  { id: "1", ownerId: "b", title: "Hidden", protectedState: "OPEN", privateNote: "B", revision: 1, internal: "server" },
  { id: "2", ownerId: "a", title: "Second", protectedState: "SYSTEM", privateNote: "A", revision: 1, internal: "server" },
  { id: "3", ownerId: "a", title: "Third", protectedState: "OPEN", privateNote: "A", revision: 1, internal: "server" },
];
const key = (type: string): PolicyField => ({ type, relation: false, list: false });
const policy: AccessPolicy = {
  models: {
    Entry: {
      fields: {
        id: key("String"), ownerId: key("String"), title: key("String"), protectedState: key("Status"),
        privateNote: { ...key("String"), read: [{ who: ["REVIEWER"] }] }, revision: key("Int"), internal: key("String"),
      },
      update: [{ who: ["owner"] }],
    },
    User: { fields: { id: key("String") } },
  },
  enums: { Status: { values: ["OPEN", "SYSTEM"], assignable: ["OPEN"], grants: {} } },
};
const rows: RowAccessSettings = {
  viewer: ["id"], userModel: "User", models: { User: { key: ["id"], rules: [] }, Entry: { key: ["id"], rules: [{ kind: "owner", relation: "owner", fields: ["ownerId"] }] } },
};
const settings: ClientAccessSettings = { Entry: { revision: "read-only", internal: "server-only" } };
const source = `
/// @access(read: isMe(ownerId))
model Entry {
  id String @id
  ownerId String
  owner User @relation(fields: [ownerId], references: [id])
}
model User {
  id String @id
  entries Entry[]
}
`;
type Context = { access: GraphQLAccessContext };

function fixture({ bind = true, exposeInternal = false, missingPolicy = false, omitWriteCheck = false } = {}) {
  const entries = sample.map((value) => ({ ...value }));
  const runtime = createAccessRuntime(policy, rows, settings, { find: async () => [] });
  const builder = new SchemaBuilder<{ Context: Context }>({
    plugins: [accessGraphPlugin],
    ...(missingPolicy ? {} : { accessGraph: { policy, rows, settings } }),
  });
  const entry = builder.objectRef<Entry>("Entry");
  entry.implement({
    ...(bind ? { access: { model: "Entry" } } : {}),
    fields: (t) => ({
      id: t.exposeID("id"),
      title: t.exposeString("title"),
      privateNote: t.exposeString("privateNote"),
      ...(bind ? { permitted: t.boolean({ access: { permission: "seePrivate" }, resolve: () => true }) } : {}),
      ...(exposeInternal ? { internal: t.exposeString("internal") } : {}),
    }),
  });
  builder.queryType({ fields: (t) => ({
    entries: t.field({
      type: [entry], args: { offset: t.arg.int({ required: true }) },
      ...(bind ? { access: { page: (args) => ({ offset: Number((args as Record<string, unknown>).offset), limit: 1 }) } } : {}),
      resolve: () => entries,
    }),
    count: t.int({ resolve: async (_, _args, { access }) => (await visibleGraphQLRows(access, "Entry", entries)).length }),
  }) });
  builder.mutationType({ fields: (t) => ({
    edit: t.field({
      type: entry,
      args: {
        id: t.arg.id({ required: true }), title: t.arg.string(), protectedState: t.arg.string(), revision: t.arg.int(),
      },
      ...(bind ? { access: { model: "Entry", verb: "update" } } : {}),
      resolve: (_, { id, ...changes }, context, info) => {
        const row = entries.find((entry) => entry.id === id);
        if (!bind || omitWriteCheck) return row;
        const assigned: AccessRow = Object.fromEntries(Object.entries(changes).filter(([, value]) => value != null));
        return withGraphQLAccessMutation(context, info, { row, assigned, runtime }, async (checked) => Object.assign(row!, checked));
      },
    }),
  }) });
  const schema = builder.toSchema();
  return { entries, schema, context: (id?: string) => ({
    access: createGraphQLAccessContext(runtime.snapshot(), async (): Promise<Record<string, string>> => id ? { id } : {}),
  }) };
}

test("visibility precedes pagination and counts and reads stay request scoped", async () => {
  const { schema, context } = fixture();
  const query = "{ entries(offset: 0) { id title privateNote permitted } count }";
  const [a, b, anonymous, missing] = await Promise.all([
    graphql({ schema, source: query, contextValue: context("a") }),
    graphql({ schema, source: query, contextValue: context("b") }),
    graphql({ schema, source: query, contextValue: context() }),
    graphql({ schema, source: "{ entries(offset: 0) { id } }" }),
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), { data: { entries: [{ id: "2", title: "Second", privateNote: null, permitted: null }], count: 2 } });
  assert.equal((b.data?.entries as Entry[])[0]?.id, "1");
  assert.equal(b.data?.count, 1);
  assert.equal(anonymous.data?.count, 0);
  assert.deepEqual(anonymous.data?.entries, []);
  assert.match(missing.errors![0]!.message, /request context/);
});

test("mutations reject outsiders, readonly fields and protected writes before commit", async () => {
  const { entries, schema, context } = fixture();
  const run = (id: string, args: string) => graphql({ schema, source: `mutation { edit(${args}) { id title } }`, contextValue: context(id) });
  const hidden = await run("b", 'id: "2", title: "Changed"');
  const readonly = await run("a", 'id: "2", revision: 5');
  const protectedValue = await run("a", 'id: "3", protectedState: "SYSTEM"');
  const protectedSource = await run("a", 'id: "2", protectedState: "OPEN"');
  assert.deepEqual([hidden, readonly, protectedValue, protectedSource].map((result) => result.errors![0]!.extensions.code),
    ["NOT_FOUND", "FORBIDDEN", "BAD_USER_INPUT", "FORBIDDEN"]);
  assert.deepEqual(entries, sample);
  const allowed = await run("a", 'id: "2", title: "Changed"');
  assert.equal(allowed.errors, undefined);
  assert.equal(entries[1]!.title, "Changed");
});

test("schema and Contract Chain refuse missing policy, an unchecked write and an unbound model", async () => {
  assert.throws(() => fixture({ missingPolicy: true }), /policy, row rules and settings are required/);
  assert.throws(() => fixture({ exposeInternal: true }), /forbids exposing Entry.internal/);
  const { schema, context } = fixture({ omitWriteCheck: true });
  assert.doesNotMatch(printSchema(schema), /internal/);
  assert.deepEqual(accessGraphBindingDiagnostics(source, schema), []);
  assert.deepEqual(accessGraphBindingDiagnostics(source, fixture({ bind: false }).schema).map((diagnostic) => diagnostic.code),
    ["ACCESS_GRAPH_BINDING_REQUIRED"]);
  const result = await graphql({ schema, contextValue: context("a"), source: 'mutation { edit(id: "2", title: "Changed") { id } }' });
  assert.match(result.errors![0]!.message, /did not authorize/);
});

/** A team scope: notes inherit it, and a membership confers the role. */
const TEAMS = `
enum TeamRole {
  /// @access(read, create, update)
  MEMBER = "MEMBER"
}

/// @access(read: id == auth.id)
model User {
  id          String       @id
  memberships Membership[]
}

/// @access(roles: members.role)
model Team {
  id      String       @id
  members Membership[]
  notes   Note[]
}

model Membership {
  teamId String
  userId String
  role   TeamRole
  team   Team @relation(fields: [teamId], references: [id])
  user   User @relation(fields: [userId], references: [id])
  @@id([teamId, userId])
}

/// @access(from: team)
model Note {
  id     String @id
  teamId String
  title  String
  team   Team   @relation(fields: [teamId], references: [id])
}
`;

function teams() {
  const compiled = readClientAccess(TEAMS);
  assert.deepEqual(compiled.problems, []);
  const store = {
    Team: [{ id: "T" }] as AccessRow[],
    Membership: [{ teamId: "T", userId: "a", role: "MEMBER" }] as AccessRow[],
    Note: [{ id: "N1", teamId: "T", title: "One" }, { id: "N2", teamId: "T", title: "Two" }],
    User: [{ id: "a" }] as AccessRow[],
  };
  const reader = { find: async (model: string, where: AccessRow) =>
    ((store as Record<string, readonly AccessRow[]>)[model] ?? []).filter((row) => Object.entries(where).every(([field, value]) => row[field] === value)) };
  const runtime = createAccessRuntime(compiled.policy, compiled.rows, compiled.settings, reader);
  const log: string[] = [];
  const builder = new SchemaBuilder<{ Context: Context }>({
    plugins: [accessGraphPlugin],
    accessGraph: { policy: compiled.policy, rows: compiled.rows, settings: compiled.settings },
  });
  const note = builder.objectRef<{ id: string; teamId: string; title: string }>("Note").implement({
    access: { model: "Note" },
    fields: (t) => ({ id: t.exposeID("id"), title: t.exposeString("title") }),
  });
  const user = builder.objectRef<{ id: string }>("User").implement({
    access: { model: "User" },
    fields: (t) => ({ id: t.exposeID("id") }),
  });
  builder.queryType({ fields: (t) => ({
    notes: t.field({ type: [note], resolve: () => { log.push("resolve notes"); return store.Note; } }),
    // First sign-in: the session has no application user until this creates one.
    provision: t.field({
      type: user, nullable: true, args: { identify: t.arg.boolean({ required: true }) },
      resolve: (_, args, context) => {
        const created = { id: "b" };
        store.User.push(created);
        if (args.identify) context.access.identify?.(created);
        return created;
      },
    }),
  }) });
  builder.mutationType({ fields: (t) => ({
    // Renames a note and leaves its team: the write changes the facts the payload is judged on.
    renameAndLeave: t.field({
      type: note, nullable: true, args: { id: t.arg.id({ required: true }), title: t.arg.string({ required: true }) },
      access: { model: "Note", verb: "update" },
      resolve: async (_, { id, title }, context, info) => {
        log.push("resolve renameAndLeave");
        const row = store.Note.find((candidate) => candidate.id === id)!;
        // An early check reads the membership into the request's facts.
        assert.equal(await context.access.runtime.visible("Note", row, await context.access.viewer()), true);
        return withGraphQLAccessMutation(context, info, { row, assigned: { title }, runtime }, async (checked) => {
          store.Membership = [];
          return Object.assign(row, checked);
        });
      },
    }),
    // Writes a note with a sibling: the second row is a further write of the same mutation.
    copy: t.field({
      type: note, args: { id: t.arg.id({ required: true }), team: t.arg.string({ required: true }), skipSecond: t.arg.boolean() },
      access: { model: "Note", verb: "create" },
      resolve: (_, { id, team, skipSecond }, context, info) => {
        log.push("resolve copy");
        return withGraphQLAccessMutation(context, info, { row: { id, teamId: "T", title: "Copy" }, assigned: { title: "Copy" }, runtime }, async () => {
          log.push("write copy");
          if (!skipSecond) await authorizeGraphQLAccessWrite(context, info, { model: "Note", verb: "create", row: { id: `${id}-b`, teamId: team, title: "Copy" }, assigned: { title: "Copy" }, runtime });
          const created = { id, teamId: "T", title: "Copy" };
          store.Note.push(created);
          return created;
        });
      },
    }),
  }) });
  const schema = builder.toSchema();
  let snapshots = 0;
  // `null`: a signed-in session that has no application user yet.
  const context = (viewer: string | null = "a", fixed = false) => {
    const fresh = () => { snapshots += 1; return runtime.snapshot(); };
    return { access: createGraphQLAccessContext(fixed ? fresh() : fresh, async () => { log.push("viewer"); return viewer === null ? null : { id: viewer }; }) };
  };
  return { schema, store, log, context, snapshots: () => snapshots };
}

test("the viewer is loaded once, before a bound field resolves, never inside a write", async () => {
  const world = teams();
  const listed = await graphql({ schema: world.schema, source: "{ notes { id title } }", contextValue: world.context() });
  assert.equal(listed.errors, undefined);
  assert.deepEqual(world.log, ["viewer", "resolve notes"]);
  world.log.length = 0;
  const copied = await graphql({ schema: world.schema, source: 'mutation { copy(id: "N3", team: "T") { id } }', contextValue: world.context() });
  assert.equal(copied.errors, undefined);
  // A check inside the repository transaction reads no session.
  assert.deepEqual(world.log, ["viewer", "resolve copy", "write copy"]);
  world.log.length = 0;
  const failing = { access: createGraphQLAccessContext(world.context().access.runtime, async () => { throw new GraphQLError("User not found"); }) };
  const refused = await graphql({ schema: world.schema, source: 'mutation { copy(id: "N4", team: "T") { id } }', contextValue: failing });
  assert.equal(refused.errors?.[0]?.message, "User not found");
  assert.deepEqual(world.log, [], "an unidentified request never reaches the resolver");
  assert.equal(world.store.Note!.some((note) => note.id === "N4"), false, "nothing was written");
});

test("a resolver that provisions the session's user identifies it for the rest of the request", async () => {
  const world = teams();
  const source = "query($identify: Boolean!) { provision(identify: $identify) { id } }";
  // The session matches no row until its user exists, so without identify the new row stays hidden.
  const hidden = await graphql({ schema: world.schema, source, variableValues: { identify: false }, contextValue: world.context(null) });
  assert.deepEqual(JSON.parse(JSON.stringify(hidden.data)), { provision: null });
  const shown = await graphql({ schema: world.schema, source, variableValues: { identify: true }, contextValue: world.context(null) });
  assert.equal(shown.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(shown.data)), { provision: { id: "b" } });
  // The identity is the resolver's to set for its own request only.
  const other = world.context(null);
  assert.deepEqual(await other.access.viewer(), {});
});

test("a session with no application user matches no row: it reads nothing and every write is refused", async () => {
  const world = teams();
  const contextValue = world.context(null);
  const read = await graphql({ schema: world.schema, source: "{ notes { id } }", contextValue });
  assert.equal(read.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(read.data)), { notes: [] });
  // A stored row with no user key is not theirs either: an absent viewer key never equals an absent field.
  const viewer = await contextValue.access.viewer();
  assert.equal(Object.isFrozen(viewer), true);
  assert.equal(await contextValue.access.runtime.visible("User", { id: null }, viewer), false);
  for (const source of ['mutation { renameAndLeave(id: "N1", title: "Renamed") { id } }', 'mutation { copy(id: "N3", team: "T") { id } }']) {
    const result = await graphql({ schema: world.schema, source, contextValue: world.context(null) });
    assert.ok(result.errors?.length, source);
  }
  assert.equal(world.store.Note.length, 2);
  assert.equal(world.store.Note[0]!.title, "One");
  assert.equal(world.store.Membership.length, 1);
});

test("a runtime factory gives the payload of a committed write fresh access facts", async () => {
  const world = teams();
  const source = 'mutation { renameAndLeave(id: "N1", title: "Renamed") { id title } }';
  const result = await graphql({ schema: world.schema, source, contextValue: world.context() });
  assert.equal(result.errors, undefined);
  assert.equal(world.store.Note![0]!.title, "Renamed");
  // The viewer left the team in the same write, so the note is no longer theirs to see.
  assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { renameAndLeave: null });
  assert.equal(world.snapshots(), 2, "one snapshot per request, one more after the write");

  // A fixed runtime keeps the request's first snapshot, as before.
  const stale = teams();
  const kept = await graphql({ schema: stale.schema, source, contextValue: stale.context("a", true) });
  assert.deepEqual(JSON.parse(JSON.stringify(kept.data)), { renameAndLeave: { id: "N1", title: "Renamed" } });

  // A refused write takes no new snapshot.
  const refused = teams();
  const outsider = await graphql({ schema: refused.schema, source: 'mutation { copy(id: "N3", team: "T") { id } }', contextValue: refused.context("z") });
  assert.equal(outsider.errors?.[0]?.extensions.code, "NOT_FOUND");
  assert.equal(refused.snapshots(), 1);
});

test("a mutation's further writes are authorized with the binding's refusals, only while it is active", async () => {
  const world = teams();
  const run = (args: string) => graphql({ schema: world.schema, source: `mutation { copy(${args}) { id } }`, contextValue: world.context() });
  assert.equal((await run('id: "N3", team: "T"')).errors, undefined);
  // A team they cannot see answers as a missing row would, exactly as the binding's own check does.
  const elsewhere = await run('id: "N4", team: "OTHER"');
  assert.deepEqual(elsewhere.errors?.map((error) => [error.extensions.code, error.message]), [["NOT_FOUND", "Row not found"]]);
  assert.equal(world.store.Note!.some((note) => note.id === "N4"), false, "nothing was written");
  await assert.rejects(
    authorizeGraphQLAccessWrite(world.context(), {} as never, { model: "Note", verb: "create", row: { id: "x", teamId: "T", title: "x" }, assigned: { title: "x" }, runtime: world.context().access.runtime }),
    /active Access Graph mutation binding/,
  );
});
