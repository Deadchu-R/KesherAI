import assert from "node:assert/strict";
import { test } from "node:test";
import type { GeminiBatchRow } from "@kesher/shared";
import { copiedNextLine, copyButtonLabel, copyRangeLabel, lowPerCopyNote, moreCopiesLabel, nextCopy, markRowsSent, getTicked, nextBlockedReason, pickNextForGemini, liveTicked, quickPickKeys, setTicked, shownRows, slotsLabel, subscribeTicked, ticksWithinLimit, nextPartLabel } from "./gemini-batch-pick.js";

const row = (kind: GeminiBatchRow["kind"], id: string, o: Partial<GeminiBatchRow> = {}): GeminiBatchRow => ({ key: `${kind}:${id}`, kind, id, title: id, category: "3", state: "waiting", chars: 10, ...o });
const rows = [row("design", "a"), row("design", "b", { state: "sent" }), row("research", "7", { category: "0a" }), row("deep", "9"), row("code", "c", { held: true })];

test("quick picks: all, only the waiting, one category, limited to the shown kinds; held rows never", () => {
  assert.deepEqual(quickPickKeys(rows, { scope: "all" }), ["design:a", "research:7", "deep:9"], "what is in progress is never picked again");
  assert.deepEqual(quickPickKeys(rows, { scope: "waiting" }), ["design:a", "research:7", "deep:9"]);
  assert.deepEqual(quickPickKeys(rows, { scope: "category", category: "3" }, ["design"]), ["design:a"]);
  assert.deepEqual(quickPickKeys(rows, { scope: "all" }, ["research", "deep"]), ["research:7", "deep:9"]);
});

test("ticked keys keep the list's order and drop what is gone or held; the filter shows kinds", () => {
  assert.deepEqual(liveTicked(rows, ["deep:9", "zz:1", "design:a", "code:c"]), ["design:a", "deep:9"]);
  assert.deepEqual(shownRows(rows, ["code"]).map((r) => r.key), ["code:c"]);
  assert.equal(shownRows(rows, []).length, 5);
});

const lim = { maxInFlight: 10, perCopy: 4 };

test("copy next: priority category order, then KesherAI#n; regular and deep apart; held and sent skipped", () => {
  const rs = [
    row("research", "20", { category: "" }),
    row("research", "12", { category: "1" }),
    row("research", "15", { category: "0a" }),
    row("research", "11", { category: "1" }),
    row("research", "30", { category: "zz" }),
    row("research", "5", { category: "0a", state: "sent" }),
    row("research", "6", { category: "0a", held: true }),
    row("deep", "1", { category: "0a" }),
  ];
  const p = pickNextForGemini(rs, "research", lim);
  assert.deepEqual(p.keys, ["research:15", "research:11", "research:12", "research:20"], "0a first, then 1 by id, then unmapped by id; max 4");
  assert.equal(p.blocked, undefined);
  assert.deepEqual(pickNextForGemini(rs, "deep", lim).keys, ["deep:1"]);
  assert.deepEqual(pickNextForGemini(rs, "research", lim, ["research:30", "research:5"]).keys, ["research:30", "research:15", "research:11", "research:12"], "the saved order goes first; a sent key in it is skipped");
});

test("copy next: never beyond the in-flight limit or the per-copy count; blocked reasons", () => {
  const waiting = [1, 2, 3, 4, 5].map((n) => row("research", String(n)));
  const sent = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row("deep", `s${n}`, { state: "sent" }));
  const p = pickNextForGemini([...waiting, ...sent], "research", lim);
  assert.equal(p.free, 2);
  assert.deepEqual(p.keys, ["research:1", "research:2"], "only the 2 free slots");
  assert.equal(pickNextForGemini(waiting, "research", { maxInFlight: 10, perCopy: 2 }).keys.length, 2);
  const full = pickNextForGemini([...waiting, ...sent, row("deep", "s9", { state: "sent" }), row("deep", "s10", { state: "sent" })], "research", lim);
  assert.deepEqual([full.keys, full.blocked], [[], "full"]);
  assert.match(nextBlockedReason(full, 10, false), /10 of 10/);
  const none = pickNextForGemini(sent, "research", lim);
  assert.equal(none.blocked, "none");
  assert.equal(nextBlockedReason(none, 10, false), "Nothing waiting to copy");
  assert.match(nextBlockedReason(none, 10, true), /אין מה להעתיק/);
});

