import { createHash, randomUUID } from "node:crypto";
import { EditError } from "aws-studio/source/io";
import type { AgentGatewayCatalog, AgentStreamEvent, AgentToolSelection } from "../../shared/agent-lab";
import type { ConversationContext } from "../../shared/agent-context";
import type { Mode, Snapshot } from "../../shared/model";
import { availableSkills, skillTool } from "./skills";
import { cloudTools, isCloudBinding, type CloudOwner } from "./aws-cloud";
import { documentationTools } from "./aws-docs";
import { runtimeTools } from "./runtime";
import type { DevelopmentLogReadOwner } from "../development-logs";
import type { LocalRunView } from "../../shared/deploy";
import { securityTools } from "./security";
import { sourceTools } from "./source";
import { mapTools } from "./map";
import { projectBrief } from "./application";
import { domainTools } from "./domain";
import { projectDocs } from "./project-docs";
import {
  CALL_LIMIT,
  clean,
  descriptor,
  validArgs,
  type Descriptor,
  type Evidence,
  type Tool,
  type ToolSource,
} from "./tools";

export interface GatewayOwner {
  snapshot(): Snapshot | undefined;
  deploy?: CloudOwner;
  logs?: DevelopmentLogReadOwner;
  cachedLocal?(): LocalRunView | undefined;
}
type Group = AgentGatewayCatalog["groups"][number];
type SkillInfo = AgentGatewayCatalog["skills"][number];
export type Emit = (event: AgentStreamEvent) => void;

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const reject = (message: string): never => {
  throw new EditError(400, message);
};
function selection(value: unknown): AgentToolSelection {
  const input = value as AgentToolSelection;
  const names = (items: unknown) =>
    Array.isArray(items) &&
    items.length <= 64 &&
    new Set(items).size === items.length &&
    items.every((name) => typeof name === "string" && /^[a-z0-9-]{1,64}$/.test(name));
  if (
    !input ||
    typeof value !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !["groups", "skills", "requestId", "replay", "cloud"].includes(key)) ||
    !names(input.groups) ||
    !names(input.skills) ||
    (input.groups.includes("cloud") ? !isCloudBinding(input.cloud) : Object.hasOwn(input, "cloud")) ||
    typeof input.requestId !== "string" ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(input.requestId) ||
    (input.replay !== undefined && typeof input.replay !== "boolean")
  )
    reject("Invalid Conversation tool selection.");
  return input;
}

