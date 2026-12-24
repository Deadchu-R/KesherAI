import { test } from "node:test";
import assert from "node:assert/strict";
import type { StudyCard, StudyCourseData, StudyQuestion, StudyReview } from "./study.js";
import {
  dayKey, dayTargets, focusWeek, goalCounts, goalMet, goalRemindNow, goalToday,
  recentMistakes, studyBadges, studyDays, studyStreak, weekRecap,
  type GoalKind, type StudyGoal,
} from "./study-goals.js";

// The helpers use the device's local calendar.
const midnight = new Date(2026, 0, 12).getTime();
const now = new Date(2026, 0, 12, 12).getTime();
const zero: Record<GoalKind, number> = { minutes: 0, cards: 0, lectures: 0, videos: 0, quizzes: 0, summaries: 0 };

function course(data: Partial<StudyCourseData> = {}): StudyCourseData {
  return {
    course: { id: "course", name: "Algebra", createdAt: 0 }, lectures: [], cards: [], reviews: [], quizzes: [],
    ...data,
  };
}

function card(id: string): StudyCard {
  return { id, front: "Question", back: "Answer", format: "text", createdAt: 0, due: "2026-01-12", fsrs: {} };
}

function review(cardId: string, t: number, rating = 1): StudyReview {
  return { cardId, t, rating, elapsedDays: 0, format: "text" };
}

function question(q: string): StudyQuestion {
  return { q, options: ["A", "B"], answer: 0, explain: "A is correct" };
}

test("dayKey uses local midnight and pads single-digit months and days", () => {
  const newYear = new Date(2026, 0, 1).getTime();
  assert.equal(dayKey(newYear - 1), "2025-12-31");
  assert.equal(dayKey(newYear), "2026-01-01");
  assert.equal(dayKey(now), "2026-01-12");
});

test("studyDays deduplicates focus and review days across courses", () => {
  assert.deepEqual(studyDays([]), new Set());
  assert.deepEqual(studyDays([
    course({ focus: [{ t: midnight - 1, minutes: 15 }], reviews: [review("a", midnight)] }),
    course({ reviews: [review("b", midnight - 1), review("b", now)] }),
  ]), new Set(["2026-01-11", "2026-01-12"]));
});

test("studyStreak starts at yesterday until local midnight brings a studied day into today", () => {
  assert.deepEqual(studyStreak(new Set(), midnight), { days: 0, today: false, shield: false });
  const days = new Set(["2026-01-10", "2026-01-11", "2026-01-12"]);
  assert.deepEqual(studyStreak(days, midnight - 1), { days: 2, today: true, shield: false });
  assert.deepEqual(studyStreak(days, midnight), { days: 3, today: true, shield: false });
  days.delete("2026-01-12");
  assert.deepEqual(studyStreak(days, midnight), { days: 2, today: false, shield: false });
});

test("studyStreak allows shields seven days apart and stops at a second gap within a week", () => {
  assert.deepEqual(studyStreak(new Set(["2026-01-12", "2026-01-10", "2026-01-08"]), now),
    { days: 2, today: true, shield: true });
  assert.deepEqual(studyStreak(new Set([
    "2026-01-12", "2026-01-10", "2026-01-09", "2026-01-08",
    "2026-01-07", "2026-01-06", "2026-01-05", "2026-01-03",
  ]), now), { days: 8, today: true, shield: true });
});

test("recentMistakes includes the exact cutoff, ranks confident misses first, and drops recovered cards", () => {
  const cutoff = new Date(2026, 0, 5, 12).getTime();
  const repeated = question("Repeated");
  const older = question("Older");
  const latest = question("Latest");
  const confident = card("confident");
  const ordinary = card("ordinary");
  const data = course({
    cards: [confident, ordinary, card("recovered"), card("expired")],
    reviews: [
      review("ordinary", now), { ...review("confident", cutoff), sure: true },
      review("recovered", cutoff), review("recovered", now - 1, 3), review("recovered", now, 4),
      review("expired", cutoff - 1), review("deleted", now),
    ],
    quizzes: [
      { id: "expired", t: cutoff - 1, questions: [question("Expired")], answers: [1] },
      { id: "older", t: cutoff, questions: [repeated, older], answers: [1, 1] },
      { id: "recent", t: now, questions: [latest, repeated, question("Correct")], answers: [1, 1, 0] },
      { id: "open", t: now, kind: "open", questions: [question("Open")], answers: [1] },
      { id: "unanswered", t: now, questions: [question("Unanswered")] },
    ],
  });
  assert.deepEqual(recentMistakes(course(), now), { cards: [], questions: [] });
  assert.deepEqual(recentMistakes(data, now, 7), {
    cards: [confident, ordinary],
    questions: [{ ...latest, t: now }, { ...repeated, t: now }, { ...older, t: cutoff }],
  });
});

