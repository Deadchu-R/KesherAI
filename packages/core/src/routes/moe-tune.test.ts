import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { loadMoeHeader, moeTuneRoutes, type MoeTuneDeps } from "./moe-tune.js";

const GIB = 1024 ** 3;

/** A small GGUF header in memory (metadata and tensor list; the sizes are declared, no weights exist). */
function buildGguf(experts: number): { buf: Buffer; size: number } {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  const kvs = [Buffer.concat([str("general.architecture"), u32(8), str("testmoe")])];
  const n = (k: string, v: number) => kvs.push(Buffer.concat([str(`testmoe.${k}`), u32(4), u32(v)]));
  n("block_count", 48); n("expert_count", experts); n("expert_used_count", experts ? 8 : 0);
  n("context_length", 32768); n("embedding_length", 2048); n("attention.head_count", 16); n("attention.head_count_kv", 4);
  const other = 4 * GIB;
  const exp = 60 * GIB;
  const tensors = [{ name: "token_embd.weight", offset: 0 }, { name: "blk.0.ffn_gate_exps.weight", offset: other }];
  const info = tensors.map((t) => Buffer.concat([str(t.name), u32(2), u64(8), u64(8), u32(0), u64(t.offset)]));
  const head = Buffer.concat([Buffer.from("GGUF"), u32(3), u64(tensors.length), u64(kvs.length), ...kvs, ...info]);
  return { buf: head, size: Math.ceil(head.length / 32) * 32 + other + exp };
}

interface Rig {
  app: ReturnType<typeof Fastify>;
  path: string;
  s: KesherServices;
  calls: string[][];
  reloaded: string[];
  game: { apps: string[] };
  cleanup: () => Promise<void>;
}

async function rig(experts = 128, deps: Partial<MoeTuneDeps> = {}): Promise<Rig> {
  const models = await mkdtemp(join(tmpdir(), "kesher-moe-"));
  const path = join(models, "big.gguf");
  await writeFile(path, "GGUF");
  const calls: string[][] = [];
  const reloaded: string[] = [];
  const game = { apps: [] as string[] };
  const s = {
    paths: { models },
    config: { modelFolders: [], engines: { modelSettings: {} as Record<string, unknown>, moeTunings: {} as Record<string, unknown> } },
    engine: { status: () => ({ running: true, modelPath: "/m/chat.gguf", version: "b9999" }), stop: async () => undefined, fail: () => undefined },
    conversations: { activity: () => ({}) },
    guard: { touch: () => undefined },
    gameSignal: { playing: async () => game.apps, blocksLocal: () => game.apps.length > 0 },
    saveConfig: async () => undefined,
  } as unknown as KesherServices;
  const head = buildGguf(experts);
  const app = Fastify();
  await moeTuneRoutes(app, s, {
    readHead: async () => head,
    machine: async () => ({ kind: "nvidia", vramGb: 24, ramGb: 90, cpuThreads: 32 }),
    spawn: async (args) => {
      calls.push(args);
      const v = Number(args[args.indexOf("-ncmoe") + 1]);
      return `[{"n_prompt":512,"n_gen":0,"avg_ts":600},{"n_prompt":0,"n_gen":64,"avg_ts":${100 - Math.abs(v - 20)}}]`;
    },
    reload: async (p) => void reloaded.push(p),
    ...deps,
  });
  return { app, path, s, calls, reloaded, game, cleanup: async () => (await rm(models, { recursive: true, force: true }), await app.close()) };
}