function group(id: string, label: string, description: string, tools: Tool[], options: Partial<Group> = {}) {
  return {
    tools,
    info: {
      id,
      label,
      description,
      scope: "local" as const,
      defaultEnabled: true,
      tokens: Math.ceil(JSON.stringify(tools.map(descriptor)).length / 4),
      ...options,
    },
  };
}
function inventory(source: ToolSource, owner: GatewayOwner) {
  const model = source.snapshot.models[source.mode];
  const groups = [
    group(
      "application",
      "Application",
      "Explain what people can do using descriptions, entry points, logical data models and GraphQL operation names.",
      [projectBrief(source), ...domainTools(source)],
    ),
    group("map", "Map", "Look up declarations, descriptions, connections and issues.", mapTools(source)),
    group(
      "security",
      "Security and configuration",
      "Inspect declared access, routes, input supply and network placement.",
      securityTools(source),
    ),
    group(
      "runtime",
      "Local runtime",
      "Read cached collector, service, execution, log and trace evidence.",
      runtimeTools(source, owner.logs, owner.cachedLocal),
      { devOnly: true },
    ),
    group(
      "project-docs",
      "Project documents",
      "Find purpose, usage, examples and plans in README sections and other project guides.",
      projectDocs(source),
      { defaultEnabled: false },
    ),
    group(
      "source",
      "Source excerpts",
      "Share redacted workload declaration syntax and line numbers with the provider.",
      sourceTools(source),
      { defaultEnabled: false },
    ),
    group(
      "docs",
      "AWS documentation",
      "Sends a selected service and topic as query text to AWS in us-east-1. No credentials or project text.",
      documentationTools(),
      { scope: "aws", defaultEnabled: false },
    ),
  ];
  if (owner.deploy && !model.stale && model.status === "ok")
    groups.push(
      group(
        "cloud",
        "Cloud reads",
        "Uses the selected profile for app stack status and Lambda observations via AWS MCP. AWS usage may incur charges.",
        cloudTools(undefined, undefined, undefined, model),
        { scope: "aws", defaultEnabled: false },
      ),
    );
  const skills = availableSkills(source);
  return { groups: groups.filter((g) => g.tools.length), skills };
}
const publicInfo = ({ name, description, layer, defaultEnabled }: SkillInfo) => ({
  name,
  description,
  layer,
  defaultEnabled,
});
function resolveSource(owner: GatewayOwner, mode: unknown): ToolSource {
  if (mode !== "dev" && mode !== "prod") return reject("Select a source mode.");
  const snapshot = owner.snapshot();
  if (!snapshot) throw new EditError(409, "Wait for Studio to load the project.");
  return { snapshot, mode };
}
export const RESULT_LIMIT = 4000;
type Page = { key: string; evidence: Evidence; offset: number };
type Binding = { mode: Mode; revision: string; stale: boolean };
function resultPage(
  binding: Binding,
  key: string,
  evidence: Evidence,
  offset: number,
  pages: Map<string, Page>,
) {
  const { rows, observedAt, provenance = "declared" } = evidence;
  const data: unknown[] = [];
  const omitted = (evidence.omitted ?? []).slice(0, 8).map((note) => note.slice(0, 120));
  let cursor: string | undefined;
  let skipped = 0;
  const envelope = () => ({
    ...binding,
    provenance,
    observedAt,
    data,
    omitted,
    truncated: !!cursor || skipped > 0,
    cursor,
  });
  while (offset < rows.length) {
    data.push(rows[offset]);
    if (JSON.stringify(envelope()).length > RESULT_LIMIT - 140) {
      data.pop();
      if (data.length) {
        cursor = randomUUID();
        pages.set(cursor, { key, evidence, offset });
        break;
      }
      skipped++;
    }
    offset++;
  }
  if (skipped) omitted.push(`${skipped} oversized rows omitted`);
  if (cursor) omitted.push("Continue with the same arguments and cursor");
  return envelope();
}

