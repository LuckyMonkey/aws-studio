/** A short-lived outbound session. Never expose the upstream catalog, instructions,
 * credentials or upstream errors on Studio's provider-facing MCP connection. */
export type AwsHttp = (url: string, init: RequestInit) => Promise<Response>;
type Read =
  | { name: "aws___search_documentation"; args: { search_phrase: string } }
  | { name: "aws___run_script"; args: { code: string }; region: string; signed: AwsHttp };
const protocols = ["2025-11-25", "2025-06-18", "2025-03-26"];
const limit = 256 * 1024;
const unavailable = (): never => {
  throw new Error("AWS evidence unavailable.");
};

/** Stop reading SSE as soon as the matching JSON-RPC reply arrives. Skip progress
 * notifications and keepalives. Neither transport may buffer an unbounded body. */
async function reply(response: Response, id: number) {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim();
  if (!response.body || (type !== "application/json" && type !== "text/event-stream")) {
    await response.body?.cancel();
    return unavailable();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      size += value?.byteLength ?? 0;
      if (size > limit) return unavailable();
      buffer += decoder.decode(value, { stream: !done });
      if (type === "text/event-stream") {
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = done ? "" : events.pop()!;
        for (const event of events) {
          const text = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!text) continue;
          const message = JSON.parse(text);
          if (message?.id === id) return message;
        }
      }
      if (done) return type === "application/json" ? JSON.parse(buffer) : unavailable();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function awsRead(read: Read, abort: AbortSignal, http: AwsHttp = fetch): Promise<unknown> {
  const cloud = read.name === "aws___run_script";
  const signal = AbortSignal.any([abort, AbortSignal.timeout(cloud ? 25_000 : 10_000)]);
  const url = `https://aws-mcp.${cloud ? read.region : "us-east-1"}.api.aws/mcp`;
  const send = cloud ? read.signed : http;
  let session: string | undefined, version: string | undefined;
  const request = async (method: string, params: object, id?: number) => {
    signal.throwIfAborted();
    const response = await send(url, {
      method: "POST",
      signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(version ? { "mcp-protocol-version": version } : {}),
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok || id === undefined) {
      await response.body?.cancel();
      if (!response.ok) return unavailable();
      return;
    }
    const frame = await reply(response, id);
    if (frame?.jsonrpc !== "2.0" || frame.id !== id || frame.error || !frame.result || frame.result.isError)
      return unavailable();
    if (method === "initialize") {
      session = response.headers.get("mcp-session-id") ?? undefined;
      if (session !== undefined && !/^[!-~]{1,1024}$/.test(session)) return unavailable();
    }
    return frame.result;
  };
  try {
    const init = await request(
      "initialize",
      {
        protocolVersion: protocols[0],
        capabilities: {},
        clientInfo: { name: "studio-conversation", version: "1" },
      },
      1,
    );
    if (!protocols.includes(init.protocolVersion) || !init.capabilities?.tools) return unavailable();
    version = init.protocolVersion;
    await request("notifications/initialized", {});
    const listing = await request("tools/list", {}, 2);
    const matches = listing.tools.filter((tool: { name: string }) => tool.name === read.name);
    const schema = matches[0]?.inputSchema;
    if (
      matches.length !== 1 ||
      schema?.type !== "object" ||
      Object.keys(read.args).some((field) => schema.properties?.[field]?.type !== "string") ||
      schema.required?.some((field: string) => !Object.hasOwn(read.args, field))
    )
      return unavailable();
    const result = await request("tools/call", { name: read.name, arguments: read.args }, 3);
    if (result.structuredContent) return result.structuredContent;
    const item = result.content?.[0];
    if (item?.type !== "text" || typeof item.text !== "string") return unavailable();
    return JSON.parse(item.text);
  } catch {
    abort.throwIfAborted();
    return unavailable();
  }
}
