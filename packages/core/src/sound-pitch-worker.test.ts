import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { handle } from "../../../plugins/sound-editor/ui/pitch-worker.js";
// @ts-expect-error plain browser module (no types)
import { pitchRunner } from "../../../plugins/sound-editor/ui/pitch-run.js";

type Msg = Record<string, unknown>;
type Run = (s: Float32Array, r: number, o: { onProgress?: (p: number) => void }) => Promise<unknown>;

/** A fake Worker that runs pitch-worker.js's `handle` with a fake model, asynchronously like a real one. */
function fakeWorker(run: Run) {
  const w = {
    posted: [] as Msg[],
    ended: false,
    onmessage: null as null | ((ev: { data: Msg }) => void),
    onerror: null as null | ((ev: unknown) => void),
    postMessage(data: Msg) {
      w.posted.push(data);
      setTimeout(() => void handle(data, (m: Msg) => setTimeout(() => { if (!w.ended) w.onmessage?.({ data: m }); }, 0), run), 0);
    },
    terminate() { w.ended = true; },
  };
  return w;
}
const hum = new Float32Array(2205).fill(0.3);
const note = { start: 0, end: 0.5, midi: 60, amp: 0.8 };

test("handle answers progress then the notes, and an error with its code", async () => {
  const out: Msg[] = [];
  await handle({ id: 3, samples: hum, rate: 22050, settings: {} }, (m: Msg) => out.push(m), async (_s: Float32Array, _r: number, o: { onProgress: (p: number) => void }) => { o.onProgress(0.5); return [note]; });
  assert.deepEqual(out, [{ id: 3, progress: 0.5 }, { id: 3, notes: [note] }]);
  const err: Msg[] = [];
  await handle({ id: 4, samples: hum, rate: 22050 }, (m: Msg) => err.push(m), async () => { throw Object.assign(new Error("long"), { code: "tooLong" }); });
  assert.deepEqual(err, [{ id: 4, error: { code: "tooLong", message: "long" } }]);
  let freed = 0;
  await handle({ unload: true }, () => assert.fail("no answer"), undefined, async () => { freed++; });
  assert.equal(freed, 1);
});

test("the runner gets notes from the worker, keeps one worker and ends it when idle", async () => {
  let made = 0, page = 0;
  const workers: ReturnType<typeof fakeWorker>[] = [];
  const r = pitchRunner({
    makeWorker: () => { made++; const w = fakeWorker(async (_s, _r, o) => { o.onProgress?.(0.5); return [note]; }); workers.push(w); return w; },
    inPage: async () => { page++; return []; },
    idleMs: 30,
  });
  const seen: number[] = [];
  assert.deepEqual(await r.run(hum, 22050, { onProgress: (p: number) => seen.push(p) }), [note]);
  assert.deepEqual(await r.run(hum, 22050), [note]);
  assert.equal(made, 1);
  assert.equal(page, 0);
  assert.deepEqual(seen, [0.5]);
  assert.equal((workers[0].posted[0].samples as Float32Array).length, hum.length);
  assert.notEqual((workers[0].posted[0].samples as Float32Array).buffer, hum.buffer, "a copy is sent, the caller's samples stay usable");
  await new Promise((ok) => setTimeout(ok, 60));
  assert.equal(workers[0].ended, true);
});

test("a game starting mid-way ends the worker; a busy guard never starts one", async () => {
  let busy = false, made = 0;
  const workers: ReturnType<typeof fakeWorker>[] = [];
  const r = pitchRunner({
    makeWorker: () => {
      made++;
      const w = fakeWorker(async (_s, _r, o) => { o.onProgress?.(0.1); await new Promise((ok) => setTimeout(ok, 20)); return [note]; });
      workers.push(w);
      return w;
    },
    inPage: async () => assert.fail("not in the page"),
  });
  await assert.rejects(r.run(hum, 22050, { guard: async () => "game" }), { code: "blocked", message: "game" });
  assert.equal(made, 0);
  const guard = async () => { const g = busy ? "game" : ""; busy = true; return g; };
  await assert.rejects(r.run(hum, 22050, { guard }), { code: "blocked" });
  assert.equal(workers[0].ended, true);
  r.close();
});

test("errors keep their code; stopping ends the worker", async () => {
  const r = pitchRunner({
    makeWorker: () => fakeWorker(async () => { throw Object.assign(new Error("quiet"), { code: "silent" }); }),
    inPage: async () => assert.fail("not in the page"),
  });
  await assert.rejects(r.run(hum, 22050), { code: "silent", message: "quiet" });
  r.close();
  const ac = new AbortController();
  let w: ReturnType<typeof fakeWorker> | null = null;
  const r2 = pitchRunner({ makeWorker: () => (w = fakeWorker(() => new Promise(() => {}))), inPage: async () => [] });
  const job = r2.run(hum, 22050, { signal: ac.signal });
  setTimeout(() => ac.abort(), 5);
  await assert.rejects(job, { code: "aborted" });
  assert.equal(w!.ended, true);
});

test("when the worker cannot start or load the model, the page runs it (and keeps doing so)", async () => {
  let page = 0, made = 0;
  const r = pitchRunner({ makeWorker: () => { made++; throw new Error("no module workers"); }, inPage: async () => { page++; return [note]; } });
  assert.deepEqual(await r.run(hum, 22050), [note]);
  assert.deepEqual(await r.run(hum, 22050), [note]);
  assert.equal(page, 2);
  assert.equal(made, 1);
  let page2 = 0;
  const r2 = pitchRunner({
    makeWorker: () => fakeWorker(async () => { throw Object.assign(new Error("no OffscreenCanvas"), { code: "load" }); }),
    inPage: async () => { page2++; return [note]; },
  });
  assert.deepEqual(await r2.run(hum, 22050), [note]);
  assert.equal(page2, 1);
  r2.close();
});
