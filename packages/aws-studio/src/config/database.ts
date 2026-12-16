import { validateTags, validateManagedBy, validateRdsTags, mergeTags, type DeclarationTags, type ManagedBy } from "./tags";
import { cdkResourceGroup, isCdkResource, type CdkResource } from "./cdk-resources";
import { formatResourceReference, isResourceReference, resolveInput, resourceEnvContextKey, type Connectable, type ResourceReference } from "./resources";
import { isFrameworkNetwork, type FrameworkNetwork } from "./network";

/** PostgreSQL infrastructure policy. These names also appear in Studio. */
export interface DatabaseSettings {
  readonly instanceClass: string;
  readonly engineVersion: string;
  readonly storageType: "gp2" | "gp3" | "io2";
  readonly allocatedStorage: number;
  readonly maxAllocatedStorage: number;
  readonly iops?: number;
  readonly throughput?: number;
  readonly backupRetentionDays: number;
  readonly backupWindow?: string;
  readonly maintenanceWindow?: string;
  readonly logExports: readonly string[];
  readonly logRetentionDays: number;
  readonly multiAz: boolean;
  readonly allowMajorVersionUpgrade: boolean;
  readonly autoMinorVersionUpgrade: boolean;
  readonly applyImmediately?: boolean;
  readonly readReplicaCount: number;
  readonly readReplicaInstanceClass: string;
  readonly readReplicaMultiAz: boolean;
  readonly proxyEnabled: boolean;
  readonly proxyMaxConnectionsPercent: number;
  readonly proxyBorrowTimeoutSeconds: number;
  readonly proxyIdleClientTimeoutSeconds: number;
}

/** Omitted settings retain the framework's established infrastructure defaults. */
export type DatabaseSettingsInput = Partial<DatabaseSettings>;

/** Review these settings explicitly for each new production target; historical defaults remain unchanged. */
export const DATABASE_PRODUCTION_SETTINGS_V1 = Object.freeze({
  engineVersion: "16",
  instanceClass: "db.m7g.large",
  storageType: "gp3",
  allocatedStorage: 100,
  maxAllocatedStorage: 500,
  multiAz: true,
  backupRetentionDays: 14,
  applyImmediately: false,
  logExports: Object.freeze(["postgresql", "upgrade", "iam-db-auth-error"]),
  logRetentionDays: 30,
} satisfies DatabaseSettingsInput);

export interface DatabaseMonitoringPolicy {
  /** Existing standard SNS topic in the deployment account and region. */
  readonly alarmTopicArn: string;
  readonly lowStorageGiB?: number;
  readonly lowMemoryMiB?: number;
  readonly maxConnections?: number;
  readonly replicaLagSeconds?: number;
}

/** Public inputs supplying production settings at synthesis. Literal settings are their fallback. */
export type DatabaseSettingInputs = Partial<Record<keyof DatabaseSettings, ResourceReference<"string">>>;

export interface DatabaseSettingSource {
  readonly kind: "context" | "override" | "mapping" | "literal" | "default";
  /** The winning public parameter, or the parameter that fell through to a fallback. */
  readonly input?: string;
  readonly variable?: string;
  readonly contextKey?: string;
}

export interface DatabaseSettingsInspection {
  readonly sources: Readonly<Partial<Record<keyof DatabaseSettings, DatabaseSettingSource>>>;
  /** Resolved settings whose values do not come from deployment inputs or CDK context. */
  readonly values?: Readonly<Partial<DatabaseSettings>>;
  readonly issue?: { readonly settings: readonly (keyof DatabaseSettings)[]; readonly message: string };
}

