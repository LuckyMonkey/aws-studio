import { gatewaysOf } from "../../shared/gateways";
import type { ConnectionAuthorization } from "../../shared/permissions";
import { routeFacts } from "./map";
import { stringField, type Tool, type ToolSource } from "./tools";

// IAM scopes and conditions can contain authored literals. Keep the connected entity
// and wildcard indicators. Neither a declaration nor an unresolved native grant proves access.
function authorization({ kind, state, grants }: ConnectionAuthorization) {
  return {
    kind,
    state,
    grants: grants.map((g) => ({
      principal:
        g.principalEntity ?? (/^[a-z0-9.-]+\.amazonaws\.com$/.test(g.principal) ? g.principal : undefined),
      policy: g.policy,
      effect: g.effect ?? "Allow",
      actions: g.actions?.filter((action) => /^(?:\*|[\w*-]+:[\w*?*-]+)$/.test(action)),
      wildcardScope: g.scope.includes("*"),
      conditional: !!g.conditions?.length,
    })),
  };
}

export function securityTools({ snapshot, mode }: ToolSource): Tool[] {
  const model = snapshot.models[mode],
    tools: Tool[] = [];
  const gateways = gatewaysOf(model);
  if (model.targets.length || model.edges.some((e) => e.authorization))
    tools.push({
      name: "access",
      description:
        "Declared access from a workload (grants) or to a resource (grantedBy). Not effective IAM.",
      properties: { id: stringField(), direction: stringField(12, ["grants", "grantedBy"]) },
      required: ["id"],
      read: ({ id, direction = "grants" }) => {
        const target = model.targets.find((t) => t.ref === id);
        const edges = model.edges.filter(
          (e) =>
            e.authorization &&
            (direction === "grantedBy"
              ? e.to === id ||
                (e.from === id && e.authorization.grants.some((g) => g.principalEntity === e.to))
              : e.authorization.grants.some((g) => g.principalEntity === id) ||
                (!e.authorization.grants.length && e.from === id)),
        );
        return {
          rows: [
            ...(target && direction === "grants"
              ? [
                  {
                    id,
                    auth: target.auth,
                    authorizers: model.routes
                      .filter((r) => r.target === id && r.authorizer)
                      .map((r) => r.authorizer),
                  },
                  ...(target.authorizations ?? [])
                    .filter((a) => !a.connection)
                    .map((a) => ({ id, ...authorization(a.authorization) })),
                ]
              : []),
            ...edges.map((e) => ({
              from: e.from,
              to: e.to,
              relation: e.relation,
              ...authorization(e.authorization!),
            })),
          ],
          omitted: ["Literal scopes and condition values withheld. Verify effective permissions separately."],
        };
      },
    });
  if (model.routes.length)
    tools.push({
      name: "routes",
      description:
        "Public paths, methods, targets and declared authentication. WebSocket connection auth is separate.",
      properties: { gateway: stringField() },
      read: ({ gateway }) => ({
        rows: model.routes.flatMap((r) => {
          const g = gateways.find((g) => g.protocol !== "agentcore" && g.routes.includes(r.id));
          const gatewayId = g?.id ?? r.gateway;
          if (gateway && gatewayId !== gateway && r.gateway !== gateway) return [];
          return [
            {
              ...routeFacts(r),
              gateway: gatewayId,
              connectionAuthorizer: g?.protocol === "websocket" ? g.authorizer : undefined,
              authorizerResource: r.auth && g?.protocol === "http" ? g.authorizerResource : undefined,
            },
          ];
        }),
      }),
    });
  const inputs = model.resources.filter((r) => r.kind === "input" || r.kind === "secret");
  const files = model.resources.flatMap((r) => (r.deploymentFile ? [r.deploymentFile] : []));
  const client = model.resources.flatMap((r) => r.clientEnvironment?.entries ?? []);
  if (inputs.length || files.length || client.length)
    tools.push({
      name: "inputs",
      description:
        "Input and secret names, consumers, dev/prod supply status and client mappings. Filter by ID or name. No values.",
      properties: { id: stringField() },
      read: ({ id }) => {
        const rows: object[] = [];
        for (const r of inputs) {
          const consumers = [
            ...new Set([
              ...model.edges
                .filter((e) => e.to === r.id && ["secret", "env"].includes(e.relation))
                .map((e) => e.from),
              ...(r.inputRequirement?.consumers ?? []),
            ]),
          ];
          if (id && id !== r.id && id !== r.fromEnv && !consumers.includes(id)) continue;
          rows.push({
            id: r.id,
            kind: r.kind,
            name: r.fromEnv,
            absent: r.absent,
            required: r.required,
            consumers,
            supply: Object.fromEntries(
              (["dev", "prod"] as const).map((m) => {
                const file = files.find((f) => f.mode === m);
                const entry = file?.entries.find((e) => e.targets.includes(r.id) || e.name === r.fromEnv);
                const other = snapshot.models[m].resources.find((resource) => resource.id === r.id);
                return [
                  m,
                  { file: entry?.status, resolution: other?.inputState ?? other?.inputRequirement?.status },
                ];
              }),
            ),
          });
        }
        for (const file of files)
          for (const entry of file.entries) {
            if (
              entry.targets.some((key) => inputs.some((r) => r.id === key)) ||
              (id && id !== entry.name && !entry.targets.includes(id))
            )
              continue;
            rows.push({
              name: entry.name,
              mode: file.mode,
              status: entry.status,
              sensitive: entry.sensitive,
              owner: entry.owner,
            });
          }
        for (const entry of client) {
          const sources = entry.sources.map((s) => s.entity).filter(Boolean);
          if (!id || entry.name === id || sources.includes(id))
            rows.push({ client: entry.name, required: entry.required, status: entry.status, sources });
        }
        return { rows };
      },
    });
  if (model.networks?.length)
    tools.push({
      name: "network",
      description: "Declared VPCs, subnets, egress and endpoints, with placements by network or workload ID.",
      properties: { id: stringField() },
      read: ({ id }) => {
        const placement = model.targets.find((t) => t.ref === id)?.placement;
        const rows: object[] = [];
        for (const n of model.networks ?? [])
          if (!id || n.id === id || (placement?.kind === "vpc" && placement.networkId === n.id)) {
            rows.push({
              id: n.id,
              nat: n.natGateway,
              ipv6EgressOnly: n.egressOnlyInternetGateway,
              zones: n.zones,
              builtInProd: n.builtInProd,
              gatewayEndpoints: n.gatewayEndpoints,
              interfaceEndpoints: n.interfaceEndpoints,
              subnets: n.subnets.map(({ name, egress }) => ({ name, ipv4: egress.ipv4, ipv6: egress.ipv6 })),
            });
          }
        for (const t of model.targets) {
          const p = t.placement;
          if (!id || t.ref === id || (p.kind === "vpc" && p.networkId === id))
            rows.push({
              id: t.ref,
              kind: p.kind,
              ...(p.kind === "vpc"
                ? { networkId: p.networkId, subnet: p.subnet, ipv4: p.egress.ipv4, ipv6: p.egress.ipv6 }
                : {}),
            });
        }
        return { rows };
      },
    });
  return tools;
}
