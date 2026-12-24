/**
 * OpenAI Codex CLI on this PC as a task-inbox executor (docs/CODEX_TRIAL.md, Roee 14.12: a free month of ChatGPT Plus,
 * which includes Codex): finds the user's own `codex` program, checks that it is signed in with ChatGPT (never an API
 * key), and runs one task headless in a worktree: `codex -a never exec --json -C <worktree> --sandbox workspace-write
 * --skip-git-repo-check -o <last message file> -` with the prompt on stdin, its JSONL events parsed into KesherAI's
 * step events (so the run guard's stall, repeat and danger rules work as for Claude Code).
 *
 * Safety: the `workspace-write` sandbox (edits only in the worktree, no network: no push), approvals never asked (no
 * one watches the run; `-a never` is a global flag, so it comes before `exec`). API-key variables are removed from the
 * child's environment so a run can never bill pay-per-use. KesherAI never reads Codex's login (CODEX_HOME/auth.json or
 * the OS keyring): only `codex login status`, Codex's own answer.
 *
 * Limits: ChatGPT Plus has 5-hour windows (and maybe weekly ones) with no published exit codes, so a limit is read
 * from the `error` / `turn.failed` text ({@link codexLimitOf}).
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { delimiter, posix, win32 } from "node:path";
import { detectLimit } from "@kesher/shared";
import type { AgentStep } from "./agent-watch.js";
import { killTree, type SpawnFn } from "./claude-exec.js";

/** How to start Codex: the program and the arguments that come before KesherAI's own. */
export interface CodexCli {
  program: string;
  pre: string[];
}

/**
 * Finds the `codex` program without a shell: a native `codex.exe` (or `codex`) on the PATH and in the user's npm global
 * folder; on Windows an npm install is a `codex.cmd` shim (which needs cmd.exe): its `bin/codex.js` is run with Node.
 *
 * @param o.platform - The system (process.platform).
 * @param o.env - The environment (PATH, APPDATA).
 * @param o.home - The home folder.
 * @param o.exists - Whether a file exists (fake in tests).
 * @param o.node - The Node program for `codex.js` (default this process; Electron runs as Node through the env).
 * @param o.arch - The processor (default process.arch), for the npm package's own codex.exe.
 * @returns How to start it, or undefined when it is not installed.
 */
