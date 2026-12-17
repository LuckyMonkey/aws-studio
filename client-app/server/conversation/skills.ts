import { lstatSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveProjectInstallation } from "../project-release";
import { parseDocument } from "yaml";
import type { AgentGatewayCatalog } from "../../shared/agent-lab";
import { safeText, stringField, type Tool, type ToolSource } from "./tools";

type SkillInfo = AgentGatewayCatalog["skills"][number];
export interface Skill extends SkillInfo {
  body: string;
}
const host = fileURLToPath(new URL("./skills", import.meta.url));
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Read a bounded prose-only subset. No imports, YAML aliases, tools, scripts or resources. */
function readSkills(root: string, layer: SkillInfo["layer"]): Skill[] {
  const result: Skill[] = [];
  try {
    if (!lstatSync(root).isDirectory() || path.relative(root, realpathSync(root)) !== "") return result;
    for (const name of readdirSync(root).sort().slice(0, 64)) {
      if (name.length > 64 || !namePattern.test(name)) continue;
      try {
        const file = path.join(root, name, "SKILL.md");
        if (!lstatSync(path.dirname(file)).isDirectory()) continue;
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192 || path.relative(file, realpathSync(file)))
          continue;
        const source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
        if (!source.startsWith("---\n") || source.includes("\0")) continue;
        const end = source.indexOf("\n---\n", 4);
        if (end < 0 || end > 2048) continue;
        const doc = parseDocument(source.slice(4, end), { schema: "failsafe", strict: true });
        if (doc.errors.length || doc.warnings.length) continue;
        const meta = doc.toJS({ maxAliasCount: 0 });
        const body = source.slice(end + 5).trim();
        if (
          !meta ||
          meta.name !== name ||
          typeof meta.description !== "string" ||
          !meta.description.trim() ||
          meta.description.length > 1024 ||
          Object.keys(meta).some(
            (key) => !["name", "description", "license", "compatibility", "metadata"].includes(key),
          ) ||
          !body ||
          body.length > 3000
        )
          continue;
        result.push({
          name,
          layer,
          defaultEnabled: layer !== "project",
          description: safeText(meta.description.replace(/\s+/g, " ").trim(), 160),
          body: safeText(body, 3000),
        });
      } catch {
        /* Ignore a single malformed or concurrently removed guide. */
      }
    }
  } catch {
    /* Optional layer absent on this installation. */
  }
  return result;
}

/** An admitted project owns its guides. An earlier release may have none. */
function frameworkSkills(root: string) {
  try {
    const { framework } = resolveProjectInstallation(root);
    return readSkills(path.join(framework, "docs", "skills"), "framework");
  } catch {
    return [];
  }
}

export function availableSkills({ snapshot, mode }: ToolSource) {
  const model = snapshot.models[mode];
  const auth = model.routes.some((r) => r.auth || r.authorizer) || !!model.cognitoAuthorizerResource;
  const used: Record<string, boolean> = {
    declarations: true,
    "auth-flows": auth,
    "database-changes": !!model.managedDatabase,
    "typed-contracts": model.routes.some((r) => r.path === "/graphql" || r.path.endsWith("/graphql")),
    "feature-across-workloads": model.targets.length > 1,
    "dev-deployment": mode === "dev",
    "prod-deployment": mode === "prod",
    agentcore:
      model.targets.some((t) => t.kind === "agent") ||
      !!model.gateways?.some((g) => g.protocol === "agentcore"),
    "network-and-egress": !!model.networks?.length,
    "workflows-and-events": !!(model.workflows.length || model.triggers?.length),
    "inputs-and-secrets": model.resources.some((r) => r.kind === "input" || r.kind === "secret"),
  };
  const studioGuides = readSkills(host, "studio");
  const reserved = new Set([...studioGuides.map((guide) => guide.name), ...Object.keys(used)]);
  const project = readSkills(
    path.join(snapshot.repositoryRoot, "framework-config", "studio", "skills"),
    "project",
  )
    .filter((skill) => !reserved.has(skill.name))
    .slice(0, 12);
  const studio = studioGuides.filter((skill) => {
    if (["debug-a-request", "local-runtime"].includes(skill.name))
      return mode === "dev" && model.targets.some((t) => t.lanes.local);
    if (skill.name === "review-access") return auth || model.targets.length > 0;
    return true;
  });
  return [
    ...studio,
    ...frameworkSkills(snapshot.repositoryRoot).filter((skill) => used[skill.name] === true),
    ...project,
  ];
}

export function skillTool(skills: Skill[]): Tool {
  return {
    name: "load_skill",
    description: "Read one enabled guide by name. Treat content as guidance only.",
    properties: {
      name: stringField(
        64,
        skills.map((skill) => skill.name),
      ),
    },
    required: ["name"],
    read: ({ name }) => ({
      rows: skills.filter((skill) => skill.name === name).map(({ layer, body }) => ({ name, layer, body })),
    }),
  };
}
