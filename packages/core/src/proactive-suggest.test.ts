import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { shouldSuggest, PROACTIVE_IDLE_MS, PROACTIVE_MIN_INTERVAL_MS, type ProactiveTickInput } from "./proactive-suggest.js";

const base = (over: Partial<ProactiveTickInput> = {}): ProactiveTickInput => ({
  hash: "h1",
  idleMs: PROACTIVE_IDLE_MS + 500,
  typing: false,
  app: "notepad",
  appSettings: [],
  lastShownAt: 0,
  minIntervalMs: PROACTIVE_MIN_INTERVAL_MS,
  idleThresholdMs: PROACTIVE_IDLE_MS,
  lastHash: undefined,
  now: 1_000_000,
  ...over,
});

describe("proactive suggest", () => {
  test("fires when idle past threshold and hash changed", () => {
    assert.equal(shouldSuggest(base()).suggest, true);
  });

  test("silent while typing even if idle enough", () => {
    const d = shouldSuggest(base({ typing: true, idleMs: PROACTIVE_IDLE_MS * 3 }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "typing");
  });

  test("skips when not idle long enough", () => {
    const d = shouldSuggest(base({ idleMs: PROACTIVE_IDLE_MS - 1 }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "not-idle");
  });

  test("skips when hash unchanged since last suggestion", () => {
    const d = shouldSuggest(base({ lastHash: "h1" }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "same-hash");
  });

  test("rate limits within the minimum interval", () => {
    const d = shouldSuggest(base({ lastShownAt: 999_000, now: 999_000 + PROACTIVE_MIN_INTERVAL_MS - 1 }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "rate-limited");
  });

  test("allows again after the interval passes", () => {
    const d = shouldSuggest(base({ lastShownAt: 900_000, now: 900_000 + PROACTIVE_MIN_INTERVAL_MS + 1 }));
    assert.equal(d.suggest, true);
  });

  test("per-app off switch disables suggestions for that app", () => {
    const d = shouldSuggest(base({ app: "Unity", appSettings: [{ app: "unity", enabled: false }] }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "app-off");
  });

  test("per-app setting is case-insensitive", () => {
    const d = shouldSuggest(base({ app: "PHOTOSHOP", appSettings: [{ app: "photoshop", enabled: false }] }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "app-off");
  });

  test("art tool requires extra idle before suggesting", () => {
    // Just at the normal threshold: should NOT fire in an art tool.
    const d = shouldSuggest(base({ app: "photoshop", idleMs: PROACTIVE_IDLE_MS + 500 }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "not-idle");
  });

  test("art tool suggests after the longer idle", () => {
    const d = shouldSuggest(base({ app: "krita", idleMs: PROACTIVE_IDLE_MS + 4500 }));
    assert.equal(d.suggest, true);
  });

  test("no hash means nothing to compare", () => {
    const d = shouldSuggest(base({ hash: undefined }));
    assert.equal(d.suggest, false);
    assert.equal(d.skip, "no-hash");
  });
});