import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ANTI_THRASH_MS, VramBroker, type VramWorker } from "./vram-broker.js";

const GiB = 1024 ** 3;

/** Harness: a fake worker whose drain/evict actually move the free-memory needle. */
function makeWorker(
  id: string,
  kind: VramWorker["kind"],
  vramBytes: number,
  state: { free: number },
): VramWorker & { busy: boolean; held: number } {
  const w: VramWorker & { busy: boolean; held: number } = {
    id,
    kind,
    vramBytes,
    busy: false,
    held: vramBytes,
    async drain() {
      if (w.busy || w.held <= 0) return 0;
      // Drain frees half the held memory (simulates ComfyUI /free, cache flush).
      const give = Math.floor(w.held / 2);
      w.held -= give;
      w.vramBytes = w.held;
      state.free += give;
      return give;
    },
    async evict(_reason: string) {
      if (w.busy || w.held <= 0) return false;
      state.free += w.held;
      w.held = 0;
      w.vramBytes = 0;
      return true;
    },
  };
  return w;
}

describe("VramBroker", () => {
  test("prepare is ok when enough VRAM is already free", async () => {
    const state = { free: 12 * GiB };
    const broker = new VramBroker({
      freeVramBytes: () => state.free,
      workers: () => [],
    });
    const r = await broker.prepare(8 * GiB, "chat");
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.freedBytes, 0);
  });

  test("drains idle comfy before evicting anything", async () => {
    const state = { free: 4 * GiB };
    const comfy = makeWorker("comfy", "image", 6 * GiB, state);
    const chat = makeWorker("chat", "chat", 8 * GiB, state);
    const broker = new VramBroker({
      freeVramBytes: () => state.free,
      workers: () => [comfy, chat],
    });
    // Need 7 GiB: drain should free 3 GiB from comfy (half of 6), total 7 → ok.
    const r = await broker.prepare(7 * GiB, "chat");
    assert.equal(r.ok, true);
    if (r.ok) assert.ok(r.freedBytes >= 3 * GiB);
    // Chat was not touched.
    assert.equal(chat.held, 8 * GiB);
  });

  test("evicts lowest-priority idle worker when drain is not enough", async () => {
   // Total card = chat(8) + tts(4) + stt(4) + free(2) = 18 GiB.
   const TOTAL = 18 * GiB;
   const state = { free: 2 * GiB };
   const tts = makeWorker("tts", "tts", 4 * GiB, state);
   const stt = makeWorker("stt", "stt", 4 * GiB, state);
   const chat = makeWorker("chat", "chat", 8 * GiB, state);
   const broker = new VramBroker({
   freeVramBytes: () => state.free,
   workers: () => [chat, tts, stt],
   });
   // Need 7 GiB: drain frees half of each idle worker (2+2=4 → free=6), still short → evict stt.
   // After drain stt.held=2, then evict sets it to 0 and frees the remaining 2.
   const r = await broker.drainAndEvict(7 * GiB, "chat");
   assert.equal(r.ok, true);
   assert.equal(stt.held, 0, "stt fully evicted after drain+evict");
   assert.ok(tts.held > 0, "tts kept (only drained, not evicted)");
   assert.equal(chat.held, 8 * GiB, "requester untouched");
   // Sanity: total held never exceeds the card.
   assert.ok(chat.held + tts.held + stt.held <= TOTAL);
   });

  test("never drains or evicts a busy worker", async () => {
    const state = { free: 1 * GiB };
    const comfy = makeWorker("comfy", "image", 6 * GiB, state);
    comfy.busy = true;
    const chat = makeWorker("chat", "chat", 8 * GiB, state);
    const broker = new VramBroker({
      freeVramBytes: () => state.free,
      workers: () => [comfy, chat],
    });
    const r = await broker.prepare(5 * GiB, "chat");
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "wait");
    assert.equal(comfy.held, 6 * GiB, "busy worker untouched");
  });

  test("returns cooldown right after an eviction and clears after 15 s", async () => {
    let now = 1_000_000;
    const state = { free: 2 * GiB };
    const stt = makeWorker("stt", "stt", 6 * GiB, state);
    const chat = makeWorker("chat", "chat", 8 * GiB, state);
    const broker = new VramBroker({
      freeVramBytes: () => state.free,
      workers: () => [chat, stt],
      now: () => now,
    });
    // First call evicts stt.
    const first = await broker.prepare(6 * GiB, "chat");
    assert.equal(first.ok, true);
    assert.equal(broker.inCooldown(), true);

    // Inside the window: prepare refuses with cooldown.
    state.free = 2 * GiB; // pretend memory filled again
    const during = await broker.prepare(6 * GiB, "chat");
    assert.equal(during.ok, false);
    if (!during.ok) assert.equal(during.reason, "cooldown");

    // After 15 s: allowed again.
    now += ANTI_THRASH_MS + 1;
    assert.equal(broker.inCooldown(), false);
  });

  test("concurrent chat + image + voice on 12 GB does not OOM", async () => {
    // Simulate three waves hitting one 12 GB card: chat loaded, then image, then STT/TTS.
    const TOTAL = 12 * GiB;
    const state = { free: TOTAL };
    const chat = makeWorker("chat", "chat", 8 * GiB, state);
    const comfy = makeWorker("comfy", "image", 0, state); // not loaded yet
    const stt = makeWorker("stt", "stt", 0, state);
    const tts = makeWorker("tts", "tts", 0, state);
    const broker = new VramBroker({
      freeVramBytes: () => state.free,
      workers: () => [chat, comfy, stt, tts],
    });

    // Chat is already loaded (8 GiB held, free=4). Image job needs 9 GiB.
    state.free = TOTAL - chat.held;
    const img = await broker.prepare(9 * GiB, "comfy");
    assert.equal(img.ok, true, "image fits after draining/evicting chat if needed");

    // Load comfy (simulate): takes its share from free.
    comfy.held = 9 * GiB;
    comfy.vramBytes = 9 * GiB;
    state.free = Math.max(0, state.free - 9 * GiB);

    // Voice STT needs 3 GiB while comfy still holds 9.
    const voice = await broker.prepare(3 * GiB, "stt");
    assert.equal(voice.ok, true, "STT fits after draining comfy");

    // No worker should hold more than the card size (zombie leak check).
    const totalHeld = chat.held + comfy.held + stt.held + tts.held;
    assert.ok(totalHeld <= TOTAL, `held ${totalHeld} exceeds card ${TOTAL}`);
  });

  test("concurrent workloads on 24 GB stay within budget across many cycles", async () => {
   const TOTAL = 24 * GiB;
   const state = { free: TOTAL };
   const chat = makeWorker("chat", "chat", 0, state);
   const comfy = makeWorker("comfy", "image", 0, state);
   const stt = makeWorker("stt", "stt", 0, state);
   const tts = makeWorker("tts", "tts", 0, state);
   const all = [chat, comfy, stt, tts];
   const broker = new VramBroker({
   freeVramBytes: () => state.free,
   workers: () => all,
   });

   // Each cycle: a worker asks to run. If unloaded, it loads (taking VRAM).
   // The broker must always find room (drain/evict) without exceeding TOTAL.
   const needs = [10, 12, 3, 3]; // chat, comfy, stt, tts peak sizes
   for (let i = 0; i < 20; i++) {
   const idx = i % 4;
   const w = all[idx];
   const need = needs[idx] * GiB;

   // Worker is either already loaded (held > 0) or will load now.
   const alreadyLoaded = w.held > 0;
   const askNeed = alreadyLoaded ? 0 : need;

   // Sync state.free before each ask (the broker reads it live).
   state.free = TOTAL - all.reduce((s, x) => s + x.held, 0);

   const r = await broker.drainAndEvict(askNeed, w.id);
   assert.equal(r.ok, true, `cycle ${i}: ${w.id} need ${askNeed / GiB} GiB (free=${Math.round(state.free / GiB)})`);

   // After drain/evict, load the requester if it was unloaded.
   if (!alreadyLoaded) {
   w.held = need;
   w.vramBytes = need;
   state.free = Math.max(0, state.free - need);
   }

   // Zombie leak check: total held must never exceed the card.
   const totalHeld = all.reduce((s, x) => s + x.held, 0);
   assert.ok(totalHeld <= TOTAL, `cycle ${i}: held ${totalHeld} exceeds ${TOTAL}`);
   }
   });
});