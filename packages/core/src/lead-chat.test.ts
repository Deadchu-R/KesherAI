import { test } from "node:test";
import assert from "node:assert/strict";
import type { ClaudeQuota, InboxTaskView, LeadContextInput } from "@kesher/shared";
import { TaskChatDesk, type TaskChatDeps } from "./hub-task-chat.js";
import { LeadDesk } from "./lead-chat.js";

const task = (id: string, title: string, status: string) => ({ id, title, status, runBy: "local", executor: "local" }) as unknown as InboxTaskView;

/** A lead desk over a real task desk with fake actions; `did` records what Apply did. */
function setup(o: { quota?: ClaudeQuota; model?: string } = {}) {
  const did: string[] = [];
  const asked: string[] = [];
  let now = 1_000_000;
  const deps: TaskChatDeps = {
    inboxTasks: async () => [task("r-1", "Fix the hub page", "waiting")],
    addTask: async (t) => {
      did.push(`add:${t.title.slice(0, 30)}:${t.executor}:${t.kind ?? ""}:${t.size ?? ""}`);
      asked.push(t.goal);
      return task("n1", t.title, "waiting");
    },
    addResearch: async (topic) => (did.push(`research:${topic}`), 7),
    removeResearch: async (id) => void did.push(`unresearch:${id}`),
    companion: async (c) => (did.push(`companion:${c}`), { ok: true, text: "done" }),
    inboxCommand: async (a, id) => (did.push(`${a}:${id}`), { ok: true, text: "ok" }),
  };
  const tasks = new TaskChatDesk(deps, () => now);
  const input: LeadContextInput = { handoff: "## State\n- Released 0.6.1.", workList: "## Alpha\n- ⬜ build it", tasks: [], researchIndex: [{ id: "r-20261203-56", title: "Gemini research: Light/heavy GPU profile switching for a local AI app" }] };
  const lead = new LeadDesk(
    { tasks, gather: async () => input, ...(o.quota ? { claudeQuota: async () => o.quota } : {}), ...(o.model ? { complete: async (m) => (asked.push(m.map((x) => x.content).join("\n")), o.model!), hasModel: () => true } : {}) },
    () => now,
  );
  const ask = (op: "say" | "apply" | "cancel" | "undo", extra: object = {}) => lead.handle({ chatId: "c1", op, at: now, ...extra });
  return { lead, ask, did, asked, tick: (ms: number) => (now += ms) };
}

test("research: a confirm card first, then the prompt joins the queue, and Undo takes it out", async () => {
  const s = setup();
  const a = await s.ask("say", { text: "תחקור איך Photoshop עושה בחירת נושא" });
  assert.equal(a.kind, "reply");
  assert.equal(a.lead?.route, "research");
  assert.equal(a.lead?.worker, "Gemini");
  assert.deepEqual(s.did, [], "nothing before Apply");
  assert.equal(a.proposal?.actions[0]?.op, "research");
  assert.deepEqual(a.lead?.estimate, { size: "M", priority: "noise", why: "new" }, "the proposal carries the lead's size and priority guess");
  const r = await s.ask("apply", { proposalId: a.proposal!.id });
  assert.deepEqual([r.kind, r.done], ["applied", 1]);
  assert.deepEqual(s.did, ["research:איך Photoshop עושה בחירת נושא"]);
  const u = await s.ask("undo");
  assert.equal(u.kind, "undone");
  assert.deepEqual(s.did.slice(1), ["unresearch:7"]);
});

test("design: a design task with a title of at most 160 characters", async () => {
  const s = setup();
  const a = await s.ask("say", { text: `עצב מסך ${"הגדרות ".repeat(40)}` });
  assert.equal(a.lead?.route, "design");
  const act = a.proposal!.actions[0]!;
  assert.equal(act.op, "add");
  await s.ask("apply", { proposalId: a.proposal!.id });
  assert.match(s.did[0]!, /^add:עיצוב: .*:auto:design:/);
  assert.match(s.asked[0]!, /every board title is at most 160 characters/);
});

