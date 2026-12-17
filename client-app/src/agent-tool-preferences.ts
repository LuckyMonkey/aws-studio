import type { AgentGatewayCatalog, AgentToolSelection } from "../shared/agent-lab";

type Group = AgentGatewayCatalog["groups"][number];
type Skill = AgentGatewayCatalog["skills"][number];
type Overrides = Record<string, boolean>;

export interface AgentToolChoices {
  projectKey: string;
  saved: Overrides;
  grant?: { scope: string; groups: string[] };
  storageError?: boolean;
}

// Sharing document or source excerpts and using AWS always require fresh grants.
const savedGroups = new Set(["application", "map", "security", "runtime"]);
export const needsToolGrant = (group: Group) => group.scope !== "local" || !savedGroups.has(group.id);
const storageKey = (projectKey: string) => `aws-studio:conversation-tools:v1:${projectKey}`;
const skillKey = (skill: Skill) => `skill:${skill.layer}:${skill.name}`;

export function readToolChoices(projectKey: string): AgentToolChoices {
  const saved: Overrides = {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(projectKey)) ?? "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored))
      for (const [key, value] of Object.entries(stored))
        if ((savedGroups.has(key) || /^skill:(studio|framework|project):[a-z0-9-]{1,64}$/.test(key)) && typeof value === "boolean")
          saved[key] = value;
  } catch { /* Storage is optional. */ }
  return { projectKey, saved };
}

export function updateToolChoices(current: AgentToolChoices, scope: string, item: Group | Skill, enabled: boolean): AgentToolChoices {
  if ("id" in item && needsToolGrant(item)) {
    const groups = current.grant?.scope === scope ? current.grant.groups.filter(id => id !== item.id) : [];
    if (enabled) groups.push(item.id);
    return { ...current, grant: { scope, groups } };
  }
  const saved = { ...current.saved, ["id" in item ? item.id : skillKey(item)]: enabled };
  try {
    localStorage.setItem(storageKey(current.projectKey), JSON.stringify(saved));
    return { ...current, saved, storageError: false };
  } catch { return { ...current, saved, storageError: true }; }
}

export function selectedTools(catalog: AgentGatewayCatalog, choices: AgentToolChoices, scope: string,
  cloud?: AgentToolSelection["cloud"]): Omit<AgentToolSelection, "requestId"> {
  const groups = catalog.groups.filter(group => {
    if (group.unavailable || (group.id === "cloud" && !cloud)) return false;
    if (!needsToolGrant(group)) return choices.saved[group.id] ?? group.defaultEnabled;
    return choices.grant?.scope === scope && choices.grant.groups.includes(group.id);
  }).map(group => group.id);
  const skills = catalog.skills.filter(skill => choices.saved[skillKey(skill)] ?? skill.defaultEnabled ?? (skill.layer !== "project"))
    .map(skill => skill.name);
  return { groups, skills, ...(groups.includes("cloud") ? { cloud } : {}) };
}
