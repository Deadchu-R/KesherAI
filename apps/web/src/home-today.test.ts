/** The Home's "Today" block: which rows are today's, and the blocks' order by need (home-today.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeScheduled } from "./chat/scheduled-merge.js";
import { byNeed, todaySchedule } from "./home-today.js";

const now = new Date(2026, 11, 25, 8, 0).getTime();
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const task = (id: string, due: number, paused = false) => ({ id, convId: "c", convTitle: "", name: id, when: "daily 09:00", due, paused });

test("today holds what is due until midnight by the hour, late ones too, and the study steps dated today", () => {
  const rows = mergeScheduled([task("noon", at(25, 12)), task("late", at(24, 9)), task("off", at(25, 10), true), task("tomorrow", at(26, 9))], [], "all", [{ id: "p", convId: "", convTitle: "", title: "render", afterFree: true }]);
  const plans = [{ id: "s", title: "Exam", steps: [{ title: "read", date: "2026-12-25", minutes: 30 }, { title: "done", date: "2026-12-25", minutes: 5, done: true }, { title: "other", date: "2026-12-26", minutes: 5 }] }];
  const { today, next } = todaySchedule(rows, plans, now);
  assert.deepEqual(today.map((r) => r.title), ["late", "noon", "render", "read"]);
  assert.equal(today[2]!.at, undefined);
  assert.equal(next?.title, "tomorrow");
});

test("blocks with something in them come first and keep their order", () => {
  assert.deepEqual(byNeed([{ count: 0, id: "needs" }, { count: 2, id: "today" }, { count: 9, id: "running" }]).map((b) => b.id), ["today", "running", "needs"]);
});
