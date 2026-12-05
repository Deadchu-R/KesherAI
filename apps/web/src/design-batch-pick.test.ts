import assert from "node:assert/strict";
import { test } from "node:test";
import type { DesignBatchRow } from "@kesher/shared";
import { copyButtonLabel, liveTicked, quickPickIds } from "./design-batch-pick.js";

const row = (id: string, o: Partial<DesignBatchRow> = {}): DesignBatchRow => ({ id, screen: id, category: "3", state: "waiting", chars: 10, ...o });
const rows = [row("a"), row("b", { state: "asked" }), row("c", { category: "0a" }), row("d", { held: true })];

test("quick picks: all, only the waiting, one category; held rows never", () => {
  assert.deepEqual(quickPickIds(rows, { scope: "all" }), ["a", "b", "c"]);
  assert.deepEqual(quickPickIds(rows, { scope: "waiting" }), ["a", "c"]);
  assert.deepEqual(quickPickIds(rows, { scope: "category", category: "3" }), ["a", "b"]);
});

test("ticked ids keep the list's order and drop what is gone or held", () => {
  assert.deepEqual(liveTicked(rows, ["c", "zz", "a", "d"]), ["a", "c"]);
});

test("copy button words: one copy and a split one, in both languages", () => {
  assert.equal(copyButtonLabel(1, 1, 5, false), "Copy all for Gemini (5)");
  assert.equal(copyButtonLabel(2, 3, 4, false), "Copy 2 of 3 (4)");
  assert.equal(copyButtonLabel(2, 3, 4, true), "העתקה 2 מתוך 3 (4)");
  assert.match(copyButtonLabel(1, 1, 5, true), /^העתק הכול ל-Gemini/);
});
