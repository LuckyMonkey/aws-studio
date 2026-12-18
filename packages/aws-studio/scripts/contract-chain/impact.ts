import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  buildASTSchema, findBreakingChanges, findDangerousChanges, getNamedType, isEnumType, isInputObjectType, Kind, parse, print,
  TypeInfo, typeFromAST, visit, visitWithTypeInfo,
  type DefinitionNode, type DirectiveDefinitionNode, type DocumentNode, type FragmentDefinitionNode, type GraphQLNamedType,
  type GraphQLSchema, type OperationDefinitionNode, type SchemaDefinitionNode, type TypeDefinitionNode,
} from "graphql";
import type { SdlSurface } from "./graphql-chain";
import { currentReviewRecord, parseReviewRecord, REVIEW_RECORD_FILE, sdlSurface } from "./core";
import { readAuthoredDocumentSources } from "./authored-documents";

/**
 * What an API change means for the client, and where it lands.
 *
 * Each changed schema coordinate is classified by graphql-js's own rules, one
 * coordinate at a time: the approved schema is compared with a copy that
 * differs only at that coordinate. Operations are traced by the coordinates
 * their documents actually use, and consumers by the files that import an
 * affected operations module. A report, never a gate: it tells the developer
 * and the agent which changes are mechanical and which need a decision.
 */
export type ChangeClass = "breaking" | "dangerous" | "safe" | "unclassified";
export interface SchemaChange { readonly coordinate: string; readonly class: ChangeClass; readonly descriptions: readonly string[] }
export interface AffectedOperation { readonly file: string; readonly operation: string }
export interface ChangeImpact extends SchemaChange { readonly operations: readonly AffectedOperation[]; readonly consumers: readonly string[] }
export interface ImpactReport { readonly changes: readonly ChangeImpact[]; readonly limitations: readonly string[] }
export interface AuthoredDocument { readonly file: string; readonly source: string }

type Member = { readonly name: { readonly value: string } };
interface Definitions { schema?: SchemaDefinitionNode; readonly types: Map<string, TypeDefinitionNode>; readonly directives: Map<string, DirectiveDefinitionNode> }

function definitions(surface: SdlSurface): Definitions {
  const types = new Map<string, TypeDefinitionNode>(), directives = new Map<string, DirectiveDefinitionNode>();
  for (const [name, type] of Object.entries(surface.types)) types.set(name, parse(type.definition).definitions[0] as TypeDefinitionNode);
  for (const [name, directive] of Object.entries(surface.directives)) directives.set(name, parse(directive).definitions[0] as DirectiveDefinitionNode);
  return { schema: surface.schemaDefinition ? parse(surface.schemaDefinition).definitions[0] as SchemaDefinitionNode : undefined, types, directives };
}
function copy(value: Definitions): Definitions { return { schema: value.schema, types: new Map(value.types), directives: new Map(value.directives) }; }
function build(value: Definitions): GraphQLSchema {
  const document: DocumentNode = { kind: Kind.DOCUMENT, definitions: [...(value.schema ? [value.schema] : []), ...value.directives.values(), ...value.types.values()] as DefinitionNode[] };
  return buildASTSchema(document);
}
function members(node: TypeDefinitionNode): readonly Member[] {
  if (node.kind === Kind.ENUM_TYPE_DEFINITION) return node.values ?? [];
  if (node.kind === Kind.UNION_TYPE_DEFINITION) return node.types ?? [];
  return "fields" in node ? node.fields ?? [] : [];
}
function withMembers(node: TypeDefinitionNode, list: readonly Member[]): TypeDefinitionNode {
  if (node.kind === Kind.ENUM_TYPE_DEFINITION) return { ...node, values: list as typeof node.values };
  if (node.kind === Kind.UNION_TYPE_DEFINITION) return { ...node, types: list as typeof node.types };
  return "fields" in node ? { ...node, fields: list as never } : node;
}
const printed = (node: unknown) => node === undefined ? undefined : print(node as DefinitionNode);
const sorted = (...sets: Iterable<string>[]) => [...new Set(sets.flatMap(set => [...set]))].sort();

