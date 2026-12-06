import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILT_IN, buildSurfaces, itemFromResult, loadSurfaceReaders } from "./surfaces.js";

// The readers (what each tool step made) load on first use in the app; load them before the tests read results.
await loadSurfaceReaders();
import { cardSteps, controlAskMessage, controlFromResult } from "./control-surface.js";

const list = buildSurfaces(BUILT_IN, { parts: [], pluginPages: [] });

test("control surface: registered without a part, phone = view + ask, one lazy card and panel", () => {
  const s = list.find((x) => x.id === "control");
  assert.ok(s, "registered");
  assert.equal(s.phone, "view+ask");
  assert.ok(typeof s.card === "function" && typeof s.panel === "function");
  assert.ok(s.kinds.includes("control"));
});

test("control surface: any successful computer_* step opens the one control item; others and failures do not", () => {
  assert.deepEqual(itemFromResult(list, "computer_click", true, "Pressed"), { surface: "control", kind: "control", id: "live", title: "Computer control" });
  assert.equal(itemFromResult(list, "computer_screenshot", true, "")?.id, "live");
  assert.equal(itemFromResult(list, "computer_click", false, "Denied"), undefined);
  assert.equal(itemFromResult(list, "browser_eval", true, ""), undefined);
  assert.equal(controlFromResult("computer_", true) , undefined);
  assert.equal(controlFromResult("computer_type", true)?.id, "live");
});

test("control surface: a successful browser step with a live view opens the same item; a failed one or a read-only one does not", () => {
  for (const t of ["browser_open", "browser_navigate", "browser_click", "browser_type", "browser_scroll", "browser_screenshot"]) assert.equal(itemFromResult(list, t, true, "")?.id, "live", t);
  assert.deepEqual(itemFromResult(list, "browser_click", true, ""), { surface: "control", kind: "control", id: "live", title: "Computer control" });
  assert.equal(itemFromResult(list, "browser_click", false, "Failed"), undefined);
  for (const t of ["browser_read", "browser_network", "browser_console", "browser_wait", "browser_clicker"]) assert.equal(controlFromResult(t, true), undefined, t);
});

test("controlAskMessage: the question under a one-line note, in Hebrew and English, with the task when there is one", () => {
  assert.equal(controlAskMessage(" מה על המסך? ", true), "על מה שקורה עכשיו במחשב:\n\nמה על המסך?");
  assert.equal(controlAskMessage("Is it stuck?", false, "Install Unreal"), "About what is on the computer now (task: Install Unreal):\n\nIs it stuck?");
});

test("cardSteps: the newest step is now, the three before it newest first; an empty log has none", () => {
  const step = (n: number) => ({ at: String(n), kind: "browser" as const, action: "click", ok: true });
  const log = [1, 2, 3, 4, 5].map(step);
  const r = cardSteps(log);
  assert.equal(r.now?.at, "5");
  assert.deepEqual(r.recent.map((s) => s.at), ["4", "3", "2"]);
  assert.deepEqual(cardSteps([step(1)]).recent, []);
  assert.deepEqual(cardSteps([]), { recent: [] });
});
