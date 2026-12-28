/**
 * SD3.1 (docs/RUST_TASKS.md): a recording of which card comes next and on what date, as the TypeScript (with ts-fsrs)
 * decides it today: reviews with every rating, the review queue, exam and backlog plans, the next thing to study, the
 * daily goal and streak, class and attendance reminders. A made-up course, the recording's own clock, a temporary
 * folder and no model.
 *
 * Writes `study.jsonl`; `packages/core/src/study.scenarios.test.ts` holds it to the TypeScript. One line per story:
 * each step with the time, what was asked and what came back (a card as front, due date and scheduler state). Ids are
 * counted (`…-000000000001`). The time zone is UTC.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/study.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The clock, the local time zone, new random ids.
 * - The course, goal, activity, energy and timetable files under the study folder (read, replace in turn, list).
 * - The scheduler (ts-fsrs with the course's target retention, no fuzz), the reminder sender.
 */
import { mock } from "node:test";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 8, 0, 0); // a Monday
const MIN = 60_000;
const DAY = 86_400_000;
let made = 0;
const crypto = createRequire(import.meta.url)("node:crypto") as Record<string, unknown>;
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;
syncBuiltinESMExports();
mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });

const { Study } = await import("../../../packages/core/src/study.js");

const top = await mkdtemp(join(tmpdir(), "study-"));
const lines: Obj[] = [];
const card = (c: Obj) => ({ id: c.id, front: c.front, due: c.due, fsrs: c.fsrs });
let steps: unknown[] = [];
let stories = 0;
let study = new Study(top, () => undefined);
async function step(what: unknown, act: () => unknown): Promise<unknown> {
  mock.timers.setTime(Date.now() + 1000);
  let result: unknown;
  try {
    result = await act();
  } catch (e) {
    result = { error: (e as Error).message };
  }
  steps.push({ at: new Date().toISOString(), what, result: result === undefined ? null : JSON.parse(JSON.stringify(result)) });
  return result;
}
const begin = () => {
  mock.timers.setTime(T0);
  made = 0;
  steps = [];
  study = new Study(join(top, `story${++stories}`), () => undefined);
};
const end = (name: string) => void lines.push({ name, steps });
const at = (ms: number) => mock.timers.setTime(ms);
const dueFronts = async (id: string, limit?: number, backlog?: boolean) => (await study.due(id, limit, backlog)).map((c) => c.front);
const newCourse = async (name: string, cards: number) => {
  const course = await study.addCourse(name);
  const added = [];
  for (let i = 1; i <= cards; i++) added.push(await study.addCard(course.id, { front: `${name} ${i}?`, back: `answer ${i}` }));
  return { id: course.id, cards: added };
};

// ---------- one card, every rating ----------

for (const [name, ratings, retention] of [
  ["good each time", [3, 3, 3, 3, 3], undefined], ["easy", [4, 4, 4], undefined], ["hard", [2, 2, 2, 2], undefined], ["forgotten and learned again", [3, 3, 1, 3, 3, 1, 1, 3], undefined], ["mixed, target 0.80", [3, 2, 4, 1, 3], 0.8], ["mixed, target 0.95", [3, 2, 4, 1, 3], 0.95],
] as const) {
  begin();
  const c = await newCourse("Boats", 1);
  if (retention !== undefined) await step(["retention", retention], () => study.setRetention(c.id, retention));
  let due = Date.parse(c.cards[0]!.due);
  for (const [i, rating] of ratings.entries()) {
    // On time, except the third review (a day late) and the fourth (early).
    at(Math.max(Date.now(), due + (i === 2 ? DAY : i === 3 ? -2 * MIN : 0)));
    const r = (await step(["review", rating, i === 0 ? true : null], () => study.review(c.id, c.cards[0]!.id, rating, i === 0 ? true : undefined).then(card))) as { due: string };
    due = Date.parse(r.due);
  }
  await step("reviews kept", async () => (await study.get(c.id)).reviews);
  end(name);
}

// ---------- the queue, the exam and a backlog ----------