/** Waits until the sweep is no longer running. */
async function finished(r: Rig): Promise<{ run: { status: string; rows: unknown[]; best?: { nCpuMoe: number }; gameStopped?: boolean } }> {
  for (let i = 0; i < 100; i++) {
    const j = (await r.app.inject({ method: "GET", url: "/api/models/moe-tune" })).json() as { run: { status: string } | null };
    if (j.run && j.run.status !== "running") return j as never;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the sweep did not finish");
}

test("loadMoeHeader reads a header and reports a dense file's header too", async () => {
  const h = buildGguf(128);
  const r = await loadMoeHeader("x", async () => h);
  assert.ok(r.ok && r.header.expertCount === 128);
  const bad = await loadMoeHeader("x", async () => ({ buf: Buffer.from("hello world"), size: 11 }));
  assert.deepEqual(bad, { ok: false, error: "not-gguf" });
});

test("benchmark is refused with a plain message while a game runs, and nothing is started", async () => {
  const r = await rig();
  try {
    r.game.apps.push("TestGame.exe");
    const res = await r.app.inject({ method: "POST", url: "/api/models/moe-bench", payload: { modelPath: r.path } });
    assert.equal(res.statusCode, 409);
    const j = res.json() as { error: string; he: string; game: boolean };
    assert.match(j.error, /game is running/i);
    assert.match(j.he, /משחק/);
    assert.equal(j.game, true);
    const tune = await r.app.inject({ method: "POST", url: "/api/models/moe-tune", payload: { modelPath: r.path, sweep: true } });
    assert.equal(tune.statusCode, 409);
    assert.equal(r.calls.length, 0);
  } finally {
    await r.cleanup();
  }
});

test("benchmark runs the sweep without a model, then loads the chat model back", async () => {
  const r = await rig();
  try {
    const res = await r.app.inject({ method: "POST", url: "/api/models/moe-bench", payload: { modelPath: r.path, values: [10, 20, 30, 99, -1, 2.5] } });
    assert.equal(res.statusCode, 200);
    const done = await finished(r);
    assert.equal(done.run.status, "done");
    assert.equal(r.calls.length, 3, "out-of-range and non-integer values are dropped");
    assert.equal(done.run.best?.nCpuMoe, 20);
    assert.deepEqual(r.reloaded, ["/m/chat.gguf"]);
  } finally {
    await r.cleanup();
  }
});

test("tune plans, saves to modelSettings and a tuning line, without running anything", async () => {
  const r = await rig();
  try {
    const res = await r.app.inject({ method: "POST", url: "/api/models/moe-tune", payload: { modelPath: r.path } });
    assert.equal(res.statusCode, 200);
    const j = res.json() as { plan: { nCpuMoe: number; flags: string[]; reason: { he: string; en: string } }; run: unknown };
    assert.ok(j.plan.nCpuMoe > 0 && j.plan.flags.includes("--n-cpu-moe"));
    assert.equal(j.run, null);
    assert.equal(r.calls.length, 0);
    const eng = r.s.config.engines as unknown as { modelSettings: Record<string, { cpuMoe?: number }>; moeTunings: Record<string, { source: string; build: string }> };
    assert.equal(eng.modelSettings["big.gguf"]?.cpuMoe, j.plan.nCpuMoe);
    assert.equal(eng.moeTunings["big.gguf"]?.source, "plan");
    assert.equal(eng.moeTunings["big.gguf"]?.build, "b9999");
  } finally {
    await r.cleanup();
  }
});

test("tune with the sweep saves the fastest value", async () => {
  const r = await rig();
  try {
    const res = await r.app.inject({ method: "POST", url: "/api/models/moe-tune", payload: { modelPath: r.path, sweep: true } });
    assert.equal(res.statusCode, 200);
    const done = await finished(r);
    assert.equal(done.run.status, "done");
    const eng = r.s.config.engines as unknown as { modelSettings: Record<string, { cpuMoe?: number }>; moeTunings: Record<string, { source: string; nCpuMoe: number; tg?: number; rows: unknown[] }> };
    const t = eng.moeTunings["big.gguf"]!;
    assert.equal(t.source, "sweep");
    assert.equal(t.nCpuMoe, done.run.best?.nCpuMoe);
    assert.equal(eng.modelSettings["big.gguf"]?.cpuMoe, t.nCpuMoe);
    assert.ok(t.rows.length >= 3 && t.tg);
  } finally {
    await r.cleanup();
  }
});

test("a dense model, a path outside the models folder and an unreadable header are refused", async () => {
  const dense = await rig(0);
  try {
    const res = await dense.app.inject({ method: "POST", url: "/api/models/moe-tune", payload: { modelPath: dense.path } });
    assert.equal(res.statusCode, 400);
    assert.match((res.json() as { error: string }).error, /not a mixture-of-experts/i);
    const out = await dense.app.inject({ method: "POST", url: "/api/models/moe-tune", payload: { modelPath: join(tmpdir(), "x.gguf") } });
    assert.equal(out.statusCode, 400);
    assert.match((out.json() as { error: string }).error, /models folder/i);
  } finally {
    await dense.cleanup();
  }
  const broken = await rig(128, { readHead: async () => ({ buf: Buffer.from("not a gguf file"), size: 15 }) });
  try {
    const res = await broken.app.inject({ method: "POST", url: "/api/models/moe-tune", payload: { modelPath: broken.path } });
    assert.equal(res.statusCode, 400);
    assert.match((res.json() as { error: string }).error, /header/i);
  } finally {
    await broken.cleanup();
  }
});

test("spec-support reads the engine's help text and the file's MTP head (no model), and says unknown when there is no help", async () => {
  const a = await rig(128, { help: async () => "--spec-type [none|draft-mtp]\n", mtp: async () => 1 });
  const b = await rig(128, { help: async () => "", mtp: async () => 0 });
  try {
    assert.deepEqual((await a.app.inject({ method: "GET", url: `/api/models/spec-support?path=${encodeURIComponent(a.path)}` })).json(), { specType: true, mtp: true, mtpHead: true, known: true });
    assert.deepEqual((await b.app.inject({ method: "GET", url: "/api/models/spec-support" })).json(), { specType: false, mtp: false, mtpHead: false, known: false });
    assert.equal((await a.app.inject({ method: "GET", url: "/api/models/spec-support?path=/etc/passwd" })).statusCode, 400);
    assert.equal(a.calls.length, 0);
  } finally {
    await a.cleanup();
    await b.cleanup();
  }
});

test("GET /api/models/moe-catalog marks the catalog for this machine and downloads nothing", async () => {
  const r = await rig();
  const j = (await r.app.inject({ method: "GET", url: "/api/models/moe-catalog" })).json() as { id: string; needsOffload: boolean; tooBig: boolean; license: string }[];
  assert.ok(j.find((e) => e.id === "qwen4-35b-a3b" && e.needsOffload && !e.tooBig && e.license === "Apache-2.0"));
  assert.ok(j.find((e) => e.id === "qwen38-flash-next" && e.needsOffload && !e.tooBig));
  assert.equal(r.calls.length, 0);
  await r.cleanup();
});

test("two benchmark clicks at once start one sweep, the second is refused", async () => {
  let calls = 0;
  const r = await rig(128, { spawn: async () => (calls++, await new Promise((res) => setTimeout(res, 150)), '[{"n_prompt":512,"n_gen":0,"avg_ts":600},{"n_prompt":0,"n_gen":64,"avg_ts":90}]') });
  try {
    const go = () => r.app.inject({ method: "POST", url: "/api/models/moe-bench", payload: { modelPath: r.path, values: [10, 20] } });
    const codes = (await Promise.all([go(), go()])).map((x) => x.statusCode).sort();
    assert.deepEqual(codes, [200, 409]);
    await finished(r);
    assert.equal(calls, 2, "one sweep of two values, not two");
  } finally {
    await r.cleanup();
  }
});

test("a modelPath that is not text gives a plain 400, not a 500", async () => {
  const r = await rig();
  try {
    for (const url of ["/api/models/moe-tune", "/api/models/moe-bench"]) {
      for (const modelPath of [42, { a: 1 }, ["x.gguf"], true]) {
        const res = await r.app.inject({ method: "POST", url, payload: { modelPath } });
        assert.equal(res.statusCode, 400, `${url} ${JSON.stringify(modelPath)}`);
        assert.match((res.json() as { error: string }).error, /must be text/i);
      }
    }
    const q = await r.app.inject({ method: "GET", url: "/api/models/spec-support?path=a&path=b" });
    assert.equal(q.statusCode, 400);
  } finally {
    await r.cleanup();
  }
});

test("kv-profile: the context memory per size from the header, and the model's current cache type", async () => {
  const r = await rig(0, { budget: async () => ({ vram: 96 * GIB, ram: 128 * GIB, unified: true }) });
  try {
    (r.s.config.engines.modelSettings as Record<string, unknown>)["big.gguf"] = { kv: "q8_0" };
    const res = await r.app.inject({ url: `/api/models/kv-profile?path=${encodeURIComponent(r.path)}` });
    assert.equal(res.statusCode, 200, res.body);
    const p = res.json() as { perTokenF16: number; rows: Array<{ context: number }>; current: string; suggest: { type: string; context: number } };
    // 48 layers × 4 KV heads × (128 + 128) × 2 bytes.
    assert.equal(p.perTokenF16, 48 * 4 * 256 * 2);
    assert.deepEqual(p.rows.map((x) => x.context), [4096, 8192, 16384, 32768]);
    assert.equal(p.current, "q8_0");
    assert.deepEqual(p.suggest, { type: "f16", context: 32768 });
    const outside = await r.app.inject({ url: `/api/models/kv-profile?path=${encodeURIComponent(join(tmpdir(), "elsewhere.gguf"))}` });
    assert.equal(outside.statusCode, 400);
  } finally {
    await r.cleanup();
  }
});
