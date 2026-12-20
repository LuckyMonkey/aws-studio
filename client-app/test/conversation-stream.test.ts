import express from "express";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import assert from "./support/assert";
import { AgentLabService, agentLabRouter } from "../server/agent-lab";
import { readAgentStream, type AgentToolCall } from "../src/agent-stream";
import { snapshot as synthetic } from "./browser/support/scenarios";
import { capture } from "./conversation/fixture";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

test(
  "The host streams actual gateway reads before the answer, replays the same capture, and stops on disconnect",
  { timeout: 15000 },
  async (t) => {
    const snapshot = synthetic().snapshot;
    let reads = 0,
      attempts = 0;
    const first = deferred(),
      closed = deferred();
    const service = new AgentLabService({
      owner: {
        snapshot() {
          reads++;
          return snapshot;
        },
      },
      runProvider: async ({ gateway, signal }) => {
        attempts++;
        await gateway.call("overview", {});
        if (attempts === 1) await first.promise;
        if (attempts === 3) {
          await once(signal!, "abort");
          closed.resolve();
        }
        return { answer: "Complete." };
      },
    });
    const app = express();
    app.use(express.json(), agentLabRouter(service));
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      first.resolve();
      server.closeAllConnections();
      server.close();
      await service.dispose();
    });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Loopback unavailable.");
    const root = "http://127.0.0.1:" + address.port;
    const requestId = randomUUID();
    const post = (id: string, replay = false, signal?: AbortSignal) =>
      fetch(root + "/chat", {
        method: "POST",
        signal,
        headers: { accept: "application/x-ndjson", "content-type": "application/json" },
        body: JSON.stringify({
          provider: "codex",
          context: JSON.stringify(capture(snapshot)),
          messages: [{ role: "user", content: "Overview" }],
          tools: { groups: ["map"], skills: [], requestId: id, replay },
        }),
      });
    const response = await post(requestId);
    assert.match(response.headers.get("Content-Type") ?? "", /application\/x-ndjson/);
    const updates: AgentToolCall[][] = [];
    const answer = await readAgentStream(response, (calls) => {
      updates.push(calls);
      if (calls[0]?.result) first.resolve();
    });
    assert.equal(answer.answer, "Complete.");
    assert.equal(updates.length, 2);
    assert.equal(updates[0]![0]!.result, undefined);
    const replay: AgentToolCall[][] = [];
    await readAgentStream(await post(requestId, true), (calls) => replay.push(calls));
    assert.equal(reads, 1);
    assert.equal(replay.at(-1)![0]!.replayed, true);
    assert.deepEqual(replay.at(-1)![0]!.result, updates.at(-1)![0]!.result);
    const controller = new AbortController();
    const pending = await post(randomUUID(), false, controller.signal);
    controller.abort();
    await pending.body?.cancel().catch(() => {});
    await closed.promise;
    assert.equal(reads, 2);
    await assert.rejects(
      readAgentStream(await post(randomUUID(), true), () => {}),
      /fresh reads/,
    );
  },
);
