import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { EditError } from "aws-studio/source/io";
import { start, stopTree, tethered } from "aws-studio/source/process";
import type { AgentLabProvider } from "../../shared/agent-lab";
import {
  DISABLED_CODEX_FEATURES,
  providerEnvironment,
  providerExecutable,
  providerLaunch,
  tomlValue,
} from "../agent-runtime/policy";
import { codexMcpEndpoint, conversationMcp, type ProviderGateway } from "./provider-mcp";
import { CALL_LIMIT } from "./tools";

const schema = JSON.stringify({
  type: "object",
  additionalProperties: false,
  required: ["answer"],
  properties: { answer: { type: "string" } },
});

interface Options {
  provider: AgentLabProvider;
  model?: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  gateway: ProviderGateway;
  onUsage?: (inputTokens: number) => void;
}

interface Session extends Options {
  file: string;
  cwd: string;
  signal: AbortSignal;
  mcp: ReturnType<typeof conversationMcp>;
}

type Frame = Record<string, any>;
type Send = (message: unknown) => void;

/** Parse bounded JSONL sequentially. Stop the supervised tree before resolving.
 * Abort also releases the reader if an upstream tool has not resolved yet. */
async function frames(
  session: Session,
  args: string[],
  first: unknown,
  receive: (event: Frame, send: Send) => Promise<unknown> | unknown,
  exec = false,
) {
  const { signal, cwd, env } = session;
  signal.throwIfAborted();
  const launch = providerLaunch(session.file, args);
  const program = exec
    ? {
        file: process.execPath,
        args: [fileURLToPath(new URL("./codex-input.mjs", import.meta.url)), launch.file, ...launch.args],
      }
    : launch;
  const child = start(
    tethered({ ...program, cwd, env, display: "Conversation CLI" }, { forwardInput: true }),
  );
  let bytes = 0,
    failed = false,
    result: unknown;
  const stop = () => stopTree(child);
  let release!: () => void;
  const interrupted = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fail = () => {
    if (failed) return;
    failed = true;
    release();
    stop();
  };
  const count = (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > 128 * 1024) fail();
  };
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  const send = (message: unknown) => {
    if (!child.stdin?.destroyed && !failed && !signal.aborted)
      child.stdin?.write(JSON.stringify(message) + "\n");
  };
  signal.addEventListener("abort", fail, { once: true });
  child.on("error", fail);
  child.stdin?.on("error", fail);
  child.stderr!.on("data", count);
  child.stdout!.on("data", count);
  const lines = createInterface({ input: child.stdout! });
  let queue = Promise.resolve();
  lines.on("line", (line) => {
    if (failed || !line.trim()) return;
    queue = queue
      .then(async () => {
        if (failed) return;
        if (result !== undefined) {
          if (exec) throw new Error();
          return;
        }
        const frame = JSON.parse(line);
        if (!frame || typeof frame !== "object" || Array.isArray(frame)) throw new Error();
        result = await receive(frame, send);
        if (result !== undefined && !exec) stop();
      })
      .catch(fail);
  });
  try {
    send(first);
    const code = await closed;
    signal.throwIfAborted();
    if (!failed && (!exec || code === 0)) await Promise.race([queue, interrupted]);
    if (failed || (exec && code !== 0) || result === undefined) throw new Error();
    return result;
  } finally {
    signal.removeEventListener("abort", fail);
    lines.close();
  }
}

function usage(session: Session, value: Frame | undefined) {
  if (!Number.isSafeInteger(value?.input_tokens)) return;
  // Claude reports cache creation and reads separately. Codex input includes its cache.
  const tokens =
    value!.input_tokens + (value!.cache_creation_input_tokens ?? 0) + (value!.cache_read_input_tokens ?? 0);
  if (Number.isSafeInteger(tokens) && tokens >= 0) session.onUsage?.(tokens);
}