/** Deliberate per-deployment overrides; CDK context wins over the inputs file. */
export const DATABASE_SETTING_INPUTS = {
  instanceClass: "DATABASE_INSTANCE_CLASS",
  engineVersion: "DATABASE_ENGINE_VERSION",
  storageType: "DATABASE_STORAGE_TYPE",
  allocatedStorage: "DATABASE_ALLOCATED_STORAGE_GIB",
  maxAllocatedStorage: "DATABASE_MAX_ALLOCATED_STORAGE_GIB",
  iops: "DATABASE_STORAGE_IOPS",
  throughput: "DATABASE_STORAGE_THROUGHPUT_MIBPS",
  backupRetentionDays: "DATABASE_BACKUP_RETENTION_DAYS",
  backupWindow: "DATABASE_BACKUP_WINDOW",
  maintenanceWindow: "DATABASE_MAINTENANCE_WINDOW",
  logExports: "DATABASE_CLOUDWATCH_LOGS_EXPORTS",
  logRetentionDays: "DATABASE_LOG_RETENTION_DAYS",
  multiAz: "DATABASE_MULTI_AZ",
  allowMajorVersionUpgrade: "DATABASE_ALLOW_MAJOR_VERSION_UPGRADE",
  autoMinorVersionUpgrade: "DATABASE_AUTO_MINOR_VERSION_UPGRADE",
  applyImmediately: "DATABASE_APPLY_IMMEDIATELY",
  readReplicaCount: "DATABASE_READ_REPLICA_COUNT",
  readReplicaInstanceClass: "DATABASE_READ_REPLICA_INSTANCE_CLASS",
  readReplicaMultiAz: "DATABASE_READ_REPLICA_MULTI_AZ",
  proxyEnabled: "DATABASE_PROXY_ENABLED",
  proxyMaxConnectionsPercent: "DATABASE_PROXY_MAX_CONNECTIONS_PERCENT",
  proxyBorrowTimeoutSeconds: "DATABASE_PROXY_BORROW_TIMEOUT_SECONDS",
  proxyIdleClientTimeoutSeconds: "DATABASE_PROXY_IDLE_CLIENT_TIMEOUT_SECONDS",
} as const satisfies Record<keyof DatabaseSettings, string>;

const settingByVariable = new Map(Object.entries(DATABASE_SETTING_INPUTS).map(
  ([field, variable]) => [variable, field as keyof DatabaseSettings] as const,
));
type DatabaseSettingVariable = typeof DATABASE_SETTING_INPUTS[keyof DatabaseSettings];

const BOOLEAN_SETTINGS = new Set(["multiAz", "allowMajorVersionUpgrade", "autoMinorVersionUpgrade", "applyImmediately", "readReplicaMultiAz", "proxyEnabled"]);
const STRING_SETTINGS = new Set(["instanceClass", "engineVersion", "storageType", "backupWindow", "maintenanceWindow", "readReplicaInstanceClass"]);

/** Refuse unknown keys and coercion before values enter the deployment parser. */
export function assertDatabaseSettingsInput(value: unknown): asserts value is DatabaseSettingsInput | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value) || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error("Database settings must be a plain object of PostgreSQL settings.");
  for (const [key, field] of Object.entries(value)) {
    if (!Object.prototype.hasOwnProperty.call(DATABASE_SETTING_INPUTS, key)) throw new Error(`Unknown database setting "${key}". Use a supported DatabaseSettings field.`);
    if (field === undefined) continue;
    if (key === "logExports") {
      if (!Array.isArray(field) || field.some(entry => typeof entry !== "string")) throw new Error("Database settings.logExports must be an array of PostgreSQL log names.");
    } else {
      const type = BOOLEAN_SETTINGS.has(key) ? "boolean" : STRING_SETTINGS.has(key) ? "string" : "number";
      if (typeof field !== type) throw new Error(`Database settings.${key} must be ${type === "number" ? "a number" : type === "boolean" ? "true or false" : "a string"}.`);
    }
  }
}

export function assertDatabaseSettingInputs(value: unknown): asserts value is DatabaseSettingInputs | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value) || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error("Database settingsInputs must map setting names to declared public inputs.");
  for (const [key, reference] of Object.entries(value)) {
    if (!Object.prototype.hasOwnProperty.call(DATABASE_SETTING_INPUTS, key)) throw new Error(`Unknown database settings input "${key}". Use a supported DatabaseSettings field.`);
    if (!isResourceReference(reference) || reference.kind !== "string" || !Array.isArray(reference.path) || !reference.path.length
      || reference.attribute !== undefined || reference.secretArn || reference.secretField
      || (!reference.fromEnv && reference.authoredValue === undefined && !Object.values(reference.modes ?? {}).some(mode => mode.value !== undefined))) {
      throw new Error(`Database settingsInputs.${key} must reference a declared public input.`);
    }
  }
}

