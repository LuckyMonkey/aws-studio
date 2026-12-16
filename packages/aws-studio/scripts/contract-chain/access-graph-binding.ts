import { isObjectType, type GraphQLSchema } from "graphql";
import { accessSourceAttachments } from "../../database/client-access";
import { accessGraphModelExtension } from "../../src/graphql/binding";
import type { Diagnostic } from "./graphql-chain";

/** Verify the schema that will execute, including registrations supplied by imported features. */
export function accessGraphBindingDiagnostics(source: string, schema: GraphQLSchema): Diagnostic[] {
  const governed = new Set(accessSourceAttachments(source).targets.flatMap((target) => "model" in target ? [target.model] : []));
  return Object.values(schema.getTypeMap()).flatMap((type) => {
    if (!isObjectType(type) || !governed.has(type.name) || type.extensions[accessGraphModelExtension] === type.name) return [];
    return [{
      code: "ACCESS_GRAPH_BINDING_REQUIRED",
      file: "compute/http/graphql-api/schema/index.ts",
      message: `GraphQL type ${type.name} exposes a governed model. Bind it to access: { model: "${type.name}" } using aws-studio/graphql/access.`,
    }];
  });
}
