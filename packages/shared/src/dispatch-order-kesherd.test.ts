/**
 * The line order is written twice: {@link lineOrder} here and `line_order` in apps/kesherd (docs/KESHERD.md). The cases
 * in line-order-cases.json hold what the TypeScript answers; kesherd's `cargo test` reads the same file. After a change
 * to the order, write it again with `UPDATE_FIXTURES=1` and change the Rust with it.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { lineOrder, type LineInput } from "./dispatch-order.js";
import { TASK_CATEGORIES } from "./task-category.js";

const FILE = new URL("../../../apps/kesherd/crates/kesher-core/src/line-order-cases.json", import.meta.url);

/** The same random lines on every run: few values per key, so ties reach the later keys. */
function cases(): LineInput[][] {
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const ids = ["t-20261128", "t-20260230", "t-20261301", "t-20260000", "r-20261201", "x-2026112", "12026112806", "plain", "משימה-20261128"];
  const task = (i: number): LineInput => ({
    id: `${ids[next(ids.length)]}-${i}`,
    ...(next(3) ? { category: TASK_CATEGORIES[next(4)]! } : {}),
    ...(next(5) === 0 ? { guessed: true } : {}),
    ...(next(6) === 0 ? { tapped: true } : {}),
    ...(next(5) === 0 ? { urgent: true } : {}),
    ...(next(4) === 0 ? { rank: 1 + next(3) } : {}),
    ...(next(4) === 0 ? { addedAt: Date.UTC(2026, 10, 27 + next(5)) } : {}),
  });
  const random = Array.from({ length: 40 }, () => Array.from({ length: 2 + next(9) }, (_, i) => task(i)));
  // Every category once, backwards, so the Rust copy of the list is checked.
  return [[...TASK_CATEGORIES].reverse().map((category, i): LineInput => ({ id: `c-${i}`, category })), ...random];
}

test("the cases kesherd is checked against are what lineOrder answers", () => {
  const text = `[\n${cases().map((tasks) => JSON.stringify({ tasks, order: lineOrder(tasks).map((t) => t.id) })).join(",\n")}\n]\n`;
  if (process.env.UPDATE_FIXTURES) writeFileSync(FILE, text);
  assert.equal(readFileSync(FILE, "utf8").replace(/\r\n/g, "\n"), text);
});
