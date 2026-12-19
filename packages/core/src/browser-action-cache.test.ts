import { test } from "node:test";
import assert from "node:assert/strict";
import { ActionCache, fillVars, healRef, templatize } from "./browser-action-cache.js";

test("action cache: %var% templates; a run is replayed with new values and no model", () => {
  assert.equal(templatize("search for red shoes", { query: "red shoes" }), "search for %query%");
  assert.equal(fillVars("search for %query%", { query: "hats" }), "search for hats");
  assert.equal(fillVars("search for %query%", {}), undefined, "a missing value is not guessed");
  const c = new ActionCache();
  const ok = c.record("shop.example", "search for red shoes", [
    { tool: "browser_type", args: { ref: "e4", text: "red shoes", submit: true }, label: 'searchbox "Search"' },
    { tool: "browser_click", args: { ref: "e9" }, label: 'link "First result"' },
  ], { query: "red shoes" });
  assert.equal(ok, true);
  assert.deepEqual(c.toJSON()[0]!.steps[0]!.args, { ref: "e4", text: "%query%", submit: true }, "the value itself is not kept");
  const steps = c.replay("shop.example", "search for %query%", { query: "hats" });
  assert.deepEqual(steps?.[0]?.args, { ref: "e4", text: "hats", submit: true });
  assert.ok(c.replay("SHOP.example", "Search for  hats", { query: "hats" }), "plain words with the value find it too");
  assert.equal(c.replay("other.example", "search for %query%", { query: "x" }), undefined);
  c.forget("shop.example", "search for %query%");
  assert.equal(c.replay("shop.example", "search for %query%", { query: "x" }), undefined);
});

test("action cache: secret fields, scripts and uploads are never cached; old entries go first", () => {
  const c = new ActionCache([], 1);
  assert.equal(c.record("a.example", "sign in", [{ tool: "browser_type", args: { ref: "e2", text: "x" }, label: 'textbox "Password"' }]), false);
  assert.equal(c.record("a.example", "run", [{ tool: "browser_eval", args: { js: "1" } }]), false);
  c.record("a.example", "one", [{ tool: "browser_click", args: { ref: "e1" } }], {}, 1);
  c.record("a.example", "two", [{ tool: "browser_click", args: { ref: "e1" } }], {}, 2);
  assert.deepEqual(c.toJSON().map((e) => e.task), ["two"]);
});

test("action cache: self-healing finds the element's new ref by its label", () => {
  const snap = 'Shop\nhttps://shop.example/\n\n- heading "Shop"\n- searchbox "Search" [ref=e7]\n- button "Go" [ref=e8]\n- link "More" [ref=e9]\n- link "More" [ref=e10]';
  assert.equal(healRef(snap, 'searchbox "Search"'), "e7");
  assert.equal(healRef(snap, 'button "Gone"'), undefined);
  assert.equal(healRef(snap, 'link "More"'), undefined, "two elements with the label: not a guess");
});
