import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPlan, planPrompt } from "./study-plan.js";

const now = new Date(2026, 0, 30, 23, 59, 59, 999).getTime();
const due = new Date(2026, 1, 1).getTime();

test("planPrompt specifies the language, step limits, dates, and JSON shape", () => {
  assert.match(planPrompt("he"), /in Hebrew/);
  const prompt = planPrompt("en");
  assert.match(prompt, /in English/);
  assert.match(prompt, /3 to 6 concrete steps/);
  assert.match(prompt, /minutes \(15–180\)/);
  assert.match(prompt, /date \(YYYY-MM-DD\).*last step can be on the due day/);
  assert.match(prompt, /JSON only: \{"steps":\[\{"title":".+","minutes":60,"date":"YYYY-MM-DD"\}\]\}/);
});

test("checkPlan trims titles, sorts dates, and uses the due day for out-of-range dates", () => {
  const raw = { steps: [
    { title: "  Submit   work  ", minutes: 20, date: "2026-02-02" },
    { title: "Read brief", minutes: 30, date: "2026-01-30" },
    { title: "Do the work", minutes: 59.6, date: "2026-01-31" },
    { title: "Review notes", date: "2026-01-29" },
    { title: "   ", minutes: 20, date: "2026-01-30" },
  ] };
  assert.deepEqual(checkPlan(raw, now, due), [
    { title: "Read brief", minutes: 30, date: "2026-01-30" },
    { title: "Do the work", minutes: 60, date: "2026-01-31" },
    { title: "Submit work", minutes: 20, date: "2026-02-01" },
    { title: "Review notes", minutes: 45, date: "2026-02-01" },
  ]);
});

test("checkPlan falls back to three steps across a month boundary", () => {
  assert.deepEqual(checkPlan(undefined, now, due, {}, "en"), [
    { title: "Read the brief and plan", minutes: 45, date: "2026-01-30" },
    { title: "Do the main work", minutes: 120, date: "2026-01-31" },
    { title: "Check everything and submit", minutes: 45, date: "2026-02-01" },
  ]);
  const pastDue = new Date(2026, 0, 29, 23, 59, 59, 999).getTime();
  assert.deepEqual(checkPlan({ steps: [] }, now, pastDue).map((step) => step.date),
    ["2026-01-30", "2026-01-30", "2026-01-30"]);
});

test("checkPlan caps the number of steps, title length, and minutes", () => {
  const steps = [
    { title: "a".repeat(121), minutes: 300, date: "2026-02-01" },
    ...Array.from({ length: 8 }, (_, i) => ({ title: `Step ${i + 2}`, minutes: 1, date: "2026-02-01" })),
  ];
  const plan = checkPlan({ steps }, now, due, {}, "en", 400);
  assert.equal(plan.length, 8);
  assert.deepEqual(plan[0], { title: "a".repeat(120), minutes: 240, date: "2026-02-01" });
  assert.deepEqual(plan.slice(1).map(({ title, minutes }) => [title, minutes]), [
    ["Step 2", 10], ["Step 3", 10], ["Step 4", 10], ["Step 5", 10],
    ["Step 6", 10], ["Step 7", 10], ["Step 8", 10],
  ]);
});

test("checkPlan uses the nearest earlier day with room and keeps a step that cannot move", () => {
  const busy = { "2026-01-30": 50, "2026-01-31": 120, "2026-02-01": 180 };
  const raw = { steps: [
    { title: "Outline", date: "2026-02-01", minutes: 60 },
    { title: "Draft", date: "2026-02-01", minutes: 90 },
    { title: "Revise", date: "2026-02-01", minutes: 90 },
  ] };
  assert.deepEqual(checkPlan(raw, now, due, busy), [
    { title: "Draft", date: "2026-01-30", minutes: 90 },
    { title: "Outline", date: "2026-01-31", minutes: 60 },
    { title: "Revise", date: "2026-02-01", minutes: 90 },
  ]);
  assert.deepEqual(busy, { "2026-01-30": 50, "2026-01-31": 120, "2026-02-01": 180 });
});

test("checkPlan ignores null steps and keeps usable ones", { todo: "Null step entries cause a TypeError" }, () => {
  const step = { title: "Submit", date: "2026-02-01", minutes: 15 };
  assert.deepEqual(checkPlan({ steps: [null, step] }, now, due), [step]);
});

test("checkPlan replaces impossible calendar dates", { todo: "Date validation checks shape and ordering only" }, () => {
  const step = { title: "Submit", date: "2026-01-32", minutes: 15 };
  assert.deepEqual(checkPlan({ steps: [step] }, now, due), [{ ...step, date: "2026-02-01" }]);
});