export const DATABASE_BRAND = "aws-studio/database" as const;
export type DatabaseRolePolicy = "split-v1";

/** Native references remain useful for framework integrations and test fixtures. */
export interface DatabaseReference {
  readonly tags?: DeclarationTags;
  /** "framework" keeps AWS Studio from changing this declaration; absent means developer managed. */
  readonly managedBy?: ManagedBy;
  readonly resource: CdkResource<Connectable>;
  readonly vpc: FrameworkNetwork;
}

export interface DatabaseDeclaration extends Omit<DatabaseReference, "resource"> {
  /** Stable declaration identity. It never determines the deployed RDS construct ID. */
  readonly id: string;
  /** Omit for framework-provisioned PostgreSQL. Supply a native resource to retain custom CDK. */
  readonly resource?: DatabaseReference["resource"];
  readonly subnet?: "private" | "isolated";
  readonly engine?: "postgres";
  readonly databaseName?: string;
  readonly rolePolicy?: DatabaseRolePolicy;
  readonly monitoring?: DatabaseMonitoringPolicy;
  readonly settings?: DatabaseSettingsInput;
  readonly settingsInputs?: DatabaseSettingInputs;
}

export interface FrameworkDatabase extends DatabaseReference {
  readonly $database: typeof DATABASE_BRAND;
  /** Earlier framework releases omit this field and use native CDK. */
  readonly provisioning?: "framework" | "native";
  readonly id: string;
  readonly subnet: "private" | "isolated";
  readonly engine: "postgres";
  readonly databaseName: string;
  readonly rolePolicy?: DatabaseRolePolicy;
  readonly monitoring?: Readonly<DatabaseMonitoringPolicy>;
  readonly settings: Readonly<DatabaseSettingsInput>;
  readonly settingsInputs?: Readonly<DatabaseSettingInputs>;
}

export function isFrameworkDatabase(value: unknown): value is FrameworkDatabase {
  return !!value && typeof value === "object" && (value as FrameworkDatabase).$database === DATABASE_BRAND;
}

/** The internal catalog paths are the existing RdsStack inventory and connection identities. */
export const APPLICATION_DATABASE_GROUP = "rds";
export function applicationDatabaseGroup(tags?: DeclarationTags) {
  return cdkResourceGroup<{ readonly database: Connectable & { readonly node: { readonly id: string; readonly path: string } } }>(
    [APPLICATION_DATABASE_GROUP], false, { tags },
  );
}

export function assertDatabaseReference(value: unknown): asserts value is DatabaseReference {
  const candidate = value as DatabaseReference | undefined;
  if (!candidate || !isCdkResource(candidate.resource) || candidate.resource.path.length < 2 || !isFrameworkNetwork(candidate.vpc)) {
    throw new Error("database takes an imported defineDatabase({ id, vpc: importedVpc }) declaration or a native database reference.");
  }
}

/** Explain authored policy failures using the declaration's public vocabulary. */
export function databaseSettingsProblem(error: unknown): string {
  let message = error instanceof InvalidDatabaseSettings ? error.reason : error instanceof Error ? error.message : String(error);
  for (const [field, input] of Object.entries(DATABASE_SETTING_INPUTS)) message = message.split(input).join(`settings.${field}`);
  return message;
}

