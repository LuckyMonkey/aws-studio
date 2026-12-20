import { call } from "./http";
import type { AgentGatewayCatalog, AgentLabModels, AgentLabProvider, AgentToolSelection } from "../shared/agent-lab";
import { readAgentStream, type AgentToolCall } from "./agent-stream";

export type { AgentLabModel, AgentLabModels, AgentLabProvider } from "../shared/agent-lab";

export interface AgentLabStatus {
  readonly providers: readonly {
    readonly id: AgentLabProvider;
    readonly label: string;
    readonly available: boolean;
    readonly detail: string;
  }[];
  readonly busy: boolean;
  readonly gateway?: boolean;
}

export interface AgentQuestion {
  provider: AgentLabProvider;
  model?: string;
  messages: { role: "user" | "assistant"; content: string }[];
  context?: string;
  tools?: AgentToolSelection;
}

export const agentLabApi = {
  status: () => call<AgentLabStatus>("/agent-lab/status"),
  gateway: (mode: "dev" | "prod", signal?: AbortSignal) =>
    call<AgentGatewayCatalog>(`/agent-lab/gateway?mode=${mode}`, undefined, signal),
  chat: (question: AgentQuestion, signal: AbortSignal, update: (calls: AgentToolCall[]) => void) =>
    call<{ answer: string }>("/agent-lab/chat", question, signal, question.tools ? {
      accept: "application/x-ndjson", read: response => readAgentStream(response, update),
    } : undefined),
  models: (provider: AgentLabProvider, signal?: AbortSignal, refresh = false) =>
    call<AgentLabModels>(`/agent-lab/models?provider=${provider}${refresh ? "&refresh=1" : ""}`, undefined, signal),
};