test("code: M non-sensitive work goes to Gemini code with only the code slice of the context", async () => {
  const s = setup();
  const a = await s.ask("say", { text: "add an export button to the notes page" });
  assert.equal(a.lead?.route, "code");
  assert.match(a.text, /Gemini/i);
  await s.ask("apply", { proposalId: a.proposal!.id });
  assert.match(s.did[0]!, /:gemini-code::M$/);
  assert.match(s.asked[0]!, /Project context \(titles and counts only\):\nSTATE: /);
  assert.ok(!s.asked[0]!.includes("WORK LIST"), "the work list is not in a code task's slice");
});

test("code: big or security work goes to Claude Code, which waits for the owner's Run", async () => {
  const s = setup({ quota: { at: 1, sevenDay: { usedPercentage: 40, resetsAt: 9_999_999_999 } } });
  const a = await s.ask("say", { text: "rewrite the architecture of the engine plugins" });
  assert.equal(a.lead?.worker, "Claude Code");
  assert.match(a.text, /Run|הרצה/);
  await s.ask("apply", { proposalId: a.proposal!.id });
  assert.match(s.did[0]!, /:claude::L$/);
});

test("quota guard: at 95% of the week Claude Code gets nothing; other executors still do", async () => {
  const s = setup({ quota: { at: 1, sevenDay: { usedPercentage: 96, resetsAt: 9_999_999_999 } } });
  const a = await s.ask("say", { text: "fix the auth token refresh" });
  assert.equal(a.proposal, undefined);
  assert.match(a.text, /95%/);
  assert.equal(a.lead?.worker, "Claude Code");
  const b = await s.ask("say", { text: "add an export button to the notes page" });
  assert.ok(b.proposal, "free executors are not blocked");
});

test("companion: confirmed first; repair runs the Companion command", async () => {
  const s = setup();
  const a = await s.ask("say", { text: "תתקן את KesherAI" });
  assert.equal(a.lead?.route, "companion");
  assert.deepEqual(s.did, []);
  await s.ask("apply", { proposalId: a.proposal!.id });
  assert.deepEqual(s.did, ["companion:repair"]);
});

test("a key in the message is never passed on to an agent", async () => {
  const s = setup();
  const a = await s.ask("say", { text: "fix the bug, use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCD" });
  assert.equal(a.proposal, undefined);
  assert.match(a.text, /key or a token/);
  assert.deepEqual(s.did, []);
});

test("confirm, cancel and undo of the task chat pass through unchanged; a task sentence stays with the board", async () => {
  const s = setup();
  const a = await s.ask("say", { text: "move the hub tasks to the top" });
  assert.equal(a.lead?.route, "tasks");
  assert.equal(a.proposal?.actions[0]?.op, "priority");
  const c = await s.ask("cancel", { proposalId: a.proposal!.id });
  assert.equal(c.kind, "cancelled");
  assert.equal(c.lead, undefined, "pass-through answers carry no routing note");
  assert.equal((await s.ask("apply", { proposalId: a.proposal!.id })).kind, "refused", "a cancelled proposal cannot be applied");
  assert.equal((await s.ask("undo")).kind, "refused", "nothing to undo");
});

test("status and next come from the context pack without the model; a question uses the model with the pack", async () => {
  const s = setup({ model: "Two items." });
  const st = await s.ask("say", { text: "מה המצב" });
  assert.equal(st.lead?.route, "status");
  assert.match(st.text, /0\.6\.1/);
  const nx = await s.ask("say", { text: "what's next" });
  assert.match(nx.text, /Alpha ✅0 ⬜1 → build it/);
  assert.equal(s.asked.length, 0, "no model call for status or next");
  const q = await s.ask("say", { text: "איפה שמור קובץ ההגדרות?" });
  assert.equal(q.text, "Two items.");
  assert.match(s.asked[0]!, /Context:\nSTATE: /);
});

test("check before add: a research already in docs/research/INDEX.md is answered with its number, nothing proposed", async () => {
  const s = setup();
  const a = await s.ask("say", { text: "תחקור GPU profile switching for a local app" });
  assert.equal(a.lead?.route, "research");
  assert.equal(a.proposal, undefined);
  assert.match(a.text ?? "", /^כבר נחקר: r-20261203-56 · /);
  assert.deepEqual(s.did, []);
});
