/**
 * Claude Code on this PC as a task-inbox executor (docs/RESEARCH_LOG.md 2026-11-24, "Claude Code as an executor"):
 * finds the user's own `claude` program, checks that it is signed in with the user's Claude subscription (never an API
 * key), and runs one task headless in a worktree: `claude -p --input-format stream-json --output-format stream-json
 * --verbose`, its stream parsed into KesherAI's step events.
 *
 * Safety: edits only inside the worktree (`--permission-mode acceptEdits`), shell commands only the inbox's allowed
 * check commands, no push, no web fetch, none of the user's own settings, hooks or MCP servers (`--setting-sources
 * project`, `--strict-mcp-config`); any other permission ask is refused by `-p` itself. API-key variables are removed
 * from the child's environment so a run can never bill pay-per-use. KesherAI never reads the login token. A fixed
 * PreToolUse hook of KesherAI's own ({@link SAFETY_HOOK_SCRIPT}) refuses, with exit code 2 before the call runs, any
 * edit outside the worktree and any blocked command, so the rules hold even if a permission rule lets something by.
 *
 * Quota: a status-line command (given through `--settings` for KesherAI's own runs only, never the user's global
 * settings) writes the subscription's `rate_limits` (5-hour and weekly percent and reset) to a file KesherAI reads;
 * the stream's own `rate_limit_event` updates the same file. Both are Claude Code's official outputs.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, posix, win32 } from "node:path";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import { createInterface } from "node:readline";
import type { ClaudeQuota, ClaudeState, ClaudeWindow } from "@kesher/shared";
import type { AgentStep } from "./agent-watch.js";

/** How to start Claude Code: the program and the arguments that come before KesherAI's own. */
export interface ClaudeCli {
  program: string;
  pre: string[];
}

/**
 * Finds the `claude` program without a shell: the native installer's place first, then the PATH. On Windows an npm
 * install is a `claude.cmd` shim (which needs cmd.exe): its `cli.js` is run with Node instead.
 *
 * @param o.platform - The system (process.platform).
 * @param o.env - The environment (PATH, USERPROFILE).
 * @param o.home - The home folder.
 * @param o.exists - Whether a file exists (fake in tests).
 * @param o.node - The Node program for a `cli.js` (default this process; Electron runs as Node through the env).
 * @returns How to start it, or undefined when it is not installed.
 */
export function findClaude(o: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; home: string; exists: (p: string) => boolean; node?: string }): ClaudeCli | undefined {
  const win = o.platform === "win32";
  const path = win ? win32 : posix;
  const dirs = (o.env.PATH ?? o.env.Path ?? "").split(win ? ";" : delimiter).map((d) => d.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (win) {
    const exe = [path.join(o.env.USERPROFILE || o.home, ".local", "bin", "claude.exe"), ...dirs.map((d) => path.join(d, "claude.exe"))].find(o.exists);
    if (exe) return { program: exe, pre: [] };
    for (const d of dirs) {
      if (!o.exists(path.join(d, "claude.cmd"))) continue;
      const cli = path.join(d, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
      if (o.exists(cli)) return { program: o.node ?? process.execPath, pre: [cli] };
    }
    return undefined;
  }
  // An app started from the desktop has a short PATH: the usual install places are looked at too.
  const found = [path.join(o.home, ".local", "bin", "claude"), ...dirs.map((d) => path.join(d, "claude")), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].find(o.exists);
  return found ? { program: found, pre: [] } : undefined;
}

/** Variables that would make Claude Code bill an API account or another cloud instead of the user's subscription. */
const PAID_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDECODE"];

/**
 * The environment for a Claude Code run: this process's, without API keys or other billing routes, and with Electron
 * running as plain Node (for a `cli.js` and for the status-line script).
 *
 * @param base - The environment to start from.
 * @param electron - KesherAI runs inside Electron.
 */
export function claudeEnv(base: NodeJS.ProcessEnv, electron = !!process.versions.electron): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of PAID_ENV) delete env[k];
  if (electron) env.ELECTRON_RUN_AS_NODE = "1";
  return env;
}

/**
 * The status-line script KesherAI writes next to its data (fixed text, no input from a task). Claude Code runs it with
 * the session's JSON on stdin; it keeps only `rate_limits` (no prompt, no path) in the file named by its argument.
 */
export const STATUS_LINE_SCRIPT = `// KesherAI: the status line of KesherAI's own Claude Code runs. Keeps only the subscription's rate_limits.
const fs = require("fs");
const out = process.argv[2];
let body = "";
process.stdin.on("data", (d) => (body += d));
process.stdin.on("end", () => {
  try {
    const r = JSON.parse(body).rate_limits;
    const w = (x) => (x && typeof x.used_percentage === "number" && typeof x.resets_at === "number" ? { usedPercentage: x.used_percentage, resetsAt: x.resets_at * 1000 } : undefined);
    if (r && out) {
      fs.writeFileSync(out + ".tmp", JSON.stringify({ fiveHour: w(r.five_hour), sevenDay: w(r.seven_day), at: Date.now() }));
      fs.renameSync(out + ".tmp", out);
    }
  } catch {}
  process.stdout.write("KesherAI");
});
`;

