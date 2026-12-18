import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sdlSurface, serializeReviewRecord } from "../scripts/contract-chain/core";
import { classifySchemaChanges, contractImpact, readContractImpact } from "../scripts/contract-chain/impact";

const approved = sdlSurface(`
enum Status { ACTIVE ARCHIVED }
type Project { id: ID! name: String! status: Status! owner: User }
type User { id: ID! email: String! }
input ProjectFilter { status: Status }
type Query { projects(filter: ProjectFilter, limit: Int = 20): [Project!]! me: User }
`);
const current = sdlSurface(`
enum Status { ACTIVE DRAFT }
type Project { id: ID! name: String status: Status! owner: User summary: String }
type User { id: ID! }
type Tag { id: ID! }
input ProjectFilter { status: Status }
type Query { projects(filter: ProjectFilter, limit: Int = 50): [Project!]! me: User }
`);

test("each changed coordinate is classified by graphql-js's rules, one coordinate at a time", () => {
  const classes = Object.fromEntries(classifySchemaChanges(approved, current).map(change => [change.coordinate, change.class]));
  assert.deepEqual(classes, {
    "Project.name": "breaking",      // an output field became nullable
    "Project.summary": "safe",       // a field was added
    "Query.projects": "dangerous",   // an argument default changed
    "Status.ARCHIVED": "breaking",   // an enum value was removed
    "Status.DRAFT": "dangerous",     // an enum value was added
    "Tag": "safe",                   // a type was added
    "User.email": "breaking",        // a field was removed
  });
});

test("an unchanged schema has no changes, and a removed type is breaking", () => {
  assert.deepEqual(classifySchemaChanges(approved, approved), []);
  const withoutUser = sdlSurface("enum Status { ACTIVE ARCHIVED } type Project { id: ID! name: String! status: Status! } input ProjectFilter { status: Status } type Query { projects(filter: ProjectFilter, limit: Int = 20): [Project!]! }");
  const removed = classifySchemaChanges(approved, withoutUser).find(change => change.coordinate === "User");
  assert.equal(removed?.class, "breaking");
});

test("the impact report names exactly the operations and importing files each change reaches", () => {
  const report = contractImpact({
    before: approved, after: current,
    documents: [
      { file: "client-app/src/api/projects/operations.ts", source: "fragment ProjectCard on Project { id name }\nquery Projects($filter: ProjectFilter) { projects(filter: $filter) { ...ProjectCard status } }" },
      { file: "client-app/src/api/users/operations.ts", source: "query Me { me { id email } }" },
    ],
    sources: {
      "client-app/src/components/ProjectList.tsx": 'import { projectsQuery } from "../api/projects/operations";\n',
      "client-app/src/routes/projects.tsx": 'import { useQuery } from "@tanstack/react-query";\nimport { projectsQuery } from "../api/projects/operations.ts";\n',
      "client-app/src/routes/home.tsx": 'export { meQuery } from "../api/users/operations";\n',
      "client-app/src/components/Unrelated.tsx": 'import { Button } from "./Button";\n',
      "client-app/src/hooks/useMe.ts": 'import { meQuery } from "@/api/users/operations";\n',
      "client-app/src/api/generated/graphql.ts": 'import { x } from "../projects/operations";\n',
    },
  });
  const projects = [{ file: "client-app/src/api/projects/operations.ts", operation: "Projects" }];
  const projectConsumers = ["client-app/src/components/ProjectList.tsx", "client-app/src/routes/projects.tsx"];
  const byCoordinate = Object.fromEntries(report.changes.map(change => [change.coordinate, { class: change.class, operations: change.operations, consumers: change.consumers }]));
  assert.deepEqual(byCoordinate, {
    "Project.name": { class: "breaking", operations: projects, consumers: projectConsumers },             // selected through the ProjectCard fragment
    "Project.summary": { class: "safe", operations: [], consumers: [] },                                  // not selected anywhere
    "Query.projects": { class: "dangerous", operations: projects, consumers: projectConsumers },
    "Status.ARCHIVED": { class: "breaking", operations: projects, consumers: projectConsumers },          // an enum matters as a whole
    "Status.DRAFT": { class: "dangerous", operations: projects, consumers: projectConsumers },
    "Tag": { class: "safe", operations: [], consumers: [] },
    "User.email": { class: "breaking", operations: [{ file: "client-app/src/api/users/operations.ts", operation: "Me" }], consumers: ["client-app/src/routes/home.tsx"] },
  });
  assert.equal(report.limitations.length, 1);
  assert.match(report.limitations[0]!, /1 import of API modules use a path alias/);
});

test("a checkout's report compares the approved surface with the generated schema", t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "contract-impact-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name: string, text: string) => { mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); writeFileSync(path.join(root, name), text); };
  assert.equal(readContractImpact(root), null, "no review record: nothing to compare");
  put("graphql-chain.review.json", serializeReviewRecord({ version: 3, prisma: null, client: approved, bindings: { api: null, client: null }, proofs: {} }));
  assert.equal(readContractImpact(root), null, "no generated schema: nothing to compare");
  put("client-app/src/api/generated/schema.graphql", "enum Status { ACTIVE ARCHIVED } type Project { id: ID! name: String status: Status! owner: User } type User { id: ID! email: String! } input ProjectFilter { status: Status } type Query { projects(filter: ProjectFilter, limit: Int = 20): [Project!]! me: User }");
  put("client-app/src/api/projects/operations.ts", "export const projectsQuery = graphql(`query Projects { projects { id name } }`);\n");
  put("client-app/src/components/ProjectList.tsx", 'import { projectsQuery } from "../api/projects/operations";\n');
  const report = readContractImpact(root)!;
  assert.deepEqual(report.changes.map(change => [change.coordinate, change.class, change.operations.map(item => item.operation), change.consumers]),
    [["Project.name", "breaking", ["Projects"], ["client-app/src/components/ProjectList.tsx"]]]);
});
