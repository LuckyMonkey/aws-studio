import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { EditError } from "aws-studio/source/io";
import assert from "./support/assert";
import { runConversationProvider } from "../server/conversation/provider";
import { conversationMcp } from "../server/conversation/provider-mcp";

const tools = [
  { name: "search", description: "Lookup", inputSchema: { type: "object" }, internal: "PRIVATE_CANARY" },
];
type Launch = { args: string[]; cwd: string; keys: string[]; leaked: boolean };

function fixture(t: TestContext, provider: "claude" | "codex", mode = "") {
  const root = mkdtempSync(path.join(tmpdir(), "studio-provider-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = readFileSync(new URL("./support/conversation-cli.cjs", import.meta.url), "utf8");
  writeFileSync(path.join(root, provider), `#!${process.execPath}\n${script}`, { mode: 0o700 });
  writeFileSync(path.join(root, "mode"), mode);
  const env = {
    PATH: root,
    HOME: root,
    USER: "fixture",
    CODEX_HOME: root,
    CLAUDE_CONFIG_DIR: root,
    OPENAI_API_KEY: "PRIVATE_CANARY",
    AWS_SECRET_ACCESS_KEY: "PRIVATE_CANARY",
    NODE_OPTIONS: "PRIVATE_CANARY",
    DATABASE_URL: "PRIVATE_CANARY",
    ANTHROPIC_API_KEY: "PRIVATE_CANARY",
  };
  const calls: unknown[] = [],
    tokens: number[] = [];
  const controller = new AbortController();
  const run = () =>
    runConversationProvider({
      env,
      provider,
      prompt: "PRIVATE_PROMPT",
      model: "fixture",
      onUsage: (n) => tokens.push(n),
      signal: controller.signal,
      gateway: {
        tools,
        call(name, args) {
          calls.push([name, args]);
          if (mode === "abort") {
            controller.abort();
            return new Promise(() => {});
          }
          return { data: ["board"] };
        },
      },
    });
  const launches = (): Launch[] =>
    readFileSync(path.join(root, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { calls, launches, tokens, run };
}

for (const provider of ["claude", "codex"] as const) {
  test(`Conversation sends only the Studio inventory to ${provider} and records exactly one lookup`, async (t) => {
    const item = fixture(t, provider);
    assert.deepEqual(await item.run(), { answer: "Recorded a lookup." });
    assert.deepEqual(item.calls, [["search", { query: "board" }]]);
    assert.deepEqual(item.tokens, [59]);
    const launches = item.launches();
    for (const { args, leaked, cwd } of launches) {
      assert.equal(leaked, false);
      assert.doesNotMatch(args.join(" "), /PRIVATE|strange\.name/);
      assert.equal(existsSync(cwd), false);
    }
    const { args, keys } = launches.at(-1)!;
    const option = (name: string) => {
      assert.ok(args.includes(name), name);
      return args[args.indexOf(name) + 1]!;
    };
    assert.equal(option("--model"), "fixture");
    if (provider === "claude") {
      for (const flag of [
        "--safe-mode",
        "--restricted",
        "--disable-slash-commands",
        "--no-chrome",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--json-schema",
      ])
        assert.ok(args.includes(flag), flag);
      assert.equal(option("--tools"), "");
      assert.equal(option("--permission-mode"), "plan");
      assert.equal(option("--allowedTools"), "mcp__studio__search");
      assert.equal(option("--max-turns"), "8");
      assert.equal(option("--max-budget-usd"), "0.10");
      assert.deepEqual(JSON.parse(option("--mcp-config")), {
        mcpServers: { studio: { type: "sdk", name: "studio" } },
      });
    } else {
      assert.equal(launches[0]!.args[0], "app-server");
      assert.equal(launches[0]!.keys.includes("STUDIO_MCP_TOKEN"), false);
      assert.equal(keys.includes("STUDIO_MCP_TOKEN"), true);
      assert.equal(option("-a"), "never");
      assert.equal(option("--sandbox"), "read-only");
      for (const flag of [
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--json",
        "--output-schema",
        'web_search="disabled"',
        "skills.include_instructions=false",
        "skills.bundled.enabled=false",
      ])
        assert.ok(args.includes(flag), flag);
      for (const flag of [
        "shell_tool",
        "apps",
        "plugins",
        "hooks",
        "multi_agent",
        "remote_plugin",
        "skill_search",
      ])
        assert.ok(
          args.some((arg, i) => arg === "--disable" && args[i + 1] === flag),
          flag,
        );
      assert.match(args.join(" "), /"enabled_tools"=\["search"\]/);
      assert.equal(args.filter((arg) => arg.startsWith("mcp_servers.")).length, 1);
    }
  });
}

for (const [provider, mode] of [
  ["codex", "inherited"],
  ["codex", "foreign"],
  ["codex", "extra"],
  ["claude", "extra"],
  ["claude", "oversized"],
  ["claude", "abort"],
] as const) {
  test(`Conversation closes ${provider} safely on ${mode}`, async (t) => {
    const item = fixture(t, provider, mode);
    await assert.rejects(item.run(), (error: Error) => {
      assert.ok(error instanceof EditError);
      assert.equal(error.status, mode === "abort" ? 499 : 502);
      assert.doesNotMatch(error.message, /PRIVATE_CANARY/);
      return true;
    });
    const launches = item.launches();
    assert.ok(launches.every((entry) => !existsSync(entry.cwd)));
    if (provider === "codex") {
      assert.equal(launches.length, mode === "inherited" ? 1 : 2);
      if (mode !== "inherited") assert.equal(item.calls.length, 1);
    }
    if (mode === "inherited" || (provider === "claude" && mode === "extra"))
      assert.equal(item.calls.length, 0);
  });
}

test("MCP rejects extra capabilities and reserves the call limit before awaiting parallel readers", async () => {
  let calls = 0;
  const mcp = conversationMcp(
    {
      tools,
      async call() {
        ++calls;
        return {};
      },
    },
    new AbortController().signal,
  );
  const message = (method: string, name?: string) =>
    mcp.receive({ jsonrpc: "2.0", id: 1, method, params: { name } });
  await message("initialize");
  await message("tools/list");
  assert.ok("error" in (await message("sampling/createMessage")));
  assert.ok("error" in (await message("tools/call", "shell")));
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => message("tools/call", "search")));
  assert.equal(calls, 7);
  assert.equal(results.filter((item) => item.status === "rejected").length, 1);
});
