import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
// @ts-expect-error The shared fixture helper is plain JavaScript.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  ChatTimers, parseWhen, timerTools, SCHEDULED_RUNS_KEPT, CHECKBACKS_PER_CHAT,
  CHECKBACK_MAX_MINUTES, CHECKBACKS_PER_DAY, TIMERS_PER_CHAT, TIMER_MAX_MS,
} from "./chat-timers.js";

const NOW = Date.parse("2026-11-15T01:00:00Z");
const DAY = 86_400_000;
const MINUTE = 60_000;
const due = (minutes: number) => NOW + minutes * MINUTE;
const at = (minutes: number) => new Date(due(minutes)).toISOString();
type Step = [string, ...unknown[]];
const add = (id: string, chat: string, prompt: string, minutes = 1, checkback = false): Step =>
  ["add", id, chat, prompt, due(minutes), checkback];
const tool = (chat: string, name: string, input: Record<string, unknown>): Step => ["tool", chat, name, input];

const scenarios: [string, Step[]][] = [
  ["wake and restart", [
    ["start"], ["wake-delay"], add("long", "c", "Long wait", TIMER_MAX_MS / MINUTE), ["wake-delay"],
    add("edit", "c", "בדיקה", 2), add("cancel", "c", "Never", 0.5), ["wake-delay"],
    ["cancel", "cancel"], ["cancel", "cancel"], ["reschedule", "edit", { at: at(1) }],
    ["wake-delay"], ["disk", "timers.json"], ["advance", MINUTE - 1], ["tick"], ["events"], ["wake-delay"],
    ["advance", 1], ["tick"], ["events"], ["restart"], ["wake-delay"], ["stop"],
    ["now", NOW + TIMER_MAX_MS + 3_600_000], ["tick"], ["tick"], ["events"], ["list"], ["disk", "timers.json"],
  ]],
  ["waiting limits", [
    add("empty", "c", " \ufeff "), ...Array.from({ length: TIMERS_PER_CHAT }, (_, i) => add(`t${i}`, "c", `t${i}`, 11 - i)),
    add("extra", "c", "one more"), add("other", "other", "another chat"), add("gone", "gone", "missing chat"),
    add("check", "c", "check-back", 1, true), ["list", "c"], ["forget", "other"], ["forget", "absent"],
    ["now", due(2)], ["tick"], ["events"], ["list", ""],
  ]],
  ["check-back tools", [
    tool("build", "check_back_later", { minutes: 0, note: "x" }), tool("build", "check_back_later", { minutes: 721, note: "x" }),
    tool("build", "check_back_later", { minutes: 5, note: "  " }), tool("build", "check_back_later", { minutes: {}, note: "x" }),
    ...["9.5", 20, 30, 40, 720].map((minutes, i) => tool("build", "check_back_later", { minutes, note: `Build ${i + 1}` })),
    tool("build", "check_back_later", { minutes: 5, note: "one too many" }),
    add("other", "other", "x", 1, true), add("plain", "build", "plain"), ["restart"], ["stop"], ["list", "build"],
    ["now", due(11)], ["tick"], ["now", due(750)], ["tick"], ["events"], ["disk", "timers.json"],
  ]],
  ["daily check-back limit", [
    ...Array.from({ length: CHECKBACKS_PER_DAY }, () => [add("daily", "c", "build?", 1, true), ["cancel", "daily"], ["advance", MINUTE]] as Step[]).flat(),
    add("blocked", "c", "again", 60, true), add("other", "c2", "other", 60, true),
    ["advance", DAY], add("allowed", "c", "a day later", 60, true),
  ]],
  ["notification tools", [
    ["specs"], tool("notify", "notify_user", { message: false }), tool("notify", "notify_user", { message: "again" }),
    ["advance", MINUTE], tool("notify", "notify_user", { message: "   " }),
    tool("notify", "notify_user", { title: "  חדשות  ", message: "  הסתיים  " }),
    tool("other-notify", "notify_user", { message: "fail" }), tool("other-notify", "notify_user", { message: "again" }),
    tool("notify", "set_timer", { in: "45m", prompt: 123 }), tool("notify", "set_timer", { in: "1s", prompt: "Check" }),
    tool("notify", "set_timer", { in: "2h", prompt: "Check" }), tool("notify", "set_timer", { in: 50, prompt: "Check" }),
    ...Array.from({ length: 18 }, () => [["advance", MINUTE], tool("notify", "notify_user", { message: "Update" })] as Step[]).flat(),
    ["now", NOW + DAY], tool("notify", "notify_user", { message: "exactly a day" }),
    ["advance", 1], tool("notify", "notify_user", { message: "more than a day" }), ["events"],
  ]],
  ["reschedule and run history", [
    add("timer", "c", "Check the build"), ["schedule", "task", "c", { name: "News", prompt: "Summarise", when: " DAILY 8:30 ", newChat: true }],
    ["schedule", "once", "c", { name: "Once", prompt: "Do it", when: "2026-11-20T09:00" }],
    ["schedule", "bad", "c", { name: "Bad", prompt: "x", when: "weekly friday 24:00" }],
    ["schedule", "weekday", "gone", { name: "Weekday", prompt: "Read it", when: "weekdays 02:00" }],
    ["reschedule", "timer", { at: "2026-11-16T09:00:00Z" }], ["reschedule", "timer", { at: "2020-01-01T00:00:00Z" }],
    ["reschedule", "timer", { at: "2027-06-01T00:00:00Z" }], ["reschedule", "timer", { at: "soon" }],
    ["reschedule", "missing", { at: at(1) }], ["paused", "timer", true], ["run-now", "timer"],
    ["reschedule", "task", { when: "every 6 hours" }], ["reschedule", "task", { when: "weekly monday 18:00" }],
    ["reschedule", "task", { when: "every 0 hours" }], ["reschedule", "task", { when: "2020-01-01T09:00" }],
    ["reschedule", "task", { at: "2026-12-01T09:00" }], ["paused", "once", true],
    ["reschedule", "once", { at: "2026-12-01T09:00" }], ["disk", "timers.json"], ["paused", "once", false],
    ["run-now", "task"], ["finish", "fresh", "תשובה"], ["run-now", "once"], ["finish", "c", "unused", "failed turn"],
    ["schedule", "fail", "c", { name: "No chat", prompt: "Try", when: "every 1h", newChat: true }], ["run-now", "fail"],
    ["schedule", "send-fail", "send-fail", { name: "Send fails", prompt: "Try", when: "every 2h" }], ["run-now", "send-fail"],
    ["now", Date.parse("2026-12-02T00:00:00Z")], ["tick"], ["events"], ["scheduled", "c"], ["runs"], ["runs", "fresh"], ["disk", "scheduled-runs.json"],
  ]],
];

