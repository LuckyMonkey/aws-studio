import { gatewaysOf } from "../../shared/gateways";
import { sourceLocation } from "../../src/sightline/safe";
import { resourceIssues, targetIssues } from "../../src/issues";
import type { Compute, ModelRoute } from "../../shared/model";
import { listField, safeText, stringField, type Tool, type ToolSource } from "./tools";

function computeFacts(c: Compute) {
  switch (c.kind) {
    case "lambda":
      return {
        runtime: c.runtime,
        implementation: c.implementation,
        architecture: c.architecture,
        memoryMiB: c.memorySize,
        timeoutSeconds: c.timeoutSeconds,
        packaging: c.packaging,
      };
    case "container":
      return {
        cpu: c.cpu,
        memoryMiB: c.memoryMiB,
        port: c.port,
        desiredCount: c.desiredCount,
        publicLoadBalancer: c.publicLoadBalancer,
      };
    case "workflow":
      return { type: c.type, steps: c.steps, timeoutSeconds: c.timeoutSeconds };
    case "agent":
      return { auth: c.auth, route: c.route, gateways: c.gateways };
  }
}
export function routeFacts({
  id,
  kind,
  target,
  path,
  browserPath,
  methods,
  auth,
  authorizer,
  gateway,
}: ModelRoute) {
  return { id, kind, target, path, browserPath, methods, auth, authorizer, gateway };
}
export function mapTools({ snapshot, mode }: ToolSource): Tool[] {
  const model = snapshot.models[mode],
    gateways = gatewaysOf(model);
  const entities = new Map<string, { kind: string; title: string; facts: object }>();
  for (const t of model.targets) {
    const { deploy, local, cloud, dev, prod } = t.lanes;
    entities.set(t.ref, {
      kind: t.kind,
      title: t.title,
      facts: {
        role: t.role,
        targetId: t.id,
        constructId: t.constructId,
        constructIdPinned: t.constructIdPinned,
        lanes: { deploy, local, cloud, dev, prod },
        compute: computeFacts(t.compute),
        auth: t.auth,
        placement:
          t.placement.kind === "vpc"
            ? { networkId: t.placement.networkId, subnet: t.placement.subnet }
            : t.placement.kind,
      },
    });
  }
  for (const r of model.resources)
    entities.set(r.id, {
      kind: r.kind,
      title: r.path.join("."),
      facts: {
        absent: r.absent,
        parent: r.parent,
        nativeKind: r.nativeKind,
        stackClass: r.stackClass,
        stackUsage: r.stackUsage?.status,
        networkId: r.networkId,
      },
    });
  for (const r of model.routes)
    entities.set(r.id, { kind: "route", title: r.path, facts: { route: routeFacts(r) } });
  for (const g of gateways)
    entities.set(g.id, {
      kind: "gateway",
      title: g.title,
      facts: {
        protocol: g.protocol,
        ...(g.protocol === "agentcore"
          ? { tools: g.tools, consumers: g.consumers }
          : { authorizer: g.authorizer, authorizerResource: g.authorizerResource, routes: g.routes }),
      },
    });
  for (const n of model.networks ?? [])
    entities.set(n.id, {
      kind: "network",
      title: n.name ?? n.id,
      facts: { constructId: n.constructId, subnets: n.subnets.map((s) => s.name) },
    });
  const summary = (id: string) => {
    const entity = entities.get(id)!;
    const description = snapshot.descriptions.values[id];
    return {
      id,
      kind: entity.kind,
      title: snapshot.displayNames?.values[id] ?? entity.title,
      description: typeof description === "string" ? safeText(description, 800) : undefined,
    };
  };
  const tools: Tool[] = [
    {
      name: "overview",
      description: "Technical overview with model status, counts, gateways and networks.",
      properties: {},
      read: () => ({
        rows: [
          {
            name: snapshot.application?.name,
            readme: snapshot.projectSummary?.text,
            status: model.status,
            counts: {
              workloads: model.targets.length,
              routes: model.routes.length,
              resources: model.resources.length,
              byKind: Object.fromEntries(
                [...new Set([...entities.values()].map((e) => e.kind))].map((kind) => [
                  kind,
                  [...entities.values()].filter((e) => e.kind === kind).length,
                ]),
              ),
            },
          },
          ...gateways.map((g) => summary(g.id)),
          ...(model.networks ?? []).map((n) => summary(n.id)),
        ],
      }),
    },
    {
      name: "issues",
      description: "Readiness, implementation and input problems. Optional scope is a canonical ID.",
      properties: { scope: stringField() },
      read: ({ scope }) => {
        const rows: { id?: string; severity: string; code: string; count?: number }[] = [
          ...model.diagnostics.map((d) => ({ id: d.entity, severity: d.severity, code: d.stage })),
          ...(model.readinessIssues ?? []).map((i) => ({
            id: i.entity,
            severity: i.severity,
            code: i.code,
            blocksDeployment: i.blocksDeployment,
          })),
          ...model.targets.flatMap((t) =>
            targetIssues(t, model.diagnostics).map((i) => ({
              id: t.ref,
              severity: i.severity,
              code: i.title,
            })),
          ),
          ...model.resources.flatMap((r) =>
            resourceIssues(r, model.resources).map((i) => ({
              id: r.id,
              severity: i.severity,
              code: i.title,
            })),
          ),
        ];
        for (const [code, count] of Object.entries({
          sourceIndex: snapshot.source.problems.length,
          database: snapshot.databaseProblems.length,
          descriptions: Number(!!snapshot.descriptions.problem),
          naming: Number(!!snapshot.displayNames?.problem),
          application: Number(!!snapshot.application?.problem),
        }))
          if (count) rows.push({ code, severity: "warning", count });
        return {
          rows: rows.filter((i) => !scope || i.id === scope),
          omitted: ["Raw diagnostics and input values withheld"],
        };
      },
    },
  ];
  if (entities.size)
    tools.push(
      {
        name: "search",
        description:
          "Find canonical IDs by substring in ID, title, kind or description. Optional kinds filter.",
        properties: { query: stringField(160), kinds: listField },
        required: ["query"],
        read: ({ query, kinds }) => ({
          rows: [...entities.keys()]
            .map(summary)
            .filter(
              (row) =>
                (!kinds || kinds.includes(row.kind)) &&
                [row.id, row.kind, row.title, row.description].some((s) =>
                  s?.toLowerCase().includes(query!.toLowerCase()),
                ),
            )
            .map((row) => ({ ...row, description: row.description?.slice(0, 180) })),
        }),
      },
      {
        name: "describe",
        description:
          "Look up 1–12 canonical IDs for declared facts, descriptions, ownership and relative source locations.",
        properties: { ids: listField },
        required: ["ids"],
        read: ({ ids }) => ({
          rows: ids!.map((id) =>
            entities.has(id)
              ? {
                  ...summary(id),
                  ...entities.get(id)!.facts,
                  owner: model.ownership?.[id]?.managedBy,
                  source: sourceLocation(snapshot.source.entities[id]?.key, "source", []),
                }
              : { id, availability: "unknown" },
          ),
        }),
      },
    );
  if (model.edges.length)
    tools.push({
      name: "connections",
      description: "Incoming or outgoing declared relationships by canonical ID and optional relation.",
      properties: {
        id: stringField(),
        direction: stringField(10, ["incoming", "outgoing", "both"]),
        relation: stringField(80),
      },
      required: ["id"],
      read: ({ id, direction, relation }) => ({
        rows: model.edges
          .filter(
            (e) =>
              (!relation || relation === e.relation) &&
              ((direction !== "incoming" && e.from === id) || (direction !== "outgoing" && e.to === id)),
          )
          .map(({ from, to, relation, provenance }) => ({ from, to, relation, basis: provenance })),
      }),
    });
  return tools;
}
