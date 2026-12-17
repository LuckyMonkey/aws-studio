import { randomUUID } from "node:crypto";
import { agentLabEnvironment, conversationPrompt } from "../../server/agent-lab";
import { ConversationGateway } from "../../server/conversation/gateway";
import { runConversationProvider } from "../../server/conversation/provider";
import { conversationPrompt as packedPrompt } from "./packed";
import { taskBoard, capture } from "./fixture";
import { questions, score } from "./questions";

async function main() {
  const [provider, amount, model] = process.argv.slice(2);
  if (provider !== undefined && provider !== "codex" && provider !== "claude")
    throw new Error("Choose codex or claude, or omit for offline comparison.");
  const count = Number(amount ?? (provider ? 2 : questions.length));
  if (!Number.isInteger(count) || count < 1 || count > questions.length)
    throw new Error("Choose 1–30 questions.");
  const { snapshot, dispose } = await taskBoard();
  try {
    const context = capture(snapshot);
    const gateway = new ConversationGateway({ snapshot: () => snapshot });
    const catalog = gateway.catalog("dev");
    const totals = { packed: 0, gateway: 0 };
    for (const [index, { question, lookup }] of questions.slice(0, count).entries()) {
      const messages = [{ role: "user" as const, content: question }];
      const calls: string[] = [],
        results: string[] = [];
      const session = gateway.open(
        {
          requestId: randomUUID(),
          groups: catalog.groups.filter((g) => g.defaultEnabled && g.scope === "local").map((g) => g.id),
          skills: catalog.skills.filter((s) => s.defaultEnabled).map((s) => s.name),
        },
        context,
        messages,
        AbortSignal.timeout(120000),
        (event) => {
          if (event.type === "call") calls.push(event.name);
          if (event.type === "result") results.push(JSON.stringify(event.result));
        },
      );
      for (const variant of ["packed", "gateway"] as const) {
        const prompt =
          variant === "packed"
            ? packedPrompt(messages, context)
            : conversationPrompt(messages, context, session);
        totals[variant] += prompt.length;
        if (!provider) continue;
        const start = performance.now();
        let inputTokens: number | undefined;
        const answer = await runConversationProvider({
          provider,
          model,
          env: agentLabEnvironment(),
          prompt,
          gateway:
            variant === "packed"
              ? {
                  tools: [],
                  call() {
                    throw new Error("No tools on baseline.");
                  },
                }
              : session,
          onUsage: (tokens) => {
            inputTokens = tokens;
          },
        });
        if (
          !answer ||
          typeof answer !== "object" ||
          !("answer" in answer) ||
          typeof answer.answer !== "string"
        )
          throw new Error("Missing answer.");
        // Exclude the question itself from grounding evidence. Print only public fixture results.
        const evidence =
          prompt.split("Captured Studio context").at(-1)!.split("Conversation (JSON)")[0] +
          results.join("\n");
        console.log(
          JSON.stringify({
            provider,
            model: model ?? "default",
            index,
            lookup,
            variant,
            chars: prompt.length,
            inputTokens,
            latencyMs: Math.round(performance.now() - start),
            calls,
            answer: answer.answer.slice(0, 300),
            ...score(index, answer.answer, evidence),
          }),
        );
      }
    }
    console.log({
      count,
      meanCharacters: {
        packed: Math.round(totals.packed / count),
        gateway: Math.round(totals.gateway / count),
      },
    });
  } finally {
    dispose();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