const codexFlags = [
  ...[
    ...DISABLED_CODEX_FEATURES,
    "shell_tool",
    "unified_exec",
    "image_generation",
    "view_image",
    "skill_search",
    "tool_suggest",
    "mcp_connection_sharing",
    "js_repl",
    "sleep_tool",
  ].flatMap((name) => ["--disable", name]),
  "--enable",
  "skip_host_skill_discovery",
  "-c",
  "skills.bundled.enabled=false",
  "-c",
  "skills.include_instructions=false",
  "-c",
  "project_doc_max_bytes=0",
  "-c",
  'web_search="disabled"',
  "-c",
  "notify=[]",
  "-c",
  'shell_environment_policy.inherit="none"',
];

/** --ignore-user-config drops the user layer only. Before sending any prompt
 * inspect the remaining layers without starting a thread or an MCP client.
 * Empty config tables merge, so reject extra servers even under strange keys. */
async function checkCodexConfig(session: Session) {
  const initialize = {
    id: 1,
    method: "initialize",
    params: {
      clientInfo: { name: "studio_conversation", title: "Studio Conversation", version: "1" },
      capabilities: { experimentalApi: false },
    },
  };
  await frames(session, ["app-server", "--listen", "stdio://", ...codexFlags], initialize, (frame, send) => {
    if (frame.error) throw new Error();
    if (frame.id === 1) {
      send({ method: "initialized", params: {} });
      send({ id: 2, method: "config/read", params: { includeLayers: true, cwd: session.cwd } });
    } else if (frame.id === 2) {
      const layers = frame.result?.layers;
      if (!Array.isArray(layers) || !layers.length) throw new Error();
      for (const layer of layers) {
        if (typeof layer?.name?.type !== "string" || !layer.config || typeof layer.config !== "object")
          throw new Error();
        if (layer.name.type === "user") continue;
        if (
          Object.keys(layer.config.mcp_servers ?? {}).length ||
          Object.keys(layer.config.hooks ?? {}).length
        )
          throw new Error();
      }
      return true;
    }
  });
}

async function codex(session: Session, stop: () => void) {
  await checkCodexConfig(session);
  const { mcp, model, cwd } = session;
  const schemaFile = path.join(cwd, "answer-schema.json");
  writeFileSync(schemaFile, schema, { flag: "wx", mode: 0o600 });
  const endpoint = await codexMcpEndpoint(mcp, stop);
  try {
    const studio = {
      url: endpoint.url,
      bearer_token_env_var: "STUDIO_MCP_TOKEN",
      required: true,
      enabled_tools: mcp.names,
      default_tools_approval_mode: "approve",
      startup_timeout_sec: 8,
      tool_timeout_sec: mcp.names.includes("cloud_stack") ? 30 : 15,
    };
    const args = [
      "-a",
      "never",
      "exec",
      "--ignore-user-config",
      "--ignore-rules",
      "--ephemeral",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "-C",
      cwd,
      "--json",
      "--output-schema",
      schemaFile,
      ...codexFlags,
      "-c",
      "mcp_servers.studio=" + tomlValue(studio),
      ...(model ? ["--model", model] : ["-c", 'model_reasoning_effort="low"']),
      "-",
    ];
    let started = false,
      last: string | undefined;
    return await frames(
      { ...session, env: { ...session.env, STUDIO_MCP_TOKEN: endpoint.token } },
      args,
      session.prompt,
      (event) => {
        if (event.type === "error" || event.type === "turn.failed") throw new Error();
        if (event.type === "turn.started") {
          if (started) throw new Error();
          started = true;
        }
        const item = event.item;
        if (["command_execution", "file_change", "web_search", "collab_tool_call"].includes(item?.type))
          throw new Error();
        if (item?.type === "mcp_tool_call" && (item.server !== "studio" || !mcp.names.includes(item.tool)))
          throw new Error();
        if (event.type === "item.completed" && item?.type === "agent_message") last = item.text;
        if (event.type === "turn.completed") {
          if (!started || !mcp.listed() || typeof last !== "string") throw new Error();
          usage(session, event.usage);
          return JSON.parse(last);
        }
      },
      true,
    );
  } finally {
    endpoint.close();
  }
}

