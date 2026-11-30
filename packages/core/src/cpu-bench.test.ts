import { test } from "node:test";
import assert from "node:assert/strict";
import { BENCH_TOKENS, runCpuBench, speedOf, type BenchDeps } from "./cpu-bench.js";

/** A fake computer: each CPU role writes at its own speed, slower when the others write too; memory drops while they run. */
function fake(over: Partial<BenchDeps> = {}) {
  let busy = 0;
  let free = 20_000;
  const calls: string[] = [];
  const write = async (name: string, rate: number, tokens: number) => {
    calls.push(`${name}:${tokens}`);
    busy++;
    free -= 1000;
    await new Promise((r) => setImmediate(r));
    const r = rate / busy;
    busy--;
    return { tokens, ms: (tokens / r) * 1000 };
  };
  const d: BenchDeps = {
    roles: [{ role: "chat", label: "conductor" }, { role: "translator", label: "translator" }, { role: "watchdog", label: "task-watch" }],
    cpu: (role, _p, n) => write(role, role === "translator" ? 20 : 40, n),
    gpu: async (_p, n) => ({ ...(await write("gpu", 100, n)), perSecond: busy ? 80 : 100 }),
    freeMb: () => free,
    poolMb: () => 4200,
    sleep: () => new Promise((r) => setImmediate(r)),
    ...over,
  };
  return { d, calls };
}

test("speed: the engine's own figure first, else tokens over time", () => {
  assert.equal(speedOf({ tokens: 100, ms: 2000 }), 50);
  assert.equal(speedOf({ tokens: 100, ms: 2000, perSecond: 61.26 }), 61.3);
  assert.equal(speedOf({ tokens: 0, ms: 0 }), 0);
});

test("bench: loads each, each alone, then all together with the GPU model; memory from its lowest point", async () => {
  const { d, calls } = fake();
  const r = await runCpuBench(d);
  assert.deepEqual(r.roles.map((x) => x.role), ["chat", "translator", "watchdog"]);
  assert.ok(r.roles.every((x) => x.firstMs !== undefined && x.alone && x.together && x.together < x.alone), "slower together");
  assert.equal(r.roles[0]!.alone, 40);
  assert.ok(r.gpu?.alone && r.gpu.together !== undefined);
  assert.equal(calls.filter((c) => c.endsWith(`:${BENCH_TOKENS}`)).length, 3 + 1 + 3 + 1);
  assert.ok(r.ram.usedMb > 0 && r.ram.freeLowestMb < r.ram.freeBeforeMb);
  assert.equal(r.ram.poolMb, 4200);
});

test("bench: a failing role keeps its error and the rest run; no GPU model, no GPU line; held or empty is refused", async () => {
  const { d } = fake({ gpu: undefined });
  const inner = d.cpu;
  d.cpu = (role, p, n, s) => (role === "translator" ? Promise.reject(new Error("The translator model is not loaded.")) : inner(role, p, n, s));
  const r = await runCpuBench(d);
  assert.match(r.roles[1]!.error!, /not loaded/);
  assert.ok(r.roles[0]!.together && r.roles[2]!.together);
  assert.equal(r.gpu, undefined);
  await assert.rejects(runCpuBench({ ...d, held: () => true }), /game/);
  await assert.rejects(runCpuBench({ ...d, roles: [] }), /No small CPU model/);
});
