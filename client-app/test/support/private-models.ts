/** Exact inventory block used by the external starter. */
export function privateInventorySource(privateNames = '["ProjectMember"]', tableTypes = '  CurrentUser: "User",\n  Project: "Project",\n  Task: "Task",') {
  return `import assert from ${JSON.stringify("node:assert/strict")};
import { test } from "node:test";
import { clientAccess } from "../../../../packages/database/src/generated/client-access";

type Model = keyof typeof clientAccess;

const tableTypes: Readonly<Record<string, Model>> = {
${tableTypes}
};

test("models without a GraphQL type stay out of the API", () => {
  const exposed = new Set(Object.values(tableTypes));
  assert.deepEqual(
    (Object.keys(clientAccess) as Model[]).filter((model) => !exposed.has(model)).sort(),
    ${privateNames},
    "exposing a model needs its row rules and field settings reviewed here first",
  );
});
`;
}