/** Classify every changed coordinate between the approved and the current API. */
export function classifySchemaChanges(before: SdlSurface, after: SdlSurface): SchemaChange[] {
  const approved = definitions(before), current = definitions(after), changes: SchemaChange[] = [];
  // Added types are safe by themselves and let a partial copy reference them.
  const base = copy(approved);
  for (const [name, node] of current.types) if (!approved.types.has(name)) base.types.set(name, node);
  let baseSchema: GraphQLSchema | undefined;
  try { baseSchema = build(base); } catch { /* Reported per coordinate below. */ }
  const judge = (coordinate: string, change: (value: Definitions) => void) => {
    if (!baseSchema) { changes.push({ coordinate, class: "unclassified", descriptions: ["The approved schema could not be rebuilt for comparison."] }); return; }
    const next = copy(base); change(next);
    try {
      const schema = build(next), breaking = findBreakingChanges(baseSchema, schema), dangerous = findDangerousChanges(baseSchema, schema);
      changes.push({ coordinate, class: breaking.length ? "breaking" : dangerous.length ? "dangerous" : "safe", descriptions: [...breaking, ...dangerous].map(item => item.description) });
    } catch (error) {
      changes.push({ coordinate, class: "unclassified", descriptions: [`This change alone does not form a valid schema: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`] });
    }
  };
  for (const name of sorted(approved.types.keys(), current.types.keys())) {
    const old = approved.types.get(name), next = current.types.get(name);
    if (!old) { changes.push({ coordinate: name, class: "safe", descriptions: [`${name} was added.`] }); continue; }
    if (!next) { changes.push({ coordinate: name, class: "breaking", descriptions: [`${name} was removed.`] }); continue; }
    if (old.kind !== next.kind) { changes.push({ coordinate: name, class: "breaking", descriptions: [`${name} changed kind.`] }); continue; }
    if (printed(old) === printed(next)) continue;
    if (printed(withMembers(old, [])) !== printed(withMembers(next, []))) judge(name, value => value.types.set(name, withMembers(next, members(old))));
    const oldMembers = new Map(members(old).map(item => [item.name.value, item])), newMembers = new Map(members(next).map(item => [item.name.value, item]));
    for (const member of sorted(oldMembers.keys(), newMembers.keys())) {
      const from = oldMembers.get(member), to = newMembers.get(member);
      if (printed(from) === printed(to)) continue;
      const list = from ? members(old).flatMap(item => item.name.value !== member ? [item] : to ? [to] : []) : [...members(old), to!];
      judge(`${name}.${member}`, value => value.types.set(name, withMembers(old, list)));
    }
  }
  for (const name of sorted(approved.directives.keys(), current.directives.keys())) {
    if (printed(approved.directives.get(name)) === printed(current.directives.get(name))) continue;
    judge(`@${name}`, value => { const next = current.directives.get(name); if (next) value.directives.set(name, next); else value.directives.delete(name); });
  }
  if (printed(approved.schema) !== printed(current.schema)) judge("schema", value => { value.schema = current.schema; });
  return changes;
}

interface DefinitionUse { readonly file: string; readonly name: string; readonly operation: boolean; readonly uses: Set<string>; readonly spreads: Set<string> }

