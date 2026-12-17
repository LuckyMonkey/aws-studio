/** Offline evidence comparison. No model, reference answers or project-specific logic in the product. */
import { randomUUID } from "node:crypto";
import { conversationPrompt } from "../../server/agent-lab";
import { ConversationGateway } from "../../server/conversation/gateway";
import { taskBoard, capture } from "./fixture";
import { conversationPrompt as packed } from "./packed";

const question = [{ role: "user" as const, content: "Tell me about Task Board." }];

// Pin each fact to the kind of evidence that can actually support it. A heading or ID alone is insufficient.
function check(rows: unknown[]) {
  const facts = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const current = row as {
      dataModel?: { relationships?: string[] };
      savedGraphQL?: { selectedInClient?: { mutation?: string[] }; schemaOnly?: { mutation?: string[] } };
      file?: string;
      excerpt?: string;
    };
    if (current.dataModel?.relationships?.includes("Task N:1 Project")) facts.add("tasks belong to projects");
    if (current.savedGraphQL?.selectedInClient?.mutation?.includes("setProjectArchived"))
      facts.add("client selects project archiving");
    if (current.savedGraphQL?.schemaOnly?.mutation?.includes("updateTask"))
      facts.add("saved task update operation outside client selections");
    if (current.file === "README.md" && current.excerpt?.includes("active project role"))
      facts.add("documented role requirement");
  }
  return [...facts];
}

async function main() {
  const { snapshot, dispose } = await taskBoard();
  try {
    const context = capture(snapshot);
    const gateway = new ConversationGateway({ snapshot: () => snapshot });
    const catalog = gateway.catalog("dev");
    for (const variant of ["packed", "application", "documents"]) {
      const session = gateway.open(
        {
          requestId: randomUUID(),
          groups: catalog.groups
            .filter(
              (group) => group.defaultEnabled || (variant === "documents" && group.id === "project-docs"),
            )
            .map((group) => group.id),
          skills: catalog.skills.filter((skill) => skill.defaultEnabled).map((skill) => skill.name),
        },
        context,
        question,
        AbortSignal.timeout(45000),
      );
      const prompt =
        variant === "packed" ? packed(question, context) : conversationPrompt(question, context, session);
      const tools =
        variant === "packed"
          ? []
          : variant === "application"
            ? ["project_brief"]
            : ["project_brief", "project_docs"];
      const results: unknown[] = [];
      const start = performance.now();
      for (const name of tools) {
        if (!prompt.includes(name)) throw new Error("Missing lookup guidance for " + name);
        results.push(await session.call(name, {}));
      }
      const elapsed = Math.round(performance.now() - start);
      const rows = results.flatMap((result) => (result as { data: unknown[] }).data);
      const facts = check(rows);
      // The frozen prompt supplied neither these typed projections nor the later README section.
      if (
        variant === "packed" &&
        /Task N:1 Project|setProjectArchived|updateTask|active project role/.test(prompt)
      )
        throw new Error("Review packed evidence for changes.");
      console.log(
        JSON.stringify({
          variant,
          initialCharacters: prompt.length,
          resultCharacters: results.reduce<number>((n, r) => n + JSON.stringify(r).length, 0),
          localReadMs: elapsed,
          tools,
          facts,
        }),
      );
      if (facts.length !== (variant === "packed" ? 0 : variant === "application" ? 3 : 4))
        throw new Error("Unexpected introduction evidence.");
    }
  } finally {
    dispose();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