/**
 * The pre-execution safety hook of KesherAI's unattended runs (fixed text, no input from a task): Claude Code runs it
 * before every Bash, Edit, Write, MultiEdit and NotebookEdit call with the call's JSON on stdin. It decides with fixed
 * rules, no model: a file edit outside the worktree (the run's project folder), inside `.git`, or on a secret file,
 * and a command that pushes, changes history or branches, installs, reaches the network, escalates, or deletes or
 * writes outside the worktree, are refused with exit code 2 (Claude Code then does not run the call and tells the
 * model why on stderr). Input it cannot read is refused too. A second wall behind `--allowedTools`/`--disallowedTools`.
 */
export const SAFETY_HOOK_SCRIPT = `// KesherAI: the safety hook of KesherAI's own Claude Code runs. Exit 2 refuses the call before it runs.
const fs = require("fs");
const path = require("path");
const win = process.platform === "win32";
const block = (why) => { process.stderr.write("KesherAI safety hook: " + why + "\\n"); process.exit(2); };
const same = (p) => (win ? p.toLowerCase() : p);
// The real path of the nearest folder that exists (so a link inside the worktree cannot point out of it).
const real = (p) => {
  let cur = p, rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return p;
    rest.unshift(path.basename(cur));
    cur = up;
  }
};
const inside = (root, p) => { const r = path.relative(same(root), same(p)); return r === "" || (!!r && !r.startsWith("..") && !path.isAbsolute(r)); };
const SECRET = /(^|[\\\\/])(\\.env(\\.[^\\\\/]*)?|[^\\\\/]*\\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)[^\\\\/]*|\\.npmrc|\\.netrc|credentials(\\.json)?)$/i;
const GIT_DENIED = new Set(["push", "remote", "reset", "rebase", "checkout", "switch", "commit", "merge", "pull", "fetch", "clone", "clean", "config", "update-ref", "filter-branch", "filter-repo", "stash", "worktree", "branch", "tag", "cherry-pick", "revert", "am", "submodule", "gc", "prune", "reflog"]);
const NET = new Set(["curl", "wget", "ssh", "scp", "sftp", "ftp", "nc", "ncat", "telnet", "invoke-webrequest", "iwr", "invoke-restmethod", "irm", "start-bitstransfer", "certutil", "bitsadmin"]);
const ESCALATE = new Set(["sudo", "su", "doas", "runas", "start-process", "reg", "regedit", "set-executionpolicy", "netsh", "schtasks", "crontab", "chown", "icacls", "takeown", "setx", "shutdown", "format", "diskpart", "mkfs", "dd"]);
const INSTALLERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "pnpx", "pip", "pip3", "pipx", "uv", "cargo", "go", "gem", "brew", "apt", "apt-get", "choco", "winget", "scoop"]);
const INSTALL_VERBS = new Set(["install", "i", "add", "ci", "update", "upgrade", "up", "remove", "rm", "uninstall", "un", "link", "publish", "get", "dlx", "exec", "x", "global"]);
const WRITERS = new Set(["rm", "rmdir", "del", "erase", "rd", "remove-item", "ri", "mv", "move", "move-item", "mi", "cp", "copy", "copy-item", "ci", "cpi", "set-content", "sc", "add-content", "ac", "out-file", "new-item", "ni", "mkdir", "md", "touch", "ln", "rename-item", "ren", "tee", "tee-object", "truncate", "shred"]);
let input;
try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { block("the call could not be read"); }
if (!input || typeof input !== "object") block("the call could not be read");
const root = real(path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()));
const cwd = path.resolve(root, typeof input.cwd === "string" && input.cwd ? input.cwd : root);
const ti = input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {};
const checkPath = (raw, what) => {
  const p = real(path.resolve(cwd, raw));
  if (!inside(root, p)) block(what + " outside the worktree: " + raw);
  const rel = path.relative(same(root), same(p)).split(path.sep);
  if (rel[0] === ".git") block(what + " inside .git: " + raw);
  if (SECRET.test(p)) block(what + " on a secret file: " + raw);
};
const tool = String(input.tool_name || "");
if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
  const f = ti.file_path ?? ti.notebook_path;
  if (typeof f !== "string" || !f.trim()) block(tool + " without a file path");
  checkPath(f, "an edit");
} else if (tool === "Bash" || tool === "PowerShell") {
  const command = String(ti.command ?? "");
  if (!command.trim()) process.exit(0);
  // Each simple command of the line (inside quotes and $(...) too: stricter, never looser).
  const parts = command.split(/\\r?\\n|;|&&|\\|\\||\\||&|\`|\\$\\(|\\(|\\)/);
  for (const part of parts) {
    let toks = part.trim().split(/\\s+/).map((t) => t.replace(/^["']+|["']+$/g, "")).filter(Boolean);
    while (toks.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[0]) || /^(env|command|exec|nohup|time|call|\\.)$/i.test(toks[0]))) toks = toks.slice(1);
    if (!toks.length) continue;
    const prog = path.basename(toks[0]).toLowerCase().replace(/\\.(exe|cmd|bat|ps1)$/, "");
    const lower = toks.map((t) => t.toLowerCase());
    if (prog === "git") {
      let i = 1;
      while (i < toks.length && toks[i].startsWith("-")) {
        if (toks[i] === "-C" && toks[i + 1]) checkPath(toks[i + 1], "git -C");
        i += /^-(C|c)$|^--(git-dir|work-tree|namespace)$/.test(toks[i]) ? 2 : 1;
      }
      if (toks.slice(1, i).some((t) => t === "-c" || t.startsWith("--git-dir") || t.startsWith("--work-tree"))) block("git with another git folder or config: " + part.trim());
      const sub = lower[i];
      if (sub && GIT_DENIED.has(sub)) block("git " + sub + " is not allowed in an unattended run");
    }
    if (NET.has(prog)) block(prog + " reaches the network");
    if (ESCALATE.has(prog)) block(prog + " changes the system or its permissions");
    const verb = lower.slice(1).find((t) => !t.startsWith("-"));
    if (INSTALLERS.has(prog) && (prog === "npx" || prog === "pnpx" || (verb && INSTALL_VERBS.has(verb)))) block("installing or running packages is not allowed: " + part.trim());
    if (lower.some((t) => SECRET.test(t))) block("a secret file in a command: " + part.trim());
    // Arguments up to a redirection (the redirection itself is checked below).
    const redirect = toks.findIndex((t, k) => k > 0 && /^\\d?>/.test(t));
    const args = toks.slice(1, redirect > 0 ? redirect : toks.length);
    if (WRITERS.has(prog)) for (const t of args) if (!t.startsWith("-") && (path.isAbsolute(t) || /^~/.test(t) || t.includes(".."))) checkPath(t.replace(/^~/, require("os").homedir()), prog);
  }
  // Redirections into a file outside the worktree.
  for (const m of command.matchAll(/\\d?>>?\\s*("[^"]+"|'[^']+'|[^\\s;&|]+)/g)) {
    const t = m[1].replace(/^["']|["']$/g, "");
    if (/^&\\d$|^\\/dev\\/null$|^nul$|^\\$null$/i.test(t)) continue;
    checkPath(t.replace(/^~/, require("os").homedir()), "a write");
  }
}
process.exit(0);
`;

