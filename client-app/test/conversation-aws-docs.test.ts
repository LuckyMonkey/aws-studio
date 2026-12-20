import { test } from "node:test";
import assert from "./support/assert";
import { documentationTools } from "../server/conversation/aws-docs";
import type { AwsHttp } from "../server/conversation/aws-mcp";
import { descriptor, validArgs } from "../server/conversation/tools";

const query = { service: "Lambda", topic: "timeouts" };
const name = "aws___search_documentation";
const document = {
  url: "https://docs.aws.amazon.com/lambda/latest/dg/configuration-timeout.html",
  title: "Configure timeout",
  context: "Check the function timeout.",
};
const signal = new AbortController().signal;

function fake(problem = "") {
  const requests: { url: string; init: RequestInit; frame: any }[] = [];
  const http: AwsHttp = async (url, init) => {
    const frame = JSON.parse(String(init.body));
    requests.push({ url, init, frame });
    const envelope = (result: unknown) => ({ jsonrpc: "2.0", id: frame.id, result });
    switch (frame.method) {
      case "initialize":
        if (problem === "authorization") return new Response("PRIVATE_CANARY", { status: 401 });
        return Response.json(
          envelope({
            protocolVersion: problem === "protocol" ? "unknown" : "2025-06-18",
            capabilities: { tools: {} },
          }),
          { headers: { "Mcp-Session-Id": "ephemeral" } },
        );
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return Response.json(
          envelope({
            tools: [
              { name: "aws___run_script" },
              {
                name,
                inputSchema: {
                  type: "object",
                  properties: { search_phrase: { type: "string" } },
                  required: problem === "schema" ? ["search_phrase", "profile"] : ["search_phrase"],
                },
              },
            ],
          }),
        );
      case "tools/call": {
        if (problem === "oversize")
          return Response.json(envelope({ structuredContent: { result: [], data: "x".repeat(270_000) } }));
        if (problem === "shape")
          return Response.json(envelope({ content: [{ type: "text", text: "PRIVATE_CANARY" }] }));
        const result = {
          content: {
            result: [
              {
                ...document,
                url: document.url + "?key=PRIVATE_CANARY",
                context: "password=PRIVATE_CANARY 123456789012 /Users/PRIVATE_CANARY",
              },
              { ...document, url: "https://docs.aws.amazon.com.evil.invalid/PRIVATE_CANARY" },
              { skill_name: "PRIVATE_CANARY" },
              { ...document, context: "x".repeat(9_000) },
            ],
          },
        };
        const message = envelope({ content: [{ type: "text", text: JSON.stringify(result) }] });
        if (problem === "id") message.id = 7;
        return new Response(": keepalive\n\ndata: {}\n\n" + "data: " + JSON.stringify(message) + "\r\n\r\n", {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      }
      default:
        throw new Error("unexpected method");
    }
  };
  return { tool: documentationTools(http)[0]!, requests };
}

test("AWS documentation uses anonymous, scoped MCP requests and bounded public citations", async () => {
  const { tool, requests } = fake();
  assert.ok(validArgs(descriptor(tool), query));
  const result = await tool.read(query, signal);
  assert.equal(result.provenance, "observed-cloud");
  assert.ok(result.observedAt);
  assert.equal(result.rows.length, 2);
  assert.ok(JSON.stringify(result).length < 2000);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CANARY|123456789012|ephemeral/);
  assert.equal((result.rows[0] as typeof document).url, document.url);
  assert.deepEqual(
    requests.map((r) => r.frame.method),
    ["initialize", "notifications/initialized", "tools/list", "tools/call"],
  );
  assert.deepEqual(requests[3]!.frame.params, { name, arguments: { search_phrase: "AWS Lambda timeouts" } });
  requests.forEach(({ url, init }, index) => {
    assert.equal(url, "https://aws-mcp.us-east-1.api.aws/mcp");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(init.method, "POST");
    const headers = new Headers(init.headers);
    assert.equal(headers.has("authorization"), false);
    assert.equal(headers.has("cookie"), false);
    assert.equal(headers.get("mcp-session-id"), index ? "ephemeral" : null);
    assert.equal(headers.get("mcp-protocol-version"), index ? "2025-06-18" : null);
  });
});

test("AWS documentation rejects provider text, caller-specified endpoints and cancellation before sending", async () => {
  const { tool, requests } = fake();
  assert.equal(validArgs(descriptor(tool), { ...query, url: "https://example.invalid" }), false);
  assert.equal(validArgs(descriptor(tool), { ...query, topic: "PRIVATE_CANARY" }), false);
  await assert.rejects(async () => tool.read({ ...query, service: "PRIVATE_CANARY" }, signal));
  await assert.rejects(async () => tool.read({ ...query, topic: "PRIVATE_CANARY" }, signal));
  await assert.rejects(async () => tool.read(query, AbortSignal.abort()));
  assert.equal(requests.length, 0);
});

test("AWS documentation fails closed on auth prompts, schema drift, mismatched or unsafe replies", async () => {
  for (const problem of ["authorization", "protocol", "schema", "oversize", "shape", "id"]) {
    const { tool, requests } = fake(problem);
    await assert.rejects(async () => tool.read(query, signal), { message: "AWS evidence unavailable." });
    if (["authorization", "protocol", "schema"].includes(problem))
      assert.ok(requests.every(({ frame }) => frame.method !== "tools/call"));
  }
});
