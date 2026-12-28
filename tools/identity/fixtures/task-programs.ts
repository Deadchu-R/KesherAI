/**
 * Golden fixtures of the task engine's program runs (TR5): what packages/core answers about finding Claude Code and
 * Codex, their environment and arguments, their output lines, their limits and checks, and the run guard's hard rules,
 * for apps/kesherd/crates/kesher-core/tests/task_claude.rs to replay. Made-up data only.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hardBlockReason, limitsFor, RunWatch, shellCommandOf, stopNote, type StopReason } from "../../../packages/core/src/agent-watch.js";
import { checkClaude, claudeArgs, claudeEnv, ClaudeCapWatch, findClaude, mergeClaudeLimit, parseClaudeLine, usageLimitOf, writeClaudeSettings, type ClaudeEvent } from "../../../packages/core/src/claude-exec.js";
import { checkCodex, codexArgs, codexAuthProblem, codexBusyOf, codexEnv, codexLimitOf, codexServerProblem, findCodex, parseCodexLine, runCodex } from "../../../packages/core/src/codex-exec.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const NOW = Date.UTC(2026, 11, 28, 10, 0, 0);

// Where the programs are found.
const finds: Array<{ platform: "linux" | "win32"; env: Record<string, string>; home: string; arch: string; files: string[] }> = [
  { platform: "linux", env: { PATH: '/a:"/b": :/c' }, home: "/home/u", arch: "x64", files: ["/b/claude", "/c/codex"] },
  { platform: "linux", env: { PATH: "/a" }, home: "/home/u", arch: "x64", files: ["/home/u/.local/bin/claude", "/a/claude", "/home/u/.npm-global/bin/codex"] },
  { platform: "linux", env: {}, home: "/home/u", arch: "x64", files: ["/usr/local/bin/claude", "/opt/homebrew/bin/codex"] },
  { platform: "linux", env: { PATH: "/a" }, home: "/home/u", arch: "x64", files: [] },
  { platform: "win32", env: { PATH: "C:\\a;C:\\b", USERPROFILE: "C:\\Users\\u" }, home: "C:\\h", arch: "x64", files: ["C:\\Users\\u\\.local\\bin\\claude.exe", "C:\\b\\codex.exe"] },
  { platform: "win32", env: { Path: "C:\\a" }, home: "C:\\h", arch: "x64", files: ["C:\\a\\claude.cmd", "C:\\a\\node_modules\\@anthropic-ai\\claude-code\\cli.js", "C:\\a\\codex.cmd", "C:\\a\\node_modules\\@openai\\codex\\bin\\codex.js"] },
  { platform: "win32", env: { PATH: "C:\\a", APPDATA: "C:\\d" }, home: "C:\\h", arch: "arm64", files: ["C:\\d\\npm\\codex.cmd", "C:\\d\\npm\\node_modules\\@openai\\codex\\bin\\codex.js", "C:\\d\\npm\\node_modules\\@openai\\codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe"] },
  { platform: "win32", env: { PATH: "" }, home: "C:\\h", arch: "x64", files: ["C:\\h\\AppData\\Roaming\\npm\\codex.cmd"] },
];
for (const f of finds) {
  const exists = (p: string) => f.files.includes(p);
  add("findClaude", f, findClaude({ ...f, exists, node: "/node" }));
  add("findCodex", f, findCodex({ ...f, exists, node: "/node" }));
}

const base = { PATH: "/bin", HOME: "/home/u", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "k", ANTHROPIC_BASE_URL: "u", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1", CLAUDECODE: "1", OPENAI_API_KEY: "k", codex_api_key: "k", OPENAI_BASE_URL: "u", OPENAI_ORG_ID: "o", OPENAI_PROJECT: "p", AZURE_OPENAI_ENDPOINT: "e", XAI_API_KEY: "k", CODEX_HOME: "/h" };
for (const electron of [false, true]) {
  add("claudeEnv", { env: base, electron }, claudeEnv(base, electron));
  add("codexEnv", { env: base, electron }, codexEnv(base, electron));
}

const commands = ["pnpm test", " pnpm -s typecheck ", "", "rm x; y", "node a.js && b", "cargo test", "echo $X", "a | b", "a > b", "a `b`", "(a)"];
for (const o of [{ model: "", effort: "" }, { model: " opus ", effort: "high", maxTurns: 12.7 }, { model: "sonnet", effort: "max", maxTurns: 0 }, { model: "", effort: "low", maxTurns: -1 }])
  add("claudeArgs", { commands, ...o }, claudeArgs({ settings: "/d/settings.json", commands, ...o }));
for (const o of [{ model: "", effort: undefined }, { model: " m1 ", effort: "low" as const }]) add("codexArgs", { model: o.model, effort: o.effort ?? "" }, codexArgs({ cwd: "/w", lastFile: "/d/last.txt", ...o }));

const scratch = mkdtempSync(join(tmpdir(), "task-programs-"));
const written = await writeClaudeSettings(join(scratch, "cc"), "C:\\Program Files\\node.exe");
add("settings", { node: "C:\\Program Files\\node.exe" }, readFileSync(written.settings, "utf8").replaceAll(join(scratch, "cc"), "<dir>"));
add("scripts", {}, { statusline: readFileSync(join(scratch, "cc", "statusline.cjs"), "utf8"), hook: readFileSync(written.hook, "utf8") });

const claudeLines = [
  { type: "system", subtype: "init", model: "claude-x" },
  { type: "system", subtype: "other" },
  { type: "assistant", message: { id: "m1", content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" }, id: "t1" }, { type: "tool_use", name: "Edit" }, { type: "text", text: "working" }, { type: "text", text: "  " }], usage: { input_tokens: 10.6, cache_read_input_tokens: 1000, cache_creation_input_tokens: 5, output_tokens: 7 } } },
  { type: "assistant", message: { content: [], usage: { input_tokens: 1 } } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: [{ type: "text", text: "failed 12" }, {}] }, { type: "tool_result", tool_use_id: "t2", content: "fine" }, { type: "tool_result", tool_use_id: "t3", is_error: true }, { type: "text", text: "x" }] } },
  { type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", utilization: 0.5, resetsAt: 1798460000, status: "allowed" } },
  { type: "rate_limit_event", rate_limit_info: { rate_limit_type: "seven_day", utilization: 80, resets_at: 1798460000000, status: "rejected" } },
  { type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: 1798460000 }, seven_day: { utilization: 1, resets_at: 1798900000 }, other: { utilization: 1, resetsAt: 1 } }, status: "allowed" } },
  { type: "rate_limit_event", rate_limit_info: { unifiedWindows: {}, status: "allowed" } },
  { type: "rate_limit_event" },
  { type: "result", subtype: "success", result: "Done.", num_turns: 3, usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 4, output_tokens: 6 } },
  { type: "result", subtype: "error_max_turns", is_error: true },
  { type: "result", is_error: false, result: "ok" },
  { type: "stream_event" },
].map((l) => JSON.stringify(l));
for (const line of [...claudeLines, "not json", "[1]", "null"]) add("parseClaudeLine", { line }, parseClaudeLine(line));

const codexLines = [
  { type: "thread.started", thread_id: "th" },
  { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } },
  { type: "turn.completed" },
  { type: "turn.failed", error: { message: "boom" } },
  { type: "turn.failed", error: { error: "inner" } },
  { type: "turn.failed", error: { code: 5 } },
  { type: "turn.failed" },
  { type: "error", message: "bad" },
  { type: "error", error: "worse" },
  { type: "error" },
  { type: "item.started", item: { id: "i1", type: "command_execution", command: "ls -l" } },
  { type: "item.completed", item: { id: "i1", type: "commandExecution", command: ["cat", "a b"], aggregated_output: "text" } },
  { type: "item.updated", item: { type: "command_execution", command: " ", output: "not yet" } },
  { type: "item.completed", item: { id: "i2", type: "file_change", changes: [{ path: "a.ts", kind: "update", extra: 1 }, {}] } },
  { type: "item.started", item: { id: "i2", type: "file_change" } },
  { type: "item.completed", item: { id: "i3", type: "mcp_tool_call", server: "s", tool: "t", arguments: { q: 1 } } },
  { type: "item.completed", item: { type: "web_search", query: "q" } },
  { type: "item.completed", item: { type: "agent_message", text: "said" } },
  { type: "item.completed", item: { type: "assistant-message", text: "also" } },
  { type: "item.completed", item: { type: "reasoning", text: "no" } },
  { type: "item.completed", item: { type: "error", message: "m" } },
].map((l) => JSON.stringify(l));
for (const line of [...codexLines, "nope"]) add("parseCodexLine", { line }, parseCodexLine(line));

const messages = [
  "You've reached your usage limit. Try again in 2 days 3 hours 4 minutes.", "usage limit reached, try again in 37 minutes", "You've hit your usage limit; try again at Dec 29th, 2026 5:48 PM.", "usage limit: try again at 8:59 AM.",
  "usage limit: try again at 14:05", "You have hit your usage limit. Try again at Jan 30th, 2027 1:00 AM.", "quota exceeded, retry after 120", "insufficient_quota", "usage limit reached, resets at 5pm", "exceeded your quota, retry-after: 90",
  "429 Too Many Requests", "rate limit exceeded", "too many concurrent sessions", "Claude AI usage limit reached|1798460000", "5-hour limit reached", "Your limit will reset at 3pm", "you’ve hit your weekly limit",
  "401 Unauthorized", "please log in again", "MCP server: 401 unauthorized", "token has expired\nrun codex login", "500 internal server error", "stream disconnected before completion", "502 bad gateway from upstream", "compile error in a.ts", "",
];
for (const text of messages) {
  add("usageLimitOf", { text }, usageLimitOf(text));
  add("codexWords", { text }, { limit: codexLimitOf(text, NOW) ?? null, busy: codexBusyOf(text), auth: codexAuthProblem(text), server: codexServerProblem(text) });
}

// A whole failed run's verdict: stderr with log lines and what a tool printed.
const stderrs = [
  "2026-12-15T08:00:00Z INFO codex_core: rate_limits usage limit\nsomething failed", "2026-12-15T08:00:00Z ERROR codex_core::auth: refresh token was rejected", "\u001b[31m2026-12-15T08:00:00Z ERROR\u001b[0m codex_login: 401",
  "2026-12-15T08:00:00Z WARN codex_core::tools::exec: output\n401 unauthorized", "unexpected status 401 Unauthorized", "Error: not signed in", "a file says please log in", "stream disconnected", "429 rate limit", "You've hit your usage limit. try again in 1 hour",
];
for (const stderr of stderrs) {
  const end = await runCodex({ cli: { program: process.execPath, pre: [] }, cwd: scratch, args: ["-e", "process.stderr.write(process.argv[1]); process.exit(1)", stderr], prompt: "p", env: process.env, signal: new AbortController().signal, onEvent: () => {}, now: () => NOW, spawn: (p, a, o) => spawn(p, a, { ...o, stdio: ["pipe", "pipe", "pipe"] }) });
  add("codexVerdict", { stderr }, { limit: end.limit ?? null, auth: !!end.auth, busy: !!end.busy, server: !!end.server });
}

const feeds: ClaudeEvent[] = [
  { kind: "usage", id: "a", tokens: 600_000 }, { kind: "usage", id: "a", tokens: 600_000 }, { kind: "step", id: "1", step: { tool: "Bash", args: { command: "pnpm test --x" } } }, { kind: "step", id: "2", step: { tool: "Bash", args: { command: "ls" } } },
  { kind: "toolResult", id: "2", error: "x" }, { kind: "toolResult", id: "1", error: "took 12ms\n\n  at line 3" }, { kind: "toolResult", id: "1", error: "took 999ms\n at line 44" }, { kind: "usage", id: "b", tokens: 700_000 }, { kind: "toolResult", id: "1", error: "took 1ms at line 2" },
];
{
  const w = new ClaudeCapWatch({ maxTurns: 80, maxTokens: 1_200_000, sameFailureStop: 2 }, ["pnpm test", " "]);
  add("capWatch", { maxTokens: 1_200_000, sameFailureStop: 2, commands: ["pnpm test", " "], events: feeds }, feeds.map((e) => w.feed(e)?.note ?? null));
}

const quotaFile = join(scratch, "quota.json");
const limits = [
  { kind: "limit", window: "seven_day", used: 40, resetsAt: 5000 }, { kind: "limit", window: "five_hour", status: "rejected", resetsAt: 6000 }, { kind: "limit", window: "five_hour", resetsAt: 7000 },
  { kind: "limit", window: "seven_day_opus", used: 55, resetsAt: 8000 }, { kind: "limit", window: "other", used: 1, resetsAt: 1 }, { kind: "limit", window: "five_hour", used: 9 },
] as Array<Extract<ClaudeEvent, { kind: "limit" }>>;
const merged: unknown[] = [];
for (const [i, e] of limits.entries()) {
  const q = await mergeClaudeLimit(quotaFile, e, 100 + i);
  merged.push({ q: q ?? null, file: readFileSync(quotaFile, "utf8") });
}
add("quota", { events: limits }, merged);

const answers: Array<Array<{ code: number; out: string }>> = [
  [{ code: 1, out: "" }], [{ code: 0, out: "no version" }], [{ code: 0, out: "2.5.0 (Claude Code)" }, { code: 0, out: 'warning\n{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}' }],
  [{ code: 0, out: "2.5.0" }, { code: 0, out: '{"loggedIn":true,"authMethod":"apiKey"}' }], [{ code: 0, out: "2.5.0" }, { code: 1, out: '{"loggedIn":false,"authMethod":"none"}' }], [{ code: 0, out: "2.5.0" }, { code: 0, out: "garbage" }],
  [{ code: 0, out: "codex-cli 0.73.0" }, { code: 0, out: "Logged in using ChatGPT" }], [{ code: 0, out: "0.73.0" }, { code: 0, out: "Logged in using an API key" }], [{ code: 0, out: "0.73.0" }, { code: 1, out: "Not logged in" }],
  [{ code: 0, out: "0.73.0" }, { code: -1, out: "" }], [{ code: 0, out: "0.73.0" }, { code: 0, out: "Logged in somehow" }],
];
for (const given of answers) {
  for (const [fn, check] of [["checkClaude", checkClaude], ["checkCodex", checkCodex]] as const) {
    let i = 0;
    add(fn, { answers: given }, await check(async () => given[i++] ?? { code: -1, out: "" }));
  }
}

for (const [task, s] of [[0, {}], [200, { maxMinutes: 150, stallMinutes: 0, maxRequests: 0 }], [30, { maxMinutes: 500, stallMinutes: 2.5, maxRequests: 6 }]] as const) {
  const l = limitsFor(task, s);
  add("limitsFor", { task, ...s }, { ...l, notes: (["stall", "repeat", "budget", "ceiling", "danger"] as StopReason[]).map((r) => stopNote(r, l)) });
}

// The watch: a script of steps and looks on a fake clock.
type Do = { at: number; step?: [string, unknown]; look?: string; hold?: boolean };
const step = (at: number, name: string, args: unknown = { c: name }): Do => ({ at, step: [name, args] });
const scripts: Array<{ limits: { stallMinutes?: number; maxRequests?: number }; acts: Do[] }> = [
  { limits: {}, acts: [step(1, "a"), step(2, "a"), step(3, "a"), step(4, "a")] },
  { limits: {}, acts: [step(1, "a", { x: 1, y: 2 }), step(2, "a", { y: 2, x: 1 }), step(3, "a", { x: 1, y: 2 }), step(4, "a", { y: 2, x: 1 })] },
  { limits: { maxRequests: 3 }, acts: [step(1, "a"), step(2, "b"), step(3, "c")] },
  { limits: { stallMinutes: 1 }, acts: [step(0, "a"), step(1000, "b"), step(30_000, "a"), { at: 40_000, look: "f1" }, step(50_000, "b"), { at: 61_000, look: "f1" }] },
  { limits: { stallMinutes: 1 }, acts: [{ at: 1000, look: "f1" }, { at: 59_000, look: "f2" }, { at: 100_000, look: "f2", hold: true }, { at: 150_000, look: "f2" }, { at: 160_000, look: "f2" }] },
  { limits: { stallMinutes: 1000 }, acts: [{ at: 7_199_999, look: "f" }, { at: 7_200_000, look: "f" }] },
];
for (const s of scripts) {
  const l = limitsFor(0, s.limits);
  let now = 0;
  let fp = "";
  let held = false;
  const w = new RunWatch(l, () => now, async () => ({ fp, files: [] }), () => held);
  const out: unknown[] = [];
  for (const a of s.acts) {
    now = a.at;
    if (a.step) out.push(w.step({ tool: a.step[0], args: a.step[1] }) ?? null);
    else {
      fp = a.look!;
      held = !!a.hold;
      out.push((await w.check()) ?? null);
    }
    if (out.at(-1)) break;
  }
  add("watch", { ...s.limits, acts: s.acts }, out);
}

const shells: Array<[string, unknown]> = [["Bash", { command: " ls " }], ["shell", "pwd"], ["powershell", { input: { cmd: "dir" } }], ["exec", { script: "x" }], ["Edit", { command: "x" }], ["bash", {}], ["terminal", { input: "y" }], ["cmd", { command: "  " }]];
for (const [tool, args] of shells) add("shellCommandOf", { tool, args }, shellCommandOf({ tool, args }));
const blocked = [
  "git push --force", "git push -f origin x", "git push origin +main", "git push --force-with-lease", "git push origin release", "git push origin HEAD:release", "git push origin release-notes", "git branch -D release", "git checkout release", "git checkout -b release/x",
  "git reset --hard origin/release", "git update-ref refs/heads/release abc", "git branch released", "rm -rf /etc", "rm -rf build", "git add .env", "git add src/a.ts", "git commit -m 'sk-abcdefghijklmnop'", "git commit -m '/home/someone/x'", "git commit -m ok", "git push origin x", "pnpm test", "GIT PUSH --FORCE", "git push origin releaseא",
];
for (const command of blocked) add("hardBlockReason", { command, workspace: "/w" }, hardBlockReason(command, "/w"));

rmSync(scratch, { recursive: true, force: true });
writeGolden("task-programs", cases);
