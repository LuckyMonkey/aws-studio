import assert from "node:assert/strict";
import test from "node:test";
import SchemaBuilder from "@pothos/core";
import { graphql, printSchema } from "graphql";
import { createAccessRuntime, type AccessRow } from "../database/access-runtime";
import type { AccessPolicy, ClientAccessSettings, PolicyField, RowAccessSettings } from "../database/client-access";
import { accessGraphBindingDiagnostics } from "../scripts/contract-chain/access-graph-binding";
import {
  accessGraphPlugin, createGraphQLAccessContext, visibleGraphQLRows, withGraphQLAccessMutation,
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
