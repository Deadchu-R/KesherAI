import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxTaskView } from "@kesher/shared";
import { TaskChatDesk, type TaskChatDeps } from "./hub-task-chat.js";

const task = (id: string, title: string, status: string, runBy = "local", extra: object = {}) => ({ id, title, status, runBy, executor: runBy, ...extra }) as unknown as InboxTaskView;

/** A desk with a fake pool: `says` is what the small model answers, `did` records the inbox actions. */
function setup(says: string | Error, over: Partial<TaskChatDeps> = {}) {
  const did: string[] = [];
  const prompts: string[] = [];
  let now = 1_000_000;
  const deps: TaskChatDeps = {
    inboxTasks: async () => [task("r-1", "Fix the hub page", "waiting", "antigravity"), task("r-2", "Port plugin", "running"), task("r-3", "Fix hub page again", "waiting", "local", { queued: 1 })],
    complete: async (m) => {
      prompts.push(m.map((x) => x.content).join("\n"));
      if (says instanceof Error) throw says;
      return says;
    },
    addTask: async (t) => {
      did.push(`add:${t.title}:${t.executor}`);
      return task("n", t.title, "waiting");
    },
    assign: async (id, to, confirm) => {
      did.push(`assign:${id}:${to}:${confirm}`);
      return { ok: true, text: "ok" };
    },
    inboxCommand: async (a, id) => {
      did.push(`${a}:${id}`);
      return { ok: true, text: "ok" };
    },
    ...over,
  };
  const desk = new TaskChatDesk(deps, () => now);
  const ask = (op: "say" | "apply" | "cancel" | "status" | "summary" | "getmodel", extra: object = {}) => desk.handle({ chatId: "c1", op, at: now, ...extra });
  return { desk, ask, did, prompts, tick: (ms: number) => (now += ms) };
}

const REPLY = JSON.stringify({ reply: "Split and closed", actions: [{ op: "split", id: 1, parts: ["Part A", "Part B"], executor: "local" }, { op: "skip", id: 3 }, { op: "skip", id: 2 }] });

test("say: the model sees the board, the answer is a proposal and nothing changes yet", async () => {
  const s = setup(REPLY);
  const a = await s.ask("say", { text: "split task 1" });
  assert.equal(a.kind, "reply");
  assert.deepEqual(a.proposal!.actions.map((x) => x.op), ["split", "skip"], "the running task cannot be skipped");
  assert.match(s.prompts[0]!, /1 \| Fix the hub page \| antigravity \| waiting/);
  assert.match(s.prompts[0]!, /3 \| Fix hub page again \| local \| queued/);
  assert.deepEqual(s.did, []);
});

test("apply: runs the kept proposal once (split = add parts then skip), a second apply finds nothing", async () => {
  const s = setup(REPLY);
  const p = (await s.ask("say", { text: "x" })).proposal!;
  const r = await s.ask("apply", { proposalId: p.id });
  assert.deepEqual([r.kind, r.done, r.failed], ["applied", 2, 0]);
  assert.deepEqual(s.did, ["add:Part A:local", "add:Part B:local", "inbox-cancel:r-1", "inbox-cancel:r-3"]);
  const again = await s.ask("apply", { proposalId: p.id });
  assert.equal(again.kind, "refused");
  assert.equal(s.did.length, 4);
  assert.equal((await s.ask("apply", { proposalId: "forged" })).kind, "refused", "only the PC's own proposals apply");
});

test("cancel drops the proposal; assign never confirms for the owner; a task that started is not touched", async () => {
  const s = setup(JSON.stringify({ reply: "ok", actions: [{ op: "assign", id: 1, to: "gemini" }, { op: "queue", id: 1 }] }));
  const p = (await s.ask("say", { text: "x" })).proposal!;
  assert.equal((await s.ask("cancel", { proposalId: p.id })).kind, "cancelled");
  assert.equal((await s.ask("apply", { proposalId: p.id })).kind, "refused");
  const q = (await s.ask("say", { text: "y" })).proposal!;
  const r = await s.ask("apply", { proposalId: q.id });
  assert.equal(r.done, 2);
  assert.deepEqual(s.did, ["assign:r-1:gemini:false", "inbox-queue:r-1"]);
  const gone = setup(JSON.stringify({ reply: "ok", actions: [{ op: "skip", id: 1 }] }), { inboxTasks: undefined });
  assert.equal((await gone.ask("say", { text: "x" })).kind, "refused");
});

