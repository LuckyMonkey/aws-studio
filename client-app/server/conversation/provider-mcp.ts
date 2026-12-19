import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";

import { CALL_LIMIT } from "./tools";

export interface ProviderGateway {
  readonly tools: readonly { name: string; description: string; inputSchema: object }[];
  call(name: string, args: unknown): unknown;
}

/** Request-scoped MCP server shared by the SDK and Streamable HTTP transports.
 * Only expose the public descriptors. A gateway entry may also contain a
 * projection, bound state or a replay cache that must stay in this process. */
export function conversationMcp(gateway: ProviderGateway, signal: AbortSignal) {
  const tools = gateway.tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
    annotations: { readOnlyHint: true },
  }));
  const names = tools.map((tool) => tool.name);
  let initialized = false,
    listed = false,
    calls = 0;
  async function receive(request: Record<string, any>) {
    if (signal.aborted || request?.jsonrpc !== "2.0") throw new Error("Invalid MCP request.");
    const { id, method, params } = request;
    const response = { jsonrpc: "2.0", ...(id !== undefined ? { id } : {}) };
    if (method === "notifications/initialized" || method === "ping") return { ...response, result: {} };
    if (typeof id !== "string" && !Number.isSafeInteger(id)) throw new Error("Missing MCP request identity.");
    if (method === "initialize") {
      initialized = true;
      const version = params?.protocolVersion;
      return {
        ...response,
        result: {
          protocolVersion: ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(version)
            ? version
            : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "studio", version: "1" },
        },
      };
    }
    if (!initialized) throw new Error("Missing MCP initialization.");
    if (method === "tools/list") {
      listed = true;
      return { ...response, result: { tools } };
    }
    if (method !== "tools/call")
      return { ...response, error: { code: -32601, message: "Unsupported MCP method." } };
    if (!listed || ++calls > CALL_LIMIT) throw new Error("Studio tool limit exceeded.");
    if (!names.includes(params?.name))
      return { ...response, error: { code: -32602, message: "Unavailable Studio tool." } };
    const data = await gateway.call(params.name, params.arguments === undefined ? {} : params.arguments);
    return { ...response, result: { content: [{ type: "text", text: JSON.stringify(data) }] } };
  }
  return { names, receive, listed: () => listed };
}

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16 * 1024) throw new Error("MCP request exceeds the limit.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** No browser transport, CORS, session persistence, SSE or remote interfaces. */
export async function codexMcpEndpoint(mcp: ReturnType<typeof conversationMcp>, stop: () => void) {
  const token = randomBytes(32).toString("hex");
  let host: string;
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (request, response) => {
    if (
      request.headers.host !== host ||
      request.headers.origin !== undefined ||
      request.headers.authorization !== `Bearer ${token}` ||
      request.url !== "/mcp"
    ) {
      response.writeHead(403).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
      response.writeHead(415).end();
      return;
    }
    try {
      const input = await body(request);
      const reply = await mcp.receive(input);
      if (input.id === undefined) response.writeHead(202).end();
      else
        response
          .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify(reply));
    } catch {
      response.writeHead(400).end();
      stop();
    }
  });
  server.maxConnections = 16;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.on("error", stop);
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Studio tool service could not start.");
  }
  host = `127.0.0.1:${address.port}`;
  return {
    url: `http://${host}/mcp`,
    token,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