export function findCodex(o: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; home: string; exists: (p: string) => boolean; node?: string; arch?: string }): CodexCli | undefined {
  const win = o.platform === "win32";
  const path = win ? win32 : posix;
  const dirs = (o.env.PATH ?? o.env.Path ?? "").split(win ? ";" : delimiter).map((d) => d.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (win) {
    // An app started from the desktop may miss the npm folder on its PATH: it is looked at too.
    const npm = path.join(o.env.APPDATA || path.join(o.home, "AppData", "Roaming"), "npm");
    const all = [...dirs, npm];
    const exe = all.map((d) => path.join(d, "codex.exe")).find(o.exists);
    if (exe) return { program: exe, pre: [] };
    for (const d of all) {
      if (!o.exists(path.join(d, "codex.cmd"))) continue;
      const js = path.join(d, "node_modules", "@openai", "codex", "bin", "codex.js");
      if (!o.exists(js)) continue;
      // The package's own codex.exe, started here with the window hidden: codex.js starts it without that, and a
      // terminal window then opens over everything. Where npm puts it, as codex.js looks for it.
      const arm = (o.arch ?? process.arch) === "arm64";
      const platformPackage = arm ? "codex-win32-arm64" : "codex-win32-x64";
      const pkg = path.join(d, "node_modules", "@openai", "codex");
      const native = [path.join(pkg, "node_modules", "@openai", platformPackage), path.join(d, "node_modules", "@openai", platformPackage), pkg]
        .map((root) => path.join(root, "vendor", arm ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc", "bin", "codex.exe"))
        .find(o.exists);
      return native ? { program: native, pre: [] } : { program: o.node ?? process.execPath, pre: [js] };
    }
    return undefined;
  }
  const found = [...dirs.map((d) => path.join(d, "codex")), path.join(o.home, ".local", "bin", "codex"), path.join(o.home, ".npm-global", "bin", "codex"), "/opt/homebrew/bin/codex", "/usr/local/bin/codex"].find(o.exists);
  return found ? { program: found, pre: [] } : undefined;
}

/**
 * The environment for a Codex run: this process's, without any API key (OPENAI_API_KEY, CODEX_API_KEY and every other
 * `*_API_KEY` a Codex provider could read) or another endpoint, so a run can only use the ChatGPT sign-in; Electron
 * runs as plain Node (for `codex.js`).
 *
 * @param base - The environment to start from.
 * @param electron - KesherAI runs inside Electron.
 */
export function codexEnv(base: NodeJS.ProcessEnv, electron = !!process.versions.electron): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (/_API_KEY$|^OPENAI_BASE_URL$|^OPENAI_ORG|^OPENAI_PROJECT|^AZURE_OPENAI/i.test(k)) continue;
    env[k] = v;
  }
  if (electron) env.ELECTRON_RUN_AS_NODE = "1";
  return env;
}

/** The approval flag: never ask (nobody watches the run). A global flag, so it goes before `exec`; one place to change it. */
export const CODEX_APPROVAL = ["-a", "never"] as const;

/**
 * Codex's arguments for one headless task (the prompt goes on stdin: the last `-`).
 *
 * @param o.cwd - The worktree.
 * @param o.lastFile - Where Codex writes its last message (`-o`).
 * @param o.model - The model (empty: Codex's own default).
 */
export function codexArgs(o: { cwd: string; lastFile: string; model?: string; effort?: "low" | "medium" | "high" }): string[] {
  return [...CODEX_APPROVAL, "exec", "--json", "-C", o.cwd, "--sandbox", "workspace-write", "--skip-git-repo-check", ...(o.effort ? ["-c", `model_reasoning_effort=${o.effort}`] : []), "-o", o.lastFile, ...(o.model?.trim() ? ["-m", o.model.trim()] : []), "-"];
}

/**
 * Codex's arguments for one quick answer (`/v1/ask` with prefer "codex"): read-only in an empty folder (no files, no
 * changes), low reasoning by default so it answers in seconds and spends little of the plan.
 *
 * @param o.cwd - An empty folder made for the ask.
 * @param o.lastFile - Where Codex writes the answer (`-o`).
 * @param o.effort - The reasoning effort (`model_reasoning_effort`).
 * @param o.model - The model (empty: Codex's own default).
 */
export function codexAskArgs(o: { cwd: string; lastFile: string; effort: "low" | "medium" | "high"; model?: string }): string[] {
  return [...CODEX_APPROVAL, "exec", "--json", "-C", o.cwd, "--sandbox", "read-only", "--skip-git-repo-check", "-c", `model_reasoning_effort=${o.effort}`, "-o", o.lastFile, ...(o.model?.trim() ? ["-m", o.model.trim()] : []), "-"];
}

/** One thing a run's stream said, in KesherAI's terms. */
export type CodexEvent =
  | { kind: "thread"; id: string }
  | { kind: "step"; id?: string; step: AgentStep }
  /** What a command printed (what Codex read): for the privacy scan. */
  | { kind: "output"; text: string }
  | { kind: "text"; text: string }
  | { kind: "turn"; ok: true; tokens?: number }
  | { kind: "turn"; ok: false; error: string }
  | { kind: "error"; message: string };

/** `commandExecution` and `command_execution` alike. */
const snake = (s: string): string => s.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/[\s-]/g, "_").toLowerCase();

/** A message out of an error value (a string, `{ message }`, or anything). */
function messageOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.message === "string") return o.message;
    if (typeof o.error === "string") return o.error;
    try {
      return JSON.stringify(v).slice(0, 400);
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * The tokens one turn used, from `turn.completed`'s `usage`: fresh input plus output (cached input left out).
 *
 * @param usage - The `usage` value (anything; an odd one counts as none).
 * @returns Whole tokens, or 0.
 */
export function codexTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as Record<string, unknown>;
  const n = (k: string): number => (typeof u[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) > 0 ? Math.floor(u[k] as number) : 0);
  return Math.max(0, n("input_tokens") - n("cached_input_tokens")) + n("output_tokens");
}

/**
 * Reads one line of `codex exec --json` output (JSONL). Unknown events, item types and fields are ignored.
 *
 * Steps: a command (`command_execution`, on `item.started` so a dangerous one is stopped early), a file change, an MCP
 * tool call and a web search. The agent's messages are text; reasoning and the to-do list are not steps.
 *
 * @param line - One line (one JSON object); anything else is ignored.
 * @returns What it said (empty when nothing KesherAI uses).
 */
