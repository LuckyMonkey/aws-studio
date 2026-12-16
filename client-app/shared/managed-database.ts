import { DATABASE_SETTING_INPUTS, databaseSettingsProblem, resolveDatabaseSettings, type DatabaseSettings, type DatabaseSettingsInput, type DatabaseSettingsInspection } from "aws-studio/config/database";
import { isFrameworkManaged } from "./framework-management";
import type { ModeModel, ModelResource } from "./model";

export const APPLICATION_DATABASE_TITLE = "Application database";

/** The declaration and its physical implementations, under their original inspection identities. */
export function managedDatabaseTopology(model: ModeModel) {
  const declaration = model.managedDatabase;
  if (!declaration) return undefined;
  const writer = model.resources.find(resource => resource.id === declaration.resource);
  const parent = writer?.parent ?? declaration.resource.slice(0, declaration.resource.lastIndexOf("."));
  const stack = model.resources.find(resource => resource.kind === "stack" && resource.id === parent);
  const local = model.localServices?.find(service => service.id === "local:postgres");
  return {
    id: `database:${declaration.id}`,
    declaration,
    writer,
    stack,
    stackSelection: stack && `infrastructure:${stack.id.slice("resource:".length)}`,
    local,
    collapseStack: !!stack && isFrameworkManaged(model, stack.id),
  };
}

export type ManagedDatabaseTopology = NonNullable<ReturnType<typeof managedDatabaseTopology>>;

export interface DatabaseConsumer {
  readonly target: string;
  readonly title: string;
  readonly connection: "application" | "direct";
  readonly readers: boolean;
  readonly maxConnections: number;
}

/** Source-owned PostgreSQL settings, separate from live schema/table inspection. */
export interface ManagedDatabaseModel {
  readonly id: string;
  readonly resource: string;
  readonly networkId: string;
  readonly subnet: "private" | "isolated";
  readonly engine: "postgres";
  readonly databaseName: string;
  readonly provisioning?: "native" | "framework";
  readonly settings: DatabaseSettings;
  readonly authored: DatabaseSettingsInput;
  /** Symbolic catalog IDs only. Omitted by framework releases without input mapping support. */
  readonly settingsInputs?: DatabaseSettingInputMappings;
  readonly settingSources?: DatabaseSettingsInspection["sources"];
  /** Conventional local production preview. Deploy review validates the selected target. */
  readonly settingsPreview?: DatabaseSettingsPreview;
  readonly settingsTargets?: readonly DatabaseSettingsTarget[];
  /** Framework-normalized database bindings, including workloads disabled in this mode. */
  readonly consumers?: readonly DatabaseConsumer[];
}

export interface DatabaseSettingsPreview {
  readonly inputFile: string;
  readonly issue?: DatabaseSettingsInspection["issue"];
  readonly values?: Partial<DatabaseSettings>;
  readonly unavailable?: boolean;
}

export interface DatabaseSettingsTarget extends DatabaseSettingsPreview {
  readonly name: string;
  readonly sources?: DatabaseSettingsInspection["sources"];
}

export type DatabaseSettingsProjection = Pick<ManagedDatabaseModel, "settingSources" | "settingsPreview" | "settingsTargets">;

export interface DatabasePlacementEdit {
  readonly kind: "databasePlacement";
  readonly database: string;
  readonly vpc: string;
  readonly subnet: "private" | "isolated";
}

/** One primary database, with a union of declared consumers across both mode graphs. */
export function databaseConsumers(models: readonly ModeModel[], id: string): readonly DatabaseConsumer[] {
  const consumers = new Map<string, DatabaseConsumer>();
  for (const model of models) if (model.managedDatabase?.id === id) for (const consumer of model.managedDatabase.consumers ?? []) if (!consumers.has(consumer.target)) consumers.set(consumer.target, consumer);
  return [...consumers.values()].sort((a, b) => a.title.localeCompare(b.title) || a.target.localeCompare(b.target));
}

/** Placement is a separate coordinated source operation, never an infrastructure migration. */
export function readDatabasePlacementDraft(raw: unknown): DatabasePlacementEdit {
  const id = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
  if (!plainObject(raw) || Object.keys(raw).some(key => !["kind", "database", "vpc", "subnet"].includes(key)) || raw.kind !== "databasePlacement" || !id(raw.database) || !id(raw.vpc) || (raw.subnet !== "private" && raw.subnet !== "isolated")) {
    throw new Error("Database placement requires its declared ID, a registered VPC, and private or isolated subnets. The application database cannot be unplaced or public.");
  }
  return { kind: "databasePlacement", database: raw.database, vpc: raw.vpc, subnet: raw.subnet };
}

/** Changes configuration defaults; deployment remains a separate reviewed action. */
export interface DatabaseEdit {
  readonly kind: "database";
  readonly database: string;
  readonly settings: DatabaseSettingsInput;
  /** Omission preserves mapped inputs for older clients and ordinary settings edits. */
  readonly settingsInputs?: DatabaseSettingInputMappings;
}

export type DatabaseSettingInputMappings = Partial<Record<keyof DatabaseSettings, string>>;

export function databaseSettingInputResource(resource: ModelResource): boolean {
  const path = resource.path.join(".");
  return resource.kind === "input" && !resource.absent && resource.frameworkInput !== "database"
    && resource.id === `resource:${path}` && /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/.test(path)
    && (!!resource.fromEnv || resource.authoredValue !== undefined);
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

/** No identifiers, network changes, source expressions or arbitrary file paths. */
export function readDatabaseDraft(raw: unknown): DatabaseEdit {
  if (!plainObject(raw) || Object.keys(raw).some(key => !["kind", "database", "settings", "settingsInputs"].includes(key)) || raw.kind !== "database" || typeof raw.database !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw.database) || !plainObject(raw.settings)) {
    throw new Error("Database changes require a declared database ID and a PostgreSQL settings object. Identity and placement stay in the declaration.");
  }
  const settings = raw.settings as DatabaseSettingsInput;
  try { resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: settings }); }
  catch (error) { throw new Error(databaseSettingsProblem(error)); }
  const settingsInputs = raw.settingsInputs;
  if (settingsInputs !== undefined && (!plainObject(settingsInputs) || Object.entries(settingsInputs).some(([field, resource]) =>
    !Object.hasOwn(DATABASE_SETTING_INPUTS, field) || typeof resource !== "string" || !/^resource:[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/.test(resource)))) {
    throw new Error("Database input mappings require supported PostgreSQL setting names and declared public input references.");
  }
  return {
    kind: "database", database: raw.database,
    settings: Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value])) as DatabaseSettingsInput,
    ...(settingsInputs === undefined ? {} : { settingsInputs: { ...settingsInputs } as DatabaseSettingInputMappings }),
  };
}
