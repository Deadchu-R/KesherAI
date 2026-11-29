import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRepeat, filterCounts, fromLocalInput, mergeScheduled, parseRepeat, relativeParts, rowBase, toLocalInput, type PlanItem, type TaskItem, type TimerItem } from "./scheduled-merge";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const task = (id: string, when: string, due: number, over: Partial<TaskItem> = {}): TaskItem => ({ id, convId: "c1", convTitle: "Chat", name: `Task ${id}`, when, due, ...over });
const timer = (id: string, due: number, over: Partial<TimerItem> = {}): TimerItem => ({ id, convId: "c2", convTitle: "Other", prompt: `Check ${id}\nsecond line`, due, ...over });

const TASKS = [
  task("a", "daily 08:30", NOW + 5 * 3_600_000),
  task("b", "every 6 hours", NOW + 1 * 3_600_000, { paused: true }),
  task("c", "2026-12-01T09:00", NOW + 30 * 3_600_000),
];
const TIMERS = [timer("x", NOW + 10 * 60_000), timer("y", NOW + 20 * 3_600_000, { kind: "checkback" }), timer("z", NOW + 99, { kind: "scheduled" })];

test("the merged list is in time order, paused tasks last, and a scheduled task echoed by /api/timers is not doubled", () => {
  assert.deepEqual(mergeScheduled(TASKS, TIMERS).map((r) => r.key), ["timer:x", "task:a", "timer:y", "task:c", "task:b"]);
  const x = mergeScheduled(TASKS, TIMERS)[0]!;
  assert.equal(x.title, "Check x", "a timer is titled by its first line");
  assert.equal(x.source, "timer");
});

test("the filters: repeating, one-time (timers and one-date tasks), paused, with counts", () => {
  assert.deepEqual(mergeScheduled(TASKS, TIMERS, "repeating").map((r) => r.id), ["a", "b"]);
  assert.deepEqual(mergeScheduled(TASKS, TIMERS, "once").map((r) => r.id), ["x", "y", "c"]);
  assert.deepEqual(mergeScheduled(TASKS, TIMERS, "paused").map((r) => r.id), ["b"]);
  assert.deepEqual(filterCounts(TASKS, TIMERS), { all: 5, repeating: 2, once: 3, paused: 1 });
  assert.equal(mergeScheduled(TASKS, TIMERS).find((r) => r.id === "y")!.checkback, true);
  assert.deepEqual(mergeScheduled([], []), []);
});

test("the repeat editor reads and writes the server's grammar", () => {
  assert.deepEqual(parseRepeat("weekly tue 18:15"), { kind: "weekly", day: "tue", time: "18:15", hours: 6 });
  assert.equal(parseRepeat("every 12 hours")!.hours, 12);
  assert.equal(parseRepeat("2026-12-01T09:00"), undefined);
  assert.deepEqual(buildRepeat({ kind: "weekdays", time: "09:05", day: "mon", hours: 6 }), { when: "weekdays 09:05" });
  assert.deepEqual(buildRepeat({ kind: "weekly", time: "18:00", day: "fri", hours: 6 }), { when: "weekly fri 18:00" });
  assert.deepEqual(buildRepeat({ kind: "every", time: "", day: "mon", hours: 24 }), { when: "every 24 hours" });
  assert.deepEqual(buildRepeat({ kind: "every", time: "", day: "mon", hours: 0 }), { error: "hours" });
  assert.deepEqual(buildRepeat({ kind: "every", time: "", day: "mon", hours: 169 }), { error: "hours" });
  assert.deepEqual(buildRepeat({ kind: "daily", time: "24:00", day: "mon", hours: 6 }), { error: "time" });
  assert.deepEqual(buildRepeat({ kind: "daily", time: "", day: "mon", hours: 6 }), { error: "time" });
});

test("a picked date and time: refused when invalid or less than 30 seconds ahead, else an ISO instant", () => {
  const v = toLocalInput(NOW + 3_600_000);
  assert.match(v, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  const ok = fromLocalInput(v, NOW) as { at: string };
  assert.ok(Math.abs(new Date(ok.at).getTime() - (NOW + 3_600_000)) < 60_000);
  assert.deepEqual(fromLocalInput("", NOW), { error: "invalid" });
  assert.deepEqual(fromLocalInput(toLocalInput(NOW - 3_600_000), NOW), { error: "past" });
});

test("relative time: minutes, hours, days, never zero, and late", () => {
  assert.deepEqual(relativeParts(NOW + 10_000, NOW), { n: 1, unit: "min", late: false });
  assert.deepEqual(relativeParts(NOW + 45 * 60_000, NOW), { n: 45, unit: "min", late: false });
  assert.deepEqual(relativeParts(NOW + 5 * 3_600_000, NOW), { n: 5, unit: "h", late: false });
  assert.deepEqual(relativeParts(NOW + 3 * 86_400_000, NOW), { n: 3, unit: "d", late: false });
  assert.equal(relativeParts(NOW - 60_000, NOW).late, true);
});

test("plan steps from the plan card join the list: timed ones by time, 'when the game closes' after them; their own routes", () => {
  const plans: PlanItem[] = [
    { id: "p1", convId: "c3", convTitle: "Plan chat", title: "make a video", due: NOW + 2 * 3_600_000, afterFree: false },
    { id: "p2", convId: "c3", convTitle: "Plan chat", title: "make a song", afterFree: true },
  ];
  const rows = mergeScheduled(TASKS, TIMERS, "all", plans);
  const keys = rows.map((r) => r.key);
  assert.ok(keys.indexOf("plan:p1") > keys.indexOf("timer:x") && keys.indexOf("plan:p1") < keys.indexOf("task:a"));
  assert.ok(keys.indexOf("plan:p2") > keys.indexOf("task:c") && keys.indexOf("plan:p2") < keys.indexOf("task:b"), "after the timed rows, before paused ones");
  assert.equal(rows.find((r) => r.key === "plan:p2")!.afterFree, true);
  assert.equal(filterCounts(TASKS, TIMERS, plans).once, filterCounts(TASKS, TIMERS).once + 2);
  assert.equal(rowBase({ source: "plan" }), "/api/gate/scheduled");
  assert.equal(rowBase({ source: "timer" }), "/api/timers");
});

test("scheduled: the Travel page's price trackings are repeating rows with their own route, paused ones last", () => {
  const watches = [
    { id: "w1", title: "Wizz Air · TLV → FCO", when: "every 6 hours", due: 5_000, paused: false, lastResult: "₪1,100 · W6", lastRun: 1_000 },
    { id: "w2", title: "Hostel X · Rome", when: "daily 09:00", due: 1_000, paused: true },
  ];
  const rows = mergeScheduled([], [], "all", [], watches);
  assert.deepEqual(rows.map((r) => [r.key, r.source, r.repeats, r.paused]), [["watch:w1", "watch", true, false], ["watch:w2", "watch", true, true]]);
  assert.equal(rows[0]!.lastResult, "₪1,100 · W6");
  assert.equal(rowBase(rows[0]!), "/api/travel/scheduled");
  assert.deepEqual(filterCounts([], [], [], watches), { all: 2, repeating: 2, once: 0, paused: 1 });
});
