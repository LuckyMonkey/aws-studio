import { parentPort } from "node:worker_threads";
import { callHook, type LuaCall } from "./lua";

/** Runs plugin hooks off Studio's main thread (see lua-pool.ts). */
parentPort?.on("message", (message: { id: number; call: LuaCall }) => {
  try {
    const result = callHook(message.call);
    parentPort?.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    parentPort?.postMessage({ id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});
