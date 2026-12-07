import { test } from "node:test";
import assert from "node:assert/strict";
import { askWithFallback, poolAsk, PoolNotReady, type PoolAskSource } from "./auto-pool-ask.js";
import type { CpuRole } from "./cpu-pool.js";

/** A fake pool: the gate on `role`, in `state`, with the given status; records each completion. */
function fake(o: { enabled?: boolean; role?: CpuRole; state?: "ready" | "busy" | "unloaded"; stopped?: boolean; keep?: CpuRole[]; throttle?: string } = {}) {
  const calls: Array<{ role: CpuRole; maxTokens?: number }> = [];
  const src: PoolAskSource = {
    enabled: () => o.enabled ?? true,
    gateRole: async () => ("role" in o ? o.role : "gate"),
    complete: async (role, _m, opts) => {
      calls.push({ role, ...(opts.maxTokens ? { maxTokens: opts.maxTokens } : {}) });
      return `{"need":"code"}`;
    },
    pool: { modelState: () => o.state ?? "ready", status: () => ({ stopped: o.stopped ?? false, keep: o.keep ?? [], throttle: o.throttle ?? "none" }) },
  };
  return { src, calls };
}

const sig = () => new AbortController().signal;

test("poolAsk answers on the gate role when its model is ready", async () => {
  const { src, calls } = fake({ role: "chat" });
  assert.equal(await poolAsk(src)("s", "u", {}, sig()), `{"need":"code"}`);
  assert.equal(calls[0]?.role, "chat");
});

test("poolAsk never loads, queues or wakes a held pool", async () => {
  for (const o of [{ enabled: false }, { role: undefined }, { state: "unloaded" as const }, { state: "busy" as const }, { stopped: true }, { throttle: "pause" }]) {
    const { src, calls } = fake(o);
    await assert.rejects(poolAsk(src)("s", "u", {}, sig()), PoolNotReady);
    assert.equal(calls.length, 0);
  }
  // The light profile keeps the gate: still asked.
  const { src } = fake({ stopped: true, keep: ["gate"] });
  assert.ok(await poolAsk(src)("s", "u", {}, sig()));
});

test("askWithFallback asks the next one only when the pool was not ready", async () => {
  const next = async () => "next";
  const notReady = async (): Promise<string> => {
    throw new PoolNotReady("busy");
  };
  assert.equal(await askWithFallback(notReady, next)("s", "u", {}, sig()), "next");
  assert.equal(await askWithFallback(async () => "pool", next)("s", "u", {}, sig()), "pool");
  // A real failure (timeout, bad answer) is not retried: the time budget is spent.
  const broken = async (): Promise<string> => {
    throw new Error("timeout");
  };
  await assert.rejects(askWithFallback(broken, next)("s", "u", {}, sig()), /timeout/);
  // Stopped by the user: no second call.
  const c = new AbortController();
  c.abort();
  await assert.rejects(askWithFallback(notReady, next)("s", "u", {}, c.signal), PoolNotReady);
});
