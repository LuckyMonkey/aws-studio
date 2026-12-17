import { useEffect, useId, useLayoutEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { SlidersHorizontal } from "lucide-react";
import { CLOUD_OBSERVATION_TTL, cloudRegionAvailable, cloudScope, type Binding } from "../../shared/agent-cloud";
import type { AgentChat } from "../agent-chat";
import { agentLabApi } from "../agent-lab-api";
import { needsToolGrant, readToolChoices, selectedTools, updateToolChoices } from "../agent-tool-preferences";
import { connectionGeneration } from "../connection-generations";
import { useDeploymentObservation } from "../deploy/observations";
import { useStudio } from "../studio";
import { Button } from "../ui/Button";
import { TextInput } from "../ui/FormControls";
import { iconSize } from "../ui/iconSizes";
import { WorkbenchDialog } from "../views/WorkbenchUI";

function useCloudDestination(stale: boolean): { cloud?: Binding; reason?: string } {
  // Subscribe to the existing deployment cache. Opening a tool dialog initiates no AWS reads.
  const { profile, target, status, availability, problem, retained, statusQuery, scope } = useDeploymentObservation();
  const observed = Date.parse(status?.observedAt ?? "");
  const expiry = Math.min(observed, statusQuery.dataUpdatedAt) + CLOUD_OBSERVATION_TTL;
  const [expired, setExpired] = useState<number>();
  useEffect(() => {
    const remaining = expiry - Date.now();
    if (!(remaining > 0)) return;
    const timer = setTimeout(() => setExpired(expiry), remaining);
    return () => clearTimeout(timer);
  }, [expiry]);

  if (stale) return { reason: "Wait for a current model before enabling cloud reads." };
  if (availability !== "available" || !profile || !target || !status?.context || retained || problem)
    return { reason: "Choose a profile and check the deployment in Deploy before enabling cloud reads." };
  const { account, region } = status.context;
  if (!cloudRegionAvailable(region)) return { reason: "AWS MCP is unavailable in the selected region." };
  if (!Number.isFinite(expiry) || expired === expiry || Date.now() >= expiry || observed > Date.now())
    return { reason: "The deployment observation is out of date. Refresh it in Deploy." };
  if (!target.appId || !target.stage)
    return { reason: "Cloud reads require a target with an application ID and stage." };
  const cloud = { profile, account, region, deployment: target.name, observedAt: status.observedAt };
  if (!cloudScope(target, status, cloud, scope.mode))
    return { reason: "Check the deployment in Deploy. Cloud reads require a matching account and tagged app stacks." };
  return { cloud };
}

/** The visible consumer owns project subscriptions. The shell retains choices across navigation. */
export function useConversationTools(chat: AgentChat) {
  const { mode, selected, snapshot, awsProfile, live, model, response } = useStudio();
  const stale = !!model.stale || model.status !== "ok" || live.evaluating || response.evaluating;
  const { cloud, reason } = useCloudDestination(stale);
  const gateway = chat.status.data?.gateway === true;
  const active = gateway && chat.includeContext;
  const query = useQuery({
    queryKey: ["agent-lab-gateway", snapshot.repositoryRoot, snapshot.revision, mode],
    queryFn: async ({ signal }) => {
      const catalog = await agentLabApi.gateway(mode, signal);
      return { ...catalog, groups: catalog.groups.filter(group => !group.devOnly || mode === "dev") };
    },
    enabled: active, retry: false, staleTime: 30_000, refetchOnWindowFocus: false,
  });
  const catalog = query.data;
  const projectKey = catalog?.projectKey;
  const saved = useMemo(() => projectKey ? readToolChoices(projectKey) : undefined, [projectKey]);
  const choices = chat.toolChoices?.projectKey === projectKey ? chat.toolChoices : saved;
  const scope = JSON.stringify([projectKey, snapshot.revision, mode, selected, awsProfile, connectionGeneration(live, awsProfile),
    cloud?.account, cloud?.region, cloud?.deployment]);
  const enabled = active && query.isSuccess && catalog && choices ? selectedTools(catalog, choices, scope, cloud) : undefined;
  const ready = !!enabled;
  useLayoutEffect(() => { chat.setToolsReady(ready); }, [chat.setToolsReady, ready]);
  useLayoutEffect(() => {
    if (chat.toolChoices?.grant && (!active || (projectKey && chat.toolChoices.grant.scope !== scope)))
      chat.setToolChoices(current => current && { ...current, grant: undefined });
  }, [active, chat.toolChoices, chat.setToolChoices, projectKey, scope]);

  const includeRuntime = chat.includeContext && (!gateway ||
    (ready && (!catalog?.groups.some(group => group.id === "runtime") || enabled.groups.includes("runtime"))));
  const change = (item: Parameters<typeof updateToolChoices>[2], checked: boolean) => {
    if (choices) chat.setToolChoices(updateToolChoices(choices, scope, item, checked));
  };
  return { active, query, enabled, change, includeRuntime, cloud, reason, storageError: choices?.storageError };
}

const row = "flex min-w-0 cursor-pointer items-start gap-3 rounded-md px-2 py-2 hover:bg-wash has-disabled:cursor-default";
const owner = { studio: "Studio", framework: "Pinned framework", project: "Project" };

export function ConversationTools({ tools, pending }: { tools: ReturnType<typeof useConversationTools>; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const documentNotice = useId();
  const { active, query, enabled, change, cloud } = tools;
  if (!active) return null;
  if (query.isError) return <Button type="button" variant="link" disabled={query.isFetching} onClick={() => void query.refetch()}>
    {query.isFetching ? "Checking tools…" : "Tools unavailable · Retry"}
  </Button>;
  const catalog = query.data;
  if (!catalog || !enabled) return <span role="status" className="text-caption text-graphite">Checking tools…</span>;
  const groups = enabled.groups;
  const grants = catalog.groups.filter(needsToolGrant);
  const granted = grants.filter(group => groups.includes(group.id));
  const aws = granted.some(group => group.scope === "aws");
  const close = () => setOpen(false);
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label="Tools and skills"
      aria-description={granted.length ? `${granted.map(group => group.label).join(", ")} enabled for this chat and selection.` : undefined}
      title="Tools and skills" onClick={event => { event.currentTarget.focus(); setOpen(true); }}
      className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 text-caption text-graphite hover:bg-wash hover:text-ink focus-visible:outline-offset-[-2px]">
      <SlidersHorizontal size={iconSize.label} aria-hidden />
      Tools{aws ? " · AWS" : ""}{groups.includes("project-docs") ? " · Docs" : ""}{groups.includes("source") ? " · Source" : ""}
    </button>
    {open ? <WorkbenchDialog title="Tools and skills" size="help" onClose={close}
      footer={<Button type="button" onClick={close}>Close</Button>}>
      <p className="m-0 text-caption text-graphite">
        Read-only results go to the selected provider. Studio saves preferences for this project.
        {grants.length ? " AWS and file permissions reset with each new chat or selection." : ""}
      </p>
      {pending ? <p role="status" className="m-0">Wait for this answer to finish before changing tools.</p> : null}
      {tools.storageError ? <p role="status" className="m-0">Storage unavailable. Choices will reset on reload.</p> : null}
      <section aria-label="Tool groups">
        <h3 className="m-0 mb-1 text-body font-semibold">Tool groups</h3>
        {!catalog.groups.length ? <p className="m-0 text-caption">No tools available in this environment.</p> : null}
        {catalog.groups.map(group => {
          const destination = group.id === "cloud" && cloud;
          const reason = group.unavailable ?? (group.id === "cloud" ? tools.reason : undefined);
          return <label key={group.id} className={row}>
            <TextInput type="checkbox" aria-label={group.label} checked={groups.includes(group.id)} disabled={pending || !!reason}
              aria-describedby={group.id === "project-docs" ? documentNotice : undefined}
              onChange={event => change(group, event.currentTarget.checked)} />
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="font-medium">{group.label}</span>
                <span className="text-caption text-graphite">{group.scope === "aws" ? "AWS" : "Local"} · ~{group.tokens} tokens</span>
              </span>
              <span className="text-caption text-graphite">{group.description}</span>
              {group.id === "project-docs" ? <span id={documentNotice} className="text-caption">
                Studio searches project guides and linked local Markdown files on your device.
                It shares selected excerpts with your provider for this chat and selection.
              </span> : null}
              {destination ? <span className="text-caption">{destination.profile} · {destination.account} · {destination.region} · {destination.deployment}</span> : null}
              {reason ? <span className="text-caption text-graphite">{reason}</span> : null}
            </span>
          </label>;
        })}
      </section>
      {!catalog.skills.length ? <p className="m-0 text-caption">No skills available in this environment.</p> : null}
      {(["studio", "framework", "project"] as const).map(layer => {
        const skills = catalog.skills.filter(skill => skill.layer === layer);
        const title = owner[layer] + " skills";
        return skills.length ? <section key={layer} aria-label={title}>
          <h3 className="m-0 mb-1 text-body font-semibold">{title}</h3>
          {layer === "project" ? <p className="m-0 text-caption text-graphite">Review project-supplied instructions before enabling them.</p> : null}
          {skills.map(skill => <label key={skill.name} className={row}>
            <TextInput type="checkbox" aria-label={skill.name} disabled={pending} checked={enabled.skills.includes(skill.name)}
              onChange={event => change(skill, event.currentTarget.checked)} />
            <span className="grid min-w-0 gap-1">
              <span className="font-medium">{skill.name}</span>
              <span className="text-caption text-graphite">{skill.description}</span>
            </span>
          </label>)}
        </section> : null;
      })}
    </WorkbenchDialog> : null}
  </>;
}
