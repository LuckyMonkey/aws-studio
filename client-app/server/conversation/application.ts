import type { ConversationContext } from "../../shared/agent-context";
import { savedOperations } from "./api-capabilities";
import { domainSummary } from "./domain";
import { safeText, stringField, type Tool, type ToolSource } from "./tools";

// A ranking hint only. Do not classify a workload as a sample or a feature from its name.
function words(text: string) {
  return (
    text
      .normalize("NFKC")
      .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
const normalized = (text: string) => words(text).join("");

/** Optimize unambiguous whole-project questions. Every other phrasing can use the same tools on demand. */
export function asksAboutApplication(question: string, name?: string, ambiguous = false) {
  const value = words(question)
    .join(" ")
    .replace(/^(?:please |can you |could you )/, "")
    .replace(/ (?:please|in plain english|in simple terms)$/, "");
  if (
    ambiguous &&
    !/\b(?:app|application|project|product)\b/.test(value) &&
    !(name && normalized(value).includes(normalized(name)))
  )
    return false;
  if (
    /^(?:what (?:can (?:i|people|a user|users) do(?: here| with (?:it|this))?|problem does (?:this|it) solve)|who is (?:it|this) for|(?:give me )?(?:an? )?(?:project |product |app )?overview)$/.test(
      value,
    )
  )
    return true;
  const subject =
    /^(?:what is|what s|tell me about|explain|describe|(?:give me )?an? overview of|walk me through) (.+)$/.exec(
      value,
    )?.[1] ??
    /^what does (.+) do$/.exec(value)?.[1] ??
    /^who is (.+) for$/.exec(value)?.[1] ??
    /^what problem does (.+) solve$/.exec(value)?.[1] ??
    /^how does (.+) work$/.exec(value)?.[1];
  return (
    !!subject &&
    (/^(?:this|it|(?:(?:this|my|our|the) )?(?:app|application|project|product))$/.test(subject) ||
      (!!name && normalized(subject) === normalized(name)))
  );
}

const supporting =
  /\b(?:sign (?:in|out)|oauth|mfa|authorizer|refresh|session|heartbeat|health|migrate|migration|connect|disconnect|cognito|default route)\b/;
const example = /\b(?:demo|example|sample|placeholder|stub|test|demonstrates)\b/;
/** Only text from the original validated capture can go in the initial provider message. */
export function applicationPreview(application: ConversationContext["application"]) {
  if (!application) return;
  const descriptions = new Set<string>();
  for (const { id, name, description } of application.workloads) {
    if (!description) continue;
    const terms = words(id + " " + name).join(" ");
    if (supporting.test(terms) || example.test(terms) || example.test(words(description).join(" "))) continue;
    descriptions.add(description);
    if (descriptions.size === 2) break;
  }
  return descriptions.size ? [...descriptions] : undefined;
}

const flow = new Set([
  "trigger",
  "runsTask",
  "startsWorkflow",
  "invokesAgent",
  "step",
  "usesTool",
  "usesGateway",
  "integration",
]);
const shorten = (value?: string, limit = 210) =>
  value ? safeText(value.replace(/\s+/g, " ").trim(), limit) : undefined;

/** Select complementary clues. Expose only the declarations, never ranking guesses or raw graph labels. */
function features({ snapshot, mode }: ToolSource, vocabulary: Set<string>, query?: string) {
  const model = snapshot.models[mode];
  const routes = new Map<string, string[]>();
  const routeNotes = new Map<string, string>();
  for (const route of model.routes) {
    const names = routes.get(route.target) ?? [];
    if (names.length < 3) names.push(safeText(route.path, 96));
    routes.set(route.target, names);
    const note = shorten(snapshot.descriptions.values[route.id], 140);
    if (note && names.includes(route.path) && !routeNotes.has(route.target))
      routeNotes.set(route.target, safeText(route.path, 96) + " — " + note);
  }
  const links = new Map<string, { relation: string; to: string }[]>();
  for (const { from, relation, to } of model.edges) {
    if (!flow.has(relation)) continue;
    const next = links.get(from) ?? [];
    if (next.length < 2) next.push({ relation, to: safeText(to, 100) });
    links.set(from, next);
  }
  const triggers = new Map((model.triggers ?? []).map(({ event, adapter }) => [event, adapter]));
  const candidates = model.targets.map((t) => {
    const description = shorten(snapshot.descriptions.values[t.ref]);
    const title = shorten(snapshot.displayNames?.values[t.ref], 96);
    const entry = routes.get(t.ref);
    const routeNote = routeNotes.get(t.ref);
    const next = links.get(t.ref);
    const trigger = t.role === "event" ? shorten(triggers.get(t.id), 80) : undefined;
    const row = {
      id: safeText(t.ref, 120),
      role: t.role,
      title,
      description,
      routes: entry,
      routeNote,
      trigger,
      next,
      availability:
        !t.lanes.cloud && t.lanes.local
          ? "local only"
          : !t.lanes.local && !t.lanes.cloud
            ? "disabled"
            : undefined,
      implementation: t.implementation?.ready === false ? "incomplete" : undefined,
    };
    const tokens = words([t.id, title, ...(entry ?? [])].join(" "));
    const terms = tokens.join(" ");
    const sample = example.test(terms) || example.test(words(description ?? "").join(" "));
    const common = supporting.test(terms) || t.role === "webSocketAuthorizer" || t.role === "customResource";
    const matches = new Set(tokens.filter((term) => vocabulary.has(term)));
    const score =
      Number(!!description || !!routeNote) * 3 +
      Number(!!title) +
      Number(!!next || !!trigger) * 2 +
      Math.min(matches.size, 2) * 3 -
      Number(sample) * 10 -
      Number(common) * 5;
    const family = sample ? "example" : common && !matches.size ? "support" : t.role;
    return { row, family, score };
  });
  if (query) {
    const needle = normalized(query);
    return candidates
      .filter(
        ({ row }) =>
          needle &&
          normalized(
            [
              row.id,
              row.title,
              row.description,
              row.routeNote,
              ...(row.routes ?? []),
              row.trigger,
              ...(row.next?.map((l) => l.to) ?? []),
            ].join(" "),
          ).includes(needle),
      )
      .map(({ row }) => row);
  }
  const ranked = candidates.sort((a, b) => b.score - a.score);
  // Interleave families so a long run of HTTP handlers cannot hide a workflow or worker.
  const seen = new Map<string, number>();
  return ranked
    .map((item) => {
      const n = seen.get(item.family) ?? 0;
      seen.set(item.family, n + 1);
      return { ...item, score: item.score - n * 2 };
    })
    .sort((a, b) => b.score - a.score)
    .filter((item, index) => index === 0 || item.score >= 0 || (index === 1 && ranked[0]!.score < 0))
    .slice(0, 5)
    .map(({ row }) => row);
}

export function projectBrief(source: ToolSource): Tool {
  const { snapshot } = source;
  const operations = savedOperations(source);
  return {
    name: "project_brief",
    description:
      "Start here for what the app does. Representative declared actions, data relationships and saved API names. Optional query searches workloads and saved GraphQL operations by topic.",
    properties: { query: stringField(100) },
    read: ({ query }) => {
      const data = !query ? domainSummary(source) : undefined;
      const savedGraphQL = operations(query);

      const vocabulary = new Set(
        words([snapshot.application?.name, ...(data?.models ?? [])].join(" ")).filter((w) => w.length > 2),
      );
      const examples = features(source, vocabulary, query);
      return {
        rows: [
          ...(query
            ? savedGraphQL
              ? [{ savedGraphQL }]
              : []
            : [
                {
                  name: snapshot.application?.name,
                  readme: snapshot.projectSummary?.text,
                  dataModel: data,
                  savedGraphQL,
                },
              ]),
          ...examples,
        ],
        omitted: [
          "Names and relationships are clues. They do not establish user journeys, permissions or working features.",
          ...(examples.length < snapshot.models[source.mode].targets.length
            ? ["Selected workloads only."]
            : []),
        ],
      };
    },
  };
}
