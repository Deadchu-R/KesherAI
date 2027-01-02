/** The guard of a coding run the app does for the engine in kesherd. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { guardedCoderRun } from "./kesherd-coder-guard.js";

type Coder = Parameters<typeof guardedCoderRun>[0];

test("each step is told, a dangerous command stops the run and is logged", async () => {
  const told: number[] = [];
  const lines: string[] = [];
  const coder = {
    run: async (o: Parameters<Coder["run"]>[0]) => {
      o.onStep(1, { tool: "bash", args: { command: "git push --force origin main" } });
      await new Promise((r) => setTimeout(r, 20));
      return { text: "done" };
    },
  } as unknown as Coder;
  const run = guardedCoderRun(coder, { worktree: "/made/up", title: "T", prompt: "p", model: "m" }, {}, new AbortController().signal, { told: (n) => told.push(n), log: (l) => lines.push(l) });
  await assert.rejects(run);
  assert.deepEqual(told, [1]);
  assert.match(lines.join("\n"), /^Dangerous command/);
});
