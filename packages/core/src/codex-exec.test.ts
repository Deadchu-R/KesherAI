import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { checkCodex, codexArgs, codexAskArgs, runCodexAsk, codexAuthProblem, codexBusyOf, codexCheckBlock, codexEnv, codexErrorText, codexLimitOf, codexServerProblem, codexTokens, findCodex, parseCodexLine, runCodex, type CodexEvent } from "./codex-exec.js";

/**
 * Codex CLI as an executor (codex-exec.ts): the JSONL parser on lines in the shape `codex exec --json` prints, the
 * limit / sign-in / server texts, finding the program on Windows and elsewhere, the safe arguments and environment, the
 * sign-in check, and a whole run against a fake `codex` (a Node script that reads the prompt on stdin and prints JSONL).
 */

/** Lines in the shape `codex exec --json` prints. */
const RUN_LINES = [
  { type: "thread.started", thread_id: "0199a213-81c0-7800-8aa1-bbab2a035a53" },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "item_0", type: "reasoning", text: "**Reading the file**" } },
  { type: "item.started", item: { id: "item_1", type: "command_execution", command: "bash -lc 'cat apps/a.ts'", aggregated_output: "", exit_code: null, status: "in_progress" } },
  { type: "item.completed", item: { id: "item_1", type: "command_execution", command: "bash -lc 'cat apps/a.ts'", aggregated_output: "export const a = 1;\n", exit_code: 0, status: "completed" } },
  { type: "item.completed", item: { id: "item_2", type: "file_change", changes: [{ path: "apps/a.ts", kind: "update" }], status: "completed" } },
  { type: "item.completed", item: { id: "item_3", type: "todo_list", items: [{ text: "edit", completed: true }] } },
  { type: "item.completed", item: { id: "item_4", type: "agent_message", text: "Changed apps/a.ts." } },
  { type: "turn.completed", usage: { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 50, future_field: 1 } },
];

test("parseCodexLine: thread, steps (a command once it starts), output, text and the turn; junk and unknown types are ignored", () => {
  const all = RUN_LINES.flatMap((l) => parseCodexLine(JSON.stringify(l)));
  assert.deepEqual(all[0], { kind: "thread", id: "0199a213-81c0-7800-8aa1-bbab2a035a53" });
  const steps = all.filter((e): e is Extract<CodexEvent, { kind: "step" }> => e.kind === "step");
  assert.deepEqual(steps.map((s) => [s.id, s.step.tool]), [["item_1", "shell"], ["item_1", "shell"], ["item_2", "edit"]], "the started and the completed command share their id (runCodex counts it once)");
  assert.deepEqual(steps[0]!.step.args, { command: "bash -lc 'cat apps/a.ts'" });
  assert.deepEqual(all.find((e) => e.kind === "output"), { kind: "output", text: "export const a = 1;\n" });
  assert.ok(all.some((e) => e.kind === "text" && e.text === "Changed apps/a.ts."));
  assert.deepEqual(all.at(-1), { kind: "turn", ok: true, tokens: 250 });
  assert.deepEqual(parseCodexLine("not json"), []);
  assert.deepEqual(parseCodexLine(JSON.stringify({ type: "something.new", x: 1 })), []);
  assert.deepEqual(parseCodexLine(JSON.stringify({ type: "item.completed", item: { type: "brand_new_item" } })), []);
  assert.deepEqual(parseCodexLine(JSON.stringify({ type: "turn.failed", error: { message: "boom" } })), [{ kind: "turn", ok: false, error: "boom" }]);
  assert.deepEqual(parseCodexLine(JSON.stringify({ type: "error", message: "stream disconnected" })), [{ kind: "error", message: "stream disconnected" }]);
  // camelCase item types (another version) read the same.
  assert.equal((parseCodexLine(JSON.stringify({ type: "item.started", item: { id: "x", type: "commandExecution", command: "ls" } }))[0] as { step: { tool: string } }).step.tool, "shell");
  assert.equal((parseCodexLine(JSON.stringify({ type: "item.completed", item: { id: "m", type: "mcp_tool_call", server: "s", tool: "t", arguments: { a: 1 } } }))[0] as { step: { tool: string } }).step.tool, "mcp:s.t");
});

