import test from "node:test";
import assert from "node:assert/strict";
import { allowRule, ChatService, READ_ONLY_TOOLS } from "./chat.js";
import type { RunOptions, RunOutcome } from "./claude-cli.js";
import type { Say } from "./types.js";

const outcome = (o: Partial<RunOutcome>): RunOutcome => ({ ok: true, timedOut: false, aborted: false, result: "", denials: [], ...o });

function setup(runs: RunOutcome[]) {
  const calls: RunOptions[] = [];
  const notes: Say[] = [];
  const recorded: string[][] = [];
  let folders = ["/proj"];
  const svc = new ChatService({
    runner: { run: async (o) => (calls.push(o), o.onEvent?.({ kind: "tool", tool: "Read", summary: "a.ts" }), runs.shift() ?? outcome({})) },
    handoff: { record: async (f, u, c) => void recorded.push([f, u, c]), render: async () => "HANDOFF" },
    folders: { list: async () => folders, allows: async (p) => folders.includes(p), add: async (p) => (folders.push(p), { ok: true, path: p }), remove: async (p) => void (folders = folders.filter((f) => f !== p)) },
    notify: (s) => notes.push(s),
    random: (min) => min + 7,
  });
  /** Waits until the background run has ended. */
  const idle = async () => { for (let i = 0; i < 50 && (await svc.state()).busy; i++) await new Promise((r) => setTimeout(r, 2)); };
  return { svc, calls, notes, recorded, idle };
}

test("a message runs read-only in the approved folder with the handoff, and the reply is kept", async () => {
  const { svc, calls, recorded, idle } = setup([outcome({ result: "hi there", sessionId: "s1" })]);
  assert.equal((await svc.handle("chat", { text: " hello " })).ok, true);
  await idle();
  const s = await svc.state();
  assert.equal(s.reply, "hi there");
  assert.deepEqual(s.progress, [{ kind: "tool", text: "Read: a.ts" }]);
  assert.deepEqual(calls[0]?.allowedTools, [...READ_ONLY_TOOLS]);
  assert.equal(calls[0]?.cwd, "/proj");
  assert.equal(calls[0]?.appendSystemPrompt, "HANDOFF");
  assert.equal(calls[0]?.prompt, "hello");
  assert.deepEqual(recorded, [["/proj", "hello", "hi there"]]);
});

test("refuses empty text, an unapproved folder, and a second message while busy", async () => {
  const { svc, idle } = setup([outcome({})]);
  assert.equal((await svc.handle("chat", { text: "  " })).ok, false);
  assert.equal((await svc.handle("chat", { text: "x", folder: "/etc" })).ok, false);
  assert.equal((await svc.handle("chat", { text: "x" })).ok, true);
  assert.equal((await svc.handle("chat", { text: "y" })).ok, false);
  await idle();
});

test("no approved folder: asks for one first", async () => {
  const { svc } = setup([]);
  await svc.handle("folders", { remove: "/proj" });
  const r = await svc.handle("chat", { text: "x" });
  assert.equal(r.ok, false);
  assert.match(r.say.en, /folder/);
});

test("a write is a medium-risk card: approve continues the same session with only that tool allowed", async () => {
  const { svc, calls, idle } = setup([outcome({ sessionId: "s1", denials: [{ tool: "Edit", summary: "a.ts" }] }), outcome({ result: "edited", sessionId: "s1" })]);
  await svc.handle("chat", { text: "fix it" });
  await idle();
  const p = (await svc.state()).pending;
  assert.equal(p?.risk, "medium");
  assert.equal(p?.choices, undefined);
  assert.equal((await svc.handle("chat-approve", { id: p?.id, allow: true })).ok, true);
  await idle();
  assert.deepEqual(calls[1]?.allowedTools, [...READ_ONLY_TOOLS, "Edit"]);
  assert.equal(calls[1]?.resume, "s1");
  assert.equal((await svc.state()).reply, "edited");
});

test("a shell command is high risk: three numbers, the right one on the PC; a wrong pick cancels", async () => {
  const { svc, calls, notes, idle } = setup([outcome({ sessionId: "s1", denials: [{ tool: "Bash", summary: "npm test", command: "npm test" }] }), outcome({ result: "ok" })]);
  await svc.handle("chat", { text: "run tests" });
  await idle();
  const p = (await svc.state()).pending;
  assert.equal(p?.risk, "high");
  assert.equal(p?.choices?.length, 3);
  assert.ok(p?.choices?.includes(17));
  assert.match(notes[0]?.en ?? "", /pick 17/);
  assert.equal(JSON.stringify(await svc.state()).includes('"code"'), false);
  const wrong = await svc.handle("chat-approve", { id: p?.id, allow: true, code: 99 });
  assert.equal(wrong.ok, false);
  assert.equal((await svc.state()).pending, undefined);
  assert.equal(calls.length, 1);

  const again = setup([outcome({ sessionId: "s2", denials: [{ tool: "Bash", summary: "npm test", command: "npm test" }] }), outcome({ result: "ok" })]);
  await again.svc.handle("chat", { text: "run tests" });
  await again.idle();
  const q = (await again.svc.state()).pending;
  assert.equal((await again.svc.handle("chat-approve", { id: q?.id, allow: true, code: 17 })).ok, true);
  await again.idle();
  assert.deepEqual(again.calls[1]?.allowedTools?.at(-1), "Bash(npm test)");
});

test("Deny changes nothing and runs nothing; a stale id is refused", async () => {
  const { svc, calls, idle } = setup([outcome({ sessionId: "s1", denials: [{ tool: "Write", summary: "x" }] })]);
  await svc.handle("chat", { text: "w" });
  await idle();
  const p = (await svc.state()).pending;
  assert.equal((await svc.handle("chat-approve", { id: "other", allow: true })).ok, false);
  assert.equal((await svc.handle("chat-approve", { id: p?.id, allow: true })).ok, false);
  assert.equal(calls.length, 1);
});

test("allowRule: exact command, no wide rule from brackets or line breaks", () => {
  assert.equal(allowRule({ tool: "Bash", summary: "", command: "git status" }), "Bash(git status)");
  assert.equal(allowRule({ tool: "Bash", summary: "", command: "echo $(rm x)" }), undefined);
  assert.equal(allowRule({ tool: "Bash", summary: "", command: "a\nb" }), undefined);
  assert.equal(allowRule({ tool: "Edit", summary: "" }), "Edit");
  assert.equal(allowRule({ tool: "bad tool(", summary: "" }), undefined);
});

test("timeouts and failures show a readable message in both languages", async () => {
  const t = setup([outcome({ ok: false, timedOut: true })]);
  await t.svc.handle("chat", { text: "x" });
  await t.idle();
  const s = await t.svc.state();
  assert.ok(s.error?.en && s.error.he);
  assert.equal(s.reply, undefined);
});
