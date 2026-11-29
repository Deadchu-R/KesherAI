import { test } from "node:test";
import assert from "node:assert/strict";
import { gateEntry } from "./gate-pick";

test("picker entry: loaded, loading and paused show the model and can be chosen", () => {
  for (const [state, want] of [["ready", "loaded"], ["busy", "loaded"], ["unloaded", "loading"], ["paused", "paused"]] as const) {
    const e = gateEntry({ available: true, status: { model: "Qwen3.5-2B", state } });
    assert.deepEqual([e.usable, e.state, e.model], [true, want, "Qwen3.5-2B"], state);
  }
});

test("picker entry: no small model, a pool that is off, or no answer yet explains instead of failing", () => {
  for (const v of [undefined, { available: false }, { available: true, status: { state: "none" as const } }]) {
    const e = gateEntry(v);
    assert.deepEqual([e.usable, e.state], [false, "none"]);
    assert.match(e.line.en, /Settings › Computer/);
    assert.match(e.line.he, /הגדרות/);
  }
});
