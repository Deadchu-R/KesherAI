import { test } from "node:test";
import assert from "node:assert/strict";
import { actionText, exclusionText, logLine, orderLine, pausingGames, rankSlots, scoreText, whyRows } from "./dispatch-view";

test("exclusionText: known reasons in Hebrew, unknown ones stay English (ltr)", () => {
  assert.deepEqual(exclusionText("antigravity has no quota now", true), { text: "אין מכסה עכשיו", ltr: false });
  assert.deepEqual(exclusionText("Claude is never picked automatically", true), { text: "לא נבחר אוטומטית", ltr: false });
  assert.deepEqual(exclusionText("local does not take research tasks", true), { text: "לא לוקח משימות מחקר", ltr: false });
  assert.deepEqual(exclusionText("something new", true), { text: "something new", ltr: true });
  assert.deepEqual(exclusionText("antigravity has no quota now", false), { text: "antigravity has no quota now", ltr: false });
});

test("whyRows: the top pick first with its score, then each excluded agent once", () => {
  const rows = whyRows({ cls: "research", top: "ghostcli", score: 0.912, picks: 3, excluded: [{ executor: "claude", why: "Claude is never picked automatically" }, { executor: "antigravity", why: "antigravity has no quota now" }, { executor: "claude", why: "again" }, { executor: "ghostcli", why: "dup of top" }] }, false);
  assert.deepEqual(rows.map((r) => [r.executor, r.kind]), [["ghostcli", "picked"], ["claude", "out"], ["antigravity", "out"]]);
  assert.equal(rows[0]!.note, "0.91 · picked");
  assert.equal(whyRows({ cls: "code", picks: 0, excluded: [] }, true).length, 0);
});

test("scoreText and orderLine", () => {
  assert.equal(scoreText(undefined), "–");
  assert.equal(scoreText(Number.NaN), "–");
  assert.equal(scoreText(1), "1.00");
  const o = { rank: 2, reason: { he: "שני: דחוף", en: "Second: urgent" } };
  assert.equal(orderLine(o, true), "שני: דחוף");
  assert.equal(orderLine(o, false), "Second: urgent");
  assert.equal(orderLine(undefined, true), undefined);
  assert.equal(orderLine({ rank: 1, reason: { he: " ", en: "" } }, true), undefined);
});

test("pausingGames reads the busy state's game reason only", () => {
  assert.deepEqual(pausingGames({ free: false, reasons: ["editor: Unreal", "game: Slay the Spire 2, Hades"] }), ["Slay the Spire 2", "Hades"]);
  assert.deepEqual(pausingGames({ free: false, reasons: ["gpu: 95%"] }), []);
  assert.deepEqual(pausingGames(undefined), []);
});

test("rankSlots sorts only the ranked rows, inside their own places", () => {
  const rows = [{ id: "run" }, { id: "b", order: { rank: 2 } }, { id: "ended" }, { id: "a", order: { rank: 1 } }];
  assert.deepEqual(rankSlots(rows).map((r) => r.id), ["run", "a", "ended", "b"]);
  assert.deepEqual(rows.map((r) => r.id), ["run", "b", "ended", "a"], "the input is not changed");
});

test("actionText names every proposal op in both languages", () => {
  assert.equal(actionText({ op: "assign", taskId: "t1", title: "Research", to: "ghostcli" }, false), "\"Research\" → GhostCLI");
  assert.equal(actionText({ op: "add", title: "New", executor: "auto" }, true), "משימה חדשה: \"New\" ← אוטומטי");
  assert.equal(actionText({ op: "split", taskId: "t1", title: "Big", parts: [{ title: "a" }, { title: "b" }], executor: "local" }, false), "Split \"Big\" into 2 parts → Local model");
  assert.equal(actionText({ op: "skip", taskId: "t1", title: "X" }, false), "Skip: \"X\"");
  assert.equal(actionText({ op: "queue", taskId: "t1", title: "X" }, true), "להוסיף לתור: \"X\"");
});

test("logLine: the executor's name and what happened", () => {
  const r = { at: 0, what: "assign" as const, id: "t-1", executor: "local" as const, score: 0.5, reason: "small task", excluded: [] };
  assert.deepEqual(logLine(r, false), { name: "Local model", what: "went to", reason: "small task", ltr: false });
  assert.equal(logLine({ ...r, what: "order" }, true).ltr, true);
  assert.deepEqual(logLine({ ...r, reasonHe: "משימה קטנה" }, true).reason, "משימה קטנה");
});
