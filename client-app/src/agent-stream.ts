import type { AgentStreamEvent } from "../shared/agent-lab";

export type AgentToolCall = Extract<AgentStreamEvent, { type: "call" }> & {
  result?: unknown;
  replayed?: boolean;
};

const invalid = () => new Error("The agent response was incomplete or invalid. Try again.");

/** Results may arrive out of order. Only Studio events reach the transcript. */
export async function readAgentStream(response: Response, update: (calls: AgentToolCall[]) => void) {
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const decoder = new TextDecoder();
  let partial = "", size = 0, answer: string | undefined;
  const calls = new Map<string, AgentToolCall>();

  function receive(line: string) {
    if (!line.trim()) return;
    let event: AgentStreamEvent;
    try { event = JSON.parse(line); } catch { throw invalid(); }
    if (answer || !event || typeof event !== "object") throw invalid();
    if (event.type === "answer") {
      if (typeof event.answer !== "string" || !event.answer.trim() || event.answer.length > 12_000 ||
        [...calls.values()].some(call => call.result === undefined)) throw invalid();
      answer = event.answer;
      return;
    }
    if (event.type === "error") {
      if (!event.error || typeof event.error !== "string") throw invalid();
      throw new Error(event.error);
    }
    if (!event.id || typeof event.id !== "string") throw invalid();
    if (event.type === "call") {
      if (calls.has(event.id) || calls.size >= 8 || typeof event.name !== "string" ||
          !event.args || typeof event.args !== "object" || Array.isArray(event.args)) throw invalid();
      calls.set(event.id, { type: event.type, id: event.id, name: event.name, args: event.args });
    } else if (event.type === "result") {
      const call = calls.get(event.id);
      if (!call || call.result !== undefined || event.result === undefined) throw invalid();
      calls.set(event.id, { ...call, result: event.result, replayed: event.replayed === true });
    } else throw invalid();
    update([...calls.values()]);
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      size += chunk.length;
      if (size > 128_000) throw invalid();
      const lines = (partial + chunk).split("\n");
      partial = lines.pop()!;
      for (const line of lines) receive(line);
    }
    receive(partial + decoder.decode());
    if (!answer) throw invalid();
    return { answer };
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}
