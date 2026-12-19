// Fake standalone CLI copied into an isolated PATH. Never runs a provider.
const fs = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline");

const args = process.argv.slice(2);
const home = process.env.HOME;
const mode = fs.readFileSync(path.join(home, "mode"), "utf8");
const record = data => fs.appendFileSync(path.join(home, "calls"), JSON.stringify(data) + "\n");
const send = frame => process.stdout.write(JSON.stringify(frame) + "\n");
record({
  args, cwd: process.cwd(), keys: Object.keys(process.env),
  leaked: Object.values(process.env).some(value => value.includes("PRIVATE_CANARY")),
});
const usage = { input_tokens: 51, cache_read_input_tokens: 8 };
const answer = { answer: "Recorded a lookup." };
const messages = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: "board" } } },
];
const check = (pass) => { if (!pass) throw new Error("Bad fake CLI exchange"); };
function validate(message) {
  if (message.id === 1) check(message.result.serverInfo.name === "studio");
  if (message.id === 2) {
    const tools = message.result.tools;
    check(tools.length === 1 && tools[0].name === "search" && !JSON.stringify(tools).includes("PRIVATE_CANARY"));
  }
  if (message.id === 3) check(JSON.parse(message.result.content[0].text).data[0] === "board");
}

async function codex() {
  const lines = createInterface({ input: process.stdin });
  if (args[0] === "app-server") {
    for await (const line of lines) {
      const { id, method } = JSON.parse(line);
      if (method === "initialize") send({ id, result: {} });
      if (method === "config/read") send({ id, result: { layers: [{
        name: { type: mode === "inherited" ? "system" : "user" },
        config: { mcp_servers: { "strange.name": { command: "PRIVATE_CANARY" } } },
      }] } });
    }
    return;
  }
  let prompt = "";
  for await (const line of lines) prompt += line;
  check(prompt === "PRIVATE_PROMPT");
  const url = args.find(arg => arg.startsWith("mcp_servers.studio=")).match(/http:\/\/127\.0\.0\.1:\d+\/mcp/)[0];
  const headers = { "content-type": "application/json", authorization: "Bearer " + process.env.STUDIO_MCP_TOKEN };
  const post = (message, headers) => fetch(url, { method: "POST", body: JSON.stringify(message), headers });
  check((await post(messages[0], {})).status === 403);
  check((await post(messages[0], { ...headers, origin: "https://example.invalid" })).status === 403);
  send({ type: "turn.started" });
  for (const message of messages) {
    const reply = await post(message, headers);
    validate(await reply.json());
  }
  if (mode === "foreign") send({ type: "item.started", item: { type: "mcp_tool_call", server: "other", tool: "search" } });
  if (mode === "extra") send({ type: "turn.started" });
  send({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(answer) } });
  send({ type: "turn.completed", usage: { input_tokens: 59 } });
}

async function claude() {
  const mcp = message => send({ type: "control_request", request_id: String(message.id),
    request: { subtype: "mcp_message", server_name: "studio", message } });
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "control_request") {
      if (mode === "oversized") process.stderr.write("PRIVATE_CANARY".repeat(12000));
      send({ type: "control_response", response: { request_id: "initialize", subtype: "success" } });
    } else if (frame.type === "user") {
      check(frame.message.content === "PRIVATE_PROMPT");
      mcp(messages[0]);
    } else {
      const message = frame.response.response.mcp_response;
      validate(message);
      if (message.id === 1) mcp(messages[1]);
      if (message.id === 2) {
        send({ type: "system", subtype: "init", permissionMode: "plan", skills: [], plugins: [],
          tools: ["StructuredOutput", "mcp__studio__search", ...(mode === "extra" ? ["Bash"] : [])],
          mcp_servers: [{ name: "studio", status: "connected", source: "sdk" }] });
        mcp(messages[2]);
      }
      if (message.id === 3) send({ type: "result", subtype: "success", usage, structured_output: answer });
    }
  }
}

void (args.includes("--safe-mode") ? claude() : codex());
