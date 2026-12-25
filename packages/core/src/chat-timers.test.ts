import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECKBACKS_PER_DAY, ChatTimers, parseWhen, TIMER_MAX_MS, TIMERS_PER_CHAT, timerTools } from "./chat-timers.js";

const T0 = Date.parse("2026-11-15T01:00:00Z");

test("chat timers replan after edits, fire on time, and catch up once after a clock jump", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timeouts = t.mock.method(globalThis, "setTimeout");
  const dir = await mkdtemp(join(tmpdir(), "kesher-timers-"));
  let now = T0;
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const advance = (ms: number) => {
    now += ms;
    elapsed += ms;
    t.mock.timers.tick(ms);
  };
  const sent: string[] = [];
  const replies = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const timers = new ChatTimers(join(dir, "timers.json"), {
    exists: async () => true,
    send: async (_id, message) => {
      sent.push(message);
      replies[sent.length - 1]?.resolve();
    },
  }, () => now);
  t.after(() => timers.stop());
  await timers.start();
  assert.equal(timeouts.mock.callCount(), 0);
  const long = await timers.add("c", "Long wait", now + TIMER_MAX_MS);
  const edited = await timers.add("c", "Edited", now + 120_000);
  const cancelled = await timers.add("c", "Cancelled", now + 30_000);
  assert.ok(typeof edited !== "string" && typeof cancelled !== "string" && typeof long !== "string");
  assert.equal(await timers.cancel(cancelled.id), true);
  const editedDue = now + 60_000;
  assert.equal(await timers.reschedule(edited.id, { at: new Date(editedDue).toISOString() }), edited);
  advance(59_999);
  assert.deepEqual(sent, []);
  advance(1);
  await replies[0]!.promise;
  assert.ok(sent[0]?.endsWith(": Edited"));
  now = long.due + 3_600_000;
  // The wall clock jumped during sleep, but the timeout only sees elapsed time.
  advance(10 * 60_000);
  await replies[1]!.promise;
  assert.match(sent[1]!, /late.*Long wait/);
  assert.deepEqual(timers.list(), []);
  const count = timeouts.mock.callCount();
  now = long.due - 60_000;
  advance(10 * 60_000);
  assert.equal(timeouts.mock.callCount(), count);
  assert.equal(sent.length, 2);
});

test("parseWhen reads 'in' and 'at', and refuses the past, too soon and too far", () => {
  assert.equal(parseWhen({ in: "45m" }, T0), T0 + 45 * 60_000);
  assert.equal(parseWhen({ in: "in 2 hours" }, T0), T0 + 2 * 3_600_000);
  assert.equal(parseWhen({ in: "1d" }, T0), T0 + 86_400_000);
  assert.equal(parseWhen({ in: "90 seconds" }, T0), T0 + 90_000);
  assert.equal(parseWhen({ at: "2026-11-15T09:00:00Z" }, T0), Date.parse("2026-11-15T09:00:00Z"));
  assert.match(String(parseWhen({ in: "5s" }, T0)), /30 seconds/);
  assert.match(String(parseWhen({ in: "40d" }, T0)), /30 days/);
  assert.match(String(parseWhen({ at: "2020-01-01T00:00:00Z" }, T0)), /30 seconds/);
  assert.match(String(parseWhen({ in: "soon" }, T0)), /number and a unit/);
  assert.match(String(parseWhen({}, T0)), /Give "in"/);
});

test("a due timer goes into its chat once, is kept on disk, and a cancelled one never fires", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-timers-"));
  let now = T0;
  const sent: Array<[string, string]> = [];
  const timers = new ChatTimers(join(dir, "timers.json"), { send: async (c, t) => void sent.push([c, t]), exists: async (c) => c !== "gone" }, () => now);
  const a = await timers.add("c1", "Check the build", T0 + 60_000);
  const b = await timers.add("c1", "Never", T0 + 120_000);
  await timers.add("gone", "Deleted chat", T0 + 60_000);
  assert.ok(typeof a !== "string" && typeof b !== "string");
  assert.equal(JSON.parse(await readFile(join(dir, "timers.json"), "utf8")).length, 3);
  assert.ok(await timers.cancel(b.id));
  assert.equal(await timers.cancel(b.id), false);
  now = T0 + 61_000;
  await timers.tick();
  await timers.tick();
  assert.deepEqual(sent, [["c1", "⏰ Timer: Check the build"]]);
  assert.equal(timers.list().length, 0);
});

