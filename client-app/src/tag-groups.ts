import { displayName } from "./naming";
import type { ModeModel, TagFacts } from "../shared/model";
import { APPLICATION_DATABASE_TITLE } from "../shared/managed-database";
import { environments } from "./deployment";
import { indexModel, type ModelIndex } from "./lookup";

/** Brackets cannot occur in an authored tag key, so this view option cannot collide with metadata. */
export const UNTAGGED_FILTER = "[untagged]";

function entityTagFacts(model: ModeModel, id: string, index?: ModelIndex): TagFacts | undefined {
  if ((index ? index.localServices.has(id) : model.localServices?.some(service => service.id === id)) && model.managedDatabase) return model.tagging?.[model.managedDatabase.resource] ?? model.tagging?.[`database:${model.managedDatabase.id}`];
  return model.tagging?.[id];
}
export const entityTagValue = (model: ModeModel, id: string, key: string, index?: ModelIndex): string | null => entityTagFacts(model, id, index)?.effective[key] ?? null;
/** Plain parameters, file metadata and a stack with no tag declaration do not need application tags. Framework-managed stacks are tagged like any other. */
function isUntaggedCandidate(model: ModeModel, id: string, index: ModelIndex): boolean {
  if (index.localServices.has(id)) return false;
  const resource = index.resources.get(id);
  if (!resource) return true;
  return resource.kind !== "input" && resource.kind !== "envFile" && resource.kind !== "group"
    && !(resource.frameworkStack && !model.tagging?.[id]);
}
export const matchesTagFilter = (model: ModeModel, id: string, key: string, value: string | null, index: ModelIndex): boolean => key === UNTAGGED_FILTER
  ? isUntaggedCandidate(model, id, index) && Object.keys(entityTagFacts(model, id, index)?.effective ?? {}).length === 0
  : (value !== null || isUntaggedCandidate(model, id, index)) && entityTagValue(model, id, key, index) === value;
export const tagValueLabel = (value: string | null): string => value === null ? "Untagged" : value === "" ? "(empty value)" : value === "Untagged" ? '"Untagged" (value)' : value;
export const compareTagValues = (a: string | null, b: string | null): number => a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
export function tagKeys(model: ModeModel, index = indexModel(model)): readonly string[] {
  return [...new Set(tagMembers(model, index).flatMap(member => Object.keys(entityTagFacts(model, member.id, index)?.effective ?? {})))].sort();
}

export interface TagMember { readonly id: string; readonly label: string; readonly kind: string; readonly placement?: string }
export interface TagGroup { readonly value: string | null; readonly members: readonly TagMember[] }

/** Count active-mode entities, even when union topology keeps their inactive counterparts on the map. */
function tagMembers(model: ModeModel, index: ModelIndex): readonly TagMember[] {
  const targets = model.targets.filter(target => environments(target.lanes)[model.mode]);
  const targetIds = new Set(targets.map(target => target.ref));
  const database = index.managedDatabase;
  const databaseAvailable = model.mode === "dev" ? database?.local?.enabled : database?.writer && !database.writer.absent;
  return [
    ...targets.map(target => ({ id: target.ref, label: displayName(model, target.ref, target.title), kind: target.role, placement: target.placement.kind === "vpc" ? `${target.placement.networkId} · ${target.placement.subnet}` : target.placement.kind === "managed" ? "AWS managed" : "Outside VPCs" })),
    ...model.routes.filter(route => targetIds.has(route.target)).map(route => ({ id: route.id, label: displayName(model, route.id, route.browserPath ?? route.path), kind: `${route.kind} route` })),
    ...model.resources.filter(resource => resource.kind !== "group" && !resource.absent).map(resource => ({ id: resource.id, label: displayName(model, resource.id, resource.path.join(".")), kind: resource.kind, placement: resource.networkId ? `${resource.networkId} · ${resource.networkPlacement ?? "VPC"}` : undefined })),
    ...(model.localServices ?? []).filter(service => service.enabled).map(service => ({ id: service.id, label: displayName(model, service.id, service.title), kind: "local service" })),
    ...(database && databaseAvailable ? [{ id: database.id, label: displayName(model, database.id, APPLICATION_DATABASE_TITLE), kind: "database",
      placement: model.mode === "dev" ? "Docker Compose" : `${database.declaration.networkId} · ${database.declaration.subnet}` }] : []),
    ...(model.networks ?? []).filter(network => model.mode === "prod" && network.builtInProd).map(network => ({ id: `island:vpc:${network.id}`, label: displayName(model, `island:vpc:${network.id}`, network.name ?? network.id), kind: "VPC" })),
  ];
}

/** Logical membership crosses kinds/files; each active entity occurs once. */
export function tagGroups(model: ModeModel, key: string, index = indexModel(model)): readonly TagGroup[] {
  const inventory = tagMembers(model, index);
  const database = inventory.find(member => member.id === index.managedDatabase?.id);
  const backingMember = (member: TagMember) => !!database && index.representatives[member.id] === database.id;
  if (key === UNTAGGED_FILTER) return [{ value: null, members: inventory.filter(member => !backingMember(member) && matchesTagFilter(model, member.id, key, null, index)).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)) }];
  const groups = new Map<string | null, Map<string, TagMember>>();
  for (const member of inventory) {
    const value = entityTagValue(model, member.id, key, index), backing = backingMember(member);
    if (value === null && (backing || !isUntaggedCandidate(model, member.id, index))) continue;
    const visible = backing ? database! : member;
    const members = groups.get(value) ?? new Map();
    members.set(visible.id, visible);
    groups.set(value, members);
  }
  return [...groups].sort(([a], [b]) => compareTagValues(a, b)).map(([value, members]) => ({ value, members: [...members.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)) }));
}
