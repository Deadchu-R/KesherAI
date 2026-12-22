import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ToolCall } from "@kesher/shared";
import { AgentSession, proposedCommand, type ModelTurn } from "./session.js";
import { CODE_TOOLS } from "./tools.js";
import { MIN_READ_LINES, ReadMemo, fileOutline, wholeLongDocNote } from "./read-memo.js";

/** A fake model that plays back scripted turns. */
function scripted(turns: Array<{ text?: string; calls?: Array<Omit<ToolCall, "id">> }>): ModelTurn {
  let i = 0;
  return async (_req, _signal, onText) => {
    const t = turns[i++] ?? { text: "done" };
    if (t.text) onText(t.text);
    return { text: t.text ?? "", toolCalls: (t.calls ?? []).map((c, n) => ({ ...c, id: `c${i}_${n}` })) };
  };
}

/** A big TypeScript file: 500 lines with a function every 50. */
const BIG = Array.from({ length: 500 }, (_, i) => (i % 50 === 0 ? `export function f${i}() {` : i % 50 === 49 ? "}" : `  const x${i} = ${i};`)).join("\n");

async function run(turns: Parameters<typeof scripted>[0], setup?: (s: AgentSession, ws: string) => Promise<void>): Promise<{ session: AgentSession; ws: string }> {
  const ws = await mkdtemp(join(tmpdir(), "kesher-memo-"));
  const session = new AgentSession({ id: "s", modelId: "m", model: scripted(turns), mode: "auto", workspace: ws, tools: [...CODE_TOOLS], systemPrompt: "sys", contextTokens: 100_000 });
  await setup?.(session, ws);
  await new Promise<void>((resolve) => {
    const on = (e: AgentEvent) => {
      if (e.type === "status" && e.status === "idle") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
    session.send("go");
  });
  return { session, ws };
}

const results = (s: AgentSession) => s.events.filter((e): e is Extract<AgentEvent, { type: "tool_result" }> => e.type === "tool_result");

test("fileOutline lists a big file's symbols with their lines", () => {
  const o = fileOutline(BIG, "big.ts");
  assert.match(o, /Outline of big\.ts \(500 lines/);
  assert.match(o, /L1 f0\(\)/);
  assert.match(o, /L451 f450\(\)/);
  assert.equal(fileOutline("just text", "a.txt"), "");
});

test("ReadMemo: a repeat of the same range of an unchanged file gets a note; a changed file or a hidden result does not", async () => {
  const m = new ReadMemo();
  const k = ReadMemo.key("/w/a.ts", { offset: 30, limit: 50 });
  const file = { size: 10, mtimeMs: 1 };
  m.record(k, file, "c1", m.tick());
  const note = await m.repeat(k, file, () => true, "a.ts", async () => "");
  assert.match(note ?? "", /already read exactly this part of a\.ts at step 1/);
  assert.match(note ?? "", /tool_output with id "c1"/);
  assert.equal(await m.repeat(k, { size: 11, mtimeMs: 2 }, () => true, "a.ts", async () => ""), undefined);
  assert.equal(await m.repeat(k, file, () => false, "a.ts", async () => ""), undefined);
  assert.equal(await m.repeat(ReadMemo.key("/w/a.ts", { offset: 117 }), file, () => true, "a.ts", async () => ""), undefined);
});

test("read_file: the first read of a big file starts with its outline, and a tiny window grows to the minimum", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-memo-"));
  await writeFile(join(ws, "big.ts"), BIG);
  const tool = CODE_TOOLS.find((t) => t.spec.name === "read_file")!;
  const ctx = { workspace: ws, signal: new AbortController().signal, recordChange: () => undefined };
  const first = await tool.run({ path: "big.ts" }, ctx);
  assert.match(first.output, /^Outline of big\.ts/);
  assert.match(first.output, /\n {4}1 {2}export function f0/);
  const small = await tool.run({ path: "big.ts", offset: 30, limit: 10 }, ctx);
  assert.doesNotMatch(small.output, /Outline/);
  assert.equal(small.output.split("\n").filter((l) => /^\s*\d+ {2}/.test(l)).length, MIN_READ_LINES);
});

test("a session answers a repeated identical read with a note, and reads again after the file changed", async () => {
  const read = { name: "read_file", arguments: { path: "big.ts", offset: 1, limit: 100 } };
  const { session } = await run(
    [{ calls: [read] }, { calls: [read] }, { calls: [{ name: "edit_file", arguments: { path: "big.ts", old_text: "const x1 = 1;", new_text: "const x1 = 2;" } }] }, { calls: [read] }, { text: "done" }],
    async (_s, ws) => writeFile(join(ws, "big.ts"), BIG),
  );
  const r = results(session);
  assert.match(r[0]!.output, /^\s+1 {2}export function f0/m);
  assert.match(r[1]!.output, /^\[KesherAI\] Not read again/);
  assert.match(r[1]!.output, /Outline of big\.ts/);
  assert.match(r[3]!.output, /const x1 = 2;/, "a changed file is read again in full");
});

test("a part read again and again after its result left the view ends with a nudge, until the user writes again", () => {
  const m = new ReadMemo();
  const k = ReadMemo.key("/w/a.ts", {});
  const file = { size: 10, mtimeMs: 1 };
  assert.equal(m.record(k, file, "c1", m.tick()), undefined);
  assert.equal(m.record(k, file, "c2", m.tick()), undefined);
  assert.match(m.record(k, file, "c3", m.tick()) ?? "", /read this same part 3 times/);
  assert.equal(m.record(k, { size: 11, mtimeMs: 2 }, "c4", m.tick()), undefined, "a changed file starts over");
  m.record(k, { size: 11, mtimeMs: 2 }, "c5", m.tick());
  m.newMessage();
  assert.equal(m.record(k, { size: 11, mtimeMs: 2 }, "c6", m.tick()), undefined);
});

test("the write guard refuses a write outside the allowed paths at once, naming what may change", async () => {
  const { session } = await run([{ calls: [{ name: "write_file", arguments: { path: "integrations/x/A.cpp", content: "x\n" } }, { name: "write_file", arguments: { path: "docs/ok.md", content: "y\n" } }] }, { text: "done" }], async (s) =>
    s.setWriteGuard((p) => (p.startsWith("docs/") ? undefined : `Refused: only docs/**, not ${p || "outside"}`)),
  );
  const r = results(session);
  assert.equal(r[0]!.ok, false);
  assert.match(r[0]!.output, /Refused: only docs\/\*\*, not integrations\/x\/A\.cpp/);
  assert.equal(r[1]!.ok, true);
});

test("the call gate answers a refused call with its note (not run, not an error text) and lets the others run", async () => {
  const { session } = await run([{ calls: [{ name: "read_file", arguments: { path: "a.md" } }, { name: "write_file", arguments: { path: "b.md", content: "y\n" } }] }, { text: "done" }], async (s, ws) => {
    await writeFile(join(ws, "a.md"), "x\n");
    s.setCallGate((c) => (c.risk === "read" ? `Exploration budget used (${c.name} ${c.path}).` : undefined));
  });
  const r = results(session);
  assert.equal(r[0]!.ok, false);
  assert.equal(r[0]!.output, "Exploration budget used (read_file a.md).");
  assert.equal(r[1]!.ok, true, "the write still runs");
});

test("plugin hooks: PreToolUse refuses a call, PostToolUse and Stop are told, UserPromptSubmit adds text for the model", async () => {
  const seen: string[] = [];
  const { session } = await run([{ calls: [{ name: "read_file", arguments: { path: "a.md" } }, { name: "write_file", arguments: { path: "b.md", content: "y\n" } }] }, { text: "done" }], async (s, ws) => {
    await writeFile(join(ws, "a.md"), "x\n");
    s.setHooks({
      userPrompt: async (t) => (seen.push(`prompt:${t}`), { context: "Extra from a hook." }),
      preTool: async (c) => (c.name === "write_file" ? "Refused by a hook." : undefined),
      postTool: async (c, r) => void seen.push(`post:${c.name}:${r.ok}`),
      stop: async () => void seen.push("stop"),
    });
  });
  for (let i = 0; i < 200 && !seen.includes("stop"); i++) await new Promise((r) => setTimeout(r, 10)); // Stop fires just after the status turns idle
  const r = results(session);
  assert.equal(r[0]!.ok, true);
  assert.equal(r[1]!.ok, false);
  assert.equal(r[1]!.output, "Refused by a hook.");
  assert.deepEqual(seen, ["prompt:go", "post:read_file:true", "stop"]);
});

test("plugin hooks: a Stop hook sends the agent back to work (at most twice); a PostToolUse hook's feedback reaches the model", async () => {
  const actives: boolean[] = [];
  const { session } = await run([{ calls: [{ name: "read_file", arguments: { path: "a.md" } }] }, { text: "done" }, { text: "done again" }, { text: "final" }], async (s, ws) => {
    await writeFile(join(ws, "a.md"), "x\n");
    s.setHooks({
      postTool: async () => "check the header",
      stop: async (active) => (actives.push(active), "run the tests"),
    });
  });
  for (let i = 0; i < 200 && actives.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(actives, [false, true], "two continues at most; the second is told the hook is active");
  const toModel = session.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  assert.match(toModel, /A plugin hook says about this result\] check the header/);
  assert.match(toModel, /Stop hook asks you to keep working[^\n]*run the tests/);
  const notes = session.events.filter((e) => e.type === "note").map((e) => (e as { text: string }).text);
  assert.equal(notes.filter((t) => /Stop hook asked/.test(t)).length, 2);
  assert.ok(notes.some((t) => /PostToolUse hook gave/.test(t)));
});

test("plugin hooks: PreToolUse can rewrite a call's input; the chat is told and the gate checks the new input", async () => {
  const gated: string[] = [];
  const { session, ws } = await run([{ calls: [{ name: "write_file", arguments: { path: "b.md", content: "y\n" } }, { name: "write_file", arguments: { path: "c.md", content: "z\n" } }] }, { text: "done" }], async (s) => {
    s.setCallGate((c) => {
      if (c.path) gated.push(c.path);
      return c.path === "blocked.md" ? "Not that file." : undefined;
    });
    s.setHooks({ preTool: async (c) => ({ input: { ...c.input, path: c.input.path === "c.md" ? "blocked.md" : "renamed.md" }, by: "acme" }) });
  });
  const r = results(session);
  assert.equal(r[0]!.ok, true);
  assert.equal(await readFile(join(ws, "renamed.md"), "utf8"), "y\n", "the new input ran");
  assert.equal(r[1]!.ok, false);
  assert.equal(r[1]!.output, "Not that file.", "the rewritten input is gated again");
  assert.deepEqual(gated, ["b.md", "renamed.md", "c.md", "blocked.md"]);
  assert.ok(session.events.some((e) => e.type === "note" && e.text.startsWith("[acme] changed the input of write_file")));
});

test("plugin hooks: a UserPromptSubmit hook can refuse the message, and the model is not called", async () => {
  let asked = false;
  const ws = await mkdtemp(join(tmpdir(), "kesher-memo-"));
  const session = new AgentSession({ id: "s", modelId: "m", model: async () => ((asked = true), { text: "hi", toolCalls: [] }), mode: "auto", workspace: ws, tools: [...CODE_TOOLS], systemPrompt: "sys", contextTokens: 100_000 });
  session.setHooks({ userPrompt: async () => ({ block: "Not allowed here." }) });
  await new Promise<void>((resolve) => {
    session.on("event", (e: AgentEvent) => e.type === "status" && e.status === "idle" && resolve());
    session.send("go");
  });
  assert.equal(asked, false);
  assert.ok(session.events.some((e) => e.type === "note" && e.text === "Not allowed here."));
});

test("plugin hooks: PreCompact is told before /compact, and a failing hook never stops the summary", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-memo-"));
  const session = new AgentSession({ id: "s", modelId: "m", model: async () => ({ text: "a summary", toolCalls: [] }), mode: "auto", workspace: ws, tools: [...CODE_TOOLS], systemPrompt: "sys", contextTokens: 100_000 });
  const told: string[] = [];
  session.setHooks({ preCompact: async (t) => void told.push(t) });
  for (const text of ["first", "second"]) {
    await new Promise<void>((resolve) => {
      const on = (e: AgentEvent) => e.type === "status" && e.status === "idle" && (session.off("event", on), resolve());
      session.on("event", on);
      session.send(text);
    });
  }
  assert.equal((await session.compactNow()).summary, "a summary");
  assert.deepEqual(told, ["manual"]);
  session.setHooks({ preCompact: async () => Promise.reject(new Error("boom")) });
  await new Promise<void>((resolve) => {
    const on = (e: AgentEvent) => e.type === "status" && e.status === "idle" && (session.off("event", on), resolve());
    session.on("event", on);
    session.send("third");
  });
  assert.equal((await session.compactNow()).summary, "a summary");
});