/** The schema coordinates each operation uses, its fragments included. */
export function operationUses(schema: GraphQLSchema, documents: readonly AuthoredDocument[]): { readonly file: string; readonly operation: string; readonly uses: ReadonlySet<string> }[] {
  const units: DefinitionUse[] = [];
  const addInput = (type: GraphQLNamedType, uses: Set<string>) => {
    if (uses.has(type.name)) return;
    uses.add(type.name);
    if (isInputObjectType(type)) for (const field of Object.values(type.getFields())) { uses.add(`${type.name}.${field.name}`); addInput(getNamedType(field.type), uses); }
  };
  for (const { file, source } of documents) {
    for (const definition of parse(source).definitions) {
      if (definition.kind !== Kind.OPERATION_DEFINITION && definition.kind !== Kind.FRAGMENT_DEFINITION) continue;
      const node = definition as OperationDefinitionNode | FragmentDefinitionNode, uses = new Set<string>(), spreads = new Set<string>(), info = new TypeInfo(schema);
      visit(node, visitWithTypeInfo(info, {
        Field() {
          const parent = info.getParentType(), field = info.getFieldDef();
          if (parent && field) { uses.add(parent.name); uses.add(`${parent.name}.${field.name}`); }
          const type = info.getType(); if (type) uses.add(getNamedType(type).name);
        },
        Argument() { const argument = info.getArgument(); if (argument) addInput(getNamedType(argument.type), uses); },
        VariableDefinition(variable) { const type = typeFromAST(schema, variable.type as never); if (type) addInput(getNamedType(type), uses); },
        InlineFragment() { const type = info.getType(); if (type) uses.add(getNamedType(type).name); },
        FragmentSpread(spread) { spreads.add(spread.name.value); },
      }));
      if (node.kind === Kind.FRAGMENT_DEFINITION) uses.add(node.typeCondition.name.value);
      units.push({ file, name: node.name?.value ?? "(anonymous)", operation: node.kind === Kind.OPERATION_DEFINITION, uses, spreads });
    }
  }
  const fragments = new Map(units.filter(unit => !unit.operation).map(unit => [unit.name, unit]));
  return units.filter(unit => unit.operation).map(unit => {
    const uses = new Set(unit.uses), seen = new Set<string>(), queue = [...unit.spreads];
    while (queue.length) {
      const name = queue.shift()!; if (seen.has(name)) continue; seen.add(name);
      const fragment = fragments.get(name); if (!fragment) continue;
      for (const use of fragment.uses) uses.add(use);
      queue.push(...fragment.spreads);
    }
    return { file: unit.file, operation: unit.name, uses };
  });
}

/** Whether a change at `coordinate` reaches an operation that uses `uses`. */
function reaches(coordinate: string, uses: ReadonlySet<string>, wholeType: ReadonlySet<string>): boolean {
  if (coordinate === "schema" || coordinate.startsWith("@")) return false;
  const [type, member] = coordinate.split(".") as [string, string | undefined];
  if (!member) return uses.has(type);
  // Selecting fields of an object or interface depends only on those fields; an
  // enum's values, an input's fields and a union's members matter as a whole.
  return uses.has(coordinate) || wholeType.has(type) && uses.has(type);
}

const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Files that import each module, through relative specifiers. */
function importers(sources: Readonly<Record<string, string>>, modules: ReadonlySet<string>): { byModule: Map<string, Set<string>>; unresolved: number } {
  const byModule = new Map<string, Set<string>>(); let unresolved = 0;
  const stem = (file: string) => file.replace(/\.(tsx?|jsx?|mts|cts)$/, "").replace(/\/index$/, "");
  const targets = new Map([...modules].map(module => [stem(module), module]));
  for (const [file, text] of Object.entries(sources)) {
    for (const match of text.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2]!;
      if (!specifier.startsWith(".")) { if (/(^|\/)(api|operations)(\/|$)/.test(specifier)) unresolved++; continue; }
      const module = targets.get(stem(path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))));
      if (!module || module === file) continue;
      if (!byModule.has(module)) byModule.set(module, new Set());
      byModule.get(module)!.add(file);
    }
  }
  return { byModule, unresolved };
}

/**
 * The full report: each changed coordinate, its class, the operations that use
 * it and the application files that import those operations. `sources` are
 * the client files to search for consumers; generated output is skipped.
 */
