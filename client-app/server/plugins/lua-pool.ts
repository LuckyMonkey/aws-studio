import { Worker } from "node:worker_threads";
import { callHook, LuaPluginError, LUA_LIMITS, type LuaCall, type LuaResult } from "./lua";

/**
 * Plugin Lua runs in worker threads, so a slow hook never blocks Studio's event loop
 * (requests, live updates, and the timers that bound source fetches all stay on time).
 * A worker that overruns its time limit is terminated and replaced. Where workers are
 * unavailable (tests), hooks run inline.
 */
export class LuaPool {
  private readonly workers: { worker: Worker; busy: boolean }[] = [];
  private readonly queue: { call: LuaCall; resolve: (value: LuaResult) => void; reject: (error: Error) => void }[] = [];
  private next = 1;
  private readonly inline: boolean;

  constructor(private readonly size = 2, inline = process.env.STUDIO_PLUGIN_LUA_INLINE === "1") {
    this.inline = inline;
  }

  run(call: LuaCall): Promise<LuaResult> {
    if (this.inline) {
      try { return Promise.resolve(callHook(call)); } catch (error) { return Promise.reject(error); }
    }
    return new Promise((resolve, reject) => { this.queue.push({ call, resolve, reject }); this.pump(); });
  }

  private spawn() {
    const worker = new Worker(new URL("./lua-worker.ts", import.meta.url));
    worker.unref();
    const slot = { worker, busy: false };
    this.workers.push(slot);
    return slot;
  }

  private pump() {
    while (this.queue.length) {
      let slot = this.workers.find(item => !item.busy);
      if (!slot && this.workers.length < this.size) slot = this.spawn();
      if (!slot) return;
      const job = this.queue.shift()!;
      this.dispatch(slot, job);
    }
  }

  private dispatch(slot: { worker: Worker; busy: boolean }, job: { call: LuaCall; resolve: (value: LuaResult) => void; reject: (error: Error) => void }) {
    slot.busy = true;
    const id = this.next++;
    const limit = (job.call.limits?.milliseconds ?? LUA_LIMITS.milliseconds) + 1000;
    const done = () => {
      clearTimeout(timer);
      slot.worker.off("message", onMessage);
      slot.worker.off("error", onError);
      slot.busy = false;
      this.pump();
    };
    const onMessage = (message: { id: number; ok: boolean; result?: LuaResult; error?: string }) => {
      if (message.id !== id) return;
      done();
      if (message.ok) job.resolve(message.result!); else job.reject(new LuaPluginError(message.error ?? "hook failed"));
    };
    const onError = (error: Error) => { this.retire(slot); done(); job.reject(new LuaPluginError(error.message)); };
    const timer = setTimeout(() => { this.retire(slot); done(); job.reject(new LuaPluginError("time limit exceeded")); }, limit);
    slot.worker.on("message", onMessage);
    slot.worker.on("error", onError);
    slot.worker.postMessage({ id, call: job.call });
  }

  private retire(slot: { worker: Worker; busy: boolean }) {
    const index = this.workers.indexOf(slot);
    if (index >= 0) this.workers.splice(index, 1);
    void slot.worker.terminate();
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.splice(0).map(slot => slot.worker.terminate()));
  }
}