test("recentMistakes returns at most 40 cards and 30 questions, newest first", () => {
  const cards = Array.from({ length: 41 }, (_, i) => card(`card-${i}`));
  const questions = Array.from({ length: 31 }, (_, i) => question(`Question ${i}`));
  const quizzes = questions.map((q, i) => ({
    id: `quiz-${i}`, t: now - i, questions: [q], answers: [1],
  }));
  const result = recentMistakes(course({
    cards, quizzes, reviews: cards.map(({ id }, i) => review(id, now - i)).reverse(),
  }), now);
  assert.deepEqual(result.cards, cards.slice(0, 40));
  assert.deepEqual(result.questions.map(({ q }) => q), questions.slice(0, 30).map(({ q }) => q));
});

test("goalCounts adds all goal kinds and starts a fresh tally at midnight", () => {
  const courses = [
    course({ focus: [{ t: midnight - 1, minutes: 5 }, { t: midnight, minutes: 12 }], reviews: [review("a", midnight)] }),
    course({ focus: [{ t: now, minutes: 8 }], reviews: [review("b", now)] }),
  ];
  assert.deepEqual(goalCounts([], []), new Map());
  assert.deepEqual(goalCounts(courses, [
    { t: now, kind: "lectures" }, { t: now, kind: "videos" },
    { t: now, kind: "quizzes" }, { t: now, kind: "summaries" }, { t: midnight - 1, kind: "videos" },
  ]), new Map([
    ["2026-01-11", { ...zero, minutes: 5, videos: 1 }],
    ["2026-01-12", { minutes: 20, cards: 2, lectures: 1, videos: 1, quizzes: 1, summaries: 1 }],
  ]));
});

test("weekRecap includes exactly seven local dates and counts each active day once", () => {
  const first = new Date(2026, 0, 6).getTime();
  const courses = [course({
    focus: [{ t: first - 1, minutes: 100 }, { t: first, minutes: 10 }, { t: midnight, minutes: 15 }],
    reviews: [review("a", first)],
  })];
  assert.deepEqual(weekRecap([], [], midnight), { counts: zero, days: 0, rose: [], dropped: [] });
  assert.deepEqual(weekRecap(courses, [
    { t: first, kind: "lectures" }, { t: new Date(2026, 0, 13).getTime(), kind: "videos" },
  ], midnight), {
    counts: { ...zero, minutes: 25, cards: 1, lectures: 1 }, days: 2, rose: [], dropped: [],
  });
});

test("weekRecap shows at most three rising topics and reports falling topics", () => {
  const titles = ["Sets", "Graphs", "Equations", "Logic", "Polynomials"];
  const lectures = titles.map((title) => ({ id: title, title, date: "2026-01-05", text: "" }));
  const cards = titles.map((title) => ({ ...card(title), lectureId: title }));
  const priorWeek = new Date(2026, 0, 5, 12).getTime();
  const reviews = titles.flatMap((title) => {
    const falling = title === "Polynomials";
    return [
      ...Array.from({ length: 3 }, () => review(title, priorWeek, falling ? 4 : 1)),
      ...Array.from({ length: 3 }, () => review(title, now, falling ? 1 : 4)),
    ];
  });
  const { rose, dropped } = weekRecap([course({ lectures, cards, reviews })], [], now);
  // The three older answers carry about 85% of the weight of the three new ones.
  assert.deepEqual(rose, [
    { course: "Algebra", title: "Sets", change: 54 },
    { course: "Algebra", title: "Graphs", change: 54 },
    { course: "Algebra", title: "Equations", change: 54 },
  ]);
  assert.deepEqual(dropped, [{ course: "Algebra", title: "Polynomials", change: -54 }]);
});

test("studyBadges grants milestones at their thresholds", () => {
  const badges = (count: number, minutes: number, streak: number) => studyBadges([course({
    reviews: Array.from({ length: count }, () => review("a", now)),
    focus: [{ t: now, minutes }],
  })], [], streak, now).map(({ id }) => id);
  assert.deepEqual(studyBadges([], [], 0, now), []);
  assert.deepEqual(badges(99, 599, 6), []);
  assert.deepEqual(badges(100, 600, 7), ["cards-100", "focus-10h", "streak-7"]);
  assert.deepEqual(badges(999, 600, 29), ["cards-100", "focus-10h", "streak-7"]);
  assert.deepEqual(badges(1000, 600, 30), ["cards-100", "cards-1000", "focus-10h", "streak-7", "streak-30"]);
  assert.deepEqual(studyBadges([], [{ t: now, kind: "videos" }], 0, now).map(({ id }) => id), ["first-video"]);
});