test("refusals: unreadable model text, no pool, a model error, an old ask, rate limit, busy", async () => {
  assert.deepEqual([(await setup("sorry I cannot").ask("say", { text: "x" })).proposal, (await setup("sorry").ask("say", { text: "x" })).kind], [undefined, "reply"]);
  assert.equal((await setup("{}", { complete: undefined }).ask("say", { text: "x" })).kind, "refused");
  assert.equal((await setup(new Error("boom")).ask("say", { text: "x" })).kind, "refused");
  const s = setup(REPLY);
  assert.equal((await s.desk.handle({ chatId: "c1", op: "say", text: "x", at: 1 })).kind, "refused", "stale");
  for (let i = 0; i < 12; i++) await s.ask("cancel", { proposalId: "p" });
  assert.match((await s.ask("say", { text: "x" })).text, /Too many/);
  let release!: () => void;
  const slow = setup("{}", { complete: () => new Promise<string>((res) => (release = () => res('{"reply":"hi"}'))) });
  const first = slow.ask("say", { text: "a" });
  await new Promise((r) => setImmediate(r));
  assert.match((await slow.ask("say", { text: "b" })).text, /still answering/);
  release();
  assert.equal((await first).text, "hi");
});

test("a proposal expires after 30 minutes", async () => {
  const s = setup(REPLY);
  const p = (await s.ask("say", { text: "x" })).proposal!;
  s.tick(31 * 60_000);
  assert.equal((await s.ask("apply", { proposalId: p.id })).kind, "refused");
});

test("run and stop go through Apply; stop only while running; the model call is held to the schema", async () => {
  let schema: unknown;
  const t = setup(JSON.stringify({ reply: "ok", actions: [{ op: "stop", id: 2 }, { op: "run", id: 1 }] }), { complete: async (_m, o) => ((schema = o.schema), JSON.stringify({ reply: "ok", actions: [{ op: "stop", id: 2 }, { op: "run", id: 1 }] })) });
  const p = (await t.ask("say", { text: "do it" })).proposal!;
  assert.ok(schema && typeof schema === "object");
  assert.deepEqual(t.did, [], "nothing before Apply");
  const r = await t.ask("apply", { proposalId: p.id });
  assert.deepEqual([r.done, r.failed], [2, 0]);
  assert.deepEqual(t.did, ["inbox-cancel:r-2", "inbox-run:r-1"]);
});

test("status: answered from the board without the model, even with no model on this PC", async () => {
  const s = setup(new Error("must not be called"), { complete: undefined });
  const a = await s.ask("status", { lang: "en" });
  assert.equal(a.kind, "reply");
  assert.match(a.text, /Running now: «Port plugin»/);
  assert.match(a.text, /1 queued/);
  assert.deepEqual(s.prompts, []);
});

test("status: counts and the running task in one instant line; the title is Hebrew once translated (cached); summary follows", async () => {
  const calls: string[] = [];
  const s = setup(new Error("unused"), {
    complete: async (m) => {
      calls.push(m[0]!.content.slice(0, 12));
      return m[0]!.content.startsWith("Translate") ? JSON.stringify({ titles: ["תוסף יציאה"] }) : "הכול רץ כרגיל, אין תקועות.";
    },
  });
  const a = await s.ask("status", { lang: "he" });
  assert.match(a.text, /^בלוח: 1 רצות, 1 בתור, 1 ממתינות\./);
  assert.match(a.text, /רצה עכשיו: «תוסף יציאה»/);
  await s.ask("status", { lang: "he" });
  assert.equal(calls.filter((c) => c === "Translate ea").length, 1, "the Hebrew title is cached");
  const f = await s.ask("summary", { lang: "he" });
  assert.equal(f.kind, "reply");
  assert.match(f.text, /הכול רץ/);
});

test("summary: nothing to add (a quiet answer) when there is no model", async () => {
  const s = setup(new Error("unused"), { complete: undefined });
  assert.equal((await s.ask("summary", { lang: "he" })).kind, "cancelled");
});