export function contractImpact(input: { readonly before: SdlSurface; readonly after: SdlSurface; readonly documents: readonly AuthoredDocument[]; readonly sources: Readonly<Record<string, string>> }): ImpactReport {
  const changes = classifySchemaChanges(input.before, input.after), limitations: string[] = [];
  let schema: GraphQLSchema;
  try {
    const approved = definitions(input.before), current = definitions(input.after);
    for (const [name, node] of current.types) if (!approved.types.has(name)) approved.types.set(name, node);
    schema = build(approved);
  } catch { return { changes: changes.map(change => ({ ...change, operations: [], consumers: [] })), limitations: ["The approved schema could not be rebuilt, so operations were not traced."] }; }
  let uses: ReturnType<typeof operationUses> = [];
  try { uses = operationUses(schema, input.documents); }
  catch (error) { limitations.push(`Operations could not be traced: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`); }
  const wholeType = new Set(Object.values(schema.getTypeMap()).filter(type => isEnumType(type) || isInputObjectType(type) || type.astNode?.kind === Kind.UNION_TYPE_DEFINITION).map(type => type.name));
  const consumerSources = Object.fromEntries(Object.entries(input.sources).filter(([file]) => !file.includes("/generated/")));
  const { byModule, unresolved } = importers(consumerSources, new Set(uses.map(use => use.file)));
  if (unresolved) limitations.push(`${unresolved} import${unresolved === 1 ? "" : "s"} of API modules use a path alias or package name and were not traced; check them by hand.`);
  return {
    limitations,
    changes: changes.map(change => {
      const operations = uses.filter(use => reaches(change.coordinate, use.uses, wholeType)).map(use => ({ file: use.file, operation: use.operation }));
      const consumers = sorted(...operations.map(operation => byModule.get(operation.file) ?? new Set<string>()));
      return { ...change, operations, consumers };
    }),
  };
}

const GENERATED_SCHEMA = "client-app/src/api/generated/schema.graphql";
const CLIENT = "client-app/src";
const SOURCE_LIMIT = { files: 5_000, bytes: 512 * 1024 };

function clientSources(root: string): Record<string, string> {
  const sources: Record<string, string> = {};
  let count = 0;
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = `${relative}/${entry.name}`;
      if (entry.isSymbolicLink() || entry.name === "node_modules" || entry.name === "generated") continue;
      if (entry.isDirectory()) { walk(name); continue; }
      if (!entry.isFile() || !/\.(tsx?|jsx?|mts|cts)$/.test(entry.name) || statSync(path.join(root, name)).size > SOURCE_LIMIT.bytes) continue;
      if (++count > SOURCE_LIMIT.files) throw new Error(`More than ${SOURCE_LIMIT.files} client files.`);
      sources[name] = readFileSync(path.join(root, name), "utf8");
    }
  };
  walk(CLIENT);
  return sources;
}

type Pluck = typeof import("@graphql-tools/graphql-tag-pluck").gqlPluckFromCodeStringSync;
/**
 * The app's own installed tag plucker, as the chain's document projection
 * uses it, else the framework's. Loaded at run time so a bundled host never
 * carries the plucker's optional framework compilers.
 */
function loadPluck(root: string): Pluck {
  for (const base of [path.join(root, "package.json"), ...(typeof __filename === "string" ? [__filename] : [])]) {
    try { return (createRequire(base)("@graphql-tools/graphql-tag-pluck") as typeof import("@graphql-tools/graphql-tag-pluck")).gqlPluckFromCodeStringSync; }
    catch { /* Try the next location. */ }
  }
  throw new Error("@graphql-tools/graphql-tag-pluck is not installed.");
}

/**
 * The impact report for a checkout: the review record's approved client
 * surface against the generated schema, traced through the authored documents
 * and client sources. Null when there is no approved surface or no generated
 * schema to compare, which is no change to report rather than an error.
 */
export function readContractImpact(root: string): ImpactReport | null {
  let before: SdlSurface | null;
  try { before = currentReviewRecord(parseReviewRecord(readFileSync(path.join(root, REVIEW_RECORD_FILE), "utf8"))).client; } catch { return null; }
  if (!before) return null;
  let after: SdlSurface;
  try { after = sdlSurface(readFileSync(path.join(root, GENERATED_SCHEMA), "utf8")); } catch { return null; }
  const limitations: string[] = [];
  let documents: AuthoredDocument[] = [];
  try {
    const pluck = loadPluck(root);
    documents = Object.entries(readAuthoredDocumentSources(root)).flatMap(([file, contents]) => pluck(file, contents, {}).map(source => ({ file, source: source.body })));
  } catch (error) { limitations.push(`Authored documents could not be read: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`); }
  let sources: Record<string, string> = {};
  try { sources = clientSources(root); }
  catch (error) { limitations.push(`Client sources could not be read: ${error instanceof Error ? error.message : "unknown error"}`); }
  const report = contractImpact({ before, after, documents, sources });
  return { changes: report.changes, limitations: [...limitations, ...report.limitations, "Documents are found with the default graphql tag options; custom Codegen pluck options are not applied."] };
}
