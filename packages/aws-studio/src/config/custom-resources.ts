export const CUSTOM_RESOURCE_OPERATIONS = ["create", "modify", "delete"] as const;

export type CustomResourceOperation = (typeof CUSTOM_RESOURCE_OPERATIONS)[number];

export interface CustomResourceProductionHooks {
  readonly postCreate?: boolean;
  readonly postModify?: boolean;
  readonly preDelete?: boolean;
}

export const CUSTOM_RESOURCE_HOOK_FIELDS = {
  create: "postCreate",
  modify: "postModify",
  delete: "preDelete",
} as const satisfies Record<CustomResourceOperation, keyof CustomResourceProductionHooks>;

export const CUSTOM_RESOURCE_OUTPUT_PREFIX = "framework:stack-hook:v1:";

/** The same lifecycle event is delivered by Studio's local runner and the production CLI. */
export type CustomResourceEvent = {
  readonly operation: CustomResourceOperation;
  readonly operationId: string;
} & (
  | { readonly mode: "dev" }
  | {
      readonly mode: "prod";
      readonly deployment: { readonly name: string; readonly account: string; readonly region: string };
    }
);

export function validateCustomResourceProductionHooks(
  hooks: CustomResourceProductionHooks | undefined,
  origin: string,
): CustomResourceProductionHooks | undefined {
  if (hooks === undefined) return undefined;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) {
    throw new Error(`${origin}.productionHooks must be an object.`);
  }
  const fields = Object.values(CUSTOM_RESOURCE_HOOK_FIELDS);
  for (const [field, enabled] of Object.entries(hooks)) {
    if (!fields.some(known => known === field) || typeof enabled !== "boolean") {
      throw new Error(`${origin}.productionHooks accepts boolean postCreate, postModify, and preDelete settings.`);
    }
  }
  return hooks;
}