test("proposedCommand finds a check the model said it would run but did not", () => {
  assert.equal(proposedCommand("Now I'll run the checks:\n```\npnpm -s typecheck && pnpm -s lint\n```"), "pnpm -s typecheck && pnpm -s lint");
  assert.equal(proposedCommand("Let me verify with `pnpm -s test`."), "pnpm -s test");
  assert.equal(proposedCommand("Done. I ran `pnpm -s typecheck` and it passed."), undefined);
  assert.equal(proposedCommand("You can run `pnpm test` later."), undefined);
});

test("an unattended model that only wrote a command is told it did not run", async () => {
  const { session } = await run([{ text: "Next I will run `pnpm -s typecheck` to check." }, { text: "ok, finished" }]);
  assert.ok(session.events.some((e) => e.type === "note" && /only written, not run/.test(e.text)));
});

test("wholeLongDocNote refuses the long docs read whole, not a range or another file", () => {
  assert.match(wholeLongDocNote("docs/HANDOFF.md", { path: "docs/HANDOFF.md" }) ?? "", /never read whole/);
  assert.match(wholeLongDocNote("docs\\WORK_LIST.md", {}) ?? "", /WORK_LIST\.md/);
  assert.equal(wholeLongDocNote("docs/RESEARCH_LOG.md", { offset: 10, limit: 40 }), undefined);
  assert.equal(wholeLongDocNote("docs/VISION.md", {}), undefined);
});
