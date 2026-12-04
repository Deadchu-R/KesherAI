import { test } from "node:test";
import assert from "node:assert/strict";
import { gateEntry, gateMatches, sections, type PickGroup } from "./gate-pick";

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

test("gateMatches: kept with no query, by its model name or its words; dropped otherwise", () => {
  const v = { available: true, status: { model: "Qwen3.5-2B", state: "ready" as const } };
  assert.equal(gateMatches("", v), true);
  assert.equal(gateMatches("  ", undefined), true);
  assert.equal(gateMatches("qwen", v), true);
  assert.equal(gateMatches("CPU", undefined), true);
  assert.equal(gateMatches("מעבד", undefined), true);
  assert.equal(gateMatches("gpt", v), false);
});

test("sections: this computer first (local, then servers), then providers; empty sections left out", () => {
  const g = (key: string, where: PickGroup["where"]): PickGroup => ({ key, label: key, where, models: [] });
  const s = sections([g("OpenAI", "cloud"), g("Ollama", "server"), g("Anthropic", "cloud"), g("Kesher", "local"), g("LM Studio", "server")]);
  assert.deepEqual(s.map((x) => x.id), ["computer", "providers"]);
  assert.deepEqual(s[0]!.groups.map((x) => x.key), ["Kesher", "LM Studio", "Ollama"]);
  assert.deepEqual(s[1]!.groups.map((x) => x.key), ["Anthropic", "OpenAI"]);
  assert.deepEqual(sections([g("OpenAI", "cloud")]).map((x) => x.id), ["providers"]);
  assert.deepEqual(sections([]), []);
});
