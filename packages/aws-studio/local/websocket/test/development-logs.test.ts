import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import test from "node:test";
import { WebSocket } from "ws";
import {
  setDevelopmentObservationSink,
  type DevelopmentObservation,
} from "aws-studio/development-logs";
import type { LocalLambdaExecutor } from "aws-studio/local";
import { defineFrameworkConfig, type LambdaTarget } from "aws-studio/config";
import { createLocalWebSocketRuntime, localWebSocketGateways } from "../src/index";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    assert.ok(Date.now() < deadline, "expected gateway observation");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
async function connect(
  url: string,
  origin = "http://localhost:3000",
): Promise<WebSocket> {
  const socket = new WebSocket(
    url.replace(/^http/, "ws") + "?token=websocket-query-canary",
    { origin },
  );
  await once(socket, "open");
  return socket;
}

test("named WebSocket routes and authorization stay scoped to their gateway", async () => {
  const invoked: string[] = [];
  const executor = {
    async invoke(target: string, event: { requestContext: { apiId: string } }) {
      invoked.push(target);
      if (target === "lambda:named-authorizer")
        return { policyDocument: { Statement: [{ Effect: "Allow" }] } };
      return { statusCode: 200, body: `${event.requestContext.apiId}:${target}` };
    },
  } as unknown as LocalLambdaExecutor;
  const runtime = createLocalWebSocketRuntime({
    executor,
    routes: { ping: "lambda:default-ping" },
    gateways: new Map([["events", { routes: { ping: "lambda:named-ping" }, authorizerTarget: "lambda:named-authorizer" }]]),
    browserOrigins: ["http://localhost:3000"],
  });
  try {
    const url = await listen(runtime.server);
    await assert.rejects(connect(`${url}/__gateway/missing`), /404/);
    const ping = async (endpoint: string) => {
      const socket = await connect(endpoint);
      try {
        const reply = once(socket, "message");
        socket.send(JSON.stringify({ action: "ping" }));
        return String((await reply)[0]);
      } finally { socket.terminate(); }
    };
    assert.equal(await ping(url), "local:lambda:default-ping");
    assert.equal(await ping(`${url}/__gateway/events`), "events:lambda:named-ping");
    assert.deepEqual(invoked, ["lambda:default-ping", "lambda:named-authorizer", "lambda:named-ping"]);
  } finally { await runtime.close(); }
});

test("removed and production-only WebSocket gateways refuse local upgrades", async () => {
  const config = defineFrameworkConfig({
    defaults: { lambda: {
      architecture: "arm64", runtime: "nodejs24", packaging: "zip", memorySize: 128, timeoutSeconds: 10,
      bundling: { minify: true, sourceMap: true },
    } },
    apiGateways: {
      websocket: false,
      remote: { protocol: "websocket", deploy: "cloud-only" },
      nearby: { protocol: "websocket", deploy: "local-only" },
    },
    http: {}, events: {}, services: {},
    webSocket: {
      "$connect": { directory: "compute/websocket/default-connect" },
      "remote-connect": { gateway: "remote", route: "$connect", directory: "compute/websocket/remote-connect" },
      "nearby-connect": { gateway: "nearby", route: "$connect", directory: "compute/websocket/nearby-connect" },
    },
  });
  const invoked: LambdaTarget[] = [];
  const executor = {
    async invoke(target: LambdaTarget) { invoked.push(target); return { statusCode: 200 }; },
  } as unknown as LocalLambdaExecutor;
  const runtime = createLocalWebSocketRuntime({
    ...localWebSocketGateways(config),
    executor,
    browserOrigins: ["http://localhost:3000"],
  });
  try {
    const url = await listen(runtime.server);
    await assert.rejects(connect(url), /404/);
    await assert.rejects(connect(`${url}/__gateway/remote`), /404/);
    const socket = await connect(`${url}/__gateway/nearby`);
    socket.terminate();
    assert.deepEqual(invoked, ["lambda:nearby-connect"]);
  } finally { await runtime.close(); }
});

