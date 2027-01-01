import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import Fastify from "fastify";
import { ChatTimers } from "./chat-timers.js";
import { timerRoutes } from "./routes/timers.js";
// @ts-expect-error The shared fixture helper is plain JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const NOW = Date.parse("2026-11-15T01:00:00Z");
const MINUTE = 60_000;
const due = (minutes: number) => NOW + minutes * MINUTE;
type Step = [string, ...unknown[]];

const scenarios: [string, Step[]][] = [
  ["timer answers", [
    ["now", NOW],
    ["add", "t1", "c1", "Check the build", due(60)],
    ["add", "cb", "c1", "Check back", due(10), true],
    ["add", "heb", "c1", "בדיקה", due(30)],
    ["schedule", "task", "c1", { name: "News", prompt: "Summarise", when: "daily 08:30" }],
    ["schedule", "once", "c1", { name: "Once", prompt: "Do it", when: "2026-11-20T09:00" }],
    ["schedule", "bad", "c1", { name: "Bad", prompt: "x", when: "whenever" }],
    ["schedule", "task2", "c2", { name: "Other", prompt: "Go", when: "every 6 hours" }],
    ["schedule", "heb-task", "c1", { name: "בדיקה", prompt: "תבדוק", when: "every 2 hours" }],
    ["request", "GET", "/api/timers"],
    ["request", "GET", "/api/timers?conv=c1"],
    ["request", "GET", "/api/timers?conv=c2"],
    ["request", "GET", "/api/timers?conv="],
    ["request", "GET", "/api/scheduled"],
    ["request", "GET", "/api/scheduled?conv=c1"],
    ["request", "GET", "/api/scheduled/runs"],
    ["request", "POST", "/api/scheduled/task/reschedule", { when: "weekdays 09:00" }],
    ["request", "POST", "/api/scheduled/task/reschedule", { when: "whenever" }],
    ["request", "POST", "/api/scheduled/task/reschedule", { at: "2026-12-01T09:00" }],
    ["request", "POST", "/api/scheduled/once/reschedule", { at: "2026-12-01T09:00" }],
    ["request", "POST", "/api/scheduled/nope/reschedule", { when: "daily 09:00" }],
    ["request", "POST", "/api/timers/t1/reschedule", { at: "2026-11-16T09:00:00Z" }],
    ["request", "POST", "/api/timers/t1/reschedule", { at: "2020-01-01T00:00:00Z" }],
    ["request", "POST", "/api/timers/t1/reschedule", {}],
    ["request", "POST", "/api/timers/t1/reschedule", { when: "daily 08:30" }],
    ["request", "POST", "/api/timers/nope/reschedule", { at: "2026-11-16T09:00:00Z" }],
    ["request", "POST", "/api/scheduled/task/pause"],
    ["request", "GET", "/api/scheduled?conv=c1"],
    ["request", "POST", "/api/scheduled/task/resume"],
    ["request", "POST", "/api/scheduled/task/explode"],
    ["request", "POST", "/api/scheduled/nope/run"],
    ["request", "POST", "/api/scheduled/task/run"],
    ["finish", "c1", "Done: 3 items"],
    ["request", "GET", "/api/scheduled/runs"],
    ["request", "GET", "/api/scheduled/runs?conv=c2"],
    ["request", "DELETE", "/api/timers/t1"],
    ["request", "DELETE", "/api/timers/t1"],
    ["request", "DELETE", "/api/scheduled/task"],
    ["request", "DELETE", "/api/scheduled/task"],
    ["request", "GET", "/api/timers"],
    ["events"],
  ]],
];

test("timer answers identity", async (t) => {
  const previousZone = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  let counter = 0;
  t.mock.method(crypto, "randomUUID", () => `${(++counter).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const cases: unknown[] = [];
  for (const [name, steps] of scenarios) {
    const dir = await mkdtemp(join(tmpdir(), "kesher-timer-answers-"));
    const events: string[][] = [];
    const deps = {
      exists: async (chat: string) => chat !== "gone",
      send: async (chat: string, message: string) => { events.push(["send", chat, message]); },
      create: async (chat: string, title: string) => {
        events.push(["create", chat, title]);
        return title === "No chat" ? undefined : "fresh";
      },
      onCheckBack: (chat: string) => void events.push(["phone", chat]),
      onScheduled: (chat: string) => void events.push(["phone", chat]),
    };
    let now = NOW;
    const timers = new ChatTimers(join(dir, "timers.json"), deps, () => now);
    const app = Fastify();
    await timerRoutes(app, timers, (c) => (c === "c1" ? "My chat" : c === "c2" ? "Second chat" : undefined));
    const ids = new Map<string, string>();
    const remember = (alias: unknown, result: string | { id: string }) => {
      if (typeof result !== "string") ids.set(String(alias), result.id);
      return result;
    };
    const execute = async ([op, a, b, c, d, e]: Step): Promise<unknown> => {
      switch (op) {
        case "now": now = Number(a); return null;
        case "advance": now += Number(a); return null;
        case "add": return remember(a, await timers.add(String(b), String(c), Number(d), e ? "checkback" : undefined));
        case "schedule": return remember(a, await timers.schedule(String(b), c as Parameters<ChatTimers["schedule"]>[1]));
        case "finish": timers.finishRun(String(a), String(b), c as string | undefined); return null;
        case "request": {
          let url = String(b);
          for (const [alias, real] of ids) url = url.replace(`/${alias}/`, `/${real}/`).replace(new RegExp(`/${alias}$`), `/${real}`);
          const res = await app.inject({ method: String(a), url, ...(c === undefined ? {} : { payload: c as object }) });
          return { status: res.statusCode, body: JSON.parse(res.body) };
        }
        case "events": return events;
        default: throw new Error(`Unknown step ${op}`);
      }
    };
    try {
      const outputs: unknown[] = [];
      for (const step of steps) outputs.push(JSON.parse(JSON.stringify((await execute(step)) ?? null)));
      cases.push({ kind: "scenario", name, now: NOW, steps, outputs });
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("timer_answers", cases);
  assert.deepEqual(readGolden("timer_answers").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
