/** Golden fixtures of the research notifications, for tests/research_notify.rs (UA5.5). All made up. */
import { designNote, finishedNote, overdueNote, scheduledDue, waitingNote, type NoteState } from "../../../packages/core/src/research-notify.js";
import { initUiLang, setUiLang, type UiLang } from "../../../packages/core/src/ui-lang.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let seed = 37;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const add = (fn: string, i: unknown, o: unknown) => cases.push({ fn, i, o });
const lang = (): UiLang | null => {
  const l = one([undefined, "he", "en"] as const);
  initUiLang(undefined);
  if (l) setUiLang(l);
  return l ?? null;
};
const TITLES = ["Cache of chats", "מחקר על קול", "t".repeat(150), "ש".repeat(420), ""];

/** Israel's offsets (minutes) around the dates below, so the Rust test needs no time-zone data of its own. */
const offsetAt = (at: number) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at));
  const v = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return (Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second")) - Math.floor(at / 1000) * 1000) / 60_000;
};
const changes: Array<[number, number]> = [];
for (let at = Date.UTC(2026, 0, 1), was = NaN; at < Date.UTC(2028, 0, 1); at += 3_600_000) {
  const now = offsetAt(at);
  if (now !== was) changes.push([at, (was = now)]);
}
add("zone", null, changes);

for (let n = 0; n < 150; n++) {
  const l = lang();
  const state: NoteState = { ...(rand(3) ? { waitingDay: one(["2026-12-28", "2026-12-27"]) } : {}), ...(rand(3) ? { waitingCount: rand(5) } : {}), ...(rand(3) ? {} : { overdueTold: ["a"] }) };
  const count = one([-1, 0, 1, 1, 2, 3, 5, 30]);
  add("waiting", { lang: l, count, state, today: "2026-12-28" }, waitingNote(count, state, "2026-12-28"));
}
for (let n = 0; n < 60; n++) {
  const l = lang();
  const title = one(TITLES), tasks = rand(4), saved = rand(5), partial = rand(3), skipped = rand(3);
  add("finished", { lang: l, title, tasks, saved, partial, skipped }, [finishedNote(title, tasks), designNote(title, saved, partial, skipped)]);
}
for (let n = 0; n < 100; n++) {
  const l = lang();
  const now = 100 * 3_600_000;
  const scheduled = Array.from({ length: rand(4) }, () => ({ key: one(["a", "b", "c", "d"]), title: one(TITLES), dueAt: now - rand(6) * 3_600_000 + one([-1, 0, 1]) }));
  const state: NoteState = { ...(rand(2) ? { overdueTold: rand(6) ? [one(["a", "b"])] : Array.from({ length: 99 + rand(3) }, (_, k) => `k${k}`) } : {}), ...(rand(2) ? { waitingCount: 2 } : {}) };
  add("overdue", { lang: l, scheduled, state, now }, overdueNote(scheduled, state, now));
}
const BASES = [Date.UTC(2026, 2, 26, 12), Date.UTC(2026, 2, 27, 0), Date.UTC(2026, 9, 24, 22), Date.UTC(2026, 11, 28, 5), Date.UTC(2026, 11, 31, 23), Date.UTC(2027, 2, 25, 23), Date.UTC(2027, 1, 28, 12), Date.UTC(2027, 9, 30, 20)];
for (let n = 0; n < 500; n++) {
  const seenAt = one(BASES) + rand(96) * 1_800_000 - 24 * 3_600_000 + one([0, 1, 999]);
  const time = `${String(rand(24)).padStart(2, "0")}:${String(one([0, 15, 30, 59])).padStart(2, "0")}`;
  const prompt = one([`Schedule this task: run it once at ${time} (Israel time).\nx`, `RUN IT ONCE AT ${time}`, "run it once at 24:00", "run it once at 9:30", "no line here", `run it once at ${time}`]);
  add("due", { prompt, seenAt }, scheduledDue(prompt, seenAt));
}
writeGolden("research-notify", cases.map((c) => JSON.parse(JSON.stringify(c), (_k, v) => (typeof v === "string" ? v.replace(/\p{Cs}/gu, "") : v))));