// --- Managing the whole list by talking (Roee, 2.12): instant intents, confirm cards, bulk safety, the log and Undo ---

/** A desk over a small board that remembers what was changed (and what Undo put back). */
function manage(over: Partial<TaskChatDeps> = {}, tasks: InboxTaskView[] = []) {
  const did: string[] = [];
  const list = tasks.length
    ? tasks
    : [
        task("w-1", "Watch approvals: show the card", "waiting", "local", { category: "0c", addedAt: 1 }),
        task("w-2", "Watch approvals: vibrate", "waiting", "local", { priority: "low", addedAt: 2 }),
        task("w-3", "Fix hub page", "waiting", "local", { addedAt: 3 }),
        task("w-4", "Fix hub page", "waiting", "local", { addedAt: 4 }),
        task("w-5", "Fix hub page", "waiting", "local", { addedAt: 5 }),
        task("w-6", "Port plugin", "running", "local", { addedAt: 6 }),
      ];
  const s = setup("must not be called", {
    inboxTasks: async () => list,
    complete: undefined,
    setCategory: async (id, c) => void did.push(`cat:${id}:${c}`),
    setPriority: async (id, p) => void did.push(`prio:${id}:${p}`),
    unskip: async (id) => void did.push(`unskip:${id}`),
    ...over,
  });
  s.did.length = 0;
  return { ...s, did: s.did, extra: did, list };
}

test("instant: 'move the watch tasks to the top' needs no model, and Apply sets the weight of exactly those tasks", async () => {
  const m = manage();
  const a = await m.ask("say", { text: "move the watch tasks to the top" });
  assert.equal(a.kind, "reply");
  assert.deepEqual(a.proposal!.actions.map((x) => x.op), ["priority", "priority"]);
  assert.equal(a.proposal!.destructive, undefined);
  assert.deepEqual(m.extra, [], "nothing before Apply");
  const r = await m.ask("apply", { proposalId: a.proposal!.id });
  assert.deepEqual([r.done, r.failed], [2, 0]);
  assert.deepEqual(m.extra, ["prio:w-1:high", "prio:w-2:high"]);
});

test("Undo puts back the old category / weight / executor, in reverse, and only once", async () => {
  const m = manage();
  const a = await m.ask("say", { text: "move the watch tasks to the top" });
  await m.ask("apply", { proposalId: a.proposal!.id });
  const c = await m.ask("say", { text: "change the category of fix hub page to 0b" });
  await m.ask("apply", { proposalId: c.proposal!.id });
  m.extra.length = 0;
  const u = await m.ask("undo");
  assert.equal(u.kind, "undone");
  assert.deepEqual(m.extra, ["cat:w-5:", "cat:w-4:", "cat:w-3:"], "the newest change first; a task without a category goes back to the guess");
  const u2 = await m.ask("undo");
  assert.equal(u2.kind, "undone");
  assert.deepEqual(m.extra.slice(3), ["prio:w-2:low", "prio:w-1:normal"], "the old weights come back");
  assert.equal((await m.ask("undo")).kind, "refused", "nothing left to undo");
});

test("log: every applied change, newest first, and Undo of a named row; rows older than 24 hours are gone", async () => {
  const m = manage();
  const a = await m.ask("say", { text: "give the watch approvals to Gemini code" });
  await m.ask("apply", { proposalId: a.proposal!.id });
  const log = await m.ask("log");
  assert.equal(log.kind, "log");
  assert.equal(log.log!.length, 1);
  assert.equal(log.log![0]!.undoable, true);
  assert.deepEqual(m.did.filter((d) => d.startsWith("assign")), ["assign:w-1:gemini-code:false", "assign:w-2:gemini-code:false"]);
  m.did.length = 0;
  await m.ask("undo", { logId: log.log![0]!.id });
  assert.deepEqual(m.did, ["assign:w-2:local:false", "assign:w-1:local:false"], "back to the old executor, in reverse");
  assert.equal((await m.ask("log")).log![0]!.undone, true);
  m.tick(25 * 3_600_000);
  assert.deepEqual((await m.ask("log")).log, []);
});

