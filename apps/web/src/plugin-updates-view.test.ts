import { test } from "node:test";
import assert from "node:assert/strict";
import { lastPassWords, updatesFromResult, UPDATES_DATA_KIND } from "./plugin-updates-view.js";
import { BUILT_IN } from "./surfaces.js";

test("the last pass is told in both languages", () => {
  assert.match(lastPassWords(null).en, /Not checked/);
  assert.match(lastPassWords(null).he, /[֐-׿]/);
  const ok = lastPassWords({ at: 1, refreshed: [], updated: [], failed: [] });
  assert.equal(ok.en, "Everything is up to date");
  const mix = lastPassWords({ at: 1, refreshed: [], updated: ["a", "b"], failed: [{ name: "c", reason: "x" }] });
  assert.equal(mix.en, "2 updated: a, b; 1 failed");
  assert.match(mix.he, /עודכנו 2/);
});

test("the tool's result opens the plugin-updates surface; anything else does not", () => {
  const ok = updatesFromResult("plugin_update_status", true, { surface: { kind: UPDATES_DATA_KIND, data: { at: 5 } } });
  assert.deepEqual(ok, { kind: "plugin-updates", id: "plugin-updates-5", title: "Plugin updates", data: '{"at":5}' });
  assert.equal(updatesFromResult("plugin_update_status", false, { surface: { kind: UPDATES_DATA_KIND, data: { at: 5 } } }), undefined);
  assert.equal(updatesFromResult("plugin_sandbox_status", true, { surface: { kind: UPDATES_DATA_KIND, data: { at: 5 } } }), undefined);
  assert.equal(updatesFromResult("plugin_update_status", true, { surface: { kind: UPDATES_DATA_KIND, data: { at: "x" } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "plugin-updates")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["plugin-updates"], ["plugin_update_status"], "view+ask"]);
});
