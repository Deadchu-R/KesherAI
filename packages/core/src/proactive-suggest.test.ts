import test from "node:test";
import assert from "node:assert/strict";

import { SuggestionBubble, decideBubble, TICK_MS, type SuggestSource } from "./proactive-suggest.js";

const ON = { enabled: true };

/**
 * A screen the test drives by hand. `start()` runs the two reads the watcher needs before a bubble may show: one with no
 * hash (the baseline), then a change. Every later read of a new hash needs IDLE_MS of quiet before it may bubble.
 */
function fakeScreen(
  opts: { hash?: string; app?: string; answer?: string; settings?: { enabled: boolean; offApps?: string[] } } = {},
) {
  let now = 1_000_000;
  const asked: Array<{ app: string; title: string }> = [];
  const shown: string[] = [];
  let hash = opts.hash;
  let app = opts.app ?? "Unity";
  const source: SuggestSource = {
    now: () => now,
    frameHash: async () => hash,
    front: async () => ({ app, title: "Scene" }),
    suggest: async (info) => {
      asked.push({ app: info.app, title: info.title });
      return opts.answer ?? "Try baking the navmesh now";
    },
    emit: (line) => shown.push(line),
  };
  const bubble = new SuggestionBubble(source, () => opts.settings ?? ON);
  return {
    bubble,
    asked,
    shown,
    /** One read of the screen; returns the watcher's decision. */
    read: () => bubble.tick(),
    /** Move the clock on without changing anything. */
    wait: (ms: number) => (now += ms),
    change: (next: string) => (hash = next),
    setApp: (name: string) => (app = name),
  };
}

/** Read the baseline (nothing to compare yet) and then a change that has had time to settle. */
async function settle(s: ReturnType<typeof fakeScreen>) {
  await s.read();
  s.change("h2");
  s.wait(2000);
  await s.read();
  s.wait(2000);
  return s.read();
}

test("decideBubble stays quiet while the setting is off", () => {
  assert.equal(decideBubble({ enabled: false }, "h1", { idleMs: 5000, sinceInputMs: 9000, sinceBubbleMs: Infinity }, "Unity").show, false);
  assert.equal(decideBubble(ON, "h1", { idleMs: 5000, sinceInputMs: 9000, sinceBubbleMs: Infinity }, "Unity").show, true);
});

test("a changed frame after 1.5 s idle asks the local model once", async () => {
  const s = fakeScreen();
  const first = await s.read();
  assert.equal(first.show, false, "the first read has nothing to compare");
  assert.equal(first.block, "no-change");
  s.change("h2");
  s.wait(2000);
  // Reading the new hash resets the idle clock, so the bubble waits for the screen to settle again.
  assert.equal((await s.read()).block, "idle");
  s.wait(2000);
  const second = await s.read();
  assert.equal(second.show, true);
  assert.deepEqual(s.asked, [{ app: "Unity", title: "Scene" }]);
  assert.deepEqual(s.shown, ["Try baking the navmesh now"]);
});

test("the rate limit holds the next bubble back", async () => {
  const s = fakeScreen();
  await s.read();
  s.change("h2");
  s.wait(4000);
  assert.equal((await s.read()).show, true);
  s.change("h3");
  s.wait(4000);
  const again = await s.read();
  assert.equal(again.show, false);
  assert.equal(again.block, "rate-limit");
  assert.equal(s.asked.length, 1, "the model is asked once");
});

test("an app on the user's off list, and art tools, are silent", async () => {
  const art = fakeScreen({ app: "Krita" });
  const r = await settle(art);
  assert.equal(r.show, false);
  assert.equal(r.block, "art-tool");
  assert.equal(art.asked.length, 0);

  const off = fakeScreen({ settings: { enabled: true, offApps: ["Unity"] } });
  const r2 = await settle(off);
  assert.equal(r2.show, false);
  assert.equal(r2.block, "app-off");
  assert.equal(off.asked.length, 0);
});

test("typing keeps the bubble silent until the keyboard goes quiet", async () => {
  const s = fakeScreen();
  await s.read();
  s.change("h2");
  s.wait(2000);
  s.bubble.noteInput();
  s.wait(2000);
  const r = await s.read();
  assert.equal(r.show, false);
  assert.equal(r.block, "typing");
  s.wait(3000);
  assert.equal((await s.read()).show, true);
});

test("an empty answer shows nothing", async () => {
  const s = fakeScreen({ answer: "   " });
  const r = await settle(s);
  assert.equal(r.show, false);
  assert.equal(s.shown.length, 0);
});

test("stop() ends the loop and an unavailable screen stops it too", async () => {
  const s = fakeScreen();
  let gone = false;
  const source: SuggestSource = {
    now: () => 1,
    frameHash: async () => undefined,
    front: async () => ({ app: "Unity", title: "" }),
    suggest: async () => "x",
    emit: () => undefined,
    unavailable: () => gone,
  };
  const bubble = new SuggestionBubble(source, () => ON);
  bubble.start();
  bubble.stop();
  assert.equal(bubble.busy, false);
  gone = true;
  assert.equal((await bubble.tick()).show, false);
  assert.ok(TICK_MS > 0);
});