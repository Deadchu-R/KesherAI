import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStep } from "./agent-watch.js";
import { EXPLORE_NOTE, ExploreBudget, ITEM_PLAN_HEADING, planFrom, withItemPlan, type GateCall } from "./explore-budget.js";
import { PLAN_NUDGE, SelfWork, type SelfWorkDeps } from "./self-work.js";
import { TaskBoard, tooBigForSelfWork } from "./task-board.js";
import { taskBoardTool } from "./task-board-tool.js";

const read = (path = "src/a.ts"): GateCall => ({ name: "read_file", risk: "read", path });

test("explore budget: reads past the budget are refused with the note; a write still works and opens reading again", () => {
  const b = new ExploreBudget(3);
  for (let i = 0; i < 3; i++) assert.equal(b.gate(read()), undefined);
  assert.equal(b.gate({ name: "search", risk: "read" }), EXPLORE_NOTE);
  assert.equal(b.gate(read(".kesher-self/plan.md")), undefined, "the run's own notes are free");
  assert.equal(b.gate({ name: "run_command", risk: "exec" }), undefined, "tests and the check still run");
  assert.equal(b.gate({ name: "task_board", risk: "safe" }), undefined, "the board stays open");
  assert.equal(b.gate({ name: "write_file", risk: "write", path: ".kesher-self/plan.md" }), undefined);
  assert.equal(b.gate(read()), EXPLORE_NOTE, "writing the plan is not the first change");
  assert.equal(b.gate({ name: "edit_file", risk: "write", path: "src/a.ts" }), undefined, "a write is never refused");
  assert.equal(b.gate(read()), undefined, "after the first write, reading is open again");
  b.reset();
  assert.equal(b.used, 0);
});

test("plan: read from a PLAN block (up to 6 lines, a file named), kept under its heading in plan.md", () => {
  const plan = planFrom("I looked at the parser.\n\n**PLAN:**\n1. packages/core/src/parse.ts: trim the key\n2. parse.test.ts: a test for it\n- run the tests\n\nITEM DONE: t3");
  assert.deepEqual(plan, ["packages/core/src/parse.ts: trim the key", "parse.test.ts: a test for it", "run the tests"]);
  assert.equal(planFrom("PLAN:\n- think harder\n- then do it"), undefined, "a plan that names no file is not a plan");
  assert.equal(planFrom("ITEM DONE: t3"), undefined);
  const md = withItemPlan("- [ ] t3\n\n## Decisions\nnone\n", "", ["a.ts: x"]);
  assert.match(md, new RegExp(`${ITEM_PLAN_HEADING}\\n- a\\.ts: x\\n`));
  const again = withItemPlan(md, "t4", ["b.ts: y"]);
  assert.equal(again.split(ITEM_PLAN_HEADING).length, 2, "replaced, not added twice");
  assert.match(again, /Item: t4\n- b\.ts: y/);
  assert.match(again, /## Decisions/);
});

test("board: M/L or long tasks are too big for self-work unless Roee handed them over; the tool will not claim them", async () => {
  assert.equal(tooBigForSelfWork({ title: "Overlay window (M): click-through" }), "marked M");
  assert.equal(tooBigForSelfWork({ title: "Search", details: "size: L" }), "marked L");
  assert.equal(tooBigForSelfWork({ title: "Fix a typo (S)" }), undefined);
  assert.equal(tooBigForSelfWork({ title: "x", details: "y".repeat(700) }), "longer than 600 characters");
  assert.equal(tooBigForSelfWork({ title: "Overlay (L)", forKesher: true }), undefined);
  const root = await mkdtemp(join(tmpdir(), "kesher-explore-"));
  const board = new TaskBoard(join(root, "board.json"));
  await board.change("claude", [{ op: "add", title: "Overlay window (M)", size: "small" }, { op: "add", title: "Fix the label (S)", size: "small" }]);
  const tool = taskBoardTool(board);
  const run = (input: Record<string, unknown>) => tool.run(input, {} as never) as Promise<{ output: string }>;
  assert.match((await run({ action: "read" })).output, /t1 \[open\] p5 \{small\} \{too big for self-work: skip\} Overlay/);
  assert.match((await run({ action: "claim", id: "t1" })).output, /^Not claimed: t1 is too big for self-work \(marked M\)/);
  assert.match((await run({ action: "claim", id: "t2" })).output, /^Done/);
  assert.equal((await board.read()).tasks.find((t) => t.id === "t1")?.status, "open");
});

/**
 * A fake self-work run. `turns` answers each turn in order (the last one repeats); `steps` are tool calls the model
 * tries during turn n (1-based), each passed through the exploration gate and, when it runs, to the run guard.
 */
async function fakeRun(turns: string[], steps: Record<number, GateCall[]> = {}, o: { maxRequests?: number; exploreSteps?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), "kesher-explore-run-"));
  const repo = join(root, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  const sent: string[] = [];
  const board: string[] = [];
  const results: Array<{ call: GateCall; refused?: string }> = [];
  let gate: ((c: GateCall) => string | undefined) | undefined;
  let onStep: ((s: AgentStep) => void) | undefined;
  let turn = 0;
  let played = 0;
  let stopped = false;
  const d: SelfWorkDeps = {
    createChat: async () => "c1",
    send: async (_id, text) => {
      sent.push(text);
      turn = sent.length;
      stopped = false;
    },
    state: async () => {
      // Play this turn's tool calls once, while it "runs".
      if (played < turn) {
        played = turn;
        for (const call of steps[turn] ?? []) {
          const refused = gate?.(call);
          results.push({ call, ...(refused ? { refused } : {}) });
          onStep?.({ tool: call.name, args: { path: call.path, n: results.length } });
        }
        if (!stopped) return { status: "running", last: "" };
      }
      return { status: "idle", last: turns[Math.min(turn, turns.length) - 1] ?? "" };
    },
    stopTurn: () => void (stopped = true),
    ownWorktree: async () => true,
    git: async (_r, args) => ({ code: 0, out: args[0] === "rev-parse" ? "abc\n" : "" }),
    check: async () => ({ code: 0, out: "" }),
    notify: async () => undefined,
    sleep: async () => undefined,
    gate: async (_id, g) => void (gate = g),
    ...(o.exploreSteps ? { exploreSteps: () => o.exploreSteps } : {}),
    ...(o.maxRequests
      ? {
          watch: async (_id: string, f: (s: AgentStep) => void) => {
            onStep = f;
            return () => void (onStep = undefined);
          },
          guardLimits: () => ({ stallMinutes: 10, maxRequests: o.maxRequests }),
          boardNote: async (text: string) => void board.push(text),
        }
      : {}),
  };
  const sw = new SelfWork(join(root, "sw.json"), d);
  await sw.start({ repo, goal: "fix the parser", hours: 1 });
  await sw.settled();
  const worktree = sw.current!.worktree;
  return { sw, sent, board, results, worktree, plan: () => readFile(join(worktree, ".kesher-self", "plan.md"), "utf8").catch(() => "") };
}

