import { test } from "node:test";
import assert from "node:assert/strict";
import { needReason } from "./needs-you.js";
import { openWorkItems, sizePace, workRollup } from "./work-estimate.js";

const next = (text: string) => needReason({ status: "next", text }, false);

test("each need has its reason", () => {
  assert.equal(next("Needs a Google account for the store"), "login");
  assert.equal(next("Design board waits for approval"), "approval");
  assert.equal(next("The colour is Roee's choice"), "decision");
  assert.equal(next("Built, no live check yet"), "pc");
  assert.equal(needReason({ status: "roee", text: "Buy a domain" }, false), "decision");
  assert.equal(needReason({ status: "doing", text: "Search moved into the service; tests pass" }, true), undefined);
});

test("a description of sign-in or approval screens is not a need", () => {
  assert.equal(needReason({ status: "doing", text: "The take-over pause covers sign-in pages and approval cards" }, true), undefined);
});

test("the list splits, and the count is the needs-you half", () => {
  const items = openWorkItems(["## cat 3", "- ⬜ [S] Add the export button to the page", "- 🟨 Phone switch, no phone check yet", "- 🟨 Search moved into the service; tests pass"].join("\n"));
  const done = { id: "r-20261225-1", status: "done", goal: items[0]!.id };
  const approval = { id: "r-20261225-2", status: "needs-approval", title: "Install a library", category: "3" };
  const x = workRollup(items, [done, approval], sizePace([]), 0);
  assert.deepEqual(x.needs.needsYou.map((e) => e.why).sort(), ["approval", "pc"]);
  assert.deepEqual(x.needs.built.map((e) => e.id).sort(), [items[0]!.id, items[2]!.id].sort());
  assert.equal(x.total.waiting, 2);
  assert.equal(x.total.estMinutes, 0);
});

test("a held task asks for approval once", () => {
  const items = openWorkItems("- ⬜ [S] Add the export button to the page");
  const held = { id: "r-20261225-3", status: "failed", title: "Export", goal: items[0]!.id, waitsForOwner: true };
  const x = workRollup(items, [held], sizePace([]), 0);
  assert.deepEqual(x.needs.needsYou.map((e) => [e.id, e.why]), [[held.id, "approval"]]);
  assert.equal(x.total.waiting, 1);
});
