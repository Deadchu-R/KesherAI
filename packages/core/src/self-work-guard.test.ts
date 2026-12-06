import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStep } from "./agent-watch.js";
import { SelfWork, type SelfWorkDeps } from "./self-work.js";

/**
 * A self-work run whose first turn loops: the chat keeps calling the same tool until it is stopped; the next turn
 * says ALL DONE. With `rescue`, a second model's hint is offered once first.
 */
async function looping(rescue: boolean) {
  const root = await mkdtemp(join(tmpdir(), "kesher-swguard-"));
  const repo = join(root, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  const sent: string[] = [];
  const steered: string[] = [];
  const board: string[] = [];
  const git: string[][] = [];
  let onStep: ((s: AgentStep) => void) | undefined;
  let stopped = 0;
  let turn = 0;
  const d: SelfWorkDeps = {
    createChat: async () => "c1",
    send: async (_id, text) => {
      sent.push(text);
      turn = sent.length;
    },
    state: async () => {
      // Turn 1 (the brief): the same step again and again while it runs.
      if (turn === 1 && stopped === 0) {
        onStep?.({ tool: "read_file", args: { path: "a.ts" } });
        return { status: "running", last: "" };
      }
      return { status: "idle", last: turn === 1 ? "" : "ALL DONE" };
    },
    stopTurn: () => void stopped++,
    git: async (_r, args) => {
      git.push(args);
      if (args[0] === "rev-parse") return { code: 0, out: "abc\n" };
      return { code: 0, out: "" };
    },
    check: async () => ({ code: 0, out: "" }),
    notify: async () => undefined,
    sleep: async () => undefined,
    ownWorktree: async () => true,
    watch: async (_id, f) => {
      onStep = f;
      return () => void (onStep = undefined);
    },
    guardLimits: () => ({ stallMinutes: 10, maxRequests: 80 }),
    boardNote: async (text) => void board.push(text),
    steer: async (_id, text) => void steered.push(text),
    ...(rescue ? { rescue: async () => ({ text: "Read b.ts instead.", model: "helper" }) } : {}),
  };
  const sw = new SelfWork(join(root, "sw.json"), d);
  await sw.start({ repo, goal: "fix the parser", hours: 1 });
  await sw.settled();
  return { sw, sent, steered, board, git, stopped: () => stopped };
}

test("self-work: the run guard stops a looping turn, notes it on the board and goes on with the next item", async () => {
  const r = await looping(false);
  assert.equal(r.stopped(), 1, "the turn was stopped once");
  assert.equal(r.board.length, 1);
  assert.match(r.board[0]!, /^Self-work: Stopped: the same step repeated 4 times\./);
  assert.match(r.sw.current?.skipped?.[0]?.why ?? "", /same step repeated/);
  assert.ok(r.git.some((a) => a[0] === "reset"), "the stopped item's changes are undone");
  assert.ok(r.sent.some((m) => /could not be finished/.test(m)), "the model is told to mark it blocked and go on");
  assert.equal(r.sw.current?.status, "done");
  assert.ok(r.sw.current?.watchLog?.some((l) => /same step repeated/.test(l.text)));
});

test("self-work: a second model's hint goes into the turn once before the guard stops it", async () => {
  const r = await looping(true);
  assert.equal(r.steered.length, 1, "one rescue hint, into the running turn");
  assert.match(r.steered[0]!, /Read b\.ts instead\./);
  assert.ok(r.sw.current?.watchLog?.some((l) => /^Rescued by helper/.test(l.text)));
  assert.equal(r.stopped(), 1, "still looping after the hint: stopped");
  assert.equal(r.board.length, 1);
});
