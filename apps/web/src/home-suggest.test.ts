/** The Home's yes/no suggestion (home-suggest.ts) and which start-screen parts show by default. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeSectionSet, homeSectionShown } from "@kesher/shared";
import { recordUse, suggestion, type Uses } from "./home-suggest.js";

const at = (day: number, hour = 9) => new Date(2026, 11, day, hour).getTime();
const habit = (days: number[], id = "study") => days.reduce<Uses>((u, d) => recordUse(u, id, at(d)), {});

test("a block used on three days at this time of day is offered; a day counts once", () => {
  const shown = ["needs", "study"];
  assert.equal(suggestion(habit([20, 21]), shown, [], at(22)), undefined);
  assert.equal(suggestion(habit([20, 21, 21]), shown, [], at(22)), undefined);
  assert.equal(suggestion(habit([20, 21, 22]), shown, [], at(22)), "study");
});

test("not offered at another time of day, when it is already first, after a no, or for an old habit", () => {
  const uses = habit([20, 21, 22]);
  assert.equal(suggestion(uses, ["needs", "study"], [], at(22, 20)), undefined);
  assert.equal(suggestion(uses, ["study", "needs"], [], at(22)), undefined);
  assert.equal(suggestion(uses, ["needs", "study"], ["study"], at(22)), undefined);
  assert.equal(suggestion(uses, ["needs", "study"], [], at(31)), undefined);
});

test("ideas show by default; recent chats and pinned tools only when added, or named by an older saved order", () => {
  assert.deepEqual([homeSectionShown({}, "ideas"), homeSectionShown({}, "recent"), homeSectionShown({}, "pins")], [true, false, false]);
  assert.equal(homeSectionShown({ homeOrder: ["pins", "ideas", "recent"] }, "recent"), true);
  const added = homeSectionSet({}, "recent", true);
  assert.equal(homeSectionShown(added, "recent"), true);
  assert.equal(homeSectionShown({ ...added, ...homeSectionSet(added, "recent", false) }, "recent"), false);
});