test("self-work: reads past the item's budget are refused with the note while a write still runs", async () => {
  const many = Array.from({ length: 5 }, (_, i) => read(`src/f${i}.ts`));
  const r = await fakeRun(["PLAN:\n- src/f1.ts: fix it\n- src/f1.test.ts: test it\n- run the tests", "ALL DONE"], { 1: [...many, { name: "edit_file", risk: "write", path: "src/f1.ts" }, read("src/f9.ts")] }, { exploreSteps: 3 });
  assert.deepEqual(r.results.map((x) => x.refused ?? "ran"), ["ran", "ran", "ran", EXPLORE_NOTE, EXPLORE_NOTE, "ran", "ran"]);
  assert.match(r.sent[0]!, /at most 3 reads\/searches before your first edit/);
});

test("self-work: a first turn without a plan gets one nudge; the plan is kept in plan.md and the next turn edits", async () => {
  const r = await fakeRun(["I read some files.", "PLAN:\n- src/parse.ts: trim the key\n- src/parse.test.ts: add a case\n- run check_code", "ALL DONE"]);
  assert.equal(r.sent[1], PLAN_NUDGE);
  assert.equal(r.sent.filter((m) => m === PLAN_NUDGE).length, 1, "only one nudge");
  assert.match(r.sent[2]!, /^Plan saved in \.kesher-self\/plan\.md\. Now make the change/);
  assert.match(await r.plan(), new RegExp(`${ITEM_PLAN_HEADING}\\n- src/parse\\.ts: trim the key`));
  assert.equal(r.sw.current?.failures, 0, "a turn that only planned is not a failure");
  assert.equal(r.sw.current?.status, "done");
});

test("self-work: an item stopped at the request budget is noted on the board with the reason and the last plan", async () => {
  const reads = Array.from({ length: 6 }, (_, i) => ({ name: "run_command", risk: "exec", path: `x${i}` }));
  const r = await fakeRun(["PLAN:\n- src/a.ts: change\n- src/a.test.ts: test\n- check", "", "ALL DONE"], { 2: reads }, { maxRequests: 4 });
  assert.equal(r.board.length, 1);
  assert.match(r.board[0]!, /^Self-work: Stopped at the request budget \(4\)\. Last plan: src\/a\.ts: change \| src\/a\.test\.ts: test \| check/);
  assert.match(r.sw.current?.skipped?.[0]?.why ?? "", /request budget/);
  assert.equal(r.sw.current?.itemPlan, undefined, "the next item starts without a plan");
});
