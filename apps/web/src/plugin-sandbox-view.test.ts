import { test } from "node:test";
import assert from "node:assert/strict";
import { networkWords, sandboxBadge, sandboxFromResult, SANDBOX_DATA_KIND } from "./plugin-sandbox-view.js";
import { BUILT_IN } from "./surfaces.js";

test("badge: sandboxed is good, every other state is a visible warning with a reason in both languages", () => {
  assert.equal(sandboxBadge({ state: "none", network: false }), undefined);
  assert.equal(sandboxBadge({ state: "on", tool: "bwrap", network: false })?.tone, "good");
  for (const state of ["off", "no-tool", "unsupported-os"] as const) {
    const b = sandboxBadge({ state, network: false })!;
    assert.equal(b.tone, "warn");
    assert.deepEqual([b.en, b.he], ["Not sandboxed", "לא בארגז חול"]);
    assert.ok(b.whyEn.length > 10 && /[֐-׿]/.test(b.whyHe));
  }
  assert.match(sandboxBadge({ state: "unsupported-os", network: false })!.whyEn, /Windows/);
  assert.match(sandboxBadge({ state: "on", tool: "bwrap", network: false }, "extension")!.whyEn, /extension.s server/);
});

test("network words", () => {
  assert.equal(networkWords(false).en, "Network blocked");
  assert.equal(networkWords(true).en, "Network allowed");
});

test("plugin_sandbox_status opens the surface (own successful step with a read time only)", () => {
  const ok = sandboxFromResult("plugin_sandbox_status", true, { surface: { kind: SANDBOX_DATA_KIND, data: { at: 5 } } });
  assert.deepEqual(ok, { kind: "plugin-sandbox", id: "plugin-sandbox-5", title: "Plugin sandbox", data: '{"at":5}' });
  assert.equal(sandboxFromResult("plugin_sandbox_status", false, { surface: { kind: SANDBOX_DATA_KIND, data: { at: 5 } } }), undefined);
  assert.equal(sandboxFromResult("companion_status", true, { surface: { kind: SANDBOX_DATA_KIND, data: { at: 5 } } }), undefined);
  assert.equal(sandboxFromResult("plugin_sandbox_status", true, { surface: { kind: SANDBOX_DATA_KIND, data: { at: "x" } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "plugin-sandbox")!;
  assert.deepEqual([s.kinds, s.tools, s.phone], [["plugin-sandbox"], ["plugin_sandbox_status"], "view+ask"]);
});
