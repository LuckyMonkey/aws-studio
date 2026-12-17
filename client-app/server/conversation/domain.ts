import { safeText, stringField, type Tool, type ToolSource } from "./tools";

const nameLimit = 80;

export function publicIdentifier(name: string): boolean {
  return (
    name.length <= nameLimit &&
    /^[A-Za-z][A-Za-z0-9_]*$/.test(name) &&
    !/\d{12}|(?:AKIA|ASIA)[A-Z0-9]{16}|private|secret|credential|password|token|(?:api|access)_?key/i.test(
      name,
    ) &&
    safeText(name) === name
  );
}

/** Project only logical names and foreign key direction. Storage IDs stay inside this join. */
function vocabulary({ snapshot: { schema } }: ToolSource) {
  if (!schema?.tables?.length) return;
  const names = new Map<string, string>();
  const degree = new Map<string, number>();
  for (const { id, model } of schema.tables) {
    if (!publicIdentifier(model)) continue;
    if (names.has(id) || degree.has(model)) return;
    names.set(id, model);
    degree.set(model, 0);
  }
  if (!names.size) return;
  const links = schema.relations.flatMap(({ from, to, cardinality, nullable }) => {
    const a = names.get(from);
    const b = names.get(to);
    if (!a || !b || (cardinality !== "1:1" && cardinality !== "N:1")) return [];
    degree.set(a, degree.get(a)! + 1);
    degree.set(b, degree.get(b)! + 1);
    return [{ from: a, to: b, cardinality, optional: nullable === true }];
  });
  // Lead with well-connected models even when declaration order starts with infrastructure.
  const models = [...degree.keys()].sort((a, b) => degree.get(b)! - degree.get(a)!);
  const partial =
    !!schema.problems.length ||
    names.size !== schema.tables.length ||
    links.length !== schema.relations.length;
  return { models, links, partial };
}

export function domainSummary(source: ToolSource) {
  const data = vocabulary(source);
  if (!data) return;
  const models: string[] = [];
  const relationships: string[] = [];
  const fits = () => JSON.stringify({ models, relationships, partial: true }).length < 400;
  for (const model of data.models.slice(0, 8)) {
    models.push(model);
    if (!fits()) models.pop();
  }
  // Prefer relationships involving the project’s namesake over auxiliary joins.
  const terms = new Set(source.snapshot.application?.name?.toLowerCase().split(/[^a-z0-9]+/));
  const focus = ({ from, to }: (typeof data.links)[number]) =>
    Number(terms.has(from.toLowerCase()) || terms.has(to.toLowerCase()));
  for (const { from, to, cardinality, optional } of data.links.sort((a, b) => focus(b) - focus(a))) {
    if (!models.includes(from) || !models.includes(to)) continue;
    const link = `${from} ${cardinality}${optional ? " optional" : ""} ${to}`;
    if (relationships.includes(link)) continue;
    relationships.push(link);
    if (!fits()) relationships.pop();
    if (relationships.length === 2) break;
  }
  const partial =
    data.partial || models.length < data.models.length || relationships.length < data.links.length;
  return { models, relationships, ...(partial ? { partial: true } : {}) };
}

export function domainTools(source: ToolSource): Tool[] {
  const data = vocabulary(source);
  if (!data) return [];
  return [
    {
      name: "data_model",
      description:
        "Declared database models and relationships. Optionally focus on one exact logical model name. Behavior and access require separate evidence.",
      properties: { model: stringField(nameLimit) },
      read: ({ model }) => {
        const models = data.models.filter((name) => !model || name === model);
        const links = data.links.filter(({ from, to }) => !model || model === from || model === to);
        return {
          provenance: "declared",
          rows: [...models.map((model) => ({ model })), ...links],
          omitted: data.partial ? ["Some schema declarations were unavailable or omitted."] : [],
        };
      },
    },
  ];
}