const goal: StudyGoal = { on: true, targets: { minutes: 15, cards: 1, quizzes: 0 }, remind: "00:00" };

test("dayTargets rounds up low-energy targets and preserves zero or missing targets", () => {
  assert.deepEqual(dayTargets({ on: true, targets: {} }, "low"), {});
  assert.deepEqual(dayTargets(goal, "high"), { minutes: 15, cards: 1, quizzes: 0 });
  assert.deepEqual(dayTargets(goal, "low"), { minutes: 8, cards: 1, quizzes: 0 });
});

test("goalMet requires every positive target and accepts exact low-energy thresholds", () => {
  assert.equal(goalMet({ on: true, targets: {} }, zero), false);
  assert.equal(goalMet(goal, undefined), false);
  assert.equal(goalMet(goal, { ...zero, minutes: 15, cards: 1 }), true);
  assert.equal(goalMet(goal, { ...zero, minutes: 15 }), false);
  assert.equal(goalMet(goal, { ...zero, minutes: 7, cards: 1 }, "low"), false);
  assert.equal(goalMet(goal, { ...zero, minutes: 8, cards: 1 }, "low"), true);
});

test("goalToday carries yesterday's streak across midnight and uses each day's energy", () => {
  assert.deepEqual(goalToday([], [], goal, midnight),
    { counts: zero, done: false, streak: 0, targets: goal.targets });
  const yesterday = course({ focus: [{ t: midnight - 1, minutes: 8 }], reviews: [review("a", midnight - 1)] });
  const today = course({ focus: [{ t: midnight, minutes: 15 }], reviews: [review("b", midnight)] });
  const energy = { "2026-01-11": "low" } as const;
  assert.deepEqual(goalToday([yesterday], [], goal, midnight - 1, energy), {
    counts: { ...zero, minutes: 8, cards: 1 }, done: true, streak: 1,
    targets: { minutes: 8, cards: 1, quizzes: 0 }, energy: "low",
  });
  assert.deepEqual(goalToday([yesterday], [], goal, midnight, energy),
    { counts: zero, done: false, streak: 1, targets: goal.targets });
  assert.deepEqual(goalToday([yesterday, today], [], goal, midnight, energy), {
    counts: { ...zero, minutes: 15, cards: 1 }, done: true, streak: 2, targets: goal.targets,
  });
});

test("goalRemindNow respects the reminder minute and allows a new reminder at midnight", () => {
  const morning = { ...goal, remind: "08:30" };
  const at = new Date(2026, 0, 12, 8, 30);
  assert.equal(goalRemindNow(morning, false, undefined, new Date(at.getTime() - 1)), false);
  assert.equal(goalRemindNow(morning, false, undefined, at), true);
  assert.equal(goalRemindNow(goal, false, "2026-01-11", new Date(midnight - 1)), false);
  assert.equal(goalRemindNow(goal, false, "2026-01-11", new Date(midnight)), true);
  assert.equal(goalRemindNow(goal, true, undefined, at), false);
  assert.equal(goalRemindNow({ on: true, targets: goal.targets }, false, undefined, at), false);
  assert.equal(goalRemindNow({ ...goal, targets: {} }, false, undefined, at), false);
  assert.equal(goalRemindNow({ ...goal, on: false }, false, undefined, at), false);
  assert.equal(goalRemindNow({ ...goal, remind: "morning" }, false, undefined, at), false);
});

test("focusWeek shows seven dates oldest first and totals sessions across courses", () => {
  const first = new Date(2026, 0, 6).getTime();
  const dates = ["2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-10", "2026-01-11", "2026-01-12"];
  const courses = [
    course({ focus: [{ t: first - 1, minutes: 99 }, { t: first, minutes: 10 }, { t: midnight, minutes: 20 }] }),
    course({ focus: [{ t: first, minutes: 5 }, { t: new Date(2026, 0, 13).getTime(), minutes: 99 }] }),
  ];
  assert.deepEqual(focusWeek([], midnight), dates.map((day) => ({ day, minutes: 0 })));
  assert.deepEqual(focusWeek(courses, midnight), dates.map((day, i) => ({
    day, minutes: i === 0 ? 15 : i === 6 ? 20 : 0,
  })));
});
