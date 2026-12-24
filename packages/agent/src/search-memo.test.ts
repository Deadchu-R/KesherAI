import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ToolCall } from "@kesher/shared";
import { AgentSession, type ModelTurn } from "./session.js";
import { SEARCH_NUDGE_AT, SearchMemo } from "./search-memo.js";
import { CODE_TOOLS } from "./tools.js";

/** Runs the calls one per turn in a small project and returns each tool's answer. */
async function run(calls: Array<Omit<ToolCall, "id">>, task: boolean): Promise<string[]> {
  const ws = await mkdtemp(join(tmpdir(), "kesher-search-memo-"));
  await writeFile(join(ws, "a.ts"), "const first = 1;\n");
  let i = 0;
  const model: ModelTurn = async () => {
    const c = calls[i++];
    return { text: c ? "" : "done", toolCalls: c ? [{ ...c, id: `c${i}` }] : [] };
  };
  const session = new AgentSession({ id: "s", modelId: "m", model, mode: "auto", workspace: ws, tools: [...CODE_TOOLS], systemPrompt: "sys", contextTokens: 100_000 });
  if (task) session.setWriteGuard(() => undefined);
  await new Promise<void>((resolve) => {
    session.on("event", (e: AgentEvent) => void (e.type === "status" && e.status === "idle" && resolve()));
    session.send("go");
  });
  return session.events.flatMap((e) => (e.type === "tool_result" ? [e.output] : []));
}

const find = { name: "search", arguments: { pattern: "const \\w+" } };

test("a task run: the same search again gets a note, and runs again after a change", async () => {
  const edit = { name: "edit_file", arguments: { path: "a.ts", old_text: "first", new_text: "second" } };
  const [one, two, , after] = await run([find, find, edit, find], true);
  assert.match(one!, /a\.ts:1: const first/);
  assert.match(two!, /^\[KesherAI\] Not searched again/);
  assert.match(after!, /a\.ts:1: const second/);
});

test("an ordinary chat searches again every time (another program may have changed the files)", async () => {
  const [, two] = await run([find, find], false);
  assert.match(two!, /a\.ts:1: const first/);
});

test("many different searches with no change end with a nudge, repeated only every few searches; a change starts over", () => {
  const m = new SearchMemo();
  const said = Array.from({ length: SEARCH_NUDGE_AT + 6 }, (_, n) => m.record(SearchMemo.key({ pattern: `p${n}` }), `c${n}`)).flatMap((x, n) => (x ? [n + 1] : []));
  assert.deepEqual(said, [SEARCH_NUDGE_AT, SEARCH_NUDGE_AT + 6]);
  m.reset();
  assert.equal(m.record(SearchMemo.key({ pattern: "p" }), "c"), undefined);
});

test("a result that left the model's view is searched again", () => {
  const m = new SearchMemo();
  const k = SearchMemo.key({ pattern: "x", path: "src" });
  m.record(k, "c1");
  assert.equal(m.repeat(k, () => false), undefined);
  assert.match(m.repeat(k, () => true) ?? "", /c1/);
  assert.equal(m.repeat(SearchMemo.key({ pattern: "x" }), () => true), undefined);
});
