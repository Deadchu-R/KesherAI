/** Golden cases for chat_schedule.rs (CP7.1): chat-schedule.ts. Made-up data only. */
import { isScheduled, nextRun, parseSchedule, schedulePreview, scheduleText, scheduleTools, weekendDays, type Schedule } from "../../../packages/core/src/chat-schedule.js";
import { writeGolden } from "../golden.mjs";
import { useZone } from "../zones.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const whens = [
  "", "daily 08:30", "  DAILY   8:30 ", "daily 24:00", "daily 23:59", "daily 12:60", "daily 1:5", "daily 123:00", "weekdays 09:00", "weekdays 9:00", "weekly mon 18:00", "weekly monday 18:00", "weekly mo 18:00", "weekly monxyz 07:05", "weekly xyz 18:00", "weekly sun 25:00", "Weekly SAT 00:00",
  "every 6 hours", "every 1 hour", "every 0 hours", "every 6h", "every 6 hrs", "every 168 hours", "every 169 hours", "every 99999999999999999999 hours", "every hours", "every 2 days", "daily\u00a008:30", "daily\t\n08:30", "daily\u008508:30",
  "2026-12-01T09:00", "2026-12-01 09:00", "2026-12-01t09:00:30", "2026-12-01T09:00:30.25", "2026-12-01T09:00Z", "2026-12-01T09:00+02:00", "2026-12-01T09:00-0530", "2026-12-01", "2026-12-32", "2026-13-01", "2026-12-01T09", "2026-12-01T9:00", "2026-12-01T24:00", "2026-12-01T24:01", "2026-12-01T09:60", "2026-02-31T09:00", "2020-01-01T09:00",
  "2027-03-26T02:30", "2027-10-31T01:30", "2027-03-14T02:30", "2027-11-07T01:30", "tomorrow", "כל יום 08:30", 5, true, null,
];
const zones = ["UTC", "Asia/Jerusalem", "America/New_York", "Australia/Lord_Howe"];
const afters = ["2026-03-25T23:00:00Z", "2026-03-26T23:30:00Z", "2026-10-24T22:30:00Z", "2026-10-31T05:30:00Z", "2027-03-13T12:00:00Z", "2026-12-28T10:11:12.345Z"].map((s) => Date.parse(s));
const schedules: Schedule[] = [
  { t: "daily", h: 2, m: 30 }, { t: "daily", h: 1, m: 30 }, { t: "daily", h: 9, m: 0 }, { t: "weekdays", h: 9, m: 0 }, { t: "weekdays", h: 23, m: 45 },
  { t: "weekly", d: 0, h: 2, m: 15 }, { t: "weekly", d: 5, h: 0, m: 0 }, { t: "weekly", d: 3, h: 18, m: 0 }, { t: "every", hours: 6 }, { t: "every", hours: 168 }, { t: "once", at: Date.parse("2027-01-01T00:00:00Z") },
];
for (const zone of zones) {
  cases.push({ fn: "zone", in: zone, out: useZone(zone) });
  const now = Date.parse("2026-12-01T06:59:45Z");
  for (const text of whens) add("parse", [text, now], parseSchedule(text, now));
  for (const sc of schedules) for (const after of afters) for (const weekend of [[0, 6], [5, 6]]) add("next", { sc, after, weekend }, nextRun(sc, after, weekend));
  for (const sc of schedules) add("text", sc, scheduleText(sc));
}
for (const tz of ["Asia/Jerusalem", "Asia/Tel_Aviv", "Israel", "Asia/Dubai", "Asia/Gaza", "Europe/Paris", "UTC", "asia/jerusalem", "Asia/Jerusalem2", "XAsia/Aden", ""]) add("weekend", tz, weekendDays(tz));
for (const t of [{ kind: "scheduled", name: "a", when: "daily 08:30" }, { kind: "timer", name: "a", when: "x" }, { kind: "scheduled", when: "x" }, { kind: "scheduled", name: "a", when: 3 }, {}]) add("is", t, isScheduled(t as any));

cases.push({ fn: "zone", in: "Asia/Jerusalem", out: useZone("Asia/Jerusalem") });
const now = Date.parse("2026-12-28T10:00:00Z");
const weekend = weekendDays("Asia/Jerusalem");
const inputs: any[] = [
  { when: "daily 08:30", name: "News", prompt: "Summarise." }, { when: "weekdays 09:00", name: "  a \n\t b  ", prompt: "  do\nit  ", new_chat: true }, { when: "every 6 hours", name: "x".repeat(100), prompt: "😀".repeat(1001), new_chat: "yes" },
  { when: "nonsense", name: "n", prompt: "p" }, { when: "daily 08:30", prompt: "p" }, { when: "daily 08:30", name: "   ", prompt: "p" }, { when: "daily 08:30", name: "n" }, { when: "2026-12-29T09:00", name: 7, prompt: ["a", null, 2] }, { when: "daily 08:30", name: { a: 1 }, prompt: false }, {},
];
for (const input of inputs) add("preview", { input, now, weekend }, schedulePreview(input, now));

const stored: any[] = [{ id: "t1", kind: "scheduled", name: "News", when: "daily 08:30", due: now + 1000 }, { id: "t2", kind: "scheduled", name: "Build", when: "every 6 hours", due: now + 2000, paused: true }];
const tools = scheduleTools({
  schedule: async (_c: string, o: any) => (o.name === "full" ? "Up to 10 per chat." : { name: o.name, when: o.when, due: now }),
  scheduled: (c: string) => (c === "c1" ? stored : []),
  cancel: async () => undefined,
} as any, "c1", () => now);
const short = new Date(now).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
add("specs", null, tools.map((t) => ({ risk: t.risk, spec: t.spec })));
for (const input of inputs) for (const plan of [false, true]) add("gate", { input, plan, now, weekend }, await tools[0]!.gate!(input, {} as any, { plan } as any));
for (const input of inputs) add("card", { input, now, weekend }, await tools[0]!.preview!(input, {} as any));
const run = async (tool: number, input: any, conv: string) => {
  const list = conv === "c1" ? tools : scheduleTools({ scheduled: () => [], cancel: async () => undefined } as any, conv, () => now);
  try {
    add("run", { tool: list[tool]!.spec.name, input, conv, short: [short, new Date(now + 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })] }, await list[tool]!.run(input, {} as any));
  } catch (e) {
    add("run", { tool: list[tool]!.spec.name, input, conv, short: [] }, { error: (e as Error).message });
  }
};
await run(0, { name: "News", prompt: "p", when: "daily 08:30", new_chat: true }, "c1");
await run(0, { name: "full", prompt: "p", when: "daily 08:30" }, "c1");
await run(1, {}, "c1");
await run(1, {}, "c2");
await run(2, { id: "t1" }, "c1");
await run(2, { id: "nope" }, "c1");
await run(2, {}, "c1");
writeGolden("chat-schedule", cases);
