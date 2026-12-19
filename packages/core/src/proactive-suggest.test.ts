import { test } from "node:test";
import assert from "node:assert/strict";
import { appKey, bubbleKey, isArtTool, ProactiveWatcher, shouldSuggest, type Bubble, type ProactiveSettings, type ProactiveState } from "./proactive-suggest.js";

const ON: ProactiveSettings = { enabled: true, offApps: [], minGapMs: 60_000 };
const base: ProactiveState = { app: "Unity.exe", idleMs: 2000, typing: false, hash: "b", lastHash: "a", lastShownAt: undefined, now: 100_000, open: false };

test("shouldSuggest: asks when idle and the screen changed", () => {
  assert.equal(shouldSuggest(base, ON), "ask");
});

test("shouldSuggest: silent when off, app off, typing, busy, same screen or rate limited", () => {
  assert.equal(shouldSuggest(base, { ...ON, enabled: false }), "off");
  assert.equal(shouldSuggest(base, { ...ON, offApps: ["unity"] }), "app-off");
  assert.equal(shouldSuggest({ ...base, open: true }, ON), "open");
  assert.equal(shouldSuggest({ ...base, typing: true }, ON), "typing");
  assert.equal(shouldSuggest({ ...base, idleMs: 1000 }, ON), "busy");
  assert.equal(shouldSuggest({ ...base, hash: "a" }, ON), "same-screen");
  assert.equal(shouldSuggest({ ...base, hash: undefined }, ON), "same-screen");
  assert.equal(shouldSuggest({ ...base, lastShownAt: 50_000 }, ON), "rate-limit");
  assert.equal(shouldSuggest({ ...base, lastShownAt: 30_000 }, ON), "ask");
});

test("art tools need a longer pause and a longer gap", () => {
  assert.ok(isArtTool("C:\\Apps\\Photoshop.exe"));
  assert.ok(isArtTool("blender"));
  assert.ok(!isArtTool("Unity.exe"));
  assert.equal(appKey("C:\\x\\Krita.EXE"), "krita");
  const art = { ...base, app: "Krita.exe" };
  assert.equal(shouldSuggest(art, ON), "busy");
  assert.equal(shouldSuggest({ ...art, idleMs: 7000 }, ON), "ask");
  assert.equal(shouldSuggest({ ...art, idleMs: 7000, lastShownAt: 0 }, ON), "rate-limit");
});

test("bubbleKey: Tab accepts, Escape dismisses, others ignored", () => {
  assert.equal(bubbleKey("Tab"), "accept");
  assert.equal(bubbleKey("Escape"), "dismiss");
  assert.equal(bubbleKey("a"), undefined);
});

test("ProactiveWatcher: asks once per screen, one bubble, Tab returns it", async () => {
  let now = 0;
  let hash = "h1";
  let typing = false;
  let asks = 0;
  const shown: Bubble[] = [];
  let hidden = 0;
  const w = new ProactiveWatcher({
    settings: () => ({ ...ON, minGapMs: 1000 }),
    foregroundApp: async () => "Unity.exe",
    idleMs: async () => 2000,
    typing: async () => typing,
    frameHash: async () => hash,
    ask: async () => { asks++; return "Link the normal map?"; },
    show: (b) => shown.push(b),
    hide: () => { hidden++; },
    now: () => now,
  });
  assert.equal(await w.tick(), "shown");
  assert.equal(await w.tick(), "open");
  assert.equal(w.key("a"), undefined);
  assert.deepEqual(w.key("Tab"), { app: "Unity.exe", text: "Link the normal map?" });
  assert.equal(hidden, 1);
  // Same screen: no new ask.
  now = 5000;
  assert.equal(await w.tick(), "same-screen");
  // New screen but inside the gap.
  hash = "h2";
  now = 500;
  assert.equal(await w.tick(), "rate-limit");
  // Typing closes an open bubble and stays silent.
  hash = "h3";
  now = 10_000;
  assert.equal(await w.tick(), "shown");
  typing = true;
  assert.equal(await w.tick(), "typing");
  assert.equal(w.bubble, undefined);
  assert.equal(asks, 2);
  assert.equal(shown.length, 2);
});

test("ProactiveWatcher: an empty answer shows nothing", async () => {
  const w = new ProactiveWatcher({
    settings: () => ON,
    foregroundApp: async () => "Unity",
    idleMs: async () => 2000,
    typing: async () => false,
    frameHash: async () => "x",
    ask: async () => "  ",
    show: () => assert.fail("no bubble"),
    hide: () => {},
    now: () => 0,
  });
  assert.equal(await w.tick(), "empty");
});