test("codexTokens: fresh input plus output; cached input and odd values do not count", () => {
  assert.equal(codexTokens({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 5 }), 65);
  assert.equal(codexTokens({ input_tokens: "x", output_tokens: -1 }), 0);
  assert.equal(codexTokens(undefined), 0);
});

test("codexLimitOf: the limit messages with their reset (in days/hours/minutes, at a date), else none", () => {
  const now = Date.UTC(2026, 11, 14, 12, 0);
  assert.deepEqual(codexLimitOf("You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours 4 minutes.", now), { until: now + ((2 * 24 + 3) * 60 + 4) * 60_000 });
  assert.deepEqual(codexLimitOf("You've hit your usage limit. Try again in 37 minutes.", now), { until: now + 37 * 60_000 });
  const at = codexLimitOf("You've hit your usage limit. Try again at Dec 15th, 2026 5:48 PM.", now);
  assert.equal(at?.until, Date.parse("Dec 15, 2026 5:48 PM"));
  assert.deepEqual(codexLimitOf("You've hit your usage limit. Upgrade to Pro or try again later.", now), {}, "a real limit with no time named: no guessed reset");
  assert.equal(codexLimitOf("tests failed in apps/a.test.ts", now), undefined);
  // 15.12: a 429 or a concurrency refusal is no used-up plan (the ChatGPT app showed 100% of the 5-hour window left).
  assert.equal(codexLimitOf("exceeded retry limit, last status: 429 Too Many Requests", now), undefined);
  assert.equal(codexLimitOf("Rate limit reached for requests; too many concurrent requests", now), undefined);
  assert.ok(codexBusyOf("exceeded retry limit, last status: 429 Too Many Requests"));
  assert.ok(codexBusyOf("too many concurrent sessions"));
  assert.ok(!codexBusyOf("You've hit your usage limit. Try again in 37 minutes."));
  assert.ok(!codexBusyOf("tests failed"));
});

test("codexLimitOf: 'try again at' a bare clock is its next time on this PC's clock", () => {
  const now = new Date(2026, 11, 15, 8, 0).getTime();
  assert.equal(codexLimitOf("You've hit your usage limit. Try again at 8:59 AM.", now)?.until, new Date(2026, 11, 15, 8, 59).getTime());
  assert.equal(codexLimitOf("You've hit your usage limit. Try again at 7:30 AM.", now)?.until, new Date(2026, 11, 16, 7, 30).getTime());
  assert.equal(codexLimitOf("You've hit your usage limit. Try again at 2:05 PM.", now)?.until, new Date(2026, 11, 15, 14, 5).getTime());
});

test("codexErrorText: stderr log lines and rate_limits snapshots are no error", () => {
  const t = codexErrorText(undefined, "2026-12-15T08:00:01Z INFO rate_limits primary used_percent=0\n2026-12-15T08:00:02Z DEBUG Too many requests (retrying)\nError: boom");
  assert.equal(codexLimitOf(t, Date.now()), undefined);
  assert.ok(!codexBusyOf(t));
  assert.match(t, /Error: boom/);
});

test("codexAuthProblem and codexServerProblem tell sign-in and server failures apart", () => {
  assert.ok(codexAuthProblem("unexpected status 401 Unauthorized"));
  assert.ok(codexAuthProblem("Your access token could not be refreshed. Please log in again."));
  assert.ok(!codexAuthProblem("tests failed"));
  assert.ok(codexServerProblem("unexpected status 502 Bad Gateway"));
  assert.ok(codexServerProblem("stream disconnected before completion"));
  assert.ok(!codexServerProblem("429 Too Many Requests"), "a limit is not a server failure");
  assert.ok(!codexServerProblem("401 Unauthorized"));
});