test("bulk close: a separate confirm is required, the proposal is kept until then, only tasks that have not started are closed, and Undo brings them back", async () => {
  const m = manage();
  const a = await m.ask("say", { text: "skip duplicates" });
  assert.equal(a.proposal!.destructive, true);
  assert.deepEqual(a.proposal!.actions.map((x) => (x as { taskId: string }).taskId), ["w-4", "w-5"]);
  assert.match(a.text, /own confirm/);
  const no = await m.ask("apply", { proposalId: a.proposal!.id });
  assert.equal(no.kind, "refused");
  assert.deepEqual(m.did, [], "nothing closed without the confirm");
  const yes = await m.ask("apply", { proposalId: a.proposal!.id, confirmBulk: true });
  assert.deepEqual([yes.kind, yes.done], ["applied", 2]);
  assert.deepEqual(m.did, ["inbox-cancel:w-4", "inbox-cancel:w-5"]);
  const u = await m.ask("undo");
  assert.deepEqual([u.kind, u.done], ["undone", 2]);
  assert.deepEqual(m.extra, ["unskip:w-5", "unskip:w-4"]);
});

test("a model proposal that closes more than two tasks is a bulk close too", async () => {
  const many = Array.from({ length: 5 }, (_, i) => task(`s-${i}`, `Old ${i}`, "waiting"));
  const m = manage({ complete: async () => JSON.stringify({ reply: "closing", actions: [1, 2, 3, 4].map((id) => ({ op: "skip", id })) }) }, many);
  const a = await m.ask("say", { text: "tidy up please" });
  assert.equal(a.proposal!.destructive, true);
  assert.equal((await m.ask("apply", { proposalId: a.proposal!.id })).kind, "refused");
});

test("status in plain words: today (with low quotas), the quotas per provider, what waits for the owner", async () => {
  const m = manage({ quotas: async () => [{ name: "Antigravity", state: "low", left: 0.1 }, { name: "Gemini", state: "ok", left: 0.9 }] }, [task("q-1", "Approve push", "needs-approval"), task("q-2", "Fix it", "failed"), task("q-3", "Port", "running")]);
  assert.match((await m.ask("say", { text: "what are the quotas" })).text, /Antigravity: 10% left\nGemini: 90% left/);
  assert.match((await m.ask("say", { text: "what waits for me" })).text, /Waiting for your approval \(1\): "Approve push"/);
  assert.match((await m.ask("say", { text: "status" })).text, /Low quota: Antigravity: 10% left/);
  assert.deepEqual(m.prompts, [], "none of these used the model");
});

test("add a task: the model fills title, goal, acceptance, category and size; Apply adds it and sets the category; Undo skips it", async () => {
  const added: Array<Record<string, unknown>> = [];
  const m = manage({
    complete: async () => JSON.stringify({ reply: "new task", actions: [{ op: "add", title: "Fix the login button", goal: "The login button does nothing on the phone", acceptance: "Tapping it signs in", category: "9", size: "S", executor: "gemini-code" }] }),
    addTask: async (t) => (added.push(t), task("n-1", t.title, "waiting")),
  });
  const a = await m.ask("say", { text: "תוסיף משימה לתקן את כפתור ההתחברות" });
  assert.deepEqual(a.proposal!.actions[0], { op: "add", title: "Fix the login button", goal: "The login button does nothing on the phone", acceptance: "Tapping it signs in", category: "9", size: "S", executor: "gemini-code" });
  assert.deepEqual(added, [], "a confirm card first");
  await m.ask("apply", { proposalId: a.proposal!.id });
  assert.deepEqual(added[0], { title: "Fix the login button", goal: "The login button does nothing on the phone", executor: "gemini-code", acceptance: "Tapping it signs in", size: "S" });
  assert.deepEqual(m.extra, ["cat:n-1:9"]);
  await m.ask("undo");
  assert.deepEqual(m.did, ["inbox-cancel:n-1"]);
});

