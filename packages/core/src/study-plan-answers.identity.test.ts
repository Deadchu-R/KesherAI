/**
 * R340: the answers of the study plan list, step and delete routes, recorded for
 * apps/kesherd/crates/kesher-core/tests/study_plan_answers.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again.
 * The clock is frozen, so `put`'s two-week drop is the same in every run. Made-up data only.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { KesherServices } from "./services.js";
import { studyPlanRoutes } from "./routes/study-plans.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NOW = Date.parse("2026-11-15T01:00:00.000Z");
const DAY = 86_400_000;

/** A plan as the file holds it; `done` (when given) is the last key, as the route writes it. */
const plan = (id: string, due: number, steps: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  id,
  title: `Plan ${id}`,
  course: "Course",
  due,
  steps,
  createdAt: NOW,
  ...extra,
});
const step = (title: string, minutes: number, date: string, done?: boolean) =>
  done === undefined ? { title, minutes, date } : { title, minutes, date, done };

type Case = { kind: "list" | "step" | "delete"; file: string | null; calendar?: boolean; id?: string; i?: string; body?: unknown; hasBody?: boolean };

const CASES: Case[] = [
  // List: no file, both calendar states.
  { kind: "list", file: null, calendar: false },
  { kind: "list", file: null, calendar: true },
  // List: empty, damaged and non-array files.
  { kind: "list", file: "[]", calendar: false },
  { kind: "list", file: "{not json", calendar: true },
  { kind: "list", file: '{"a":1}', calendar: false },
  // List: soonest due first, extra fields kept, Hebrew byte for byte.
  {
    kind: "list",
    file: JSON.stringify([
      plan("late", NOW + 3 * DAY, [], { calendar: true }),
      { ...plan("he", NOW + DAY, [step("למד", 30, "2026-11-16")]), title: "תכנית לימודים" },
      plan("soon", NOW + 2 * DAY),
    ]),
    calendar: true,
  },
  // Step: set done true, then false, on the first step.
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16"), step("write", 45, "2026-11-17")])]), id: "p1", i: "0", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16", true), step("write", 45, "2026-11-17")])]), id: "p1", i: "0", body: { done: false }, hasBody: true },
  // Step: only the boolean true counts.
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16")])]), id: "p1", i: "0", body: { done: "yes" }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16")])]), id: "p1", i: "0", body: { done: 1 }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16")])]), id: "p1", i: "0", body: {}, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16")])]), id: "p1", i: "0", hasBody: false },
  // Step: the index is Number(i): hex, padded, empty and exponent forms count; fractions and words do not.
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "0x1", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: " 1 ", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "01", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "1.5", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "abc", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "-1", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "2", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "p1", i: "Infinity", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16"), step("b", 20, "2026-11-17")])]), id: "nope", i: "0", body: { done: true }, hasBody: true },
  // Step: an assigned `done` keeps its place; an empty step is none; a signed hex index is not a number.
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [{ title: "read", done: false, minutes: 60, date: "2026-11-16" }])]), id: "p1", i: "0", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [null])]), id: "p1", i: "0", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [0])]), id: "p1", i: "0", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16")])]), id: "p1", i: "+0x0", body: { done: true }, hasBody: true },
  { kind: "step", file: JSON.stringify([plan("p1", NOW + 5 * DAY, [step("a", 10, "2026-11-16")])]), id: "p1", i: "+0", body: { done: true }, hasBody: true },
  // Step: an exponent index reaches the eleventh step.
  {
    kind: "step",
    file: JSON.stringify([plan("p1", NOW + 5 * DAY, Array.from({ length: 11 }, (_, n) => step(`s${n}`, 10, "2026-11-16")))]),
    id: "p1",
    i: "1e1",
    body: { done: true },
    hasBody: true,
  },
  // Step: writing drops other plans long past their due day, but keeps the plan itself.
  {
    kind: "step",
    file: JSON.stringify([
      plan("old", NOW - 15 * DAY, [step("old", 10, "2026-10-01")]),
      plan("p1", NOW + 5 * DAY, [step("read", 60, "2026-11-16")]),
    ]),
    id: "p1",
    i: "0",
    body: { done: true },
    hasBody: true,
  },
  {
    kind: "step",
    file: JSON.stringify([plan("p1", NOW - 15 * DAY, [step("read", 60, "2026-11-16")])]),
    id: "p1",
    i: "0",
    body: { done: true },
    hasBody: true,
  },
  // Delete: one of two, an unknown id, no file, a damaged file.
  {
    kind: "delete",
    file: JSON.stringify([plan("late", NOW + 3 * DAY), plan("soon", NOW + DAY)]),
    id: "late",
  },
  { kind: "delete", file: JSON.stringify([plan("p1", NOW + DAY)]), id: "nope" },
  { kind: "delete", file: null, id: "p1" },
  { kind: "delete", file: "{not json", id: "p1" },
];

test("the study plan answers match the Rust port", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const dir = await mkdtemp(join(tmpdir(), "kesher-study-plan-answers-"));
  await mkdir(join(dir, "study"), { recursive: true });
  let calendar = false;
  const app = Fastify();
  await studyPlanRoutes(app, {
    paths: { root: dir },
    config: { activeModels: {} },
    study: {},
    google: { has: (name: string) => name === "calendar" && calendar },
  } as unknown as KesherServices);
  const file = join(dir, "study", "plans.json");
  const cases: unknown[] = [];
  try {
    for (const c of CASES) {
      calendar = c.calendar ?? false;
      if (c.file === null) {
        await rm(file, { force: true });
      } else {
        await writeFile(file, c.file);
      }
      const url =
        c.kind === "list"
          ? "/api/study/plans"
          : c.kind === "step"
            ? `/api/study/plans/${c.id}/steps/${encodeURIComponent(c.i ?? "")}`
            : `/api/study/plans/${c.id}`;
      const res = await app.inject({
        method: c.kind === "list" ? "GET" : c.kind === "step" ? "POST" : "DELETE",
        url,
        ...(c.hasBody ? { payload: c.body } : {}),
      });
      const after = await readFile(file, "utf8").catch(() => null);
      cases.push({
        in: { kind: c.kind, file: c.file, ...(c.kind === "list" ? { calendar } : {}), ...(c.id !== undefined ? { id: c.id } : {}), ...(c.i !== undefined ? { i: c.i } : {}), ...(c.hasBody ? { body: c.body } : {}), now: NOW },
        out: { status: res.statusCode, body: res.body, file: after },
      });
    }
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("study_plan_answers", cases);
  assert.deepEqual(readGolden("study_plan_answers").map((value) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
