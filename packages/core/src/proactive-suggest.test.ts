import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  IDLE_MS,
  RATE_LIMIT_MS,
  INITIAL_STATE,
  SUGGEST_DEFAULTS,
  suggestTick,
  recordInput,
  setTyping,
  isAppDisabled,
  type SuggestState,
  type SuggestSettings,
} from "./proactive-suggest.js";

const base: SuggestSettings = { ...SUGGEST_DEFAULTS };

describe("proactive-suggest", () => {
  it("skips when disabled", () => {
    const { result } = suggestTick(INITIAL_STATE, {
      now: 10_000,
      hash: "abc",
      app: "notepad",
      settings: { enabled: false, disabledApps: [] },
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "disabled");
  });

  it("skips while typing", () => {
    const st = setTyping(INITIAL_STATE, true);
    const { result } = suggestTick(st, {
      now: 10_000,
      hash: "abc",
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "typing");
  });

  it("skips when no hash is provided", () => {
    const { result } = suggestTick(INITIAL_STATE, {
      now: 10_000,
      hash: undefined,
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "no-hash");
  });

  it("skips when not idle long enough", () => {
    const st: SuggestState = { ...INITIAL_STATE, lastInputAt: 9_000 };
    const { result } = suggestTick(st, {
      now: 9_000 + IDLE_MS - 1,
      hash: "abc",
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "not-idle");
  });

  it("suggests after idle and a new hash", () => {
    const st: SuggestState = { ...INITIAL_STATE, lastInputAt: 0 };
    const { result, next } = suggestTick(st, {
      now: IDLE_MS + 1,
      hash: "abc",
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "suggest");
    if (result.kind === "suggest") assert.equal(result.hash, "abc");
    assert.equal(next.lastHash, "abc");
    assert.equal(next.lastSuggestAt, IDLE_MS + 1);
  });

  it("skips when the hash did not change", () => {
    const st: SuggestState = { ...INITIAL_STATE, lastInputAt: 0, lastHash: "abc" };
    const { result } = suggestTick(st, {
      now: IDLE_MS + 1,
      hash: "abc",
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "same-hash");
  });

  it("rate-limits suggestions", () => {
    const st: SuggestState = {
      ...INITIAL_STATE,
      lastInputAt: 0,
      lastHash: "old",
      lastSuggestAt: 1_000,
    };
    const { result } = suggestTick(st, {
      now: 1_000 + RATE_LIMIT_MS - 1,
      hash: "new",
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "rate-limited");
  });

  it("allows a suggestion after the rate limit window", () => {
    const st: SuggestState = {
      ...INITIAL_STATE,
      lastInputAt: 0,
      lastHash: "old",
      lastSuggestAt: 1_000,
    };
    const { result } = suggestTick(st, {
      now: 1_000 + RATE_LIMIT_MS,
      hash: "new",
      app: "notepad",
      settings: base,
    });
    assert.equal(result.kind, "suggest");
  });

  it("skips apps in the disabled list", () => {
    const st: SuggestState = { ...INITIAL_STATE, lastInputAt: 0 };
    const { result } = suggestTick(st, {
      now: IDLE_MS + 1,
      hash: "abc",
      app: "mytool.exe",
      settings: { enabled: true, disabledApps: ["mytool"] },
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "app-disabled");
  });

  it("silences art apps by default", () => {
    const st: SuggestState = { ...INITIAL_STATE, lastInputAt: 0 };
    const { result } = suggestTick(st, {
      now: IDLE_MS + 1,
      hash: "abc",
      app: "Photoshop",
      settings: base,
    });
    assert.equal(result.kind, "skip");
    if (result.kind === "skip") assert.equal(result.reason, "app-disabled");
  });

  it("recordInput resets idle timer and clears typing", () => {
    let st = setTyping(INITIAL_STATE, true);
    st = recordInput(st, 5_000);
    assert.equal(st.lastInputAt, 5_000);
    assert.equal(st.typing, false);
  });

  it("isAppDisabled matches case-insensitively and strips .exe", () => {
    assert.equal(isAppDisabled("MyTool.EXE", ["mytool"]), true);
    assert.equal(isAppDisabled("notepad", ["mytool"]), false);
    assert.equal(isAppDisabled("blender", []), true);
  });
});