import { useLayoutEffect, useMemo } from "react";
import type { AgentChat } from "../agent-chat";
import { buildSightline } from "./build";
import { buildConversationContext } from "./agent-context";
import { newestEvidenceTraceId } from "./logs";
import { useSightlineInputs } from "./useSightlineInputs";
import { useDevelopmentTrace } from "../development-logs";
import { developmentLogScope } from "../../shared/development-log-scope";
import { StudioContextControl } from "./StudioContextControl";
import { ConversationTools, useConversationTools } from "./ConversationTools";

/** Mounted only for a visible Conversation. Evidence subscriptions never belong to the tray shell. */
export function ConversationContext({ chat }: { readonly chat: AgentChat }) {
  const tools = useConversationTools(chat);
  const inputs = useSightlineInputs(tools.includeRuntime);
  const evidence = inputs.developmentLogs?.evidence;
  const scope = inputs.selected
    ? developmentLogScope(inputs.snapshot.models.dev, inputs.selected)
    : undefined;
  const traceId = newestEvidenceTraceId(evidence);
  const trace = useDevelopmentTrace(
    inputs.snapshot.repositoryRoot,
    inputs.mode,
    inputs.selected,
    evidence?.run?.runtimeSessionId,
    traceId,
    tools.includeRuntime &&
      !!scope &&
      ["captured", "partial"].includes(scope.kind),
  );
  const context = useMemo(
    () =>
      buildConversationContext(
        buildSightline(tools.includeRuntime ? inputs : { ...inputs, developmentLogs: undefined }),
        tools.includeRuntime ? trace.data : undefined,
        inputs.snapshot.models[inputs.mode],
        {
          name: inputs.snapshot.application?.name,
          summary: inputs.snapshot.projectSummary?.text,
          descriptions: inputs.snapshot.descriptions.values,
        },
      ),
    [inputs, trace.data, tools.includeRuntime],
  );
  useLayoutEffect(() => {
    chat.setContextReader(() => ({
      context: JSON.stringify({ ...context, capturedAt: new Date().toISOString() }),
      ...(tools.enabled ? { tools: { ...tools.enabled, requestId: crypto.randomUUID() } } : {}),
    }));
    return () => chat.setContextReader(undefined);
  }, [chat.setContextReader, context, tools.enabled]);
  const { availability, observedAt } = context.observations;
  return <>
    <ConversationTools tools={tools} pending={chat.pending} />
    <StudioContextControl
      value={context}
      includeContext={chat.includeContext}
      onIncludeContextChange={chat.setIncludeContext}
      description="Captured with each new question. Excluding context also turns off tools and skills. Retries use the original snapshot unless you choose fresh reads."
      details={`Runtime evidence · ${availability}${observedAt ? ` · observed ${new Date(observedAt).toLocaleTimeString()}` : ""}`}
      previewLabel="Conversation Studio context"
    />
  </>;
}