export function parseCodexLine(line: string): CodexEvent[] {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!j || typeof j !== "object" || typeof j.type !== "string") return [];
  const type = j.type;
  if (type === "thread.started") return typeof j.thread_id === "string" ? [{ kind: "thread", id: j.thread_id }] : [];
  if (type === "turn.completed") {
    const tokens = codexTokens(j.usage);
    return [{ kind: "turn", ok: true, ...(tokens ? { tokens } : {}) }];
  }
  if (type === "turn.failed") return [{ kind: "turn", ok: false, error: messageOf(j.error) || "The turn failed." }];
  if (type === "error") return [{ kind: "error", message: messageOf(j.message ?? j.error) || "Codex reported an error." }];
  if (type !== "item.started" && type !== "item.updated" && type !== "item.completed") return [];
  const item = j.item && typeof j.item === "object" ? (j.item as Record<string, unknown>) : undefined;
  if (!item || typeof item.type !== "string") return [];
  const it = snake(item.type);
  const id = typeof item.id === "string" ? item.id : undefined;
  const done = type === "item.completed";
  const withId = id ? { id } : {};
  if (it === "command_execution") {
    const out: CodexEvent[] = [];
    const command = Array.isArray(item.command) ? item.command.map(String).join(" ") : item.command;
    if (typeof command === "string" && command.trim()) out.push({ kind: "step", ...withId, step: { tool: "shell", args: { command } } });
    const printed = item.aggregated_output ?? item.output;
    if (done && typeof printed === "string" && printed.trim()) out.push({ kind: "output", text: printed });
    return out;
  }
  if (!done) return [];
  if (it === "file_change") {
    const changes = Array.isArray(item.changes) ? (item.changes as Array<Record<string, unknown>>).map((c) => ({ path: String(c.path ?? ""), kind: String(c.kind ?? "") })) : [];
    return [{ kind: "step", ...withId, step: { tool: "edit", args: { changes } } }];
  }
  if (it === "mcp_tool_call") return [{ kind: "step", ...withId, step: { tool: `mcp:${String(item.server ?? "")}.${String(item.tool ?? "")}`, args: item.arguments } }];
  if (it === "web_search") return [{ kind: "step", ...withId, step: { tool: "web_search", args: { query: item.query } } }];
  if ((it === "agent_message" || it === "assistant_message") && typeof item.text === "string" && item.text.trim()) return [{ kind: "text", text: item.text }];
  if (it === "error") return [{ kind: "error", message: messageOf(item.message) || "Codex reported an error." }];
  return [];
}

/**
 * Codex's words for a real usage limit of the ChatGPT plan (the 5-hour or weekly window used up). A plain 429, "too many
 * requests", a rate limit or a concurrency refusal is not one ({@link codexBusyOf}): 15.12, Codex was marked out twice
 * while the plan had 100% of its 5-hour window left, and every task moved to a failing GhostCLI.
 */
const LIMIT_RE = /usage limit|you.?ve (hit|reached) your (usage |weekly |session )?limit|quota (exceeded|reached)|exceeded (your|the) (quota|usage)|insufficient_quota/i;

/** A short refusal that passes by itself: a rate limit, a 429, too many requests or sessions at once. */
const BUSY_RE = /rate.?limit(ed)?\b|\b429\b|too many (requests|concurrent|sessions|active)|concurren(cy|t) (limit|request|session)/i;

/** Log lines Codex prints on stderr (`2026-12-15T08:00:00Z INFO …`, `rate_limits` snapshots): never an error by themselves. */
const LOG_LINE_RE = /^\s*(\S*\d{2}:\d{2}:\d{2}\S*\s+)?(TRACE|DEBUG|INFO)\b|rate_limits/;

/**
 * The text a limit is read from: Codex's own error, and stderr without its log lines (a "rate_limits" status line in a
 * log is no error).
 *
 * @param error - The error Codex reported (a failed turn, an `error` event).
 * @param stderr - What it printed on stderr.
 */
export function codexErrorText(error: string | undefined, stderr: string): string {
  const errs = stderr.split(/\r?\n/).filter((l) => l.trim() && !LOG_LINE_RE.test(l));
  return `${error ?? ""}\n${errs.join("\n")}`;
}

/**
 * Whether a message is a short refusal that passes by itself (a rate limit, a 429, a concurrency limit), not the plan's
 * usage limit: the task waits a few minutes and Codex is never marked out for it.
 *
 * @param text - The message.
 */