test("a timer that came due while KesherAI was closed says it is late", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-timers-"));
  let now = T0;
  const sent: string[] = [];
  const timers = new ChatTimers(join(dir, "timers.json"), { send: async (_c, t) => void sent.push(t), exists: async () => true }, () => now);
  await timers.add("c1", "Look again", T0 + 60_000);
  now = T0 + 3_600_000;
  await timers.tick();
  assert.match(sent[0]!, /late/);
});

test("at most 10 timers wait per chat", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-timers-"));
  const timers = new ChatTimers(join(dir, "timers.json"), { send: async () => undefined, exists: async () => true }, () => T0);
  for (let i = 0; i < TIMERS_PER_CHAT; i++) assert.notEqual(typeof (await timers.add("c1", `t${i}`, T0 + 60_000 + i)), "string");
  assert.match(String(await timers.add("c1", "one more", T0 + 99_000)), /already has 10/);
  assert.notEqual(typeof (await timers.add("c2", "another chat", T0 + 99_000)), "string");
});

test("notify_user: one a minute per chat, across turns", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-timers-"));
  let now = T0;
  const notes: string[] = [];
  const timers = new ChatTimers(join(dir, "timers.json"), { send: async () => undefined, exists: async () => true }, () => now);
  const tools = () => timerTools(timers, "chat-n", async (_t, b) => void notes.push(b), () => now);
  const notify = (t: ReturnType<typeof tools>) => t.find((x) => x.spec.name === "notify_user")!;
  const ctx = {} as Parameters<ReturnType<typeof tools>[0]["run"]>[1];
  await notify(tools()).run({ message: "Build finished" }, ctx);
  // A new turn makes the tools again: the limit still holds.
  await assert.rejects(notify(tools()).run({ message: "Again" }, ctx), /less than a minute/);
  now += 61_000;
  await notify(tools()).run({ message: "Again" }, ctx);
  assert.deepEqual(notes, ["Build finished", "Again"]);
  const set = tools().find((x) => x.spec.name === "set_timer")!;
  assert.match((await set.run({ in: "45m", prompt: "Check" }, ctx)).output, /in 45 minutes/);
  await assert.rejects(set.run({ in: "1s", prompt: "Check" }, ctx), /30 seconds/);
});

test("check_back_later: 1..720 minutes, 5 waiting per chat, kept on disk, fires as a [KesherAI] turn and tells the phone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-checkback-"));
  const file = join(dir, "timers.json");
  let now = T0;
  const sent: Array<[string, string]> = [];
  const phone: string[] = [];
  const deps = { send: async (c: string, t: string) => void sent.push([c, t]), exists: async () => true, onCheckBack: (c: string) => void phone.push(c) };
  const timers = new ChatTimers(file, deps, () => now);
  const tool = timerTools(timers, "c1", async () => undefined, () => now).find((t) => t.spec.name === "check_back_later")!;
  const run = (input: Record<string, unknown>) => tool.run(input as never, {} as never);
  await assert.rejects(run({ minutes: 0, note: "x" }), /1 to 720/);
  await assert.rejects(run({ minutes: 721, note: "x" }), /1 to 720/);
  await assert.rejects(run({ minutes: 5, note: "  " }), /note/);
  for (let i = 1; i <= 5; i++) await run({ minutes: i * 10, note: `Build ${i}` });
  await assert.rejects(run({ minutes: 5, note: "one too many" }), /5 check-backs/);
  // Another chat and plain timers have their own limits.
  assert.ok(typeof (await timers.add("c2", "x", T0 + 60_000, "checkback")) !== "string");
  assert.ok(typeof (await timers.add("c1", "plain", T0 + 60_000)) !== "string");
  // A restart keeps them on disk.
  const again = new ChatTimers(file, deps, () => now);
  await again.start();
  again.stop();
  assert.equal(again.list("c1").length, 6);
  now = T0 + 11 * 60_000;
  await again.tick();
  assert.deepEqual(sent.filter(([c]) => c === "c1").map(([, t]) => t).sort(), ["[KesherAI] Check-back: Build 1", "⏰ Timer (late: KesherAI was closed when it was due): plain"]);
  assert.ok(phone.includes("c1"));
  // Due while KesherAI was closed: still fires, marked late.
  now = T0 + 3 * 3_600_000;
  await again.tick();
  assert.ok(sent.some(([, t]) => /^\[KesherAI\] Check-back \(late: KesherAI was closed when it was due\): Build 5$/.test(t)));
  assert.equal(again.list("c1").length, 0);
});

