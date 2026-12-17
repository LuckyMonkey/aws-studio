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
    let packedCoverage = 0;
    const verified = { noLookup: 0, lookup: 0 };
    for (const [index, { question, lookup, evidence, reference }] of questions.slice(0, count).entries()) {
      const messages = [{ role: "user" as const, content: question }];
      const calls: string[] = [],
        results: unknown[] = [];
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
          if (event.type === "result") results.push(event.result);
        },
      );
      for (const variant of ["packed", "gateway"] as const) {
        const prompt =
          variant === "packed"
            ? packedPrompt(messages, context)
            : conversationPrompt(messages, context, session);
        totals[variant] += prompt.length;
        // Only the capture visible to this variant counts. Exclude instructions and the question.
        const captured = prompt
          .split("\n")
          .find((_, i, lines) => lines[i - 1]?.startsWith("Captured Studio context"))!;
        if (!captured) throw new Error("Missing evidence in benchmark prompt.");
        if (!provider) {
          if (variant === "packed") {
            if (score(index, reference, captured).grounded) packedCoverage++;
          } else {
            if (!(evidence instanceof RegExp)) await session.call(evidence.tool, evidence.args);
            if (!score(index, reference, captured, results).grounded)
              throw new Error(`Missing Task Board evidence for question ${index + 1}: ${question}`);
            verified[lookup ? "lookup" : "noLookup"]++;
          }
          continue;
        }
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
            ...score(index, answer.answer, captured, results),
          }),
        );
      }
    }
    console.log({
      count,
      ...(!provider ? { verifiedPackedEvidence: packedCoverage, verifiedGatewayEvidence: verified } : {}),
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
