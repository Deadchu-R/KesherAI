import { test } from "node:test";
import assert from "node:assert/strict";
import { SKIPPABLE, type ClaudeQuota, type InboxTaskView, type LeadContextInput } from "@kesher/shared";
import { TaskChatDesk, type TaskChatDeps } from "./hub-task-chat.js";
import { checkForDuplicates, keywordKeys, LeadDesk, type DupTask } from "./lead-chat.js";

const task = (id: string, title: string, status: string) => ({ id, title, status, runBy: "local", executor: "local" }) as unknown as InboxTaskView;

/** A lead desk over a real task desk with fake actions; `did` records what Apply did. */
function setup(o: { quota?: ClaudeQuota; model?: string; tasks?: LeadContextInput["tasks"]; inboxTasks?: InboxTaskView[] } = {}) {
  const did: string[] = [];
  const asked: string[] = [];
  let now = 1_000_000;
  const deps: TaskChatDeps = {
    inboxTasks: async () => o.inboxTasks ?? [task("r-1", "Fix the hub page", "waiting")],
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
  const input: LeadContextInput = { handoff: "## State\n- Released 0.6.1.", workList: "## Alpha\n- ⬜ build it", tasks: o.tasks ?? [] };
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

  /** The pairs from the review of 2.12: two open tasks, four tasks against done ones, one id twice. */
  const reviewBoard: DupTask[] = [
  { taskId: "g-20261127-07", title: "Fix bidi rendering in notifications", state: "waiting" },
  { taskId: "r-20261201-01", title: "Overlay chip with FPS on the game screen", state: "done" },
  { taskId: "r-20261201-33", title: "Wear OS installer", state: "done" },
  { taskId: "r-20261201-67", title: "GGUF model parser task", state: "done" },
  { taskId: "r-20261201-117", title: "bidi layout fix for Hebrew notifications", state: "queued" },
  { taskId: "r-20261201-133", title: "Add GGUF parser for local models", state: "waiting" },
  { taskId: "r-20261201-193", title: "Add overlay chip for FPS in the HUD", state: "waiting" },
  { taskId: "r-20261201-194", title: "Overlay chip and FPS in the HUD", state: "done" },
  { taskId: "r-20261201-196", title: "FPS overlay chip settings", state: "done" },
  { taskId: "r-20261201-47", title: "Build the Wear OS companion installer app", state: "waiting" },
  { taskId: "r-20261202-23", title: "Sync research reports to Drive", state: "waiting" },
  { taskId: "r-20261202-23", title: "Sync research reports to Drive", state: "waiting" },
  ];

  test("duplicate check: every pair from the review — open against open, open against done, one id twice", () => {
  const pairs = checkForDuplicates(reviewBoard);
  assert.deepEqual(
    [...new Set(pairs.map((p) => `${p.keep.taskId} > ${p.skip.taskId} (${p.why})`))].sort(),
    [
      "g-20261127-07 > r-20261201-117 (title)",
      "r-20261201-01 > r-20261201-193 (ended)",
      "r-20261201-194 > r-20261201-193 (ended)",
      "r-20261201-196 > r-20261201-193 (ended)",
      "r-20261201-33 > r-20261201-47 (ended)",
      "r-20261201-67 > r-20261201-133 (ended)",
      "r-20261202-23 > r-20261202-23 (id)",
    ],
    "the review's pairs: bidi, three overlay chips, the Wear OS installer, the GGUF parser, the same id twice",
  );
  for (const p of pairs) {
    assert.ok(SKIPPABLE.has(p.skip.state), `${p.skip.taskId} is open, so the skip can be carried out`);
    assert.ok(p.score >= 0.7, `an offered pair matches at least 0.7 (${p.keep.taskId} / ${p.skip.taskId}: ${p.score})`);
  }
  assert.equal(pairs[0]!.why, "id", "the same id is reported first");
  });

  test("keyword keys: filler out, one stem for both forms of a word, one task is no duplicate", () => {
  assert.deepEqual(keywordKeys("Add the Wear OS installer"), ["wear", "os", "install"]);
  assert.deepEqual(new Set(keywordKeys("installed installing installer")), new Set(["install"]));
  assert.ok(!keywordKeys("התקנה של המשימה").includes("של"), "Hebrew filler is dropped too");
  assert.equal(checkForDuplicates([{ taskId: "a", title: "Sync research reports to Drive", state: "waiting" }]).length, 0);
  });

  test("the lead chat lists every pair and skips them all in one tap", async () => {
  const s = setup({
    tasks: reviewBoard.map((t) => ({ taskId: t.taskId, title: t.title, state: t.state, executor: "local" })),
    inboxTasks: reviewBoard.map((t) => task(t.taskId, t.title, t.state)),
  });
  const a = await s.ask("say", { text: "check for duplicate tasks or done things that came back" });
  assert.equal(a.lead?.route, "tasks");
  assert.ok(a.proposal, "one confirm card");
  assert.equal(a.proposal!.destructive, true, "skipping tasks asks for an explicit confirm");
  const skips = a.proposal!.actions.filter((x) => x.op === "skip");
  assert.deepEqual(
    new Set(skips.map((x) => x.taskId)),
    new Set(["r-20261201-47", "r-20261201-117", "r-20261201-133", "r-20261201-193", "r-20261202-23"]),
    "one action per task to skip (three pairs share the overlay chip)",
  );
  assert.match(a.text, /7 duplicates found/);
  for (const id of ["r-20261201-47", "r-20261201-117", "r-20261201-133", "r-20261201-193", "r-20261202-23"]) {
    assert.ok(a.text.includes(id), `${id} is named in the list`);
  }
  await s.ask("apply", { proposalId: a.proposal!.id, confirmBulk: true });
  assert.equal(s.did.filter((d) => d.startsWith("skip:")).length, 5, "one tap skips all of them");
  });

  test("a board with no duplicates says so, and a pair in the middle band goes to the local model", async () => {
  const clean = await setup().ask("say", { text: "check for duplicates" });
  assert.equal(clean.proposal, undefined);
  assert.match(clean.text, /No duplicates/);
  const near = [
    { taskId: "r-1", title: "Fix the sidebar badge count on the phone", state: "waiting", executor: "local" },
    { taskId: "r-2", title: "Fix hub sidebar badge layout", state: "queued", executor: "local" },
  ];
  const alone = await setup({ tasks: near }).ask("say", { text: "check for duplicates" });
  assert.equal(alone.proposal, undefined, "0.6 without a model to tie-break stays out");
  const asked = await setup({ tasks: near, model: "yes" }).ask("say", { text: "check for duplicates" });
  assert.ok(asked.proposal, "the local model said yes, so it is offered");
  });
