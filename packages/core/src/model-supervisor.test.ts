import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelSupervisor } from "./model-supervisor.js";

/** Makes a throwaway GGUF-shaped file of a given size (content does not matter to the supervisor). */
async function fakeGguf(dir: string, name: string, bytes: number): Promise<string> {
  const p = join(dir, name);
  await writeFile(p, Buffer.alloc(bytes, 0));
  return p;
}

test("warm() records an entry even without a helper", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sup-"));
    try {
      const path = await fakeGguf(dir, "m.gguf", 4096);
      const lines: string[] = [];
      const s = new ModelSupervisor({ log: (l) => lines.push(l) });
      const e = await s.warm(path);
      assert.equal(e.ok, false, "no helper → ok=false");
      assert.equal(e.bytes, 4096);
      assert.equal(s.status(path).warm, false);
      assert.ok(lines.some((l) => /helper not configured/.test(l)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("status() expires entries after ttlMs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sup-"));
    try {
      const path = await fakeGguf(dir, "m.gguf", 1024);
      const s = new ModelSupervisor({ ttlMs: 50 });
      await s.warm(path);
      assert.ok(s.tracked().includes(path));
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(s.status(path).warm, false);
      assert.deepEqual(s.tracked(), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("warm() caps bytes at maxBytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sup-"));
    try {
      const path = await fakeGguf(dir, "big.gguf", 8192);
      const s = new ModelSupervisor({ maxBytes: 2048 });
      const e = await s.warm(path);
      assert.equal(e.bytes, 2048);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("warm() handles missing file without throwing", async () => {
    const s = new ModelSupervisor();
    const e = await s.warm("/no/such/path/m.gguf");
    assert.equal(e.ok, false);
    assert.equal(e.bytes, 0);
  });

  test("prune() drops only stale entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sup-"));
    try {
      const a = await fakeGguf(dir, "a.gguf", 512);
      const b = await fakeGguf(dir, "b.gguf", 512);
      const s = new ModelSupervisor({ ttlMs: 60 });
      await s.warm(a);
      await new Promise((r) => setTimeout(r, 70));
      await s.warm(b);
      s.prune();
      const t = s.tracked();
      assert.ok(!t.includes(a), "stale dropped");
      assert.ok(t.includes(b), "fresh kept");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("loadModel() warms then delegates to the engine loader", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sup-"));
    try {
      const path = await fakeGguf(dir, "m.gguf", 2048);
      const lines: string[] = [];
      const s = new ModelSupervisor({ log: (l) => lines.push(l) });
      const loads: Array<{ p: string; n?: string }> = [];
      const loadFn = async (p: string, n?: string) => {
        loads.push({ p, n });
        return "llamacpp/m";
      };
      const id = await s.loadModel(path, "M", loadFn, { need: "code", strong: true });
      assert.equal(id, "llamacpp/m");
      assert.equal(loads.length, 1);
      assert.equal(loads[0].p, path);
      assert.equal(loads[0].n, "M");
      // The supervisor attempted to warm before loading (no helper → ok=false, but entry exists).
      assert.ok(s.status(path).ageSec !== undefined);
      assert.ok(lines.some((l) => /loadModel:.*code!/.test(l)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("loadModel() skips re-warming when already warm", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sup-"));
    try {
      const path = await fakeGguf(dir, "m.gguf", 1024);
      const lines: string[] = [];
      const s = new ModelSupervisor({ ttlMs: 60_000, log: (l) => lines.push(l) });
      // Pre-warm (no helper, but entry recorded).
      await s.warm(path);
      const warmCountBefore = lines.filter((l) => /^warm:/.test(l)).length;
      const loadFn = async (p: string) => p;
      await s.loadModel(path, undefined, loadFn);
      const warmCountAfter = lines.filter((l) => /^warm:/.test(l)).length;
      assert.equal(warmCountAfter, warmCountBefore, "no second warm when already tracked");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });