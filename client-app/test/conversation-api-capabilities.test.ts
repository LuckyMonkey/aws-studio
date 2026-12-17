import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { savedOperations } from "../server/conversation/api-capabilities";
import type { ToolSource } from "../server/conversation/tools";
import { snapshot as scenario } from "./browser/support/scenarios";
import { taskBoard } from "./conversation/fixture";
import assert from "./support/assert";

const apiSummary = (source: ToolSource) => savedOperations(source)();

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "studio-api-summary-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const api = path.join(root, "client-app/src/api");
  const generated = path.join(api, "generated");
  mkdirSync(generated, { recursive: true });
  const { snapshot } = scenario();
  const model = snapshot.models.dev;
  const route = { ...model.routes[0], path: "/v2/graphql" };
  const source = (changes: Partial<typeof model> = {}): ToolSource => ({
    mode: "dev",
    snapshot: {
      ...snapshot,
      repositoryRoot: root,
      models: { ...snapshot.models, dev: { ...model, routes: [route], ...changes } },
    },
  });
  return {
    source,
    model,
    schema: (text: string) => writeFileSync(path.join(generated, "schema.graphql"), text),
    document: (text: string) => writeFileSync(path.join(api, "operations.ts"), text),
  };
}

test("Task Board distinguishes client document selections from generated API examples", async (t) => {
  const { snapshot, dispose } = await taskBoard();
  t.after(dispose);
  const summary = apiSummary({ snapshot, mode: "dev" })!;
  assert.deepEqual(summary.selectedInClient, {
    query: ["currentUser", "projects"],
    mutation: ["createProject", "deleteProject", "setProjectArchived", "updateCurrentUser"],
  });
  assert.deepEqual(summary.schemaOnly, { query: ["taskCount", "tasks"], mutation: ["updateTask"] });
  assert.match(summary.basis, /generated GraphQL schema/);
  assert.equal(summary.partial, false);
});

test("only a current GraphQL HTTP declaration enables the saved contract summary", (t) => {
  const { source, model, schema } = fixture(t);
  assert.equal(apiSummary(source()), undefined);
  schema("invalid SDL");
  assert.equal(apiSummary(source()), undefined);
  schema("type Query { projects: Int }");
  assert.equal(apiSummary(source({ routes: model.routes })), undefined);
  assert.equal(apiSummary(source({ status: "error" })), undefined);
  assert.equal(apiSummary(source({ stale: true })), undefined);
  assert.equal(
    apiSummary(source({ routes: [{ ...model.routes[0], kind: "webSocket", path: "/graphql" }] })),
    undefined,
  );
  const named = source({ routes: model.routes, targets: [{ ...model.targets[0], id: "graphql-api" }] });
  assert.deepEqual(apiSummary(named)?.schemaOnly, { query: ["projects"] });
  assert.equal(apiSummary({ ...named, mode: "prod" }), undefined);
});

test("only safe root names survive aliases, fragments, nested fields, deprecations and private metadata", (t) => {
  const { source, schema, document } = fixture(t);
  schema(`
    schema { query: Lookup mutation: Write subscription: Feed }
    type Lookup {
      "CANARY_DESCRIPTION" gardens(CANARY_ARG: String = "CANARY_DEFAULT"): Garden
      previous: String @deprecated(reason: "CANARY_REASON")
      archived: Int
      _internal: String
      privateKey: String
      tenant123456789012: String
      AKIA1234567890ABCDEF: Int
    }
    type Garden { CANARY_NESTED: ID archived: Int }
    type Write { sow: Int }
    type Feed { harvested: Int }
  `);
  document(`
    throw new Error("CANARY_SOURCE");
    graphql("query CANARY_QUERY { ...Locations previous } fragment Locations on Lookup { alias: gardens { CANARY_NESTED archived } }");
    graphql("mutation CANARY_MUTATION { sow }");
    graphql("subscription CANARY_SUBSCRIPTION { harvested }");
  `);
  const summary = apiSummary(source())!;
  assert.deepEqual(summary.selectedInClient, {
    query: ["gardens"],
    mutation: ["sow"],
    subscription: ["harvested"],
  });
  assert.deepEqual(summary.schemaOnly, { query: ["archived"] });
  assert.equal(summary.partial, true);
  assert.doesNotMatch(
    JSON.stringify(summary),
    /CANARY|alias|previous|Lookup|\.ts|123456789012|AKIA|privateKey|_internal/,
  );
});

test("large schemas retain a bounded sample across operation kinds with client selections first", (t) => {
  const { source, schema, document } = fixture(t);
  const fields = Array.from({ length: 100 }, (_, index) => "field" + index + "x".repeat(60) + ": Int").join(
    "\n",
  );
  schema(`type Query { ${fields} zones: Int } type Mutation { ${fields} } type Subscription { ${fields} }`);
  document('graphql("query Zones { zones }")');
  const summary = apiSummary(source())!;
  assert.ok(JSON.stringify(summary).length < 480);
  assert.equal(summary.partial, true);
  assert.deepEqual(summary.selectedInClient, { query: ["zones"] });
  assert.ok(summary.schemaOnly.query?.length);
  assert.ok(summary.schemaOnly.mutation?.length);
  assert.ok(summary.schemaOnly.subscription?.length);
});

test("search finds operations beyond the representative set and holds the original contract until a fresh question", (t) => {
  const { source, schema } = fixture(t);
  schema("type Query { a: Int b: Int c: Int d: Int e: Int f: Int waitingList: Int }");
  const read = savedOperations(source());
  assert.ok(!read()?.schemaOnly.query?.includes("waitingList"));
  schema("type Query { changed: Int }");
  assert.deepEqual(read("waiting list")?.schemaOnly.query, ["waitingList"]);
  assert.equal(read("changed"), undefined);
  assert.deepEqual(savedOperations(source())("changed")?.schemaOnly.query, ["changed"]);
});
