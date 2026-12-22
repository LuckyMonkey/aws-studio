import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { DATABASE_RUNTIME_OUTPUTS } from "aws-studio/contract-chain/runtime-artifacts";
import { EditError } from "aws-studio/source/errors";

export const GRAPHQL_GENERATED_FILES = ["gql.ts", "graphql.ts", "index.ts", "persisted-documents.json", "schema.graphql"]
  .map(name => `client-app/src/api/generated/${name}`);

export const ACCESS_POLICY_FILE = "packages/api-contract/src/generated/access-policy.ts";
export const PRIVATE_MODEL_TEST = "compute/http/graphql-api/schema/client-access.test.ts";
export const CONTRACT_OUTPUT_FILES = [...DATABASE_RUNTIME_OUTPUTS, ACCESS_POLICY_FILE, ...GRAPHQL_GENERATED_FILES];

export const CODEGEN_ARTIFACT_MARKER = "STUDIO_CODEGEN_ARTIFACT ";

export function assertCodegenWritePath(root: string, relative: string): string {
  if (relative !== "graphql-chain.review.json" && !GRAPHQL_GENERATED_FILES.includes(relative)) throw new EditError(422, "This path is outside GraphQL Codegen's generated files and ledger.");
  return unlinkedFile(root, relative);
}

export function assertContractOutputPath(root: string, relative: string): string {
  if (!CONTRACT_OUTPUT_FILES.includes(relative)) throw new EditError(422, "This path is outside the fixed contract outputs.");
  return unlinkedFile(root, relative);
}

export function unlinkedFile(root: string, relative: string): string {
  let file = realpathSync(root);
  for (const segment of relative.split("/")) {
    file = path.join(file, segment);
    try { if (lstatSync(file).isSymbolicLink()) throw new EditError(422, "GraphQL Codegen cannot write through a symbolic link."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return file;
}