/** Describe PostgreSQL while preserving the established stack and construct scopes. */
export function defineDatabase(declaration: DatabaseDeclaration): FrameworkDatabase {
  if (!declaration || typeof declaration !== "object" || Array.isArray(declaration)) throw new Error("defineDatabase takes a literal database declaration.");
  for (const key of Object.keys(declaration)) {
    if (!["tags", "managedBy", "id", "resource", "vpc", "subnet", "engine", "databaseName", "rolePolicy", "monitoring", "settings", "settingsInputs"].includes(key)) throw new Error(`Database declares unknown field "${key}". Put infrastructure options inside settings.`);
  }
  if (typeof declaration.id !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(declaration.id)) throw new Error("Database id must start with a lowercase letter and contain lowercase letters, digits, or single hyphens, such as application.");
  const provisioned = declaration.resource === undefined;
  if (declaration.rolePolicy !== undefined && declaration.rolePolicy !== "split-v1") throw new Error('Database rolePolicy must be "split-v1" or left out.');
  if (declaration.rolePolicy && !provisioned) throw new Error('Database rolePolicy "split-v1" requires framework-provisioned PostgreSQL. Define roles explicitly in the native database stack.');
  const monitoring = declaration.monitoring;
  if (monitoring !== undefined) {
    if (!provisioned) throw new Error("Database monitoring requires framework-provisioned PostgreSQL. Define alarms in the native database stack.");
    if (!monitoring || typeof monitoring !== "object" || Array.isArray(monitoring)
      || typeof monitoring.alarmTopicArn !== "string" || !/^arn:(?:aws|aws-us-gov|aws-cn):sns:[a-z][a-z0-9-]*:\d{12}:[A-Za-z0-9_-]{1,256}$/.test(monitoring.alarmTopicArn)) {
      throw new Error("Database monitoring needs the ARN of an existing standard SNS alarm topic.");
    }
    for (const [key, value] of Object.entries(monitoring)) {
      if (key === "alarmTopicArn") continue;
      if (!["lowStorageGiB", "lowMemoryMiB", "maxConnections", "replicaLagSeconds"].includes(key)
        || value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)) {
        throw new Error(`Invalid database monitoring setting "${key}". Use a supported positive whole-number threshold.`);
      }
    }
  }
  const resource = provisioned ? applicationDatabaseGroup(declaration.tags).database : declaration.resource;
  assertDatabaseReference({ resource, vpc: declaration.vpc });
  validateRdsTags(mergeTags(`Database "${declaration.id}"`, resource.effectiveTags ?? resource.tags, declaration.tags), `Database "${declaration.id}"`);
  const subnet = declaration.subnet ?? "isolated";
  if (subnet !== "private" && subnet !== "isolated") throw new Error(`Database "${declaration.id}" subnet must be "private" or "isolated". Databases are never public.`);
  const engine = declaration.engine ?? "postgres";
  if (engine !== "postgres") throw new Error(`Database "${declaration.id}" engine must be "postgres"; the framework creates an IAM-only PostgreSQL login.`);
  const databaseName = declaration.databaseName ?? "app_db";
  if (typeof databaseName !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(databaseName)) throw new Error(`Database "${declaration.id}" databaseName must start with a letter and contain up to 63 letters, digits, or underscores.`);
  const settings = declaration.settings ?? {};
  assertDatabaseSettingInputs(declaration.settingsInputs);
  try {
    const resolved = resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: settings });
    if (declaration.rolePolicy && Number(resolved.engineVersion.split(".")[0]) < 16) throw new Error('Database rolePolicy "split-v1" requires PostgreSQL 16 or newer.');
  }
  catch (error) {
    throw new Error(`Database "${declaration.id}": ${databaseSettingsProblem(error)}`);
  }
  return Object.freeze({
    tags: validateTags(declaration.tags, `Database "${declaration.id}"`),
    ...(declaration.managedBy === undefined ? {} : { managedBy: validateManagedBy(declaration.managedBy, `Database "${declaration.id}"`)! }),
    $database: DATABASE_BRAND, id: declaration.id, resource, vpc: declaration.vpc,
    provisioning: provisioned ? "framework" : "native",
    subnet, engine, databaseName,
    ...(declaration.rolePolicy === undefined ? {} : { rolePolicy: declaration.rolePolicy }),
    ...(monitoring === undefined ? {} : { monitoring: Object.freeze({ ...monitoring }) }),
    settings: Object.freeze({ ...settings, ...(settings.logExports === undefined ? {} : { logExports: Object.freeze([...settings.logExports]) }) }),
    settingsInputs: Object.freeze({ ...declaration.settingsInputs }),
  });
}

/** Resolve authored defaults for GUI/model consumers without deployment overrides. */
export function databaseSettings(database: FrameworkDatabase): DatabaseSettings {
  return resolveDatabaseSettings({ getContext: () => undefined, env: {}, defaults: database.settings });
}

export interface DatabaseSettingsSources {
  readonly getContext: (key: string) => unknown;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Authored fallback settings, after explicit overrides and mapped inputs. */
  readonly defaults?: DatabaseSettingsInput;
  readonly inputs?: Readonly<DatabaseSettingInputs>;
}

/** Application infrastructure policy, independent of workload connection declarations. */
export function resolveDatabaseSettings(options: DatabaseSettingsSources): DatabaseSettings {
  return resolveSettings(options, {});
}

/** Run the synthesis rules and disclose only source-authored values and public defaults. */
export function inspectDatabaseSettings(options: DatabaseSettingsSources): DatabaseSettingsInspection {
  const sources: Partial<Record<keyof DatabaseSettings, DatabaseSettingSource>> = {};
  try {
    const resolved = resolveSettings(options, sources);
    const isPublic = (field: keyof DatabaseSettings): boolean => {
      const source = sources[field];
      return !!source && source.kind !== "context" && source.kind !== "override" && !source.contextKey && !source.variable;
    };
    const values = Object.fromEntries((Object.keys(resolved) as (keyof DatabaseSettings)[])
      .filter(field => resolved[field] !== undefined && isPublic(field))
      .filter(field => field !== "readReplicaInstanceClass" || sources[field]?.kind !== "default" || isPublic("instanceClass"))
      .map(field => [field, resolved[field]]));
    return { sources, values };
  }
  catch (error) {
    return {
      sources,
      issue: error instanceof InvalidDatabaseSettings
        ? { settings: error.settings, message: error.message }
        : { settings: [], message: "The PostgreSQL settings declaration could not be validated." },
    };
  }
}

class InvalidDatabaseSettings extends Error {
  constructor(readonly reason: string, readonly settings: readonly (keyof DatabaseSettings)[], sources: DatabaseSettingsInspection["sources"]) {
    const details = settings.map(field => {
      const source = sources[field];
      const from = source?.contextKey ? `CDK context ${source.contextKey}`
        : source?.kind === "override" ? source.variable
        : source?.kind === "mapping" ? `inputs.${source.input?.slice("resource:".length)}${source.variable ? ` (${source.variable})` : ""}`
        : source?.kind === "literal" ? "inline value" : "framework default";
      return `settings.${field} from ${from}`;
    });
    super(`${reason} Check ${details.join(", ")}.`);
  }
}

