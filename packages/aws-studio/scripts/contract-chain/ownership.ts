import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Who owns a file in the client API tree. Generated files belong to Codegen;
 * contract files are the operations the Contract Chain reviews and the
 * propagation agent may edit; application files are the developer's, and no
 * contract task may write them.
 */
export type SourceOwner = "generated" | "contract" | "application";

/**
 * Where a project's GraphQL operations live, as its Codegen documents declare.
 * `directory`: every `.ts` file under client-app/src/api is a contract file
 * (the original layout). `operations`: only `operations.ts` modules, their
 * tests and the GraphQL transport are; anything else under client-app/src/api
 * belongs to the application.
 */
export type ClientLayout = "directory" | "operations";

const API = "client-app/src/api";
const GENERATED = `${API}/generated`;
const TRANSPORT = `${API}/graphql`;

/** The only Codegen document declarations the fixed check accepts, one per layout. */
export const CODEGEN_DOCUMENTS: Readonly<Record<ClientLayout, readonly string[]>> = {
  directory: [`${API}/**/*.ts`, `!${GENERATED}/**`],
  operations: [`${API}/**/operations.ts`, `!${GENERATED}/**`],
};

const OPERATIONS_GLOB = /(["'`])client-app\/src\/api\/\*\*\/operations\.ts\1/;

/**
 * The layout as codegen.ts states it, read without evaluating the file. The
 * fixed Codegen check evaluates the same file and refuses a configuration
 * whose documents disagree with this reading, so the two cannot diverge.
 */
export function clientLayoutOf(codegenSource: string | null | undefined): ClientLayout {
  return codegenSource && OPERATIONS_GLOB.test(codegenSource) ? "operations" : "directory";
}

export function clientLayout(root: string): ClientLayout {
  let source: string | null = null;
  try { source = readFileSync(path.join(root, "codegen.ts"), "utf8"); } catch { /* No Codegen configuration: the original layout. */ }
  return clientLayoutOf(source);
}

/** The layout a documents array declares, or undefined for an unsupported one. */
export function clientLayoutOfDocuments(documents: unknown): ClientLayout | undefined {
  const text = JSON.stringify(documents);
  return (Object.keys(CODEGEN_DOCUMENTS) as ClientLayout[]).find((layout) => JSON.stringify(CODEGEN_DOCUMENTS[layout]) === text);
}

/** Owner of a repository-relative path under client-app/src/api; undefined elsewhere. */
export function clientFileOwner(name: string, layout: ClientLayout): SourceOwner | undefined {
  if (!name.startsWith(API + "/")) return undefined;
  if (name.startsWith(GENERATED + "/")) return "generated";
  if (layout === "directory") return "contract";
  const base = path.posix.basename(name);
  return base === "operations.ts" || base === "operations.test.ts" || name.startsWith(TRANSPORT + "/") ? "contract" : "application";
}

/** Files Codegen reads documents from in this layout. */
export function isClientDocumentFile(name: string, layout: ClientLayout): boolean {
  if (!name.startsWith(API + "/") || name.startsWith(GENERATED + "/") || !name.endsWith(".ts")) return false;
  return layout === "directory" || path.posix.basename(name) === "operations.ts";
}