test("add a task without a model (or when it fails): a plain card with a category from the words", async () => {
  const m = manage({ complete: undefined });
  const a = await m.ask("say", { text: "add a task: fix the hub page" });
  assert.equal(a.kind, "reply");
  assert.equal(a.proposal!.actions[0]!.op, "add");
  assert.equal((a.proposal!.actions[0] as { title: string }).title, "fix the hub page");
  const bad = manage({ complete: async () => { throw new Error("boom"); } });
  assert.equal((await bad.ask("say", { text: "add a task: fix the hub page" })).proposal!.actions.length, 1);
});

test("split with an order: a part that waits for an earlier one says so; Undo skips the parts and brings the original back", async () => {
  const added: string[] = [];
  const m = manage({
    complete: async () => JSON.stringify({ reply: "split", actions: [{ op: "split", id: 3, parts: [{ title: "Find the bug" }, { title: "Fix it", after: 1 }], executor: "local" }] }),
    addTask: async (t) => (added.push(t.goal), task(`p-${added.length}`, t.title, "waiting")),
  });
  const a = await m.ask("say", { text: "split the hub task" });
  await m.ask("apply", { proposalId: a.proposal!.id });
  assert.equal(added[0], "Find the bug");
  assert.match(added[1]!, /Depends on part 1: "Find the bug"/);
  m.did.length = 0;
  await m.ask("undo");
  assert.deepEqual(m.did, ["inbox-cancel:p-1", "inbox-cancel:p-2"]);
  assert.deepEqual(m.extra, ["unskip:w-3"]);
});

test("run is applied but cannot be undone: the log row says so", async () => {
  const m = manage({ complete: async () => JSON.stringify({ reply: "ok", actions: [{ op: "run", id: 1 }] }) }, [task("r-1", "Start me", "waiting")]);
  const p = (await m.ask("say", { text: "go" })).proposal!;
  await m.ask("apply", { proposalId: p.id });
  assert.equal((await m.ask("log")).log![0]!.undoable, false);
  assert.equal((await m.ask("undo")).kind, "refused");
});

test("say: the reply so far goes to onPartial while the model writes; without onPartial the model is not streamed", async () => {
  const pieces: string[] = [];
  let streamed: boolean | undefined;
  const s = setup(REPLY, {
    complete: async (_m, o) => {
      streamed = typeof o.onText === "function";
      for (const cut of [8, 14, 22, REPLY.length]) o.onText?.(REPLY.slice(0, cut));
      return REPLY;
    },
  });
  const a = await s.desk.handle({ chatId: "c1", op: "say", text: "split task 1", at: 1_000_000 }, (t) => pieces.push(t));
  assert.equal(streamed, true);
  assert.equal(a.kind, "reply");
  assert.deepEqual(pieces, ["Spli", "Split and cl", "Split and closed"], "nothing before the reply starts");
  await s.desk.handle({ chatId: "c2", op: "say", text: "split task 1", at: 1_000_000 });
  assert.equal(streamed, false);
});

test("a message hands the page's signal to the model call, and the chat is free again after an abort", async () => {
  const page = new AbortController();
  let got: AbortSignal | undefined;
  const t = setup("{}", {
    complete: async (_m, o) => {
      got = o.signal;
      page.abort();
      throw new Error("aborted");
    },
  });
  const r = await t.desk.handle({ chatId: "c1", op: "say", at: 1_000_000, text: "think about the plan" }, undefined, page.signal);
  assert.equal(got, page.signal);
  assert.equal(r.kind, "refused");
  t.tick(1);
  assert.equal((await t.ask("say", { text: "think about the plan" })).text, "The small model did not answer. Try again.", "not left busy");
});

test("missing model: the chat offers it and downloads only on the owner's getmodel", async () => {
  let downloads = 0;
  const s = setup(new Error("no model"), { modelOffer: async () => ({ name: "Small", sizeGb: 1.3 }), downloadModel: async () => void downloads++ });
  const a = await s.ask("say", { text: "x" });
  assert.deepEqual([a.kind, a.getModel?.name, downloads], ["refused", "Small", 0]);
  assert.equal((await s.ask("getmodel")).kind, "reply");
  assert.equal(downloads, 1);
  const there = setup("{}", { modelOffer: async () => undefined, downloadModel: async () => void downloads++ });
  assert.equal((await there.ask("getmodel")).kind, "refused");
  assert.equal(downloads, 1);
});
