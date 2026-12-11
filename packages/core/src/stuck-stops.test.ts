import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cleanStuckRecords, isStuckNote, STUCK_RECENT_MAX, stuckChatNote, stuckResumePrompt, stuckStopLine, type StuckStopRecord } from "@kesher/shared";
import { watchChatTurns } from "./chat-run-guard.js";
import { ResumeBoard } from "./resume-board.js";
import { chatResumeSource } from "./resume-sources.js";
import { stuckRecentText, stuckStopTools } from "./stuck-stop-tools.js";
import { resumeItemOf, StuckStops } from "./stuck-stops.js";
import { waitFor } from "./test-util.js";

const MIN = 60_000;
const rec = (o: Partial<StuckStopRecord> = {}): StuckStopRecord => ({ kind: "chat", ref: "c1", title: "Fix the build", minutes: 15, outcome: "waits", at: 1_000, ...o });
const tmp = () => mkdtemp(join(tmpdir(), "kesher-stuck-"));

/** A fake chat session that the guard watches. */
function fakeChat() {
  const handlers: Array<(e: never) => void> = [];
  const chat = { notes: [] as string[], stops: 0, on: (_: "event", f: (e: never) => void) => void handlers.push(f), off: () => undefined, runGuardAdvice: () => undefined, note(x: string) { chat.notes.push(x); }, stop() { chat.stops++; } };
  return { chat, emit: (e: unknown) => handlers.forEach((f) => f(e as never)) };
}