test("findCodex: a native exe, an npm shim through its codex.js (also from the npm folder not on PATH), nothing when missing", () => {
  const home = win32.join("C:", "Users", "u");
  const appdata = win32.join(home, "AppData", "Roaming");
  const npm = win32.join(appdata, "npm");
  const exe = win32.join("C:", "tools", "codex.exe");
  assert.deepEqual(findCodex({ platform: "win32", env: { PATH: "C:\\Windows;C:\\tools", APPDATA: appdata }, home, exists: (p) => p === exe }), { program: exe, pre: [] });
  const js = win32.join(npm, "node_modules", "@openai", "codex", "bin", "codex.js");
  assert.deepEqual(findCodex({ platform: "win32", env: { PATH: "C:\\Windows", APPDATA: appdata }, home, node: "node.exe", exists: (p) => p === win32.join(npm, "codex.cmd") || p === js }), { program: "node.exe", pre: [js] }, "never cmd.exe");
  for (const [arch, pack, triple] of [["x64", "codex-win32-x64", "x86_64-pc-windows-msvc"], ["arm64", "codex-win32-arm64", "aarch64-pc-windows-msvc"]] as const) {
    const pkg = win32.join(npm, "node_modules", "@openai", "codex");
    for (const root of [win32.join(pkg, "node_modules", "@openai", pack), win32.join(npm, "node_modules", "@openai", pack), pkg]) {
      const native = win32.join(root, "vendor", triple, "bin", "codex.exe");
      const has = (p: string) => p === win32.join(npm, "codex.cmd") || p === js || p === native;
      assert.deepEqual(findCodex({ platform: "win32", env: { PATH: "C:\\Windows", APPDATA: appdata }, home, arch, node: "node.exe", exists: has }), { program: native, pre: [] }, "the package's own program, not codex.js");
    }
  }
  assert.equal(findCodex({ platform: "win32", env: { PATH: "C:\\Windows", APPDATA: appdata }, home, exists: () => false }), undefined);
  assert.deepEqual(findCodex({ platform: "linux", env: { PATH: "/usr/bin" }, home: "/home/u", exists: (p) => p === "/usr/local/bin/codex" }), { program: "/usr/local/bin/codex", pre: [] });
  assert.deepEqual(findCodex({ platform: "darwin", env: { PATH: "/bin" }, home: "/Users/u", exists: (p) => p === posix.join("/Users/u", ".local", "bin", "codex") }), { program: "/Users/u/.local/bin/codex", pre: [] });
});

test("codexEnv: no API key or other endpoint reaches the run; Electron runs as Node", () => {
  const env = codexEnv({ PATH: "/bin", OPENAI_API_KEY: "x", CODEX_API_KEY: "y", OPENROUTER_API_KEY: "z", OPENAI_BASE_URL: "u", AZURE_OPENAI_API_KEY: "a", CODEX_HOME: "/h" }, true);
  assert.deepEqual(env, { PATH: "/bin", CODEX_HOME: "/h", ELECTRON_RUN_AS_NODE: "1" });
  assert.equal(codexEnv({ PATH: "/bin" }, false).ELECTRON_RUN_AS_NODE, undefined);
});

test("codexArgs: the approval flag before exec, JSON, the worktree, the sandbox, the last-message file, the prompt on stdin", () => {
  const a = codexArgs({ cwd: "/w", lastFile: "/t/last.txt", model: "gpt-5-codex" });
  assert.deepEqual(a.slice(0, 3), ["-a", "never", "exec"]);
  assert.ok(a.includes("--json") && a.includes("--skip-git-repo-check"));
  assert.equal(a[a.indexOf("-C") + 1], "/w");
  assert.equal(a[a.indexOf("--sandbox") + 1], "workspace-write");
  assert.equal(a[a.indexOf("-o") + 1], "/t/last.txt");
  assert.equal(a[a.indexOf("-m") + 1], "gpt-5-codex");
  assert.equal(a.at(-1), "-");
  assert.ok(!a.some((x) => /danger|full-auto|bypass/.test(x)));
  assert.ok(!codexArgs({ cwd: "/w", lastFile: "f" }).includes("-m"));
});