function resolveSettings({ getContext, env, defaults, inputs }: DatabaseSettingsSources, sources: Partial<Record<keyof DatabaseSettings, DatabaseSettingSource>>): DatabaseSettings {
  assertDatabaseSettingsInput(defaults);
  assertDatabaseSettingInputs(inputs);
  const fail = (message: string, ...fields: DatabaseSettingVariable[]): never => {
    throw new InvalidDatabaseSettings(message, fields.map(field => settingByVariable.get(field)!), sources);
  };
  const text = (value: unknown) => value === undefined || value === null ? undefined : String(value).trim() || undefined;
  const read = (key: DatabaseSettingVariable): string | undefined => {
    const field = settingByVariable.get(key)!;
    const contextKey = resourceEnvContextKey(key);
    const context = text(getContext(contextKey));
    if (context !== undefined) {
      sources[field] = { kind: "context", contextKey };
      return context;
    }
    const override = text(env[key]);
    if (override !== undefined) {
      sources[field] = { kind: "override", variable: key };
      return override;
    }
    const input = inputs?.[field];
    const inputId = input && `resource:${input.path.join(".")}`;
    if (input) {
      const result = resolveInput(input, { getContext, env });
      const variable = input.fromEnv;
      if (result.state === "missing") {
        sources[field] = { kind: "mapping", input: inputId, ...(variable ? { variable } : {}) };
        fail(`Database settingsInputs.${field}: ${formatResourceReference(input)} requires a value.`, key);
      }
      if ("value" in result && (result.state === "invalid" || result.value.trim() !== "")) {
        const mappedContextKey = variable && resourceEnvContextKey(variable);
        const fromExternal = result.state !== "fallback" && input.authoredValue === undefined;
        const contextSupplied = fromExternal && mappedContextKey && text(getContext(mappedContextKey)) !== undefined;
        sources[field] = {
          kind: "mapping", input: inputId,
          ...(contextSupplied ? { contextKey: mappedContextKey }
            : fromExternal && variable && text(env[variable]) !== undefined ? { variable } : {}),
        };
        if (result.state === "invalid") fail(`Database settingsInputs.${field}: ${formatResourceReference(input)} does not match its allowed values.`, key);
        return result.value;
      }
    }
    const fallback = defaults?.[field];
    sources[field] = { kind: fallback === undefined ? "default" : "literal", ...(inputId ? { input: inputId } : {}) };
    return fallback === undefined ? undefined : Array.isArray(fallback) ? fallback.join(",") : String(fallback);
  };
  const boolean = (key: DatabaseSettingVariable, fallback?: boolean): boolean | undefined => {
    const value = read(key)?.toLowerCase();
    if (value === undefined) return fallback;
    if (value !== "true" && value !== "false") fail(`${key} must be "true" or "false".`, key);
    return value === "true";
  };
  const integer = (key: DatabaseSettingVariable, min: number, max: number, fallback?: number): number | undefined => {
    const value = read(key);
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      fail(`${key} must be a whole number from ${min} to ${max}.`, key);
    }
    return parsed;
  };
  const instanceClass = (key: DatabaseSettingVariable, fallback: string): string => {
    const value = read(key) ?? fallback;
    if (!/^db\.[a-z][a-z0-9-]*\.(?:[a-z]+|\d+xlarge)$/.test(value)) fail(`${key} must be an RDS instance class, such as db.t3.micro.`, key);
    return value;
  };
  const instance = instanceClass("DATABASE_INSTANCE_CLASS", "db.t3.micro");
  const replicaInstance = instanceClass("DATABASE_READ_REPLICA_INSTANCE_CLASS", instance);
  const engineVersion = read("DATABASE_ENGINE_VERSION") ?? "16";
  if (!/^[1-9]\d*(?:\.\d+)?$/.test(engineVersion)) fail("DATABASE_ENGINE_VERSION must be a PostgreSQL major or major.minor version.", "DATABASE_ENGINE_VERSION");
  const storageType = read("DATABASE_STORAGE_TYPE") ?? "gp2";
  if (!["gp2", "gp3", "io2"].includes(storageType)) fail("DATABASE_STORAGE_TYPE must be gp2, gp3, or io2.", "DATABASE_STORAGE_TYPE");
  const allocatedStorage = integer("DATABASE_ALLOCATED_STORAGE_GIB", storageType === "io2" ? 100 : 20, 65536, 20)!;
  // A default must satisfy the selected storage type too.
  if (storageType === "io2" && allocatedStorage < 100) fail("DATABASE_ALLOCATED_STORAGE_GIB must be at least 100 for io2.", "DATABASE_ALLOCATED_STORAGE_GIB", "DATABASE_STORAGE_TYPE");
  const maxAllocatedStorage = integer("DATABASE_MAX_ALLOCATED_STORAGE_GIB", 0, 65536, 100)!;
  if (maxAllocatedStorage !== 0 && maxAllocatedStorage < Math.ceil(allocatedStorage * 1.1)) {
    fail("DATABASE_MAX_ALLOCATED_STORAGE_GIB must be 0 or at least 10% above DATABASE_ALLOCATED_STORAGE_GIB.", "DATABASE_MAX_ALLOCATED_STORAGE_GIB", "DATABASE_ALLOCATED_STORAGE_GIB");
  }
  const iops = integer("DATABASE_STORAGE_IOPS", 1000, 256000);
  const throughput = integer("DATABASE_STORAGE_THROUGHPUT_MIBPS", 125, 4000);
  if (storageType === "gp2" && (iops !== undefined || throughput !== undefined)) fail("gp2 does not accept DATABASE_STORAGE_IOPS or DATABASE_STORAGE_THROUGHPUT_MIBPS.", "DATABASE_STORAGE_TYPE", "DATABASE_STORAGE_IOPS", "DATABASE_STORAGE_THROUGHPUT_MIBPS");
  if (storageType !== "gp3" && throughput !== undefined) fail("DATABASE_STORAGE_THROUGHPUT_MIBPS applies only to gp3.", "DATABASE_STORAGE_THROUGHPUT_MIBPS", "DATABASE_STORAGE_TYPE");
  if (storageType === "gp3") {
    if (allocatedStorage < 400 && (iops !== undefined || throughput !== undefined)) fail("Custom gp3 IOPS/throughput for PostgreSQL requires at least 400 GiB.", "DATABASE_ALLOCATED_STORAGE_GIB", "DATABASE_STORAGE_IOPS", "DATABASE_STORAGE_THROUGHPUT_MIBPS");
    if (iops !== undefined && (iops < 12000 || iops > 64000 || iops > allocatedStorage * 500)) fail("gp3 IOPS must be 12000–64000 and no more than 500 per GiB.", "DATABASE_STORAGE_IOPS", "DATABASE_ALLOCATED_STORAGE_GIB");
    if (throughput !== undefined && (throughput < 500 || throughput > (iops ?? 12000) * 0.25)) fail("gp3 throughput must be 500–4000 MiB/s and no more than 0.25 times IOPS.", "DATABASE_STORAGE_THROUGHPUT_MIBPS", "DATABASE_STORAGE_IOPS");
  }
  if (storageType === "io2") {
    const io2Iops = iops ?? fail("io2 requires DATABASE_STORAGE_IOPS.", "DATABASE_STORAGE_IOPS", "DATABASE_STORAGE_TYPE");
    // Known pre-Nitro families have the lower ratio; AWS validates regional/class availability.
    const preNitro = (value: string) => /^db\.(?:t2|m3|m4|r3|r4|x1|x1e)\./.test(value);
    const ratio = preNitro(instance) || preNitro(replicaInstance) ? 500 : 1000;
    if (io2Iops > allocatedStorage * ratio || io2Iops < (maxAllocatedStorage || allocatedStorage) * 0.5) fail(`io2 IOPS/storage ratio must be 0.5–${ratio}, including the autoscaling ceiling.`, "DATABASE_STORAGE_IOPS", "DATABASE_ALLOCATED_STORAGE_GIB", "DATABASE_MAX_ALLOCATED_STORAGE_GIB", "DATABASE_INSTANCE_CLASS", "DATABASE_READ_REPLICA_INSTANCE_CLASS");
  }
  const backupRetentionDays = integer("DATABASE_BACKUP_RETENTION_DAYS", 0, 35, 7)!;
  const readReplicaCount = integer("DATABASE_READ_REPLICA_COUNT", 0, 15, 0)!;
  if (readReplicaCount > 0 && backupRetentionDays === 0) fail("DATABASE_READ_REPLICA_COUNT requires positive DATABASE_BACKUP_RETENTION_DAYS.", "DATABASE_READ_REPLICA_COUNT", "DATABASE_BACKUP_RETENTION_DAYS");

  const time = (value: string, variable: DatabaseSettingVariable): number => {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return fail("Database windows must use valid UTC HH:mm times.", variable);
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const backupWindow = read("DATABASE_BACKUP_WINDOW");
  let backupStart: number | undefined;
  let backupLength = 0;
  if (backupWindow) {
    const parts = backupWindow.split("-");
    if (parts.length !== 2) fail("DATABASE_BACKUP_WINDOW must be HH:mm-HH:mm in UTC.", "DATABASE_BACKUP_WINDOW");
    backupStart = time(parts[0]!, "DATABASE_BACKUP_WINDOW");
    backupLength = (time(parts[1]!, "DATABASE_BACKUP_WINDOW") - backupStart + 1440) % 1440;
    if (backupLength < 30) fail("DATABASE_BACKUP_WINDOW must be at least 30 minutes.", "DATABASE_BACKUP_WINDOW");
  }
  const maintenanceWindow = read("DATABASE_MAINTENANCE_WINDOW");
  if (maintenanceWindow) {
    const match = /^(mon|tue|wed|thu|fri|sat|sun):(\d{2}:\d{2})-(mon|tue|wed|thu|fri|sat|sun):(\d{2}:\d{2})$/.exec(maintenanceWindow);
    if (!match) return fail("DATABASE_MAINTENANCE_WINDOW must be ddd:HH:mm-ddd:HH:mm in UTC.", "DATABASE_MAINTENANCE_WINDOW");
    const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    const start = days.indexOf(match[1]!) * 1440 + time(match[2]!, "DATABASE_MAINTENANCE_WINDOW");
    const end = days.indexOf(match[3]!) * 1440 + time(match[4]!, "DATABASE_MAINTENANCE_WINDOW");
    const length = (end - start + 10080) % 10080;
    if (length < 30) fail("DATABASE_MAINTENANCE_WINDOW must be at least 30 minutes.", "DATABASE_MAINTENANCE_WINDOW");
    if (backupStart !== undefined) {
      for (let minute = 0; minute < length; minute++) {
        if (((start + minute) % 1440 - backupStart + 1440) % 1440 < backupLength) fail("DATABASE_BACKUP_WINDOW and DATABASE_MAINTENANCE_WINDOW must not overlap.", "DATABASE_BACKUP_WINDOW", "DATABASE_MAINTENANCE_WINDOW");
      }
    }
  }
  const logExports = [...new Set((read("DATABASE_CLOUDWATCH_LOGS_EXPORTS") ?? "").split(",").map(v => v.trim()).filter(Boolean))];
  if (logExports.some(v => !["postgresql", "upgrade", "iam-db-auth-error"].includes(v))) fail("DATABASE_CLOUDWATCH_LOGS_EXPORTS accepts postgresql,upgrade,iam-db-auth-error.", "DATABASE_CLOUDWATCH_LOGS_EXPORTS");
  const logRetentionDays = integer("DATABASE_LOG_RETENTION_DAYS", 1, 3653, 30)!;
  if (![1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653].includes(logRetentionDays)) fail("DATABASE_LOG_RETENTION_DAYS must be a supported CloudWatch retention period.", "DATABASE_LOG_RETENTION_DAYS");
  return {
    instanceClass: instance, engineVersion, storageType: storageType as "gp2" | "gp3" | "io2",
    allocatedStorage, maxAllocatedStorage, iops, throughput, backupRetentionDays,
    backupWindow, maintenanceWindow, logExports, logRetentionDays,
    multiAz: boolean("DATABASE_MULTI_AZ", false)!,
    allowMajorVersionUpgrade: boolean("DATABASE_ALLOW_MAJOR_VERSION_UPGRADE", false)!,
    autoMinorVersionUpgrade: boolean("DATABASE_AUTO_MINOR_VERSION_UPGRADE", true)!,
    applyImmediately: boolean("DATABASE_APPLY_IMMEDIATELY"),
    readReplicaCount, readReplicaInstanceClass: replicaInstance,
    readReplicaMultiAz: boolean("DATABASE_READ_REPLICA_MULTI_AZ", false)!,
    proxyEnabled: boolean("DATABASE_PROXY_ENABLED", false)!,
    proxyMaxConnectionsPercent: integer("DATABASE_PROXY_MAX_CONNECTIONS_PERCENT", 1, 100, 90)!,
    proxyBorrowTimeoutSeconds: integer("DATABASE_PROXY_BORROW_TIMEOUT_SECONDS", 0, 3600, 15)!,
    proxyIdleClientTimeoutSeconds: integer("DATABASE_PROXY_IDLE_CLIENT_TIMEOUT_SECONDS", 1, 28800, 1800)!,
  };
}