test("check_back_later: at most CHECKBACKS_PER_DAY set per chat in a day, so a waiting model cannot wake the chat for ever", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-checkback-day-"));
  let now = T0;
  const timers = new ChatTimers(join(dir, "timers.json"), { send: async () => undefined, exists: async () => true }, () => now);
  for (let i = 0; i < CHECKBACKS_PER_DAY; i++) {
    const t = await timers.add("c1", "build?", now + 60_000, "checkback");
    assert.ok(typeof t !== "string", `check-back ${i}`);
    await timers.cancel(t.id);
    now += 60_000;
  }
  assert.match(String(await timers.add("c1", "build?", now + 60_000, "checkback")), /check-backs today/);
  assert.ok(typeof (await timers.add("c2", "x", now + 60_000, "checkback")) !== "string", "other chats are not counted");
  now += 24 * 3_600_000;
  assert.ok(typeof (await timers.add("c1", "build?", now + 60_000, "checkback")) !== "string", "a day later it may wait again");
});

test("reschedule moves a one-shot timer and a scheduled task, with the same rules as making them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-timers-"));
  const now = T0;
  const timers = new ChatTimers(join(dir, "timers.json"), { send: async () => undefined, exists: async () => true }, () => now);
  const timer = (await timers.add("c1", "Check the build", T0 + 60_000)) as { id: string; due: number };
  const task = (await timers.schedule("c1", { name: "News", prompt: "Summarise", when: "daily 08:30" })) as { id: string; due: number };
  const once = (await timers.schedule("c1", { name: "Once", prompt: "Do it", when: "2026-11-20T09:00" })) as { id: string };

  // a timer: a new time; the past, too soon, too far and an unreadable time are refused with a message; unknown id is undefined
  const r1 = (await timers.reschedule(timer.id, { at: "2026-11-16T09:00:00Z" })) as { due: number };
  assert.equal(r1.due, Date.parse("2026-11-16T09:00:00Z"));
  assert.match(String(await timers.reschedule(timer.id, { at: "2020-01-01T00:00:00Z" })), /30 seconds/);
  assert.match(String(await timers.reschedule(timer.id, { at: "2027-06-01T00:00:00Z" })), /30 days/);
  assert.match(String(await timers.reschedule(timer.id, { at: "soon" })), /date and time/);
  assert.equal(timers.list().find((x) => x.id === timer.id)!.due, r1.due, "a refused change leaves the time alone");
  assert.equal(await timers.reschedule("nope", { at: "2026-11-16T09:00:00Z" }), undefined);

  // a repeating task: a new rule, the next run counted again from now
  const r2 = (await timers.reschedule(task.id, { when: "every 6 hours" })) as { due: number; when: string };
  assert.equal(r2.when, "every 6 hours");
  assert.equal(r2.due, now + 6 * 3_600_000);
  const r3 = (await timers.reschedule(task.id, { when: "weekly mon 18:00" })) as { due: number; when: string };
  assert.equal(r3.when, "weekly mon 18:00");
  assert.ok(r3.due > now && new Date(r3.due).getDay() === 1 && new Date(r3.due).getHours() === 18);
  assert.match(String(await timers.reschedule(task.id, { when: "every 0 hours" })), /once an hour/);
  assert.match(String(await timers.reschedule(task.id, { when: "2020-01-01T09:00" })), /passed/);
  assert.match(String(await timers.reschedule(task.id, { at: "2026-12-01T09:00" })), /repeats/, "a repeating task is moved by its rule, not by a time");

  // a one-time task takes `at`; a paused one stays paused
  await timers.setPaused(once.id, true);
  const r4 = (await timers.reschedule(once.id, { at: "2026-12-01T09:00" })) as { due: number; paused?: boolean };
  assert.equal(r4.due, Date.parse("2026-12-01T09:00"));
  assert.equal(r4.paused, true);

  // kept on disk
  const saved = JSON.parse(await readFile(join(dir, "timers.json"), "utf8")) as Array<{ id: string; when?: string }>;
  assert.equal(saved.find((x) => x.id === task.id)!.when, "weekly mon 18:00");
});