test("chat timers identity", async (t) => {
  const previousZone = process.env.TZ;
  process.env.TZ = "UTC";
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const original = Date.prototype.toLocaleString;
  t.mock.method(Date.prototype, "toLocaleString", function (this: Date, _locale, options) {
    return original.call(this, "en-US", { ...options, timeZone: "UTC" });
  });
  let counter = 0;
  t.mock.method(crypto, "randomUUID", () => `${(++counter).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timeouts = t.mock.method(globalThis, "setTimeout");

  const cases: unknown[] = [{ kind: "constants", output: [SCHEDULED_RUNS_KEPT, CHECKBACKS_PER_CHAT, CHECKBACK_MAX_MINUTES, CHECKBACKS_PER_DAY, TIMERS_PER_CHAT, TIMER_MAX_MS] }];
  const inputs: Parameters<typeof parseWhen>[0][] = [
    ...["45m", "in 2 hours", "1d", "90 seconds", "5s", "40d", "soon", "30s", "30d", "\ufeffIN 0.5 MINUTES\t", "30.001s", "30ſ", "۳۰s"].map((delay) => ({ in: delay })),
    { at: "2026-11-15T09:00:00Z" }, { at: "2020-01-01T00:00:00Z" }, { at: "2026-11-15 09:00" },
    { at: "soon" }, { in: "soon", at: at(1) }, { in: "  ", at: at(1) }, { in: 2, at: false }, {},
  ];
  for (const input of inputs) cases.push({ kind: "parse", now: NOW, input, output: parseWhen(input, NOW) });

  const parent = resolve(".kesher-tmp");
  await mkdir(parent, { recursive: true });
  assert.equal(await realpath(parent), join(await realpath("."), ".kesher-tmp"));
  for (const [name, steps] of scenarios) {
    const dir = await mkdtemp(join(parent, "chat-timers-"));
    assert.equal(dirname(await realpath(dir)), await realpath(parent));
    const file = join(dir, "timers.json");
    let now = NOW;
    let elapsed = 0;
    const elapsedMock = t.mock.method(performance, "now", () => elapsed);
    const events: string[][] = [];
    const deps = {
      exists: async (chat: string) => chat !== "gone",
      send: async (chat: string, message: string) => {
        events.push(["send", chat, message]);
        if (chat === "send-fail") throw new Error("chat busy");
      },
      create: async (chat: string, title: string) => {
        events.push(["create", chat, title]);
        return title === "No chat" ? undefined : "fresh";
      },
      onCheckBack: (chat: string) => void events.push(["phone", chat]),
    };
    const notify = async (title: string, message: string) => {
      events.push(["notify", title, message]);
      if (message === "fail") throw new Error("offline");
    };
    let timers = new ChatTimers(file, deps, () => now);
    const ids = new Map<string, string>();
    const id = (alias: unknown) => ids.get(String(alias)) ?? "missing";
    const remember = (alias: unknown, result: string | { id: string }) => {
      if (typeof result !== "string") ids.set(String(alias), result.id);
      return result;
    };
    counter = 0;
    timeouts.mock.resetCalls();
    const outputs: unknown[] = [];
    const execute = async ([op, a, b, c, d, e]: Step): Promise<unknown> => {
      switch (op) {
        case "now": now = Number(a); return;
        case "advance": now += Number(a); elapsed += Number(a); return;
        case "add": return remember(a, await timers.add(String(b), String(c), Number(d), e ? "checkback" : undefined));
        case "cancel": return timers.cancel(id(a));
        case "forget": return timers.forget(String(a));
        case "list": return timers.list(a as string | undefined);
        case "scheduled": return timers.scheduled(a as string | undefined);
        case "runs": return timers.runs(a as string | undefined);
        case "start": return timers.start();
        case "stop": return timers.stop();
        case "restart":
          timers.stop();
          timers = new ChatTimers(file, deps, () => now);
          return timers.start();
        case "tick": return timers.tick();
        case "wake-delay": {
          const delay = timeouts.mock.calls.at(-1)?.arguments[1];
          timeouts.mock.resetCalls();
          return delay;
        }
        case "schedule": return remember(a, await timers.schedule(String(b), c as Parameters<ChatTimers["schedule"]>[1]));
        case "reschedule": return timers.reschedule(id(a), b as Parameters<ChatTimers["reschedule"]>[1]);
        case "paused": return timers.setPaused(id(a), Boolean(b));
        case "run-now": return timers.runNow(id(a));
        case "finish": return timers.finishRun(String(a), String(b), c as string | undefined);
        case "events": return events;
        case "disk": return JSON.parse(await readFile(join(dir, String(a)), "utf8")) as unknown;
        case "specs": return timerTools(timers, "spec", notify, () => now).map(({ risk, spec }) => ({ risk, spec }));
        case "tool": {
          const selected = timerTools(timers, String(a), notify, () => now).find((entry) => entry.spec.name === b)!;
          try {
            return await selected.run(c as never, {} as never);
          } catch (error) {
            return (error as Error).message;
          }
        }
        default: throw new Error(`Unknown step ${op}`);
      }
    };
    try {
      for (const step of steps) outputs.push(JSON.parse(JSON.stringify((await execute(step)) ?? null)));
      cases.push({ kind: "scenario", name, now: NOW, steps, outputs });
    } finally {
      timers.stop();
      elapsedMock.mock.restore();
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_timers", cases);
  assert.deepEqual(readGolden("chat_timers").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