export function codexBusyOf(text: string): boolean {
  return !LIMIT_RE.test(text) && BUSY_RE.test(text);
}

/**
 * Whether a message is Codex's usage limit, and when it ends when it says so: "try again in 2 days 3 hours 4 minutes",
 * "try again in 37 minutes", "try again at Dec 17th, 2026 5:48 PM", "try again at 8:59 AM", "retry after 120". The end
 * is only ever read from the text, never guessed.
 *
 * @param text - The message (an `error`, a `turn.failed`, stderr).
 * @param now - The clock (ms).
 * @returns `{ until }` (undefined when it did not say), or undefined when it is not a usage-limit message.
 */
export function codexLimitOf(text: string, now: number): { until?: number } | undefined {
  if (!LIMIT_RE.test(text)) return undefined;
  const after = /try again in\s+([^.;\n]{1,80})/i.exec(text)?.[1];
  if (after) {
    const n = (re: RegExp): number => Number(re.exec(after)?.[1] ?? 0);
    const ms = ((n(/(\d+)\s*d(?:ays?)?\b/i) * 24 + n(/(\d+)\s*h(?:ours?|rs?)?\b/i)) * 60 + n(/(\d+)\s*m(?:in(?:ute)?s?)?\b/i)) * 60_000 + n(/(\d+)\s*s(?:ec(?:ond)?s?)?\b/i) * 1000;
    if (ms > 0) return { until: now + ms };
  }
  const at = /try again at\s+([^\n;]{4,60}?)(?:\.\s|\.$|$|\n)/i.exec(text)?.[1];
  if (at) {
    const parsed = Date.parse(at.replace(/(\d)(st|nd|rd|th)\b/gi, "$1"));
    if (Number.isFinite(parsed) && parsed > now && parsed - now < 8 * 86_400_000) return { until: parsed };
    // Only a clock ("8:59 AM", "14:05"): its next time on this PC's clock.
    const clock = /^(\d{1,2}):(\d{2})\s*(AM|PM)?\b/i.exec(at.trim());
    if (clock) {
      const h = (Number(clock[1]) % (clock[3] ? 12 : 24)) + (/pm/i.test(clock[3] ?? "") ? 12 : 0);
      const d = new Date(now);
      d.setHours(h, Number(clock[2]), 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      return { until: d.getTime() };
    }
  }
  const hit = detectLimit(text, now);
  return hit && !hit.estimated ? { until: hit.until } : {};
}

/** Codex's words for a sign-in problem (a 401, an expired or refused login). */
const AUTH_RE = /\b401\b|unauthori[sz]ed|not logged in|log ?in again|sign ?in again|please (re-?)?(log|sign) ?in|codex login|token (has )?expired|refresh token|session expired/i;

/** A line about an MCP server: its own sign-in (`codex mcp login`), never Codex's. */
const MCP_RE = /mcp|AuthRequired/i;

/**
 * Whether a message is a sign-in problem (the user must run `codex login` again). Lines about an MCP server are not.
 *
 * @param text - The message.
 */
export function codexAuthProblem(text: string): boolean {
  return text.split(/\r?\n/).some((l) => !MCP_RE.test(l) && AUTH_RE.test(l));
}

/** A timestamped log line on stderr: its level and target. */
const STDERR_LOG_RE = /^\s*\S*\d{2}:\d{2}:\d{2}\S*\s+(TRACE|DEBUG|INFO|WARN|ERROR)\s+(\S+)/;

/** How a plain stderr line starts when it is Codex itself saying the sign-in failed. */
const SIGN_IN_LINE_RE = /^\s*(error:\s*)?(not (logged|signed) in|please (log|sign) ?in|unexpected status 401|401 unauthorized|exceeded retry limit|failed to refresh|your (access |authentication |refresh )?(token|session))/i;

/**
 * The text a sign-in problem is read from: Codex's own error, and of stderr only Codex's own sign-in lines (a plain line
 * that starts as one, or an ERROR of its auth code). Other log lines and what a tool printed (the lines under a tools
 * log line) may mention a 401 or a token without Codex being signed out.
 *
 * @param error - The error Codex reported (a failed turn, an `error` event).
 * @param stderr - What it printed on stderr.
 */
function codexSignInText(error: string | undefined, stderr: string): string {
  let printed = false;
  // eslint-disable-next-line no-control-regex -- colour codes of the terminal
  const own = stderr.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).filter((l) => {
    const log = STDERR_LOG_RE.exec(l);
    if (!log) return !printed && SIGN_IN_LINE_RE.test(l);
    printed = /tools|exec|mcp/i.test(log[2]!);
    return log[1] === "ERROR" && /codex_(login|core::auth)/.test(log[2]!);
  });
  return `${error ?? ""}\n${own.join("\n")}`;
}

