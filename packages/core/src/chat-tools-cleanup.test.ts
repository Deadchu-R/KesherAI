import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanupTools, resumeText, sweepText, type SweepView } from "./chat-tools-cleanup.js";

const NOW = 1_800_000_000_000;

function rig(view: SweepView) {
  const acts: string[] = [];
  let swept = 0;
  const tools = cleanupTools(
    {
      sweepView: async () => view,
      sweepNow: async () => (swept++, ["/w/proj/gcli-r-20261208-36-2"]),
      resume: {
        list: async () => ({ reason: "update", items: [{ id: "chat:c1", source: "chat", kind: "chat", title: "Fix login", at: "2026-12-19T09:00:00Z", auto: false, ref: "c1" }] }) as never,
        act: async (id, action) => (acts.push(`${action}:${id}`), id === "chat:c1"),
      },
    },
    () => NOW,
  );
  return { tool: (n: string) => tools.find((t) => t.spec.name === n)!, acts, swept: () => swept, names: tools.map((t) => t.spec.name) };
}

test("worktree_cleanup shows the preview and the last run; worktree_cleanup_run asks first and runs the sweep", async () => {
  const r = rig({ preview: [{ path: "/w/proj/codex-r-20261214-63-1", deps: true }, { path: "/w/proj/old", orphan: true }], last: { at: NOW - 30 * 60_000, removed: [] }, nextAt: NOW + 60 * 60_000, running: false });
  assert.deepEqual(r.names, ["worktree_cleanup", "worktree_cleanup_run", "resume_list", "resume_act"]);
  const out = (await r.tool("worktree_cleanup").run({}, undefined as never)).output;
  assert.match(out, /would remove 2/);
  assert.match(out, /codex-r-20261214-63-1: only its packages/);
  assert.match(out, /Last sweep 30 min ago/);
  assert.match(out, /in 60 min/);
  assert.equal(r.swept(), 0);
  const run = r.tool("worktree_cleanup_run");
  assert.equal(run.risk, "write");
  assert.ok(run.askFirst?.({}));
  assert.match((await run.run({}, undefined as never)).output, /Removed 1: gcli-r-20261208-36-2/);
});

test("resume_list lists the card; resume_act continues or drops one after asking", async () => {
  const r = rig({ preview: [], running: false });
  assert.match((await r.tool("resume_list").run({}, undefined as never)).output, /after a update.*\n- chat:c1 · chat · Fix login/);
  const act = r.tool("resume_act");
  assert.match(act.askFirst!({ id: "chat:c1", action: "drop" })!, /Drop "chat:c1"/);
  assert.match((await act.run({ id: "chat:c1", action: "continue" }, undefined as never)).output, /Continued chat:c1/);
  assert.match((await act.run({ id: "gone", action: "drop" }, undefined as never)).output, /no longer waiting/);
  await assert.rejects(act.run({ id: "chat:c1", action: "maybe" }, undefined as never), /continue or drop/);
  assert.deepEqual(r.acts, ["continue:chat:c1", "drop:gone"]);
});

test("texts: nothing to remove, an empty card, and no card at all", () => {
  assert.match(sweepText({ preview: [], running: false }, NOW), /remove nothing[\s\S]*No sweep since KesherAI started/);
  assert.match(resumeText({ items: [] }), /Nothing is waiting/);
  assert.deepEqual(cleanupTools({ sweepView: async () => ({ preview: [], running: false }), sweepNow: async () => [] }).map((t) => t.spec.name), ["worktree_cleanup", "worktree_cleanup_run"]);
});
