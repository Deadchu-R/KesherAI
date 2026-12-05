import assert from "node:assert/strict";
import { test } from "node:test";
import type { GeminiBatchRow } from "@kesher/shared";
import { copyButtonLabel, getTicked, liveTicked, quickPickKeys, setTicked, shownRows, subscribeTicked } from "./gemini-batch-pick.js";

const row = (kind: GeminiBatchRow["kind"], id: string, o: Partial<GeminiBatchRow> = {}): GeminiBatchRow => ({ key: `${kind}:${id}`, kind, id, title: id, category: "3", state: "waiting", chars: 10, ...o });
const rows = [row("design", "a"), row("design", "b", { state: "asked" }), row("research", "7", { category: "0a" }), row("deep", "9"), row("code", "c", { held: true })];

test("quick picks: all, only the waiting, one category, limited to the shown kinds; held rows never", () => {
  assert.deepEqual(quickPickKeys(rows, { scope: "all" }), ["design:a", "design:b", "research:7", "deep:9"]);
  assert.deepEqual(quickPickKeys(rows, { scope: "waiting" }), ["design:a", "research:7", "deep:9"]);
  assert.deepEqual(quickPickKeys(rows, { scope: "category", category: "3" }, ["design"]), ["design:a", "design:b"]);
  assert.deepEqual(quickPickKeys(rows, { scope: "all" }, ["research", "deep"]), ["research:7", "deep:9"]);
});

test("ticked keys keep the list's order and drop what is gone or held; the filter shows kinds", () => {
  assert.deepEqual(liveTicked(rows, ["deep:9", "zz:1", "design:a", "code:c"]), ["design:a", "deep:9"]);
  assert.deepEqual(shownRows(rows, ["code"]).map((r) => r.key), ["code:c"]);
  assert.equal(shownRows(rows, []).length, 5);
});

test("copy button words: one copy and a split one, in both languages", () => {
  assert.equal(copyButtonLabel(1, 1, 5, false), "Copy many for Gemini (5)");
  assert.equal(copyButtonLabel(2, 3, 4, false), "Copy 2 of 3 (4)");
  assert.equal(copyButtonLabel(2, 3, 4, true), "העתקה 2 מתוך 3 (4)");
  assert.match(copyButtonLabel(1, 1, 5, true), /^העתק הכול ל-Gemini/);
});

test("the shared selection is one list for every tab and tells its listeners", () => {
  let n = 0;
  const off = subscribeTicked(() => n++);
  setTicked(["design:a", "design:a", "research:7"]);
  assert.deepEqual(getTicked(), ["design:a", "research:7"]);
  off();
  setTicked([]);
  assert.equal(n, 1);
});