test("copy next: the feedback line", () => {
  assert.equal(copiedNextLine(["15", "16", "17", "18"], 6, false), "Copied 4: #15 #16 #17 #18, 6 in flight");
  assert.match(copiedNextLine(["15"], 1, true), /^הועתקו 1: #15/);
});

test("copy button words: one copy and a split one, in both languages", () => {
  assert.equal(copyButtonLabel(1, 1, 5, false), "Copy many for Gemini (5)");
  assert.equal(copyButtonLabel(2, 3, 4, false), "Copy 2 of 3 (4)");
  assert.equal(copyButtonLabel(2, 3, 4, true), "העתקה 2 מתוך 3 (4)");
  assert.match(copyButtonLabel(1, 1, 5, true), /^העתק הכול ל-Gemini/);
});

test("copy labels: 'copy 1 of N: items a-b', the 'more copies' button and the next copy", () => {
  const c = (index: number, n: number, total: number) => ({ index, total, ids: Array.from({ length: n }, (_, i) => `design:${index}-${i}`) });
  const copies = [c(1, 3, 4), c(2, 3, 4), c(3, 3, 4), c(4, 1, 4)];
  assert.equal(copyRangeLabel(copies, 1, false), "Copy 1 of 4: items 1-3");
  assert.equal(copyRangeLabel(copies, 3, false), "Copy 3 of 4: items 7-9");
  assert.equal(copyRangeLabel(copies, 4, false), "Copy 4 of 4: item 10");
  assert.equal(copyRangeLabel(copies, 2, true), "העתקה 2 מתוך 4: פריטים 4-6");
  assert.equal(copyRangeLabel([c(1, 10, 1)], 1, false), "Copy 1 of 1: items 1-10");
  assert.equal(moreCopiesLabel(3, false), "3 more copies");
  assert.equal(moreCopiesLabel(1, false), "1 more copy");
  assert.equal(moreCopiesLabel(2, true), "עוד 2 העתקות");
  assert.equal(nextCopy(copies, [1, 2])?.index, 3);
  assert.equal(nextCopy(copies, [1, 2, 3, 4]), undefined);
});

test("a saved 'Most per copy' below 10 is said plainly, with how the selection splits", () => {
  assert.equal(lowPerCopyNote(10, 10, false), "");
  assert.equal(lowPerCopyNote(12, 10, true), "");
  assert.equal(lowPerCopyNote(3, 10, false), '"Most per copy" is set to 3. The 10 picked go in 4 copies.');
  assert.equal(lowPerCopyNote(3, 2, false), '"Most per copy" is set to 3.');
  assert.match(lowPerCopyNote(3, 10, true), /מוגדר ל-3\. 10 שנבחרו יתחלקו ל-4 העתקות\./);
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

test("the limit: select-all is cut to the free slots, items in progress cost none, and the slots line is worded", () => {
  const all = [row("design", "a"), row("design", "b"), row("research", "7"), row("deep", "9", { state: "sent" }), row("code", "c", { state: "sent" })];
  assert.deepEqual(ticksWithinLimit(["design:a", "design:b", "research:7"], all, 4), { keys: ["design:a", "design:b"], over: 1, free: 2 });
  assert.deepEqual(ticksWithinLimit(["design:a", "deep:9"], all, 2), { keys: ["deep:9"], over: 1, free: 0 }, "no free slot: only what is already in progress");
  assert.deepEqual(ticksWithinLimit(["design:a"], all, 10), { keys: ["design:a"], over: 0, free: 8 });
  assert.equal(slotsLabel(3, 10, false), "3 of 10 slots used");
  assert.equal(slotsLabel(3, 10, true), "3 מתוך 10 מקומות תפוסים");
});

test("markRowsSent: right after a copy exactly the copied waiting rows move to in progress and the counters follow", () => {
  const list = { rows, used: 1, kinds: { design: 1, research: 1, deep: 1, code: 1 }, categories: [{ id: "3", count: 3 }, { id: "0a", count: 1 }] };
  const at = "2026-12-06T10:00:00.000Z";
  const l = markRowsSent(list, ["design:a", "research:7", "design:b", "design:nope"], at);
  assert.deepEqual(l.rows.map((r) => [r.key, r.state]), [["deep:9", "waiting"], ["code:c", "waiting"], ["design:a", "sent"], ["research:7", "sent"], ["design:b", "sent"]]);
  assert.equal(l.rows.find((r) => r.key === "design:a")!.sentAt, at);
  assert.equal(l.rows.find((r) => r.key === "design:b")!.sentAt, undefined, "an item already in progress keeps its own time");
  assert.deepEqual([l.used, l.kinds, l.categories], [3, { design: 0, research: 0, deep: 1, code: 1 }, [{ id: "3", count: 2 }]]);
  assert.equal(markRowsSent(list, ["design:b"], at), list, "nothing waiting was copied: unchanged");
});

test("nextPartLabel: names the next part of a split batch; empty when none is left", () => {
  assert.equal(nextPartLabel([{ index: 2, total: 3 }, { index: 3, total: 3 }], false), "Copy the next part (2 of 3)");
  assert.equal(nextPartLabel([{ index: 3, total: 3 }], true), "העתק את החלק הבא (3 מתוך 3)");
  assert.equal(nextPartLabel([], false), "");
});