interface RecordSet {
  fingerprint: string;
  binding: Binding;
  skills: SkillInfo[];
  tools: Descriptor[];
  workloads: { id: string; role: string }[];
  canOfferDocs: boolean;
  results: Map<string, unknown>;
}
/** Keep only bounded, already sanitized results and descriptors. Never retain closures over project state. */
export class ConversationGateway {
  private records = new Map<string, RecordSet>();
  constructor(private readonly owner: GatewayOwner) {}
  clear() {
    this.records.clear();
  }
  catalog(mode: unknown): AgentGatewayCatalog {
    const source = resolveSource(this.owner, mode);
    const { groups, skills } = inventory(source, this.owner);
    return {
      projectKey: digest(source.snapshot.repositoryRoot),
      groups: groups.map((g) => g.info),
      skills: skills.map(publicInfo),
    };
  }
  open(
    value: unknown,
    context: ConversationContext,
    identity: unknown,
    signal: AbortSignal,
    emit: Emit = () => {},
    stop: () => void = () => {},
  ) {
    const { requestId, replay, ...enabled } = selection(value);
    const fingerprint = digest({ identity, context, enabled });
    let record: RecordSet;
    const readers = new Map<string, Tool>();
    if (replay) {
      const stored = this.records.get(requestId);
      if (!stored || stored.fingerprint !== fingerprint)
        throw new EditError(409, "The original tool results are unavailable. Retry with fresh reads.");
      record = stored;
    } else {
      if (this.records.has(requestId))
        throw new EditError(409, "Use a new request ID or replay the original question.");
      const source = resolveSource(this.owner, context.source.mode);
      const { snapshot, mode } = source,
        model = snapshot.models[mode];
      if (snapshot.revision !== context.source.revision)
        throw new EditError(409, "Source changed. Retry with fresh reads.");
      const { groups, skills } = inventory(source, this.owner);
      for (const name of enabled.groups) {
        const group = groups.find((g) => g.info.id === name);
        if (!group || group.info.unavailable) return reject("A tool group is unavailable for this project.");
        let tools = group.tools;
        if (name === "source" && (context.source.stale || context.source.evaluating))
          return reject("Source excerpts require a fresh model.");
        if (name === "cloud") {
          if (
            !this.owner.deploy ||
            !enabled.cloud ||
            model.stale ||
            model.status !== "ok" ||
            context.source.stale ||
            context.source.evaluating
          )
            return reject("Cloud reads require a fresh model and selected AWS target.");
          tools = cloudTools(this.owner.deploy, enabled.cloud, mode, model);
          if (!tools.length) return reject("Check the deployment in Deploy before enabling cloud reads.");
        }
        for (const tool of tools) readers.set(tool.name, tool);
      }
      const selected = skills.filter((skill) => enabled.skills.includes(skill.name));
      if (selected.length !== enabled.skills.length)
        return reject("A skill is unavailable for this project.");
      if (selected.length) readers.set("load_skill", skillTool(selected));
      record = {
        fingerprint,
        binding: { mode, revision: snapshot.revision, stale: !!model.stale || context.source.stale },
        skills: selected.map(publicInfo),
        tools: [...readers.values()].map(descriptor),
        canOfferDocs: groups.some((g) => g.info.id === "project-docs") && !readers.has("project_docs"),
        workloads: clean(model.targets.slice(0, 48).map((t) => ({ role: t.role, id: t.ref }))),
        results: new Map(),
      };
      if (this.records.size >= 32) this.records.delete(this.records.keys().next().value!);
      this.records.set(requestId, record);
    }
    let count = 0;
    const pages = new Map<string, Page>();
    const pending = new Map<string, Promise<unknown>>();
    const call = async (name: string, value: unknown) => {
      signal.throwIfAborted();
      if (++count > CALL_LIMIT) {
        stop();
        throw new EditError(502, "Conversation reached its tool-call limit.");
      }
      const id = String(count),
        schema = record.tools.find((tool) => tool.name === name);
      const args = schema && validArgs(schema, value) ? value : undefined;
      emit({ type: "call", id, name: schema?.name ?? "unavailable", args: args ? clean(args) : {} });
      const missing = (message: string) => ({
        ...record.binding,
        provenance: "declared",
        data: [],
        truncated: false,
        omitted: [message],
        error: message,
      });
      let result: unknown;
      if (!args) result = missing("Tool or arguments unavailable.");
      else {
        const { cursor, ...params } = args;
        const key = digest([name, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))]);
        const cacheKey = key + (cursor ?? "");
        if (record.results.has(cacheKey)) result = record.results.get(cacheKey);
        else if (replay) result = missing("No recorded result. Ask for fresh reads.");
        else {
          // Concurrent requests for the same page must see the same evidence and cursor.
          let read = pending.get(cacheKey);
          if (!read) {
            read = Promise.resolve().then(async () => {
              try {
                signal.throwIfAborted();
                const page = cursor ? pages.get(cursor) : undefined;
                if (cursor && page?.key !== key) return missing("Invalid continuation cursor.");
                const evidence = page?.evidence ?? clean(await readers.get(name)!.read(params, signal));
                signal.throwIfAborted();
                return resultPage(record.binding, key, evidence, page?.offset ?? 0, pages);
              } catch {
                signal.throwIfAborted();
                return missing("Evidence unavailable. No conclusion can be drawn.");
              }
            });
            pending.set(cacheKey, read);
          }
          result = await read;
          record.results.set(cacheKey, result);
        }
      }
      emit({ type: "result", id, result, replayed: !!replay });
      return result;
    };
    return {
      call,
      tools: record.tools,
      skills: record.skills,
      workloads: record.workloads,
      canOfferDocs: record.canOfferDocs,
    };
  }
}
export type GatewaySession = ReturnType<ConversationGateway["open"]>;
