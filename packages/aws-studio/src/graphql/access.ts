import SchemaBuilder, {
  BasePlugin,
  type FieldNullability,
  type InputFieldMap,
  type InputShapeFromFields,
  type PothosOutputFieldConfig,
  type PothosTypeConfig,
  type SchemaTypes,
  type TypeParam,
} from "@pothos/core";
import { GraphQLError, isAbstractType, type GraphQLFieldResolver, type GraphQLResolveInfo, type GraphQLSchema } from "graphql";
import type { AccessRow, AccessRuntime, AccessViewer } from "../../database/access-runtime";
import type { AccessPolicy, ClientAccessSettings, RowAccessSettings, WriteVerb } from "../../database/client-access";
import { accessGraphModelExtension } from "./binding";

export const accessGraphPlugin = "awsStudioAccessGraph";

type Binding = { readonly model: string };
type WriteBinding = Binding & { readonly verb: WriteVerb; readonly command?: string };
type Page = { readonly offset: number; readonly limit: number };
type FieldAccess<Args> = WriteBinding | {
  readonly field?: string;
  readonly permission?: string;
  readonly page?: (args: Args) => Page;
};

interface PolicyOptions {
  readonly policy: AccessPolicy;
  readonly rows: RowAccessSettings;
  readonly settings: ClientAccessSettings;
}

declare global {
  namespace PothosSchemaTypes {
    interface Plugins<Types extends SchemaTypes> {
      [accessGraphPlugin]: AccessGraphPlugin<Types>;
    }
    interface SchemaBuilderOptions<Types extends SchemaTypes> {
      accessGraph?: PolicyOptions;
    }
    interface ObjectTypeOptions<Types extends SchemaTypes, Shape> {
      access?: Binding;
    }
    interface FieldOptions<
      Types extends SchemaTypes,
      ParentShape,
      Type extends TypeParam<Types>,
      Nullable extends FieldNullability<Type>,
      Args extends InputFieldMap,
      ResolveShape,
      ResolveReturnShape
    > {
      access?: FieldAccess<InputShapeFromFields<Args>>;
    }
  }
}

export interface GraphQLAccessContext {
  readonly runtime: AccessRuntime;
  readonly viewer: () => Promise<AccessViewer>;
  /**
   * Present when the context was created from a runtime factory: replaces the
   * request's snapshot, so facts read before a write are read again. The
   * plugin calls it after each authorized write completes.
   */
  readonly refresh?: () => void;
  /**
   * Present when the context came from `createGraphQLAccessContext`: points the
   * request at the application user a resolver has just created for this
   * session (first sign-in provisioning). The field's result, its payload's
   * fields and later writes are judged as that user.
   */
  readonly identify?: (viewer: AccessViewer) => void;
}

/**
 * Use a request snapshot and a viewer lookup derived from the verified session.
 * The viewer is loaded once, before the first bound field resolves, so an
 * unauthenticated request never reaches a resolver and a write's check never
 * reads the session inside the write's transaction. For a signed-in session
 * that has no application user yet, `loadViewer` returns `null`: the request's
 * viewer is then empty, every rule matches no row and every write is refused,
 * until the resolver that creates the user calls `identify`. Pass a factory such as
 * `() => database.access.forRequest()` instead of a snapshot so a mutation's
 * payload is judged against the facts its write changed (a membership it
 * created or removed), not the ones the request read before it.
 */
/** The viewer of a session with no application user: no key, so the runtime matches it to no row. */
const NO_APPLICATION_USER: AccessViewer = Object.freeze({});

export function createGraphQLAccessContext(
  runtime: AccessRuntime | (() => AccessRuntime),
  loadViewer: () => Promise<AccessViewer | null>,
): GraphQLAccessContext {
  let viewer: Promise<AccessViewer> | undefined;
  const load = () => viewer ??= Promise.resolve().then(loadViewer).then((loaded) => loaded ?? NO_APPLICATION_USER);
  const identify = (next: AccessViewer) => { viewer = Promise.resolve(Object.freeze({ ...next })); };
  if (typeof runtime !== "function") return { runtime, viewer: load, identify };
  let current = runtime();
  return {
    get runtime() { return current; },
    viewer: load,
    identify,
    refresh: () => { current = runtime(); },
  };
}

function requestAccess(context: unknown): GraphQLAccessContext {
  const access = (context as { access?: GraphQLAccessContext } | undefined)?.access;
  if (!access?.runtime || !access.viewer) throw new GraphQLError("Access Graph request context is required.");
  return access;
}

function accessRow(value: unknown): AccessRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new GraphQLError("Access Graph requires a model row.");
  return value as AccessRow;
}