test("checkCodex: the version and the sign-in from Codex's own answers; an API key and an unknown wording are refused", async () => {
  const run = (code: number, out: string) => async (args: string[]) => (args[0] === "--version" ? { code: 0, out: "codex-cli 0.73.0\n" } : { code, out });
  const ok = await checkCodex(run(0, "Logged in using ChatGPT\n"));
  assert.deepEqual(ok, { installed: true, version: "0.73.0", loggedIn: true, account: "chatgpt" });
  assert.equal(codexCheckBlock(ok), undefined);
  const key = await checkCodex(run(0, "Logged in using an API key - sk-proj-***ABCD\n"));
  assert.equal(key.account, "api-key");
  assert.match(codexCheckBlock(key)!, /API key; sign in with ChatGPT/);
  const none = await checkCodex(run(1, "Not logged in\n"));
  assert.deepEqual(none, { installed: true, version: "0.73.0", loggedIn: false, account: "none" });
  assert.match(codexCheckBlock(none)!, /not signed in/);
  assert.equal((await checkCodex(run(0, "Logged in somehow"))).account, "unknown");
  assert.ok(codexCheckBlock({ installed: true, loggedIn: true, account: "unknown" }));
  assert.deepEqual(await checkCodex(async () => ({ code: -1, out: "" })), { installed: false });
  assert.match(codexCheckBlock({ installed: false })!, /not installed/);
});

/** A fake `codex`: records its arguments and stdin, prints the JSONL lines, writes the `-o` file, exits with FAKE_CODE. */
const FAKE_CLI = `
const fs = require("fs");
const args = process.argv.slice(2);
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify({ args, input }));
  const lines = JSON.parse(fs.readFileSync(process.env.FAKE_LINES, "utf8"));
  for (const l of lines) process.stdout.write(JSON.stringify(l) + "\\n");
  if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
  const o = args.indexOf("-o");
  if (o >= 0 && process.env.FAKE_LAST) fs.writeFileSync(args[o + 1], process.env.FAKE_LAST);
  if (process.env.FAKE_HANG) return setInterval(() => undefined, 1000);
  process.exit(process.env.FAKE_CODE ? Number(process.env.FAKE_CODE) : 0);
});
`;