/** A server-side failure that may pass by itself (5xx, a cut stream, an overload). */
const SERVER_RE = /\b5\d\d\b|server error|internal error|bad gateway|service unavailable|gateway time-?out|overloaded|stream disconnected|connection (reset|closed)|upstream/i;

/**
 * Whether a message is Codex's server failing (not the model's own failure, not a limit, not a sign-in problem).
 *
 * @param text - The message.
 */
export function codexServerProblem(text: string): boolean {
  return SERVER_RE.test(text) && !codexAuthProblem(text) && !LIMIT_RE.test(text) && !BUSY_RE.test(text);
}

/** How one run ended. */
export interface CodexRunEnd {
  code: number | null;
  /** A turn completed and none failed. */
  ok: boolean;
  /** The last message (from `-o`, else the last agent message). */
  text: string;
  /** The session id (`codex exec resume <id>` could continue it). */
  threadId?: string;
  tokens?: number;
  /** The last error Codex reported (a failed turn or an `error` event). */
  error?: string;
  /** The plan's usage limit stopped it (`until` only when Codex's own text said). */
  limit?: { until?: number };
  /** A short refusal stopped it (a rate limit, a 429, too many at once): not the plan's limit. */
  busy?: boolean;
  /** A sign-in problem stopped it. */
  auth?: boolean;
  /** Codex's server failed (5xx, a cut stream). */
  server?: boolean;
  /** The end of its error output, for the note. */
  stderr: string;
}

const realSpawn: SpawnFn = (program, args, o) => spawn(program, args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

/**
 * Runs one Codex task: the prompt on stdin (then closed), every JSONL line through {@link parseCodexLine} to `onEvent`
 * (a step is sent once per item, however many times the item is reported).
 *
 * @param o.cli - How to start it ({@link findCodex}).
 * @param o.cwd - The worktree.
 * @param o.args - {@link codexArgs}.
 * @param o.lastFile - The `-o` file, read at the end for the last message.
 * @param o.prompt - The task's prompt.
 * @param o.env - {@link codexEnv}.
 * @param o.signal - Stops the run (the process tree is ended).
 * @param o.onEvent - Each event, in order.
 * @param o.now - The clock (for a limit's reset).
 * @param o.spawn - Starts the program (tests pass a fake CLI).
 * @returns How it ended (never throws for the run's own failure; a start failure rejects).
 */
export function runCodex(o: { cli: CodexCli; cwd: string; args: string[]; lastFile?: string; prompt: string; env: NodeJS.ProcessEnv; signal: AbortSignal; onEvent: (e: CodexEvent) => void; now?: () => number; spawn?: SpawnFn }): Promise<CodexRunEnd> {
  const now = o.now ?? Date.now;
  return new Promise((resolve, reject) => {
    const child = (o.spawn ?? realSpawn)(o.cli.program, [...o.cli.pre, ...o.args], { cwd: o.cwd, env: o.env });
    let stderr = "";
    let threadId: string | undefined;
    let completed = false;
    let failed = false;
    let error: string | undefined;
    let text = "";
    let tokens = 0;
    const seen = new Set<string>();
    const onAbort = () => killTree(child);
    o.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      o.signal.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.stdin?.on("error", () => undefined);
    child.stderr?.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      for (const e of parseCodexLine(line)) {
        if (e.kind === "step" && e.id) {
          if (seen.has(e.id)) continue;
          seen.add(e.id);
        }
        if (e.kind === "thread") threadId = e.id;
        else if (e.kind === "text") text = e.text;
        else if (e.kind === "turn" && e.ok) {
          completed = true;
          tokens += e.tokens ?? 0;
        } else if (e.kind === "turn" && !e.ok) {
          failed = true;
          error = e.error;
        } else if (e.kind === "error") error = e.message;
        o.onEvent(e);
      }
    });
    child.on("close", (code) => {
      o.signal.removeEventListener("abort", onAbort);
      void (async () => {
        const last = o.lastFile ? await readFile(o.lastFile, "utf8").catch(() => "") : "";
        const ok = completed && !failed && !o.signal.aborted;
        const said = ok ? "" : codexErrorText(error, stderr);
        const limit = ok ? undefined : codexLimitOf(said, now());
        const auth = !ok && !limit && codexAuthProblem(codexSignInText(error, stderr));
        const busy = !ok && !limit && !auth && codexBusyOf(said);
        const server = !ok && !limit && !auth && !busy && codexServerProblem(said);
        resolve({ code, ok, text: (last.trim() || text).slice(-4000), ...(threadId ? { threadId } : {}), ...(tokens ? { tokens } : {}), ...(error ? { error } : {}), ...(limit ? { limit } : {}), ...(auth ? { auth } : {}), ...(busy ? { busy } : {}), ...(server ? { server } : {}), stderr: stderr.trim() });
      })();
    });
    child.stdin?.end(o.prompt);
  });
}