/** Use on full candidate rows before counting or slicing. */
export async function visibleGraphQLRows<Row extends AccessRow>(access: GraphQLAccessContext, model: string, rows: readonly Row[]): Promise<Row[]> {
  const viewer = await access.viewer();
  const decisions = await Promise.all(rows.map((row) => access.runtime.visible(model, accessRow(row), viewer)));
  return rows.filter((_, index) => decisions[index]);
}

type WriteState = { readonly binding: WriteBinding; readonly access: GraphQLAccessContext; checked?: Promise<unknown> };
const writes = new WeakMap<GraphQLResolveInfo, WriteState>();

/** One write's decision, refused with the API's codes. */
async function authorizeWrite(
  access: GraphQLAccessContext,
  runtime: AccessRuntime,
  write: { readonly model: string; readonly verb: WriteVerb; readonly command?: string; readonly row: AccessRow | undefined; readonly assigned: AccessRow },
): Promise<void> {
  const viewer = await access.viewer();
  const decision = await runtime.authorize(write.model, write.verb, write.row, viewer, write.assigned, write.command);
  if (!decision.allowed) {
    const message = decision.code === "NOT_FOUND" ? "Row not found"
      : decision.code === "BAD_USER_INPUT" ? "Invalid assignment" : "Access denied";
    throw new GraphQLError(message, { extensions: { code: decision.code } });
  }
}

function activeWrite(context: { readonly access: GraphQLAccessContext }, info: GraphQLResolveInfo): WriteState {
  const state = writes.get(info);
  if (!state || state.access !== requestAccess(context)) throw new GraphQLError("An active Access Graph mutation binding is required.");
  return state;
}

/** Call inside the repository write transaction. Commit receives the exact checked input. */
export function withGraphQLAccessMutation<Assigned extends AccessRow, Result>(
  context: { readonly access: GraphQLAccessContext },
  info: GraphQLResolveInfo,
  input: { readonly row: AccessRow | undefined; readonly assigned: Assigned; readonly runtime: AccessRuntime },
  commit: (assigned: Assigned) => Promise<Result>,
): Promise<Result> {
  const state = activeWrite(context, info);
  if (state.checked) throw new GraphQLError("An active Access Graph mutation binding is required.");
  const assigned = { ...input.assigned };
  const checked = (async () => {
    await authorizeWrite(state.access, input.runtime, { ...state.binding, row: input.row, assigned });
    return commit(assigned);
  })();
  state.checked = checked;
  return checked;
}

/**
 * A further row the bound mutation writes in the same transaction: a child it
 * creates with its parent, or another model its command names. Call with that
 * transaction's runtime before writing the row; the decision and refusals are
 * the binding's own. Resolves with the exact checked assignment.
 */
export async function authorizeGraphQLAccessWrite<Assigned extends AccessRow>(
  context: { readonly access: GraphQLAccessContext },
  info: GraphQLResolveInfo,
  write: {
    readonly model: string;
    readonly verb: WriteVerb;
    readonly command?: string;
    readonly row: AccessRow | undefined;
    readonly assigned: Assigned;
    readonly runtime: AccessRuntime;
  },
): Promise<Assigned> {
  const state = activeWrite(context, info);
  const assigned = { ...write.assigned };
  await authorizeWrite(state.access, write.runtime, { model: write.model, verb: write.verb, command: write.command, row: write.row, assigned });
  return assigned;
}

function modelOf(config: PothosTypeConfig): string | undefined {
  return config.kind === "Object" ? config.pothosOptions.access?.model : undefined;
}

class AccessGraphPlugin<Types extends SchemaTypes> extends BasePlugin<Types> {
  private policyOptions(): PolicyOptions {
    const options = this.builder.options.accessGraph;
    if (!options?.policy || !options.rows || !options.settings) throw new Error("Access Graph policy, row rules and settings are required.");
    return options;
  }

  private checkModel(model: string): void {
    const { policy, rows } = this.policyOptions();
    if (!Object.prototype.hasOwnProperty.call(policy.models, model) || !Object.prototype.hasOwnProperty.call(rows.models, model)) {
      throw new Error(`Access Graph has no policy for ${model}.`);
    }
  }

  beforeBuild(): void {
    this.policyOptions();
  }

  afterBuild(schema: GraphQLSchema): GraphQLSchema {
    for (const type of Object.values(schema.getTypeMap())) {
      if (isAbstractType(type) && schema.getPossibleTypes(type).some((object) => object.extensions[accessGraphModelExtension])) {
        throw new Error(`Access Graph requires concrete model returns. Use a bound object type instead of ${type.name}.`);
      }
    }
    return schema;
  }

