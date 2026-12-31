/**
 * R340: the cases `study_plan_answers.rs` replays. Calls the TypeScript routes (`app.inject` on a temporary
 * folder with fakes, as the existing tests of this route file do) and writes or compares the golden
 * `study_plan_answers` with `tools/identity/golden.mjs` (flag `KESHER_GOLDEN_WRITE=1`, as card R106).
 * Made-up data only.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { studyPlanRoutes } from "./routes/study-plans.js";

const NOW = 1_800_000_000_000; // 2027-01-01T00:00:00Z, fixed so the cases are stable.

/** A plan as the plans file holds it. */
const plan = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "p1",
  title: "מבחן מתמטיקה",
  course: "מתמטיקה",
  due: NOW + 3 * 86_400_000,
  createdAt: NOW - 1000,
  steps: [
    { title: "לימוד פרק 1", date: "2027-01-02", minutes: 60, done: false },
    { title: "תרגול", date: "2027-01-03", minutes: 45, done: false },
  ],
  ...over,
});

async function cases(): Promise<unknown[]> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-study-answers-"));
  try {
    const app = Fastify();
    let calendarOn = false;
    const services = {
      paths: { root: dir },
      config: { activeModels: { chat: "fake/m" } },
      registry: {},
      study: {},
      google: { has: () => calendarOn },
    } as never;
    await studyPlanRoutes(app, services);
    const out: unknown[] = [];
    const seed = async (text: string | undefined) => {
      if (text === undefined) await rm(join(dir, "study", "plans.json"), { force: true });
      else {
        await mkdir(join(dir, "study"), { recursive: true });
        await writeFile(join(dir, "study", "plans.json"), text, "utf8");
      }
    };
    const read = async () => {
      try {
        return await import("node:fs/promises").then((m) => m.readFile(join(dir, "study", "plans.json"), "utf8"));
      } catch {
        return null;
      }
    };
    const list = async (text: string | undefined, calendar: boolean) => {
      calendarOn = calendar;
      await seed(text);
      const r = await app.inject({ method: "GET", url: "/api/study/plans" });
      out.push({ fn: "list", in: { text, calendar: calendar ? 1 : 0 }, out: { status: r.statusCode, body: r.json() } });
    };
    const step = async (text: string | undefined, id: string, i: string, body: unknown, now: number) => {
      await seed(text);
      const r = await app.inject({ method: "POST", url: `/api/study/plans/${id}/steps/${i}`, payload: body as object });
      out.push({ fn: "step", in: { text, id, i, body, now }, out: { status: r.statusCode, body: r.json(), text: await read() } });
    };
    const del = async (text: string | undefined, id: string) => {
      await seed(text);
      const r = await app.inject({ method: "DELETE", url: `/api/study/plans/${id}` });
      out.push({ fn: "delete", in: { text, id }, out: { status: r.statusCode, body: r.json(), text: await read() } });
    };

    const two = JSON.stringify([plan(), plan({ id: "p2", title: "English essay", course: "English", due: NOW + 86_400_000, steps: [] })]);
    const one = JSON.stringify([plan()]);
    await list(undefined, false);
    await list("not json", false);
    await list("[]", true);
    await list(two, false);
    await list(one, true);
    await step(one, "p1", "0", { done: true }, NOW);
    await step(one, "p1", "1", { done: false }, NOW);
    await step(one, "p1", "1", {}, NOW);
    await step(one, "p1", "1", { done: "yes" }, NOW);
    await step(one, "p1", "2", { done: true }, NOW);
    await step(one, "p1", "-1", { done: true }, NOW);
    await step(one, "p1", "0.5", { done: true }, NOW);
    await step(one, "p1", "abc", { done: true }, NOW);
    await step(one, "nope", "0", { done: true }, NOW);
    await step(undefined, "p1", "0", { done: true }, NOW);
    await step(JSON.stringify([plan({ steps: [] })]), "p1", "0", { done: true }, NOW);
    await del(one, "p1");
    await del(one, "nope");
    await del(undefined, "p1");
    await del(two, "p2");
    await app.close();
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
}

test("study plan answers: the cases match the golden file (and write it with KESHER_GOLDEN_WRITE=1)", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("study_plan_answers", made);
  assert.deepEqual(readGolden("study_plan_answers").map((x) => JSON.stringify(x)), made.map((x) => JSON.stringify(x)));
});
