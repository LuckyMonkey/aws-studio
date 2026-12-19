import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentLabApi, type AgentLabProvider, type AgentQuestion } from "./agent-lab-api";
import { readAgentPreferences, saveAgentPreferences } from "./agent-preferences";
import type { AgentToolCall } from "./agent-stream";
import type { AgentToolChoices } from "./agent-tool-preferences";

export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  provider: AgentLabProvider;
  modelLabel?: string;
  replyState?: "failed" | "stopped";
  context?: string;
  calls?: AgentToolCall[];
  retryKind?: "replay" | "fresh";
}

type ContextReader = () => Pick<AgentQuestion, "context" | "tools">;

function withLastQuestion(turns: AgentMessage[], changes: Partial<AgentMessage>) {
  return turns.map((turn, index) => index === turns.length - 1 ? { ...turn, ...changes } : turn);
}

/** The provider gets recent dialogue only. Tool data stays on its original exchange. */
function recentHistory(turns: AgentMessage[]): AgentQuestion["messages"] {
  const history: AgentQuestion["messages"] = [];
  let characters = 0;
  const completed = turns.filter((turn, index) => turn.role === "assistant" ||
    turns[index + 1]?.role === "assistant" || index === turns.length - 1);
  for (const turn of completed.reverse()) {
    if (history.length === 12 || characters + turn.content.length > 30_000) break;
    history.unshift({ role: turn.role, content: turn.content });
    characters += turn.content.length;
  }
  return history;
}