/**
 * Writes the status-line script, the safety hook and the settings file for KesherAI's runs (`statusLine` and a
 * `PreToolUse` hook; given with `--settings`, so the user's own settings are never touched).
 *
 * @param dir - KesherAI's folder for Claude Code (its data folder).
 * @param node - The Node program that runs the scripts.
 * @returns The settings file, the quota file the status line writes, and the safety hook script.
 */
export async function writeClaudeSettings(dir: string, node = process.execPath): Promise<{ settings: string; quota: string; hook: string }> {
  await mkdir(dir, { recursive: true });
  const script = join(dir, "statusline.cjs");
  const hook = join(dir, "safety-hook.cjs");
  const quota = join(dir, "quota.json");
  const settings = join(dir, "settings.json");
  await writeFile(script, STATUS_LINE_SCRIPT);
  await writeFile(hook, SAFETY_HOOK_SCRIPT);
  // Forward slashes work for Node on Windows and need no escaping in either shell.
  const q = (p: string) => `"${p.replace(/\\/g, "/")}"`;
  const hooks = { PreToolUse: [{ matcher: "Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit", hooks: [{ type: "command", command: `${q(node)} ${q(hook)}`, timeout: 10 }] }] };
  await writeFile(settings, JSON.stringify({ statusLine: { type: "command", command: `${q(node)} ${q(script)} ${q(quota)}`, padding: 0 }, hooks }, null, 1));
  return { settings, quota, hook };
}

/** Builtin tools a run never gets: the web (a task's text must not leave through it) and pushing. */
const DENIED = ["WebFetch", "WebSearch", "Bash(git push:*)", "Bash(git remote:*)", "Bash(curl:*)", "Bash(wget:*)"];

/** The default turn cap of one inbox run (the quota guard; see the 2026-12-20 entry in RESEARCH_LOG). */
export const CLAUDE_MAX_TURNS = 80;

