import assert from "node:assert/strict";
import { test } from "node:test";
import { GetCache, MAX_SAVED, reuseMs } from "./api-cache.js";

test("reuseMs: only slow paths, longer while hidden, jittered by at most 10 %", () => {
  assert.equal(reuseMs("/api/models", false, 0.5), 0);
  assert.equal(reuseMs("/api/updates/ready", false, 0.5), 60_000);
  assert.equal(reuseMs("/api/guard", true, 0.5), 120_000);
  assert.equal(reuseMs("/api/remote-desktop/decide/x", false, 0.5), 0);
  assert.ok(reuseMs("/api/journal/day", false, 0) === 27_000 && reuseMs("/api/journal/day", false, 0.999) <= 33_000);
});

test("reuseMs: the shared lists are reused briefly, a single item is always read fresh", () => {
  assert.equal(reuseMs("/api/conversations", false, 0.5), 5_000);
  assert.equal(reuseMs("/api/task-inbox", false, 0.5), 2_500);
  assert.equal(reuseMs("/api/runs?limit=200", false, 0.5), 3_000);
  assert.equal(reuseMs("/api/conversations/activity", false, 0.5), 0);
  assert.equal(reuseMs("/api/conversations/abc", false, 0.5), 0);
  assert.equal(reuseMs("/api/task-inbox/tasks/t1", false, 0.5), 0);
  assert.equal(reuseMs("/api/runs/r1/transcript", false, 0.5), 0);
});

test("GetCache: shares a request in flight, reuses a slow reading, drops it after a change", async () => {
  let t = 0;
  let calls = 0;
  const c = new GetCache(() => t, () => false);
  const load = () => new Promise<{ n: number }>((r) => setTimeout(() => r({ n: ++calls }), 5));
  const [a, b] = await Promise.all([c.get("/api/models", load), c.get("/api/models", load)]);
  assert.deepEqual([a.n, b.n, calls], [1, 1, 1], "two readers, one request");
  assert.equal((await c.get("/api/models", load)).n, 2, "a path that is not slow is asked again");
  assert.equal((await c.get("/api/updates/ready", load)).n, 3);
  t = 30_000;
  assert.equal((await c.get("/api/updates/ready", load)).n, 3, "reused within the minute");
  c.clear();
  assert.equal((await c.get("/api/updates/ready", load)).n, 4, "a change drops it");
  t = 200_000;
  assert.equal((await c.get("/api/updates/ready", load)).n, 5, "and it expires");
});

test("GetCache: a failed request is not kept, and a caller's edits do not reach the next one", async () => {
  const c = new GetCache(() => 0, () => false);
  await assert.rejects(c.get("/api/guard", () => Promise.reject(new Error("x"))));
  const first = await c.get<{ a: number[] }>("/api/guard", async () => ({ a: [1] }));
  first.a.push(2);
  assert.deepEqual((await c.get<{ a: number[] }>("/api/guard", async () => ({ a: [9] }))).a, [1]);
});

test("GetCache: keeps at most MAX_SAVED readings, the newest", async () => {
  const c = new GetCache(() => 0, () => false);
  for (let i = 0; i < MAX_SAVED + 50; i++) await c.get(`/api/journal/day-${i}`, async () => ({ i }));
  assert.equal(c.savedCount, MAX_SAVED);
  let asked = false;
  await c.get(`/api/journal/day-${MAX_SAVED + 49}`, async () => ((asked = true), { i: -1 }));
  assert.equal(asked, false);
});
