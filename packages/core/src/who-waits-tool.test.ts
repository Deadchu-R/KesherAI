import { test } from "node:test";
import assert from "node:assert/strict";
import { whoWaitsTools } from "./who-waits-tool.js";

test("who_waits answers with the counts and the items, and says when it cannot read", async () => {
  const run = (waits: () => Promise<never[]>) => whoWaitsTools({ waits })[0]!.run({}, {} as never);
  const ok = await run(async () => [{ who: "roee", what: "review", title: "Fix login", since: 1, link: "#/task-inbox/a" }, { who: "codex", what: "task", title: "Tests", since: 2, link: "#/task-inbox/b" }] as never[]);
  assert.equal(ok.output, "1 waits on you, Codex has 1 in line.\n- you: review: Fix login (#/task-inbox/a)\n- codex: task: Tests (#/task-inbox/b)");
  assert.equal((await run(async () => { throw new Error("down"); })).isError, true);
});