{
  begin();
  const boats = await newCourse("Boats", 8);
  at(T0 + MIN);
  const sails = await newCourse("Sails", 3);
  await step("all new cards are due", () => dueFronts(boats.id));
  await step("limit", () => dueFronts(boats.id, 3));
  await step("next", () => study.next());
  for (const [i, c] of boats.cards.entries()) {
    at(T0 + 2 * MIN + i * 1000);
    await step(["review", i + 1], () => study.review(boats.id, c.id, ([3, 4, 2, 1, 3, 4, 3, 2] as const)[i]!).then(card));
  }
  await step("due right after", () => dueFronts(boats.id));
  at(T0 + 3 * DAY);
  await step("due three days later", () => dueFronts(boats.id));
  await step("list", () => study.list());
  await step("exam date in a bad form", () => study.setExam(boats.id, "next week"));
  await step("exam in four days", () => study.setExam(boats.id, "2027-01-04"));
  await step("list with an exam", () => study.list());
  await step("queue brings cards forward", () => dueFronts(boats.id));
  await step("next with an exam", () => study.next());
  at(T0 + 8 * DAY);
  await step("the exam passed", () => study.list());
  await step("exam cleared", () => study.setExam(boats.id, ""));
  at(T0 + 60 * DAY);
  await step("a backlog", () => study.list());
  await step("today's part of it", () => dueFronts(boats.id, 4, true));
  await step("semester end", () => study.setSemesterEnd(boats.id, "2027-06-30"));
  await step("rating out of range", () => study.review(boats.id, boats.cards[0]!.id, 5));
  await step("no such card", () => study.review(boats.id, "nothing", 3));
  await step("no such course", () => study.due("00000000-0000-4000-8000-999999999999"));
  await step("forgotten often", async () => {
    for (let i = 0; i < 4; i++) {
      at(Date.now() + DAY);
      await study.review(sails.id, sails.cards[0]!.id, i % 2 ? 1 : 3);
      at(Date.now() + 10 * MIN);
      await study.review(sails.id, sails.cards[0]!.id, 1);
    }
    return (await study.leeches(sails.id)).map((l) => ({ front: l.card.front, lapses: l.lapses }));
  });
  await step("remove a card", () => study.removeCard(boats.id, boats.cards[0]!.id));
  await step("cards from a table", () => study.importCards(boats.id, "front\tback\nBoats 2?\tanswer 2\nfront\tback\nnot a card"));
  await step("queue after", () => dueFronts(boats.id));
  end("queue, exam, backlog");
}

// ---------- goal, streak and reminders ----------

{
  begin();
  const c = await newCourse("Boats", 6);
  const sent: unknown[] = [];
  const send = async (title: string, body: string, path: string, phone?: boolean) => void sent.push({ title, body, path, phone: phone ?? null });
  const remind = async (what: string, act: () => Promise<boolean>) => step(what, async () => ({ reminded: await act(), sent: sent.splice(0) }));
  await step("no goal", () => study.goal());
  await step("a goal", () => study.setGoal({ on: true, targets: { cards: 4, minutes: 20, quizzes: 1 }, remind: "18:00", phone: true }));
  await remind("before the hour", () => study.remindIfDue(send));
  at(T0 + 10 * 3600_000 + 5 * MIN);
  await remind("at the hour", () => study.remindIfDue(send));
  await remind("once a day", () => study.remindIfDue(send));
  await step("two cards", async () => {
    for (const k of c.cards.slice(0, 2)) await study.review(c.id, k.id, 3);
    return study.progress();
  });
  await step("low energy", async () => (await study.setEnergy("low"), study.progress()));
  await step("focus time", () => study.addFocus(c.id, 25.4));
  await step("something watched", async () => (await study.logActivity("videos"), study.activity()));
  for (let day = 1; day <= 4; day++) {
    at(T0 + day * DAY);
    await step(["day", day], async () => {
      if (day !== 3) await study.review(c.id, c.cards[day]!.id, 3);
      return { streak: (await study.progress()).streak, next: await study.next() };
    });
  }
  await step("the week", () => study.week());
  at(T0 + 5 * DAY + 11 * 3600_000);
  await remind("another evening", () => study.remindIfDue(send));
  await step("timetable", () => study.setTimetable({ remind: true, phone: true, trackSince: T0, limits: { [c.id]: { absences: 3 } }, slots: [{ id: "s1", courseId: c.id, day: 1, start: "10:00", end: "12:00", room: "4" }, { id: "bad", courseId: c.id, day: 9, start: "10:00", end: "09:00" }] }));
  const monday = Date.UTC(2027, 0, 4);
  for (const [h, m] of [[9, 50], [9, 56], [9, 57], [12, 3], [12, 6], [12, 7]] as const) {
    at(monday + (h * 60 + m) * MIN);
    await remind(`class at ${h}:${m}`, () => study.remindClassIfDue(send));
    await remind(`attendance at ${h}:${m}`, () => study.askAttendanceIfDue(send));
  }
  end("goal, streak, reminders");
}

mock.timers.reset();
await rm(top, { recursive: true, force: true });
writeGolden("study", lines);
process.exit(0);