test("words: the chat note starts like every stuck note, the resume prompt and the line name the minutes", () => {
  assert.ok(isStuckNote(stuckChatNote(20)));
  assert.match(stuckChatNote(20), /20 min.*Continue what was running/);
  assert.match(stuckResumePrompt(12), /12 minutes without progress/);
  assert.match(stuckStopLine(rec(), "en"), /^Chat "Fix the build" stopped: no progress for 15 min\. "Continue/);
  assert.match(stuckStopLine(rec({ kind: "task", outcome: "requeue" }), "he"), /^משימה .*חזר לתור/);
});

test("cleanStuckRecords keeps valid entries only, newest first, capped", () => {
  const many = Array.from({ length: STUCK_RECENT_MAX + 5 }, (_, i) => rec({ ref: `c${i}`, at: i }));
  const out = cleanStuckRecords([...many, { kind: "x" }, null, "bad", rec({ title: "t".repeat(500) })]);
  assert.equal(out.length, STUCK_RECENT_MAX);
  assert.equal(out[0]!.at, 1_000);
  assert.equal(out[0]!.title.length, 120);
  assert.deepEqual(cleanStuckRecords("nope"), []);
});

test("the record tells each stop once: lead always, phone and the card only when it waits; kept on disk", async () => {
  const dir = await tmp();
  const phone: string[] = [];
  const lead: string[] = [];
  const cards: string[] = [];
  const s = new StuckStops({ file: join(dir, "stuck-stops.json"), phone: (_t, body, path) => void phone.push(`${path} ${body}`), lead: (k, x) => void lead.push(`${k}: ${x}`), resume: (i) => void cards.push(i.id), lang: () => "en" });
  assert.equal(await s.record(rec()), true);
  assert.equal(await s.record(rec()), false, "the same stop is never told twice");
  await s.record(rec({ kind: "task", ref: "t-1", outcome: "requeue", at: 2_000 }));
  await s.record(rec({ kind: "task", ref: "t-1", outcome: "waits", at: 3_000 }));
  assert.equal(lead.length, 3);
  assert.ok(lead.every((l) => l.startsWith("stuck-stop: ")));
  assert.deepEqual(phone.map((p) => p.split(" ")[0]), ["#/c/c1", "#/task-inbox"], "a task back in the queue does not buzz the phone");
  assert.deepEqual(cards, ["chat:c1", "inbox:t-1"]);
  assert.deepEqual((await s.recent()).map((r) => r.at), [3_000, 2_000, 1_000]);
  // Each record queues its own write; wait for the last one (3 stops), not just the first that names t-1.
  await waitFor(async () => (await readFile(join(dir, "stuck-stops.json"), "utf8").catch(() => "")).includes('"at":3000'));
  const again = new StuckStops({ file: join(dir, "stuck-stops.json") });
  assert.equal((await again.recent()).length, 3, "the record survives a restart");
});

test("resume items: a chat goes through the chat area, a task through the task inbox area", () => {
  const c = resumeItemOf(rec());
  assert.equal(c.source, "chat");
  assert.equal(c.link, "#/c/c1");
  assert.equal(c.detail, "Stopped: no progress for 15 min");
  const t = resumeItemOf(rec({ kind: "task", ref: "t-9" }));
  assert.equal(t.id, "inbox:t-9");
  assert.equal(t.source, "inbox");
});

test("the card takes a pushed stop at run time; Continue brings the chat back, then it leaves the card", async () => {
  const dir = await tmp();
  const board = new ResumeBoard(join(dir, "resume.json"));
  let list = [{ id: "c1", at: new Date(1_000).toISOString(), why: "stuck" as const, minutes: 15 }];
  const resumed: string[] = [];
  board.add("chat", chatResumeSource({ working: () => [], runningTool: () => undefined, interrupted: async () => list, resume: async (id, dismiss) => { resumed.push(`${id}:${dismiss}`); list = list.filter((x) => x.id !== id); return true; }, title: () => "Fix the build" }));
  await board.push(resumeItemOf(rec()));
  await board.push({ ...resumeItemOf(rec()), source: "nobody", id: "nobody:x" });
  const { items } = await board.list();
  assert.deepEqual(items.map((i) => [i.id, i.detail]), [["chat:c1", "Stopped: no progress for 15 min"]]);
  assert.equal(await board.act("chat:c1", "continue", { local: true }), true);
  assert.deepEqual(resumed, ["c1:false"]);
  assert.equal((await board.list()).items.length, 0);
});

test("a chat the person is using is never stuck: a message or an approval answer counts as progress", async () => {
  let t = 0;
  let touched = 0;
  const minutes: number[] = [];
  const { chat, emit } = fakeChat();
  const off = watchChatTurns(chat as never, { on: () => false, limits: () => ({}), now: () => t, everyMs: 10, autoStop: () => 15, touched: () => touched, onStuck: (m) => void minutes.push(m) });
  emit({ type: "status", status: "running" });
  await new Promise((r) => setTimeout(r, 25)); // flake-scan-ok: lets the first look take the fingerprint
  t = 10 * MIN;
  touched = t;
  await new Promise((r) => setTimeout(r, 40)); // flake-scan-ok: a negative check, the watcher ticks every 10 ms
  t = 20 * MIN;
  await new Promise((r) => setTimeout(r, 40)); // flake-scan-ok: a negative check: 10 min after the touch
  assert.equal(chat.stops, 0, "the touch restarted the clock");
  t = 26 * MIN;
  await waitFor(() => chat.stops === 1);
  assert.deepEqual(minutes, [15], "the stop is heard once");
  assert.ok(isStuckNote(chat.notes[0]));
  assert.match(chat.notes[0] ?? "", /Continue what was running/);
  off();
});

test("a running game holds the chat's clock", async () => {
  let t = 0;
  let game = true;
  const { chat, emit } = fakeChat();
  const off = watchChatTurns(chat as never, { on: () => false, limits: () => ({}), now: () => t, everyMs: 10, autoStop: () => 15, hold: () => game });
  emit({ type: "status", status: "running" });
  t = 60 * MIN;
  await new Promise((r) => setTimeout(r, 40)); // flake-scan-ok: a negative check, the watcher ticks every 10 ms
  assert.equal(chat.stops, 0);
  game = false;
  t = 76 * MIN;
  await waitFor(() => chat.stops === 1);
  off();
});

test("the status tool lists the last stops", async () => {
  assert.match(stuckRecentText([]), /No run was stopped/);
  const [status] = stuckStopTools({ inbox: () => ({}), putInbox: async () => undefined, now: () => 0, recent: async () => [rec()] });
  const out = (await status!.run({}, {} as never)) as { output: string };
  assert.match(out.output, /Last stops for no progress:\n- .*Chat "Fix the build" stopped/);
});
