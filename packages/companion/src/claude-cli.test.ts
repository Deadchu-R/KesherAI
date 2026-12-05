import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { buildArgs, ClaudeCliRunner, parseStreamLine, type ChildLike, type RunEvent } from "./claude-cli.js";

/** A fake process: the test pushes lines and decides when it closes. */
function fake(pid: number | undefined = 42) {
  const child = Object.assign(new EventEmitter(), { pid, stdout: new EventEmitter(), stderr: new EventEmitter(), written: "", stdin: { end(d?: string) { child.written = d ?? ""; } } }) as ChildLike & { written: string };
  return child;
}
const j = (o: unknown) => `${JSON.stringify(o)}\n`;
const baseOpts = { prompt: "hello", cwd: "/work", allowedTools: ["Read"], timeoutMs: 5000 };

/**
 * Keeps the event loop alive while a test waits on the runner's timers. The runner unrefs its timeouts on purpose (in
 * production the real child process holds the loop open); with a fake child nothing does, and Node's test runner would
 * cancel the test with "event loop has already resolved". Call the returned function when the wait is over.
 */
function keepAlive(): () => void {
  const t = setInterval(() => undefined, 1000);
  return () => clearInterval(t);
}

function runner(child: ChildLike, kills: Array<[number, boolean]> = [], env: NodeJS.ProcessEnv = {}) {
  const seen: { args?: string[]; env?: NodeJS.ProcessEnv; cwd?: string } = {};
  const r = new ClaudeCliRunner({ spawn: (_c, args, o) => ((seen.args = args), (seen.env = o.env), (seen.cwd = o.cwd), child), killTree: async (pid, force) => void kills.push([pid, force]), bin: "claude", env, graceMs: 10 });
  return { r, seen };
}

test("parses tool use, text, the session and the final result with denials", () => {
  const a = parseStreamLine(JSON.stringify({ type: "assistant", session_id: "s1", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "src/a.ts" } }, { type: "text", text: " ok " }] } }));
  assert.deepEqual(a?.events, [{ kind: "tool", tool: "Read", summary: "src/a.ts" }, { kind: "text", text: "ok" }]);
  assert.equal(a?.sessionId, "s1");
  const f = parseStreamLine(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", permission_denials: [{ tool_name: "Bash", tool_input: { command: "npm test" } }] }));
  assert.deepEqual(f?.final, { ok: true, result: "done", denials: [{ tool: "Bash", summary: "npm test", command: "npm test" }] });
  assert.equal(parseStreamLine("not json"), undefined);
  assert.equal(parseStreamLine('{"type":"system"}'), undefined);
});

test("the command line: print mode, stream-json, tools, handoff, resume, turns capped", () => {
  const a = buildArgs({ ...baseOpts, allowedTools: ["Read", "Bash(npm test)"], appendSystemPrompt: "H", resume: "s9", maxTurns: 99 });
  assert.deepEqual(a, ["-p", "--output-format", "stream-json", "--verbose", "--max-turns", "15", "--allowedTools", "Read,Bash(npm test)", "--append-system-prompt", "H", "--resume", "s9"]);
});

test("a normal run: prompt through stdin, events streamed, result returned, API keys removed, tree swept", async () => {
  const child = fake();
  const kills: Array<[number, boolean]> = [];
  const { r, seen } = runner(child, kills, { ANTHROPIC_API_KEY: "x", PATH: "/bin" });
  const events: RunEvent[] = [];
  const p = r.run({ ...baseOpts, onEvent: (e) => events.push(e) });
  const line = j({ type: "assistant", session_id: "s1", message: { content: [{ type: "tool_use", name: "Grep", input: { pattern: "foo" } }] } });
  child.stdout?.emit("data", Buffer.from(line.slice(0, 20)));
  child.stdout?.emit("data", Buffer.from(line.slice(20) + j({ type: "result", subtype: "success", result: "fine" })));
  child.emit("close", 0);
  const out = await p;
  assert.equal(out.ok, true);
  assert.equal(out.result, "fine");
  assert.equal(out.sessionId, "s1");
  assert.deepEqual(events, [{ kind: "tool", tool: "Grep", summary: "foo" }]);
  assert.equal(child.written, "hello");
  assert.equal(seen.env?.ANTHROPIC_API_KEY, undefined);
  assert.equal(seen.env?.PATH, "/bin");
  assert.deepEqual(kills, [[42, true]]);
});

test("the hard timeout stops it politely, then by force, and says so", async () => {
  const child = fake();
  const kills: Array<[number, boolean]> = [];
  const { r } = runner(child, kills);
  const done = keepAlive();
  const out = await r.run({ ...baseOpts, timeoutMs: 20 }).finally(done);
  assert.equal(out.timedOut, true);
  assert.equal(out.ok, false);
  assert.ok(kills.some(([, force]) => !force));
  assert.ok(kills.some(([, force]) => force));
});

test("Stop (abort) ends it and kills the tree", async () => {
  const child = fake();
  const kills: Array<[number, boolean]> = [];
  const { r } = runner(child, kills);
  const ac = new AbortController();
  const p = r.run({ ...baseOpts, signal: ac.signal });
  ac.abort();
  child.emit("close", null);
  const out = await p;
  assert.equal(out.aborted, true);
  assert.equal(kills[0]?.[1], false);
});

test("a crash without an answer reports the CLI's own error text; a failed start does not throw", async () => {
  const child = fake();
  const { r } = runner(child);
  const p = r.run(baseOpts);
  child.stderr?.emit("data", "Please sign in");
  child.emit("close", 1);
  const out = await p;
  assert.equal(out.ok, false);
  assert.match(out.error ?? "", /Please sign in/);
  const bad = new ClaudeCliRunner({ spawn: () => { throw new Error("ENOENT"); }, killTree: async () => undefined, bin: "claude", env: {} });
  assert.match((await bad.run(baseOpts)).error ?? "", /ENOENT/);
});
