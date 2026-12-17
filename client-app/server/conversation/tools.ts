import { sanitizeDevelopmentText } from "aws-studio/development-logs";
import { text } from "../../src/sightline/safe";
import type { Mode, Snapshot } from "../../shared/model";

export type Provenance = "declared" | "synthesized" | "observed-local" | "observed-cloud" | "cached";
export interface Evidence {
  rows: readonly unknown[];
  provenance?: Provenance;
  observedAt?: string;
  omitted?: string[];
}
export interface ToolSource {
  snapshot: Snapshot;
  mode: Mode;
}
export const stringField = (maxLength = 600, choices?: readonly string[]) => ({
  type: "string" as const,
  minLength: 1,
  maxLength,
  ...(choices ? { enum: choices } : {}),
});
export const listField = { type: "array" as const, maxItems: 12, minItems: 1, items: stringField() };
type Property = ReturnType<typeof stringField> | typeof listField;
export type Args = Record<string, string | undefined> & { ids?: string[]; kinds?: string[] };
export interface Tool {
  name: string;
  description: string;
  properties: Record<string, Property>;
  required?: string[];
  read: (args: Args, signal: AbortSignal) => Evidence | Promise<Evidence>;
}

export function descriptor({ name, description, properties, required }: Tool) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { ...properties, cursor: stringField(64) },
      required: required ?? [],
    },
  };
}
export type Descriptor = ReturnType<typeof descriptor>;

function valid(value: unknown, field: Property): boolean {
  if (field.type === "array")
    return (
      Array.isArray(value) &&
      value.length >= field.minItems &&
      value.length <= field.maxItems &&
      value.every((item) => valid(item, field.items))
    );
  return (
    typeof value === "string" &&
    !!value.trim() &&
    !/[\x00-\x1f]/.test(value) &&
    value.length <= field.maxLength &&
    (!field.enum || field.enum.includes(value))
  );
}
export function validArgs({ inputSchema: schema }: Descriptor, value: unknown): value is Args {
  const properties: Record<string, Property> = schema.properties;
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    schema.required.every((key) => Object.hasOwn(value, key)) &&
    Object.entries(value).every(
      ([key, item]) => Object.hasOwn(properties, key) && valid(item, properties[key]!),
    ) &&
    JSON.stringify(value).length <= 4000
  );
}

export function safeText(value: string, size = 1600) {
  return text(
    sanitizeDevelopmentText(value).replace(
      /(?:\/(?:private|tmp|var|opt|etc|Volumes|mnt|srv|workspace)\/|\b[a-z]:[\\/])[^\s"'<>),;]*/gi,
      "[private path]",
    ),
    "conversation",
    [],
    size,
  );
}
/** Only for explicit projections. Never pass an unprojected snapshot or provider payload here. */
export function clean<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_, item) => (typeof item === "string" ? safeText(item, 3200) : item)),
  );
}
export const CALL_LIMIT = 8;
