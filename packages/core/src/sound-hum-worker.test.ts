import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain page module
import { createHum } from "../../../plugins/sound-editor/ui/hum-client.js";
// @ts-expect-error plain page module
import { serve } from "../../../plugins/sound-editor/ui/hum-worker.js";
import { waitFor } from "./test-util.js";

type Msg = { data: unknown };
type Run = (s: Float32Array, rate: number, o: { guard: () => Promise<string>; onProgress: (p: number) => void }) => Promise<unknown>;

/** A worker made of two ends passing messages on the microtask queue, running the real `serve`. */
function fakeWorker(run: Run) {
  const log = { started: 0, ended: 0 };
  const start = () => {
    log.started++;
    const page = {
      onmessage: undefined as ((m: Msg) => void) | undefined,
      onerror: undefined,
      postMessage: (data: unknown) => queueMicrotask(() => scope.onmessage?.({ data })),
      terminate: () => { log.ended++; },
    };
    const scope = { onmessage: undefined as ((m: Msg) => void) | undefined, postMessage: (data: unknown) => queueMicrotask(() => page.onmessage?.({ data })) };
    queueMicrotask(() => serve(scope, run));
    return page;
  };
  return { start, log };
}
const never = async () => { throw new Error("the page must not run the model"); };

test("hum in a worker: the game check is asked on the page, progress and notes come back, the sound is not taken away", async () => {
  const seen: number[] = [];
  const f = fakeWorker(async (s, rate, o) => { assert.equal(await o.guard(), ""); o.onProgress(0.5); return [{ rate, n: s.length }]; });
  const hum = createHum({ start: f.start, inline: never });
  const sound = new Float32Array(10);
  let asked = 0;
  const opts = { guard: async () => { asked++; return ""; }, onProgress: (p: number) => seen.push(p) };
  assert.deepEqual(await hum(sound, 8000, opts), [{ rate: 8000, n: 10 }]);
  await hum(sound, 8000, opts);
  assert.deepEqual([asked, seen, sound.length, f.log.started], [2, [0.5, 0.5], 10, 1]);
});

test("hum in a worker: an error keeps its code, and a game blocks it", async () => {
  const f = fakeWorker(async (_s, _r, o) => {
    const why = await o.guard();
    throw Object.assign(new Error(why), { code: "blocked" });
  });
  const hum = createHum({ start: f.start, inline: never });
  await assert.rejects(hum(new Float32Array(1), 8000, { guard: async () => "A game is running" }), { code: "blocked", message: "A game is running" });
});

test("hum in a worker: the idle worker is ended, and the next press starts a new one", async () => {
  const f = fakeWorker(async () => []);
  const hum = createHum({ start: f.start, inline: never, idleMs: 5 });
  await hum(new Float32Array(1), 8000);
  await waitFor(() => f.log.ended === 1);
  await hum(new Float32Array(1), 8000);
  assert.equal(f.log.started, 2);
});

test("hum without workers: a refused or broken worker runs the model on the page", async () => {
  const inline = async () => ["on the page"];
  const refused = createHum({ start: () => { throw new Error("SecurityError"); }, inline });
  assert.deepEqual(await refused(new Float32Array(1), 8000), ["on the page"]);
  const unloaded = createHum({
    start: () => {
      const w = { onmessage: undefined as ((m: Msg) => void) | undefined, onerror: undefined, postMessage() {}, terminate() {} };
      queueMicrotask(() => w.onmessage?.({ data: { type: "failed" } }));
      return w;
    },
    inline,
  });
  assert.deepEqual(await unloaded(new Float32Array(1), 8000), ["on the page"]);
  let ended = 0;
  const broken = createHum({
    start: () => {
      const w = { onmessage: undefined, onerror: undefined as ((e: unknown) => void) | undefined, postMessage() {}, terminate() { ended++; } };
      queueMicrotask(() => w.onerror?.({ message: "import failed" }));
      return w;
    },
    inline,
  });
  assert.deepEqual(await broken(new Float32Array(1), 8000), ["on the page"]);
  assert.equal(ended, 1);
});