test("WebSocket evidence joins handshake, concurrent messages, pushes and disconnect without credentials", async () => {
  const events: DevelopmentObservation[] = [];
  const invocations: {
    target: string;
    event: Record<string, any>;
    context: any;
  }[] = [];
  const restore = setDevelopmentObservationSink((event) => events.push(event));
  const executor = {
    async invoke(target: string, event: Record<string, any>, context: any) {
      invocations.push({ target, event, context });
      if (target === "lambda:authorizer")
        return {
          policyDocument: { Statement: [{ Effect: "Allow" }] },
          context: { token: "authorizer-secret-canary" },
        };
      if (target === "lambda:message") {
        const body = JSON.parse(event.body);
        await new Promise((resolve) => setTimeout(resolve, body.delay ?? 0));
        if (body.fail) throw new Error("fixture route failure");
        return { statusCode: 200, body: `reply:${body.name}` };
      }
      return { statusCode: 200 };
    },
  } as unknown as LocalLambdaExecutor;
  const runtime = createLocalWebSocketRuntime({
    executor,
    routes: {
      $connect: "lambda:connect",
      $default: "lambda:message",
      $disconnect: "lambda:disconnect",
      custom: "lambda:message",
    },
    authorizerTarget: "lambda:authorizer",
    browserOrigins: ["http://localhost:3000"],
  });
  try {
    const url = await listen(runtime.server);
    const management = await listen(runtime.managementServer);
    await assert.rejects(connect(url, "https://untrusted.invalid"), /403/);
    const socket = await connect(url);
    const connectionId = invocations.find(
      (call) => call.target === "lambda:connect",
    )!.event.requestContext.connectionId;
    const replies: string[] = [];
    socket.on("message", (message) => replies.push(message.toString()));
    socket.send(
      JSON.stringify({
        action: "custom",
        name: "slow",
        delay: 50,
        token: "message-token-canary",
      }),
    );
    socket.send(JSON.stringify({ action: "custom", name: "fast" }));
    await until(() => replies.length >= 2);
    assert.deepEqual(replies, ["reply:fast", "reply:slow"]);
    const push = await fetch(`${management}/@connections/${connectionId}`, {
      method: "POST",
      headers: {
        "x-framework-development-observation": JSON.stringify({
          traceId: "push-trace",
          invocationId: "parent-invocation",
        }),
      },
      body: "server push",
    });
    assert.equal(push.status, 200);
    assert.equal(
      (
        await fetch(`${management}/@connections/missing`, {
          method: "POST",
          body: "x",
        })
      ).status,
      410,
    );
    const closed = once(socket, "close");
    socket.close();
    await closed;
    await until(() =>
      events.some(
        (event) => event.kind === "websocket.disconnect-handler.completed",
      ),
    );
    const messages = events.filter(
      (event) => event.kind === "websocket.message.received",
    );
    assert.equal(messages.length, 2);
    assert.ok(
      messages.every((event) =>
        event.relatedResourceIds.includes("route:ws:custom"),
      ),
    );
    assert.ok(
      events.some(
        (event) =>
          event.kind === "websocket.connect-handler.completed" &&
          event.relatedResourceIds.includes("route:ws:$connect"),
      ),
    );
    assert.notEqual(
      messages[0].correlation.messageId,
      messages[1].correlation.messageId,
    );
    assert.ok(
      messages.every(
        (event) => event.correlation.connectionId === connectionId,
      ),
    );
    assert.ok(
      events.some((event) => event.kind === "websocket.connect.rejected"),
    );
    assert.ok(
      events.some((event) => event.kind === "websocket.connect.completed"),
    );
    assert.ok(
      events.some(
        (event) =>
          event.kind === "websocket.push.accepted" &&
          event.correlation.invocationId === "parent-invocation",
      ),
    );
    assert.ok(
      events.some((event) => event.kind === "websocket.management.gone"),
    );
    assert.ok(
      events.some(
        (event) => event.kind === "websocket.disconnect-handler.completed",
      ),
    );
    for (const call of invocations.filter(
      (call) => call.target !== "lambda:authorizer",
    ))
      assert.equal(
        call.event.requestContext.requestId,
        call.context.observation.requestId,
      );
    const serialized = JSON.stringify(events);
    for (const canary of [
      "websocket-query-canary",
      "authorizer-secret-canary",
      "message-token-canary",
    ])
      assert.ok(!serialized.includes(canary));
  } finally {
    await runtime.close();
    restore();
  }
});

test("authorization policy denial and handler failure are explicit outcomes", async () => {
  const events: DevelopmentObservation[] = [];
  const restore = setDevelopmentObservationSink((event) => events.push(event));
  let deny = true;
  const executor = {
    async invoke(target: string) {
      if (target === "lambda:authorizer")
        return {
          policyDocument: { Statement: [{ Effect: deny ? "Deny" : "Allow" }] },
        };
      if (target === "lambda:message")
        throw new Error("fixture handler failed");
      return { statusCode: 200 };
    },
  } as unknown as LocalLambdaExecutor;
  const runtime = createLocalWebSocketRuntime({
    executor,
    routes: { $default: "lambda:message" },
    authorizerTarget: "lambda:authorizer",
    browserOrigins: ["http://localhost:3000"],
  });
  try {
    const url = await listen(runtime.server);
    await assert.rejects(connect(url), /403/);
    deny = false;
    const socket = await connect(url);
    const reply = once(socket, "message");
    socket.send("not JSON");
    await reply;
    assert.ok(
      events.some((event) => event.kind === "websocket.authorization.denied"),
    );
    assert.ok(events.some((event) => event.kind === "websocket.route.failed"));
    socket.terminate();
  } finally {
    await runtime.close();
    restore();
  }
});