/**
 * Claude Code's arguments for one headless task (the prompt goes on stdin, as a stream-json user message).
 *
 * @param o.settings - The settings file from {@link writeClaudeSettings}.
 * @param o.commands - The inbox's allowed check commands (Settings › Task inbox); the only shell commands it may run.
 * @param o.model - The model alias or id (empty: Claude Code's default).
 * @param o.effort - The reasoning effort (`--effort`); absent: Claude Code's own.
 * @param o.maxTurns - The most turns one run may take (default {@link CLAUDE_MAX_TURNS}); each turn re-reads the whole context from cache, so an
 *   uncapped run that loops on a failing check is what drains the weekly quota overnight.
 */
export function claudeArgs(o: { settings: string; commands: readonly string[]; model?: string; effort?: string; maxTurns?: number }): string[] {
  // Commands were checked when saved (no shell characters); each becomes a prefix rule, plus read-only git.
  const bash = [...o.commands.filter((c) => c.trim() && !/[\n;|&`$<>()]/.test(c)).map((c) => `Bash(${c.trim()}:*)`), "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)"];
  return [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--permission-mode", "acceptEdits",
    "--setting-sources", "project",
    "--strict-mcp-config",
    "--settings", o.settings,
    "--allowedTools", ...bash,
    "--disallowedTools", ...DENIED,
    "--max-turns", String(o.maxTurns && o.maxTurns > 0 ? Math.floor(o.maxTurns) : CLAUDE_MAX_TURNS),
    ...(o.model?.trim() ? ["--model", o.model.trim()] : []),
    ...(o.effort && /^(low|medium|high)$/.test(o.effort) ? ["--effort", o.effort] : []),
  ];
}

/** One thing a run's stream said, in KesherAI's terms. */
export type ClaudeEvent =
  | { kind: "init"; model?: string }
  | { kind: "step"; step: AgentStep; id?: string }
  | { kind: "text"; text: string }
  | { kind: "usage"; id: string; tokens: number }
  | { kind: "toolResult"; id: string; error?: string }
  | { kind: "limit"; window?: string; used?: number; resetsAt?: number; status?: string }
  | { kind: "result"; ok: boolean; text: string; subtype?: string; tokens?: number; use?: ClaudeUse };

/** Per-task caps of one Claude Code run (Settings › Task inbox › Claude Code); 0 turns them off (turns fall back to {@link CLAUDE_MAX_TURNS}). */
export interface ClaudeCaps { maxTurns: number; maxTokens: number; sameFailureStop: number }

/** What a run must be stopped for, and the note the task row shows (in English; the phone shows it as is). */
export interface ClaudeCapStop { kind: "tokens" | "failure"; note: string }

/**
 * Watches one run's stream for the two caps KesherAI sets itself (the turn cap is Claude Code's own `--max-turns`):
 * the run's total tokens, cache reads included, and the same check command failing the same way again.
 */
export class ClaudeCapWatch {
  private readonly seen = new Set<string>();
  private readonly calls = new Map<string, string>();
  private readonly fails = new Map<string, number>();
  /** Tokens so far, cache reads included. */
  total = 0;

  /**
   * @param caps - The caps.
   * @param commands - The inbox's allowed check commands; only a failing Bash command that starts with one counts as a check.
   */
  constructor(private readonly caps: ClaudeCaps, private readonly commands: readonly string[]) {}

  /**
   * Feeds one event.
   *
   * @param e - What the stream said.
   * @returns Why the run must stop now (undefined: carry on).
   */
  feed(e: ClaudeEvent): ClaudeCapStop | undefined {
    if (e.kind === "usage") {
      if (this.seen.has(e.id)) return undefined;
      this.seen.add(e.id);
      this.total += e.tokens;
      if (this.caps.maxTokens > 0 && this.total >= this.caps.maxTokens) return { kind: "tokens", note: `Stopped at the token cap (${this.total.toLocaleString("en-US")} of ${this.caps.maxTokens.toLocaleString("en-US")} tokens, cache reads included). Split the task into a narrower one, or raise the cap in Settings › Task inbox › Claude Code.` };
      return undefined;
    }
    if (e.kind === "step" && e.id && e.step.tool === "Bash") {
      const cmd = String((e.step.args as { command?: unknown } | undefined)?.command ?? "").trim();
      if (cmd && this.commands.some((c) => c.trim() && cmd.startsWith(c.trim()))) this.calls.set(e.id, cmd.replace(/\s+/g, " ").slice(0, 200));
      return undefined;
    }
    if (e.kind !== "toolResult" || !e.error || !this.caps.sameFailureStop) return undefined;
    const cmd = this.calls.get(e.id);
    if (!cmd) return undefined;
    // Numbers (times, counts, line numbers) differ between runs of the same failure.
    const key = `${cmd}\n${e.error.replace(/\d+/g, "#").replace(/\s+/g, " ").slice(0, 400)}`;
    const n = (this.fails.get(key) ?? 0) + 1;
    this.fails.set(key, n);
    if (n >= this.caps.sameFailureStop) return { kind: "failure", note: `Stopped: the check "${cmd.slice(0, 60)}" failed ${n} times with the same error. Ask for a narrower task, or fix the cause and run it again.` };
    return undefined;
  }
}

/** An epoch in seconds or milliseconds, as milliseconds (undefined when it is not a number). */
const epochMs = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? (v < 1e12 ? v * 1000 : v) : undefined);

/**
 * Reads one line of Claude Code's stream-json output.
 *
 * @param line - One line (one JSON object); anything else is ignored.
 * @returns What it said (empty when nothing KesherAI uses).
 */
export function parseClaudeLine(line: string): ClaudeEvent[] {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!j || typeof j !== "object") return [];
  if (j.type === "system" && j.subtype === "init") return [{ kind: "init", ...(typeof j.model === "string" ? { model: j.model } : {}) }];
  if (j.type === "assistant") {
    const content = (j.message as { content?: unknown } | undefined)?.content;
    const out: ClaudeEvent[] = [];
    for (const c of Array.isArray(content) ? (content as Array<Record<string, unknown>>) : []) {
      if (c.type === "tool_use" && typeof c.name === "string") out.push({ kind: "step", step: { tool: c.name, args: c.input }, ...(typeof c.id === "string" ? { id: c.id } : {}) });
      else if (c.type === "text" && typeof c.text === "string" && c.text.trim()) out.push({ kind: "text", text: c.text });
    }
    // The turn's whole usage (cache reads included), once per message id: the cap watch sums it while the run goes on.
    const m = j.message as { id?: unknown; usage?: unknown } | undefined;
    const use = resultUse(m?.usage);
    if (use && typeof m?.id === "string") out.push({ kind: "usage", id: m.id, tokens: use.input + use.cacheRead + use.cacheWrite + use.output });
    return out;
  }
  if (j.type === "user") {
    // A tool's answer: the check commands that fail are what the cap watch counts.
    const content = (j.message as { content?: unknown } | undefined)?.content;
    const out: ClaudeEvent[] = [];
    for (const c of Array.isArray(content) ? (content as Array<Record<string, unknown>>) : []) {
      if (c.type !== "tool_result" || typeof c.tool_use_id !== "string") continue;
      const raw = Array.isArray(c.content) ? (c.content as Array<{ text?: unknown }>).map((x) => (typeof x.text === "string" ? x.text : "")).join("\n") : typeof c.content === "string" ? c.content : "";
      out.push({ kind: "toolResult", id: c.tool_use_id, ...(c.is_error === true ? { error: raw.slice(0, 2000) || "error" } : {}) });
    }
    return out;
  }
  if (j.type === "rate_limit_event") {
    const i = (j.rate_limit_info ?? {}) as Record<string, unknown>;
    const u = typeof i.utilization === "number" ? i.utilization : undefined;
    const at = epochMs(i.resetsAt ?? i.resets_at);
    // Subscription sessions also carry every window (`unifiedWindows`: five_hour, seven_day…), each with its
    // utilization: one event per window, so a single small answer refreshes both percents.
    const uw = i.unifiedWindows && typeof i.unifiedWindows === "object" ? (i.unifiedWindows as Record<string, unknown>) : undefined;
    if (uw) {
      const out: ClaudeEvent[] = [];
      for (const [window, v] of Object.entries(uw)) {
        if (window !== "five_hour" && window !== "seven_day") continue;
        const w = (v ?? {}) as Record<string, unknown>;
        const wu = typeof w.utilization === "number" ? w.utilization : undefined;
        const wat = epochMs(w.resetsAt ?? w.resets_at);
        if (wu === undefined || !wat) continue;
        out.push({ kind: "limit", window, used: wu <= 1 ? wu * 100 : wu, resetsAt: wat, ...(typeof i.status === "string" ? { status: i.status } : {}) });
      }
      if (out.length) return out;
    }
    // utilization is a fraction (0–1); a value above 1 is taken as a percent already.
    return [{ kind: "limit", ...(typeof (i.rateLimitType ?? i.rate_limit_type) === "string" ? { window: String(i.rateLimitType ?? i.rate_limit_type) } : {}), ...(u !== undefined ? { used: u <= 1 ? u * 100 : u } : {}), ...(at ? { resetsAt: at } : {}), ...(typeof i.status === "string" ? { status: i.status } : {}) }];
  }
  if (j.type === "result") {
    const text = typeof j.result === "string" ? j.result : "";
    const tokens = resultTokens(j.usage);
    const use = resultUse(j.usage, j.num_turns);
    return [{ kind: "result", ok: j.is_error !== true && (j.subtype === undefined || j.subtype === "success"), text, ...(typeof j.subtype === "string" ? { subtype: j.subtype } : {}), ...(tokens ? { tokens } : {}), ...(use ? { use } : {}) }];
  }
  return [];
}

/** Claude Code's own words when the subscription's limit is reached. */
/**
 * The tokens one Claude Code answer used, from the `usage` of its `result` line: what it read fresh (input and
 * cache writes) plus what it wrote. Cache reads are left out (they are not new work and would swamp the number).
 *
 * @param usage - The `usage` value of the line (anything; a missing or odd one counts as none).
 * @returns Whole tokens, or 0 when the line reported none.
 */
export function resultTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as Record<string, unknown>;
  const n = (k: string): number => (typeof u[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) > 0 ? Math.floor(u[k] as number) : 0);
  return n("input_tokens") + n("output_tokens") + n("cache_creation_input_tokens");
}

/** The full token split of a Claude Code run (cache reads included) and its turns. */
export interface ClaudeUse { input: number; cacheRead: number; cacheWrite: number; output: number; turns: number }

/**
 * The full split of one `result` line's usage, for the inbox's tokens column (unlike {@link resultTokens} it keeps cache reads).
 *
 * @param usage - The `usage` value of the line.
 * @param turns - The line's `num_turns`.
 * @returns The split, or undefined when the line reported no usage.
 */
export function resultUse(usage: unknown, turns?: unknown): ClaudeUse | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as Record<string, unknown>;
  const n = (k: unknown): number => (typeof k === "number" && Number.isFinite(k) && k > 0 ? Math.floor(k) : 0);
  const use = { input: n(u.input_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens), output: n(u.output_tokens), turns: n(turns) };
  return use.input + use.cacheRead + use.cacheWrite + use.output ? use : undefined;
}

const LIMIT_TEXT = /usage limit reached|you['’]ve (hit|reached) your (usage |session |weekly )?limit|(5-hour|five-hour|weekly|session) limit (reached|hit)|limit will reset|limit resets/i;

/**
 * Whether a message is Claude Code's "usage limit reached", and when it resets when it says so (the older
 * `…|<epoch seconds>` form). A time of day without a date is not guessed: the caller uses the quota file's reset.
 *
 * @param text - The message (a result, an error, stderr).
 * @returns `{ until }` (undefined when it did not say), or undefined when it is not a limit message.
 */
export function usageLimitOf(text: string): { until?: number } | undefined {
  if (!LIMIT_TEXT.test(text)) return undefined;
  const at = epochMs(Number(/\|(\d{10,13})\b/.exec(text)?.[1]));
  return at ? { until: at } : {};
}

/**
 * Reads the last quota reading.
 *
 * @param file - The quota file.
 * @returns The reading, or undefined when there is none (or it is unreadable).
 */
export async function readClaudeQuota(file: string): Promise<ClaudeQuota | undefined> {
  try {
    const j = JSON.parse(await readFile(file, "utf8")) as Partial<ClaudeQuota>;
    const w = (x: unknown): ClaudeWindow | undefined => {
      const v = x as Partial<ClaudeWindow> | undefined;
      return v && typeof v.usedPercentage === "number" && typeof v.resetsAt === "number" ? { usedPercentage: Math.max(0, Math.min(100, v.usedPercentage)), resetsAt: v.resetsAt } : undefined;
    };
    if (typeof j.at !== "number") return undefined;
    const fiveHour = w(j.fiveHour);
    const sevenDay = w(j.sevenDay);
    return { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}), at: j.at };
  } catch {
    return undefined;
  }
}

/**
 * Puts one `rate_limit_event` into the quota file (the window it names; other windows are kept).
 *
 * @param file - The quota file.
 * @param ev - The event.
 * @param now - The clock.
 * @returns The new reading (unchanged when the event named no known window with a percent and a reset).
 */
export function mergeClaudeLimit(file: string, ev: Extract<ClaudeEvent, { kind: "limit" }>, now: number): Promise<ClaudeQuota | undefined> {
  // One write at a time per file: one stream line now gives two windows, and two read-modify-writes at once would
  // lose one window and race on the same temporary file.
  const run = (merging.get(file) ?? Promise.resolve()).catch(() => undefined).then(() => mergeOne(file, ev, now));
  merging.set(file, run);
  void run.finally(() => merging.get(file) === run && merging.delete(file)).catch(() => undefined);
  return run;
}

/** The quota file merges still running, per file (see {@link mergeClaudeLimit}). */
const merging = new Map<string, Promise<unknown>>();

/** One merge (see {@link mergeClaudeLimit}). */
async function mergeOne(file: string, ev: Extract<ClaudeEvent, { kind: "limit" }>, now: number): Promise<ClaudeQuota | undefined> {
  const q = (await readClaudeQuota(file)) ?? { at: now };
  const key = ev.window === "five_hour" ? "fiveHour" : ev.window === "seven_day" || ev.window === "seven_day_opus" ? "sevenDay" : undefined;
  if (!key || !ev.resetsAt) return q.fiveHour || q.sevenDay ? q : undefined;
  // A rejected window without a percent is full.
  const used = ev.used ?? (ev.status === "rejected" ? 100 : q[key]?.usedPercentage);
  if (used === undefined) return q.fiveHour || q.sevenDay ? q : undefined;
  const next: ClaudeQuota = { ...q, [key]: { usedPercentage: used, resetsAt: ev.resetsAt }, at: now };
  await mkdir(dirname(file), { recursive: true });
  const tmp = uniqueTmp(file);
  await writeFile(tmp, JSON.stringify(next));
  await replaceFile(tmp, file);
  return next;
}

/** Starts a program (injected in tests). */
export type SpawnFn = (program: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;

const realSpawn: SpawnFn = (program, args, o) => spawn(program, args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

/**
 * Ends a run and everything it started (on Windows the whole process tree).
 *
 * @param child - The running program.
 */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.killed) return;
  if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => child.kill());
  else child.kill("SIGTERM");
}

/** How one run ended. */
export interface ClaudeRunEnd {
  code: number | null;
  /** The last `result` (undefined when it ended without one). */
  result?: { ok: boolean; text: string; subtype?: string };
  /** Tokens the run reported over all its answers (absent: it reported none). */
  tokens?: number;
  /** The same with cache reads, summed over all its answers. */
  use?: ClaudeUse;
  /** The subscription's limit stopped it (`until` when known). */
  limit?: { until?: number };
  /** The end of its error output, for the note. */
  stderr: string;
}

/**
 * Runs one Claude Code task: the prompt as the first stream-json user message, every stream line through
 * {@link parseClaudeLine} to `onEvent`. `attach` gets a function that sends one more user message (the rescue hint);
 * stdin closes when every message sent has its result, so the program ends by itself.
 *
 * @param o.cli - How to start it ({@link findClaude}).
 * @param o.cwd - The worktree.
 * @param o.args - {@link claudeArgs}.
 * @param o.prompt - The task's prompt.
 * @param o.env - {@link claudeEnv}.
 * @param o.signal - Stops the run (the process tree is ended).
 * @param o.onEvent - Each event, in order.
 * @param o.attach - Gets the "send one more message" function.
 * @param o.spawn - Starts the program (tests pass a fake CLI).
 * @returns How it ended (never throws for the run's own failure; a start failure rejects).
 */
export function runClaude(o: { cli: ClaudeCli; cwd: string; args: string[]; prompt: string; env: NodeJS.ProcessEnv; signal: AbortSignal; onEvent: (e: ClaudeEvent) => void; attach?: (send: (text: string) => Promise<void>) => void; spawn?: SpawnFn }): Promise<ClaudeRunEnd> {
  return new Promise((resolve, reject) => {
    const child = (o.spawn ?? realSpawn)(o.cli.program, [...o.cli.pre, ...o.args], { cwd: o.cwd, env: o.env });
    let pending = 0;
    let closed = false;
    let stderr = "";
    let result: ClaudeRunEnd["result"];
    let limit: ClaudeRunEnd["limit"];
    let tokens = 0;
    let use: ClaudeUse | undefined;
    const message = (text: string) => `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`;
    const send = async (text: string) => {
      if (closed || !child.stdin?.writable) throw new Error("The Claude Code run has ended.");
      pending++;
      child.stdin.write(message(text));
    };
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
      for (const e of parseClaudeLine(line)) {
        if (e.kind === "limit" && e.status === "rejected") limit = { ...(e.resetsAt ? { until: e.resetsAt } : {}) };
        if (e.kind === "result") {
          result = { ok: e.ok, text: e.text, ...(e.subtype ? { subtype: e.subtype } : {}) };
          tokens += e.tokens ?? 0;
          if (e.use) use = use ? { input: use.input + e.use.input, cacheRead: use.cacheRead + e.use.cacheRead, cacheWrite: use.cacheWrite + e.use.cacheWrite, output: use.output + e.use.output, turns: use.turns + e.use.turns } : e.use;
          const l = !e.ok ? usageLimitOf(e.text) : undefined;
          if (l) limit = { ...limit, ...l };
          pending = Math.max(0, pending - 1);
          if (!pending && !closed) {
            closed = true;
            child.stdin?.end();
          }
        }
        o.onEvent(e);
      }
    });
    child.on("close", (code) => {
      o.signal.removeEventListener("abort", onAbort);
      closed = true;
      if (!limit && (!result || !result.ok)) {
        const l = usageLimitOf(stderr);
        if (l) limit = l;
      }
      resolve({ code, ...(result ? { result } : {}), ...(tokens ? { tokens } : {}), ...(use ? { use } : {}), ...(limit ? { limit } : {}), stderr: stderr.trim() });
    });
    void send(o.prompt);
    o.attach?.(send);
  });
}

/**
 * Checks the install and the login: `claude --version`, then `claude auth status --json` (Claude Code's own answer;
 * the token itself is never read). An API-key login counts as not allowed.
 *
 * @param run - Runs the program with these arguments and returns its output.
 * @returns The state's install and login part.
 */
export async function checkClaude(run: (args: string[]) => Promise<{ code: number; out: string }>): Promise<Pick<ClaudeState, "installed" | "version" | "loggedIn" | "account" | "plan">> {
  const v = await run(["--version"]).catch(() => ({ code: -1, out: "" }));
  const version = /\d+\.\d+\.\d+/.exec(v.out)?.[0];
  if (v.code !== 0 || !version) return { installed: false };
  const a = await run(["auth", "status", "--json"]).catch(() => ({ code: -1, out: "" }));
  try {
    const j = JSON.parse(a.out.slice(a.out.indexOf("{"))) as Record<string, unknown>;
    const method = String(j.authMethod ?? "");
    const account: ClaudeState["account"] = j.loggedIn !== true || method === "none" ? "none" : /api.?key/i.test(method) ? "api-key" : "subscription";
    const plan = typeof j.subscriptionType === "string" ? j.subscriptionType : undefined;
    return { installed: true, version, loggedIn: j.loggedIn === true, account, ...(plan ? { plan } : {}) };
  } catch {
    return { installed: true, version };
  }
}

/**
 * Runs the program once with these arguments (no shell), for {@link checkClaude}.
 *
 * @param cli - How to start it.
 * @param env - {@link claudeEnv}.
 * @param timeoutMs - Ends it after this long.
 */
export function claudeOnce(cli: ClaudeCli, env: NodeJS.ProcessEnv, timeoutMs = 20_000): (args: string[]) => Promise<{ code: number; out: string }> {
  return (args) =>
    new Promise((resolve) => {
      execFile(cli.program, [...cli.pre, ...args], { env, timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }, (e, out, err) => {
        resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : -1) : 0, out: `${out ?? ""}${err ?? ""}` });
      });
    });
}

/**
 * Claude Code's arguments for one quick answer (`/v1/ask` with prefer "claude"): print mode, one turn, no tools (nor the user's MCP servers), JSON
 * out (the question goes on stdin).
 *
 * @param model - The model (`haiku`, `sonnet`, a full id).
 */
export function claudeAskArgs(model: string): string[] {
  return ["-p", "--model", model, "--max-turns", "1", "--output-format", "json", "--tools", "", "--strict-mcp-config"];
}

/**
 * Reads Claude Code's JSON answer (`--output-format json`): the text, or the error it reported.
 *
 * @param out - What it printed.
 * @returns The answer, or why there is none.
 */
export function claudeAskAnswer(out: string): { ok: true; text: string } | { ok: false; error: string } {
  const line = out.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
  try {
    const j = JSON.parse(line ?? "") as { result?: unknown; is_error?: unknown; subtype?: unknown };
    if (j.is_error === true || typeof j.result !== "string") return { ok: false, error: `Claude Code: ${String(j.result ?? j.subtype ?? "no answer").slice(0, 200)}` };
    return { ok: true, text: j.result };
  } catch {
    return { ok: false, error: `Claude Code gave no answer: ${out.trim().slice(0, 160)}` };
  }
}

/**
 * Runs one quick answer with Claude Code: the question on stdin, in an empty folder, ended by the signal.
 *
 * @param o.cli - How to start it.
 * @param o.env - {@link claudeEnv}.
 * @param o.cwd - An empty folder.
 * @param o.model - The model.
 * @param o.prompt - The whole question.
 * @param o.signal - Ends it.
 */
export function runClaudeAsk(o: { cli: ClaudeCli; env: NodeJS.ProcessEnv; cwd: string; model: string; prompt: string; signal: AbortSignal }): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const p = spawn(o.cli.program, [...o.cli.pre, ...claudeAskArgs(o.model)], { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    const stop = (): void => void p.kill();
    o.signal.addEventListener("abort", stop, { once: true });
    p.stdout.on("data", (d: Buffer) => (out = (out + d.toString("utf8")).slice(-200_000)));
    p.stderr.on("data", (d: Buffer) => (err = (err + d.toString("utf8")).slice(-4000)));
    p.on("error", (e) => resolve({ ok: false, error: `Claude Code could not start: ${e.message.slice(0, 160)}` }));
    p.on("close", () => {
      o.signal.removeEventListener("abort", stop);
      const r = claudeAskAnswer(out);
      resolve(r.ok || !err.trim() ? r : { ok: false, error: `${r.error} ${err.trim().slice(-160)}` });
    });
    p.stdin.end(o.prompt);
  });
}

/** Whether a path exists (the default for {@link findClaude}). */
export const fileExists = (p: string): boolean => existsSync(p);