/**
 * {@link runCodex} for one quick answer. The read-only sandbox still lets a command read any file on the computer, and
 * the question may come from an outside program, so the first command or MCP tool call ends the run and nothing of it
 * is returned.
 *
 * @param o - See {@link runCodex}.
 */
export async function runCodexAsk(o: Omit<Parameters<typeof runCodex>[0], "onEvent">): Promise<CodexRunEnd> {
  const stop = new AbortController();
  let ran = false;
  const end = await runCodex({
    ...o,
    signal: AbortSignal.any([o.signal, stop.signal]),
    onEvent: (e) => {
      if (e.kind !== "step" || (e.step.tool !== "shell" && !e.step.tool.startsWith("mcp:"))) return;
      ran = true;
      stop.abort();
    },
  });
  return ran ? { code: end.code, ok: false, text: "", error: "Codex tried to run a command in a quick answer, so it was stopped.", stderr: "" } : end;
}

/** What the install and sign-in check found. */
export interface CodexCheck {
  /** The `codex` program was found and answered `--version`. */
  installed: boolean;
  version?: string;
  /** `codex login status` said it is signed in. */
  loggedIn?: boolean;
  /** How: ChatGPT (allowed), an API key (refused), none, or a wording KesherAI does not know (refused, to be safe). */
  account?: "chatgpt" | "api-key" | "none" | "unknown";
}

/**
 * Checks the install and the login: `codex --version`, then `codex login status` (exit 0 when signed in, and it names
 * the method). The login itself is never read. Only a ChatGPT sign-in may run tasks.
 *
 * @param run - Runs the program with these arguments and returns its exit code and output (stdout and stderr).
 * @returns The install and login state.
 */
export async function checkCodex(run: (args: string[]) => Promise<{ code: number; out: string }>): Promise<CodexCheck> {
  const v = await run(["--version"]).catch(() => ({ code: -1, out: "" }));
  const version = /\d+\.\d+\.\d+/.exec(v.out)?.[0];
  if (v.code !== 0 || !version) return { installed: false };
  const a = await run(["login", "status"]).catch(() => ({ code: -1, out: "" }));
  // No exit code (it timed out on a busy PC, or did not start): nothing was said about the sign-in.
  if (a.code === -1) return { installed: true, version, account: "unknown" };
  if (a.code !== 0 || /not logged in|not signed in/i.test(a.out)) return { installed: true, version, loggedIn: false, account: "none" };
  const account: CodexCheck["account"] = /api[\s_-]?key/i.test(a.out) ? "api-key" : /chatgpt/i.test(a.out) ? "chatgpt" : "unknown";
  return { installed: true, version, loggedIn: true, account };
}

/**
 * Why Codex may not run tasks now, from a check (undefined: it may).
 *
 * @param c - The last check (undefined: not checked yet; nothing is said).
 * @returns The reason in English, or undefined.
 */
export function codexCheckBlock(c: CodexCheck | undefined): string | undefined {
  if (!c) return undefined;
  if (!c.installed) return "Codex is not installed on this PC (npm i -g @openai/codex).";
  if (c.loggedIn === false || c.account === "none") return "Codex is not signed in: run codex login and sign in with ChatGPT.";
  if (c.account === "api-key") return "Codex is signed in with an API key; sign in with ChatGPT (codex logout, then codex login).";
  if (c.account === "unknown") return "Codex's sign-in method is not clear (codex login status); sign in with ChatGPT.";
  return undefined;
}