  onTypeConfig(config: PothosTypeConfig): PothosTypeConfig {
    const model = modelOf(config);
    if (model === undefined) return config;
    this.checkModel(model);
    return { ...config, extensions: { ...config.extensions, [accessGraphModelExtension]: model } };
  }

  wrapResolve(
    resolve: GraphQLFieldResolver<unknown, Types["Context"], object>,
    config: PothosOutputFieldConfig<Types>,
  ): GraphQLFieldResolver<unknown, Types["Context"], object> {
    const options = config.pothosOptions.access;
    const mutation = options && "verb" in options ? options : undefined;
    const fieldOptions = options && !("verb" in options) ? options : undefined;
    const parent = modelOf(this.buildCache.getTypeConfig(config.parentType));
    const list = config.type.kind === "List";
    const item = config.type.kind === "List" ? config.type.type : config.type;
    let named = item;
    while (named.kind === "List") named = named.type;
    const target = this.buildCache.getTypeConfig(named.ref);
    const resultModel = modelOf(target);
    if (resultModel && item.kind === "List") throw new Error("Access Graph does not support nested lists of model rows.");
    const leaf = target?.graphqlKind === "Scalar" || target?.graphqlKind === "Enum";
    const field = leaf && parent ? fieldOptions?.field ?? config.name : undefined;
    const permission = fieldOptions?.permission;
    const page = fieldOptions?.page;

    if (field && parent) {
      const { policy, settings } = this.policyOptions();
      const column = policy.models[parent]?.fields[field];
      if (settings[parent]?.[field] === "server-only") throw new Error(`Access Graph forbids exposing ${parent}.${field}.`);
      if ((!column || column.relation) && (!permission || fieldOptions?.field)) throw new Error(`Access Graph has no scalar policy for ${parent}.${field}.`);
    }
    if (permission && !parent) throw new Error("Access Graph permissions require a model-bound parent.");
    if (page && (!list || !resultModel)) throw new Error("Access Graph pagination requires a list of bound rows.");
    if (mutation) {
      if (config.kind !== "Mutation") throw new Error("Access Graph writes require a mutation field.");
      this.checkModel(mutation.model);
      if (resultModel && resultModel !== mutation.model) throw new Error("The mutation result must match its Access Graph write binding.");
      if (mutation.command && !this.policyOptions().policy.commands?.[mutation.command]?.writes
        .some(({ model, verb }) => model === mutation.model && verb === mutation.verb)) {
        throw new Error(`Access Graph has no matching write for command ${mutation.command}.`);
      }
    } else if (config.kind === "Mutation" && resultModel) {
      throw new Error(`Mutation ${config.name} requires an Access Graph write binding.`);
    }
    if (!parent && !resultModel && !mutation) return resolve;

    const column = field && parent ? this.policyOptions().policy.models[parent]?.fields[field] : undefined;
    return async (source, args, context, info) => {
      const access = requestAccess(context);
      // Loaded before the resolver runs, and memoized: a write's check inside
      // the repository transaction reads no session.
      const viewer = await access.viewer();
      if (parent) {
        const row = accessRow(source);
        if (permission && !(await access.runtime.can(parent, row, viewer, permission))) return null;
        if (column && !(await access.runtime.readable(parent, field!, row, viewer))) return null;
      }
      const write: WriteState | undefined = mutation ? { binding: mutation, access } : undefined;
      if (write) writes.set(info, write);
      let result: unknown;
      try {
        result = await resolve(source, args, context, info);
        if (write) {
          if (!write.checked) throw new GraphQLError("Access Graph mutation did not authorize its write.");
          await write.checked;
          // The write committed: what the request read before it may be stale.
          access.refresh?.();
        }
      } finally {
        if (write) writes.delete(info);
      }
      if (!resultModel || result == null) return result;
      // The resolver may have identified the user it provisioned.
      const judged = await access.viewer();
      if (!list) return await access.runtime.visible(resultModel, accessRow(result), judged) ? result : null;
      if (!Array.isArray(result)) throw new GraphQLError("Access Graph requires a list of model rows.");
      const visible = await visibleGraphQLRows(access, resultModel, result.map(accessRow));
      if (!page) return visible;
      const { offset, limit } = page(args as Record<string, unknown>);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 0) {
        throw new GraphQLError("Invalid pagination", { extensions: { code: "BAD_USER_INPUT" } });
      }
      return visible.slice(offset, offset + limit);
    };
  }
}

SchemaBuilder.registerPlugin(accessGraphPlugin, AccessGraphPlugin);