async function claude(session: Session) {
  const { model, mcp } = session;
  const tools = mcp.names.map((name) => "mcp__studio__" + name);
  const args = [
    "--safe-mode",
    "--restricted",
    "--tools",
    "",
    "--permission-mode",
    "plan",
    "--permission-prompts",
    "none",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify({ mcpServers: { studio: { type: "sdk", name: "studio" } } }),
    "--setting-sources",
    "",
    "--settings",
    '{"disableAllHooks":true}',
    "--no-chrome",
    "--no-session-persistence",
    "--max-budget-usd",
    "0.10",
    "--max-turns",
    String(CALL_LIMIT),
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--json-schema",
    schema,
    ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
    ...(model ? ["--model", model] : []),
    "-p",
  ];
  const initialize = {
    type: "control_request",
    request_id: "initialize",
    request: { subtype: "initialize" },
  };
  let sent = false,
    ready = false;
  return frames(
    { ...session, env: { ...session.env, ENABLE_TOOL_SEARCH: "false" } },
    args,
    initialize,
    async (frame, send) => {
      if (frame.type === "control_response" && frame.response?.request_id === "initialize") {
        if (sent || frame.response.subtype !== "success") throw new Error();
        sent = true;
        send({
          type: "user",
          message: { role: "user", content: session.prompt },
          session_id: "",
          parent_tool_use_id: null,
        });
      } else if (frame.type === "control_request") {
        const request = frame.request;
        if (
          request?.subtype !== "mcp_message" ||
          request.server_name !== "studio" ||
          (!ready && request.message?.method === "tools/call")
        )
          throw new Error();
        const reply = await mcp.receive(request.message);
        send({
          type: "control_response",
          response: { subtype: "success", request_id: frame.request_id, response: { mcp_response: reply } },
        });
      } else if (frame.type === "system" && frame.subtype === "init") {
        if (
          !sent ||
          ready ||
          !mcp.listed() ||
          frame.permissionMode !== "plan" ||
          frame.skills?.length ||
          frame.slash_commands?.length ||
          frame.plugins?.some((plugin: Frame) => plugin.path !== "builtin") ||
          !Array.isArray(frame.tools) ||
          frame.tools.some((name: string) => name !== "StructuredOutput" && !tools.includes(name)) ||
          !tools.every((name) => frame.tools.includes(name)) ||
          frame.mcp_servers?.length !== 1 ||
          frame.mcp_servers[0]?.name !== "studio" ||
          frame.mcp_servers[0].status !== "connected" ||
          frame.mcp_servers[0].source !== "sdk"
        )
          throw new Error();
        ready = true;
      } else if (frame.type === "result") {
        if (
          !ready ||
          frame.is_error ||
          frame.num_turns > CALL_LIMIT ||
          frame.subtype !== "success" ||
          !frame.structured_output
        )
          throw new Error();
        usage(session, frame.usage);
        return frame.structured_output;
      }
    },
  );
}

export async function runConversationProvider(options: Options): Promise<unknown> {
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(45_000);
  const signal = AbortSignal.any([controller.signal, deadline, ...(options.signal ? [options.signal] : [])]);
  const cwd = mkdtempSync(path.join(tmpdir(), "studio-conversation-"));
  try {
    const file = providerExecutable(options.provider, options.env);
    const session = {
      ...options,
      file,
      cwd,
      signal,
      env: providerEnvironment(cwd, options.env),
      mcp: conversationMcp(options.gateway, signal),
    };
    return await (options.provider === "codex" ? codex(session, () => controller.abort()) : claude(session));
  } catch {
    if (options.signal?.aborted) throw new EditError(499, "The reply was stopped.");
    if (deadline.aborted) throw new EditError(502, "The CLI exceeded the Conversation time limit.");
    throw new EditError(
      502,
      "The CLI could not complete a restricted Conversation. Check CLI version, login, policy and request limits.",
    );
  } finally {
    controller.abort();
    rmSync(cwd, { recursive: true, force: true });
  }
}
