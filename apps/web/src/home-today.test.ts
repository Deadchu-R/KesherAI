/** The Home's "Today" block: which rows are today's, and the free time between them (home-today.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeScheduled } from "./chat/scheduled-merge.js";
import { todaySchedule, withFree } from "./home-today.js";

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

test("calendar events: a timed one until it ends, an all-day one only on its days (the end day not included)", () => {
  const e = (id: string, start: string, end: string) => ({ id, title: id, start, end, link: "" });
  const iso = (day: number, hour: number) => new Date(at(day, hour)).toISOString();
  const { today, next } = todaySchedule([], [], now, [e("over", iso(25, 6), iso(25, 7)), e("standup", iso(25, 9), iso(25, 10)), e("holiday", "2026-12-25", "2026-12-26"), e("past", "2026-12-24", "2026-12-25"), e("later", iso(26, 9), iso(26, 10))]);
  assert.deepEqual(today.map((r) => r.title), ["standup", "holiday"]);
  assert.equal(today[1]!.allDay, true);
  assert.equal(next?.title, "later");
});

test("free time: a row for every hole of an hour or more between now and the timed items, none after the last", () => {
  const row = (key: string, hour: number, end?: number) => ({ key, title: key, href: "#/", kind: "event" as const, at: at(25, hour), ...(end ? { end: at(25, end) } : {}) });
  const rows = withFree([row("standup", 9, 10), row("lunch", 13), { key: "s", title: "s", href: "#/study", kind: "study" }], now);
  assert.deepEqual(rows.map((r) => [r.kind, r.at, r.minutes]), [["free", now, 60], ["event", at(25, 9), undefined], ["free", at(25, 10), 180], ["event", at(25, 13), undefined], ["study", undefined, undefined]]);
  assert.deepEqual(withFree([row("soon", 8), row("next", 9)], now).map((r) => r.kind), ["event", "event"]);
});