/** Shell-owned conversation: survives navigation, collapsing and changing panel modes. */
export function useAgentChat(visible: boolean) {
  const [preferences, setPreferences] = useState(readAgentPreferences);
  const { provider, models } = preferences;
  const setProvider = (provider: AgentLabProvider) => setPreferences(current => ({ ...current, provider }));
  useEffect(() => { saveAgentPreferences(preferences); }, [preferences]);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [stopped, setStopped] = useState(false);
  const [unread, setUnread] = useState(false);
  const [includeContext, setIncludeContext] = useState(true);
  const [omittedMessages, setOmittedMessages] = useState(0);
  const [toolChoices, setToolChoices] = useState<AgentToolChoices>();
  const [toolsReady, setToolsReady] = useState(false);
  const contextReader = useRef<ContextReader | undefined>(undefined);
  const setContextReader = useCallback((reader: ContextReader | undefined) => { contextReader.current = reader; }, []);
  const lastRequest = useRef<AgentQuestion | undefined>(undefined);
  const retain = (turns: AgentMessage[]) => {
    let size = 0, start = turns.length;
    while (start > 0 && turns.length - start < 60) {
      const next = turns[start - 1]!;
      const bytes = next.content.length + (next.context?.length ?? 0) + (next.calls ? JSON.stringify(next.calls).length : 0);
      if (size + bytes > 192_000) break;
      size += bytes; start--;
    }
    if(start) setOmittedMessages(count => count + start);
    setMessages(turns.slice(start));
    return turns.slice(start);
  };
  const request = useRef<AbortController | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const status = useQuery({
    queryKey: ["agent-lab-status"], queryFn: agentLabApi.status,
    enabled: visible, retry: false, refetchOnWindowFocus: false, staleTime: 30_000,
    refetchInterval: query => visible && !pending && query.state.data?.busy ? 1000 : false,
  });
  useEffect(() => { if (visible) setUnread(false); }, [visible]);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const selected = status.data?.providers.find(entry => entry.id === provider);
  const forceCatalogRefresh = useRef(false);
  const catalog = useQuery({
    queryKey: ["agent-lab-models", provider],
    queryFn: ({ signal }) => {
      const refresh = forceCatalogRefresh.current;
      forceCatalogRefresh.current = false;
      return agentLabApi.models(provider, signal, refresh);
    },
    enabled: visible && selected?.available === true,
    retry: false, refetchOnWindowFocus: false, staleTime: 60_000,
  });
  const model = models[provider];
  const selectedModel = catalog.data?.models.find(entry => entry.id === model);
  const modelUnavailable = !!model && !catalog.isPending && !catalog.error && !catalog.data?.problem && !selectedModel;
  const setModel = (value: string) => setPreferences(current => ({ ...current, models: { ...current.models, [provider]: value } }));
  const refreshModels = () => { forceCatalogRefresh.current = true; void catalog.refetch(); };

  async function answer(turns: AgentMessage[], payload: AgentQuestion) {
    const controller = new AbortController();
    request.current = controller;
    lastRequest.current = payload;
    turns = retain(turns);
    setPending(true);
    setProblem(undefined);
    setStopped(false);
    setUnread(false);
    let calls: AgentToolCall[] = [];
    try {
      const result = await agentLabApi.chat(payload, controller.signal, next => {
        if (request.current !== controller) return;
        calls = next;
        const visible = retain(withLastQuestion(turns, { calls }));
        turns = turns.slice(turns.length - visible.length);
      });
      if (request.current !== controller) return;
      retain([...turns, { id: crypto.randomUUID(), role: "assistant", content: result.answer,
        provider: payload.provider, modelLabel: turns.at(-1)?.modelLabel, calls }]);
      setUnread(!visibleRef.current);
    } catch (error) {
      if (request.current !== controller) return;
      setProblem(error instanceof Error ? error.message : String(error));
      retain(withLastQuestion(turns, { replyState: "failed", calls }));
      setUnread(!visibleRef.current);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
        void status.refetch();
      }
    }
  }

  const toolsBlocked = includeContext && status.data?.gateway === true && !toolsReady;
  const capture = () => includeContext ? contextReader.current?.() ?? {} : {};
  const send = () => {
    if (!draft.trim() || draft.length > 4000 || request.current || !selected?.available || status.data?.busy || modelUnavailable || toolsBlocked) return;
    const snapshot = capture();
    const turn: AgentMessage = { id: crypto.randomUUID(), role: "user", content: draft.trim(), provider,
      modelLabel: selectedModel?.label, context: snapshot.context };
    const turns = [...messages, turn];
    setDraft("");
    void answer(turns, { provider, ...(model ? { model } : {}), messages: recentHistory(turns), ...snapshot });
  };

  const canRetry = !pending && !status.data?.busy && !!lastRequest.current &&
    status.data?.providers.some(item => item.id === lastRequest.current?.provider && item.available) === true;
  const retry = (fresh = false) => {
    const previous = lastRequest.current;
    if (!previous || !canRetry || request.current || (fresh && toolsBlocked)) return;
    const answered = messages.at(-1)?.role === "assistant";
    const original = messages.at(answered ? -2 : -1);
    if (original?.role !== "user") return;
    const payload: AgentQuestion = fresh
      ? { provider: previous.provider, model: previous.model, messages: previous.messages, ...capture() }
      : previous.tools ? { ...previous, tools: { ...previous.tools, replay: true } } : previous;
    const turn: AgentMessage = { ...original, context: payload.context, replyState: undefined, calls: undefined,
      id: answered ? crypto.randomUUID() : original.id, retryKind: fresh ? "fresh" : previous.tools ? "replay" : undefined };
    // A completed exchange remains inspectable. A failed one keeps its single question.
    void answer([...(answered ? messages : messages.slice(0, -1)), turn], payload);
  };
  const stop = () => {
    request.current?.abort(); request.current = null;
    setPending(false); setStopped(true);
    setMessages(current => withLastQuestion(current, { replyState: "stopped" }));
    void status.refetch();
  };
  const clear = () => {
    if (request.current) return;
    setToolChoices(current => current && { ...current, grant: undefined });
    setMessages([]); setOmittedMessages(0); lastRequest.current = undefined; setProblem(undefined); setStopped(false); setUnread(false);
  };
  return {
    provider, setProvider, model, setModel, catalog, refreshModels, selectedModel, modelUnavailable,
    messages, draft, setDraft, pending, problem, stopped, unread, includeContext, setIncludeContext, setContextReader, omittedMessages,
    toolChoices, setToolChoices, toolsBlocked, setToolsReady, hasToolRequest: !!lastRequest.current?.tools,
    status, selected, send, stop, clear, canRetry, retry,
  };
}

export type AgentChat = ReturnType<typeof useAgentChat>;