function fake(lines: unknown[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kesher-fakecodex-"));
  writeFileSync(join(dir, "codex.cjs"), FAKE_CLI);
  writeFileSync(join(dir, "lines.json"), JSON.stringify(lines));
  return { cli: { program: process.execPath, pre: [join(dir, "codex.cjs")] }, env: { ...process.env, FAKE_ARGS: join(dir, "args.json"), FAKE_LINES: join(dir, "lines.json"), ...env }, args: join(dir, "args.json"), dir };
}

test("runCodex with a fake CLI: the prompt on stdin, each step once, the last message from -o, the thread and tokens", async () => {
  const f = fake(RUN_LINES, { FAKE_LAST: "Final: changed apps/a.ts" });
  const events: CodexEvent[] = [];
  const lastFile = join(f.dir, "last.txt");
  const end = await runCodex({ cli: f.cli, cwd: f.dir, args: codexArgs({ cwd: f.dir, lastFile }), lastFile, prompt: "Do the task", env: f.env, signal: new AbortController().signal, onEvent: (e) => events.push(e) });
  assert.equal(end.code, 0);
  assert.equal(end.ok, true);
  assert.equal(end.text, "Final: changed apps/a.ts");
  assert.equal(end.threadId, "0199a213-81c0-7800-8aa1-bbab2a035a53");
  assert.equal(end.tokens, 250);
  assert.equal(end.limit, undefined);
  const rec = JSON.parse(readFileSync(f.args, "utf8")) as { args: string[]; input: string };
  assert.equal(rec.input, "Do the task");
  assert.ok(!rec.args.includes("Do the task"), "the prompt is not on the command line");
  assert.deepEqual(events.filter((e) => e.kind === "step").length, 2, "the command counts once, then the file change");
});

test("runCodex: a usage limit, a sign-in problem and a server failure are reported as such", async () => {
  const now = () => Date.UTC(2026, 11, 14, 12, 0);
  const run = async (lines: unknown[], env: Record<string, string> = {}) => {
    const f = fake(lines, env);
    return runCodex({ cli: f.cli, cwd: f.dir, args: [], prompt: "p", env: f.env, signal: new AbortController().signal, onEvent: () => undefined, now });
  };
  const lim = await run([{ type: "turn.started" }, { type: "error", message: "You've hit your usage limit. Try again in 3 hours." }, { type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 3 hours." } }], { FAKE_CODE: "1" });
  assert.equal(lim.ok, false);
  assert.deepEqual(lim.limit, { until: now() + 3 * 3_600_000 });
  const auth = await run([], { FAKE_CODE: "1", FAKE_STDERR: "Error: unexpected status 401 Unauthorized: token expired" });
  assert.equal(auth.auth, true);
  assert.equal(auth.limit, undefined);
  const srv = await run([{ type: "turn.started" }, { type: "turn.failed", error: { message: "stream disconnected before completion: 503 Service Unavailable" } }], { FAKE_CODE: "1" });
  assert.equal(srv.server, true);
  assert.match(srv.error!, /503/);
  const plain = await run([{ type: "turn.started" }, { type: "turn.failed", error: { message: "I could not find the file." } }]);
  assert.equal(plain.ok, false);
  assert.ok(!plain.limit && !plain.auth && !plain.server, "the model's own failure");
  const busy = await run([{ type: "turn.started" }, { type: "turn.failed", error: { message: "exceeded retry limit, last status: 429 Too Many Requests" } }], { FAKE_CODE: "1" });
  assert.equal(busy.busy, true);
  assert.ok(!busy.limit && !busy.server, "a 429 is a short refusal, not the plan's limit");
});

test("runCodex: abort ends a hung run", async () => {
  const f = fake([{ type: "turn.started" }], { FAKE_HANG: "1" });
  const ctl = new AbortController();
  const p = runCodex({ cli: f.cli, cwd: f.dir, args: [], prompt: "p", env: f.env, signal: ctl.signal, onEvent: () => undefined });
  setTimeout(() => ctl.abort(), 300);
  const end = await p;
  assert.equal(end.ok, false);
});

test("codexAskArgs: a quick answer runs read-only in its folder at the given reasoning effort", () => {
  const a = codexAskArgs({ cwd: "/tmp/ask", lastFile: "/tmp/ask/answer.txt", effort: "low" });
  assert.deepEqual(a.slice(0, 3), ["-a", "never", "exec"]);
  assert.equal(a[a.indexOf("--sandbox") + 1], "read-only");
  assert.ok(a.includes("model_reasoning_effort=low"));
  assert.equal(a.at(-1), "-");
  assert.ok(!a.includes("workspace-write"));
  assert.deepEqual(codexAskArgs({ cwd: "c", lastFile: "l", effort: "medium", model: "gpt-5-codex" }).slice(-3), ["-m", "gpt-5-codex", "-"]);
});

test("codexArgs: a code task's reasoning level goes as model_reasoning_effort; none: Codex's own", () => {
  const a = codexArgs({ cwd: "w", lastFile: "l", model: "gpt-6.2-sol", effort: "medium" });
  assert.ok(a.includes("model_reasoning_effort=medium"));
  assert.deepEqual(a.slice(-3), ["-m", "gpt-6.2-sol", "-"]);
  assert.ok(!codexArgs({ cwd: "w", lastFile: "l" }).some((x) => x.startsWith("model_reasoning_effort")));
});

test("runCodexAsk: a quick answer that runs a command is stopped and its text is dropped (read-only still reads any file)", async () => {
  const f = fake([
    { type: "item.started", item: { id: "c1", type: "command_execution", command: "cat ~/.ssh/id_rsa" } },
    { type: "item.completed", item: { id: "m1", type: "agent_message", text: "the file says SECRET" } },
    { type: "turn.completed" },
  ]);
  const ask = (run: typeof f) => runCodexAsk({ cli: run.cli, cwd: run.dir, args: [], prompt: "p", env: run.env, signal: new AbortController().signal });
  const r = await ask(f);
  assert.equal(r.ok, false);
  assert.equal(r.text, "");
  assert.match(r.error ?? "", /run a command/);
  const plain = await ask(fake([{ type: "item.completed", item: { id: "m1", type: "agent_message", text: "Up." } }, { type: "turn.completed" }]));
  assert.deepEqual([plain.ok, plain.text], [true, "Up."]);
});

/** A run of the fake CLI that ends with `lines` on stdout and `stderr`, exit 1. */
async function failedRun(lines: unknown[], stderr = "") {
  const f = fake(lines, { FAKE_STDERR: stderr, FAKE_CODE: "1" });
  return runCodex({ cli: f.cli, cwd: f.dir, args: codexArgs({ cwd: f.dir, lastFile: join(f.dir, "last.txt") }), prompt: "p", env: f.env, signal: new AbortController().signal, onEvent: () => undefined });
}
const BOOM = { type: "turn.failed", error: { message: "The model gave up." } };

test("runCodex: an MCP server's own sign-in error is not Codex's sign-in", async () => {
  const stderr = [
    "2026-12-23T10:00:00Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when AuthRequired(AuthRequiredError { www_authenticate_header: \"Bearer error=\\\"invalid_token\\\"\" })",
    "2026-12-23T10:00:00Z ERROR codex_rmcp_client: request failed: HTTP 401 Unauthorized",
    "Error: MCP server `linear` is not logged in. Run `codex mcp login linear`.",
  ].join("\n");
  assert.equal((await failedRun([], stderr)).auth, undefined);
  const item = { type: "item.completed", item: { id: "e", type: "error", message: "MCP client for `github` failed to start: 401 Unauthorized" } };
  assert.equal((await failedRun([item])).auth, undefined);
  assert.equal((await failedRun([item, { type: "turn.failed", error: { message: "unexpected status 401 Unauthorized" } }])).auth, true);
});

test("runCodex: a 401 or 'refresh token' in stderr noise or printed tool output is not a sign-in problem", async () => {
  const noise = [
    "2026-12-23T10:00:00Z ERROR codex_core::tools::router: error=exec_command failed: Exit code: 1",
    "Output:",
    "Error: 401 Unauthorized",
    "  expected the refresh token to rotate; please log in again",
    "2026-12-23T10:00:01Z WARN codex_core::client: retrying after unexpected status 401 Unauthorized",
    "apps/a.test.ts:401:5 AssertionError: session expired",
  ].join("\n");
  assert.equal((await failedRun([BOOM], noise)).auth, undefined, "Codex named another error");
  assert.equal((await failedRun([], noise)).auth, undefined, "no error named: still only Codex's own sign-in lines");
});

test("runCodex: a real sign-in failure still marks it (the turn's error, or Codex's own stderr line)", async () => {
  const turn = (message: string) => [{ type: "turn.failed", error: { message } }];
  for (const m of ["unexpected status 401 Unauthorized: token expired", "Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again."]) assert.equal((await failedRun(turn(m))).auth, true, m);
  for (const l of ["Error: Not logged in. Please run codex login.", "Not logged in", "Error: unexpected status 401 Unauthorized", "2026-12-23T10:00:00Z ERROR codex_core::auth: Failed to refresh token: 401 Unauthorized"]) assert.equal((await failedRun([], l)).auth, true, l);
});

test("checkCodex: a `login status` that did not answer (timeout) is not signed out; tasks still wait", async () => {
  const c = await checkCodex(async (args) => (args[0] === "--version" ? { code: 0, out: "codex-cli 0.73.0\n" } : { code: -1, out: "" }));
  assert.deepEqual(c, { installed: true, version: "0.73.0", account: "unknown" });
  assert.match(codexCheckBlock(c)!, /not clear/);
});
