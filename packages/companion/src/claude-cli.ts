/**
 * ClaudeCliRunner: runs one message through the official Claude Code CLI (`claude -p --output-format stream-json`)
 * that the user signed in to with their own subscription, and turns its output into progress events and one result.
 *
 * Rules (research: docs/research/gemini/gemini-2026-12-01-kesherai-0a-a-separate-tiny-ke.md):
 *  - The official program only. We never read `~/.claude` or any token, and we do not set `CLAUDE_CONFIG_DIR`; the CLI
 *    finds its own sign-in. API-key variables are removed from its environment so a stray key never bills the API.
 *  - Only the tools in `allowedTools` run. Anything else Claude tries comes back as a permission denial, which the
 *    Companion shows on the phone as an Approve/Deny card (chat.ts).
 *  - A hard wall-clock timeout, and the whole process tree is killed (no orphans): `taskkill /T` on Windows, the
 *    process group elsewhere. The prompt goes in through stdin (no shell, nothing to escape, no argument-length limit).
 * Everything outside the program comes in through {@link RunnerDeps}, so the tests use a fake process.
 */
import { execFile, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";

/** The small part of a child process the runner uses (a real `ChildProcess` fits; tests give a fake). */
export interface ChildLike extends EventEmitter {
  pid?: number;
  stdin?: { end: (data?: string) => unknown } | null;
  stdout: EventEmitter | null;
  stderr: EventEmitter | null;
}

/** Starts the program. */
export type Spawn = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildLike;
/** Kills a process and everything it started (`force`: no more asking nicely). */
export type KillTree = (pid: number, force: boolean) => Promise<void>;

/** What the runner needs from the computer. */
export interface RunnerDeps {
  spawn: Spawn;
  killTree: KillTree;
  /** The program's name; `claude` (`claude.exe` on Windows). */
  bin: string;
  /** The environment to start from (default: this program's own). */
  env?: NodeJS.ProcessEnv;
  /** How long after a polite stop the force kill comes (ms, default 3000). */
  graceMs?: number;
}

/** One run's request. */
export interface RunOptions {
  prompt: string;
  /** The folder it works in (always one the user approved). */
  cwd: string;
  /** The tools that run without asking, e.g. `Read`, `Bash(npm test)`. */
  allowedTools: string[];
  /** Rolling handoff text (a short summary of the earlier talk), added to the system prompt. */
  appendSystemPrompt?: string;
  /** Continue a session (used after the user approved a denied action). */
  resume?: string;
  maxTurns?: number;
  /** Hard limit for the whole run (ms). */
  timeoutMs: number;
  /** Stops the run early (the phone's Stop button). */
  signal?: AbortSignal;
  /** Called for each progress line, as it happens. */
  onEvent?: (e: RunEvent) => void;
}

/** A progress line for the phone: a tool Claude is using, or text it said. */
export type RunEvent = { kind: "tool"; tool: string; summary: string } | { kind: "text"; text: string };

/** An action the CLI refused because its tool was not in `allowedTools`. */
export interface Denial {
  tool: string;
  /** What it wanted to do, short and safe to show (the command, the file path). */
  summary: string;
  /** The command, when the tool is Bash (to build an exact allow rule). */
  command?: string;
}

/** How a run ended. */
export interface RunOutcome {
  ok: boolean;
  timedOut: boolean;
  aborted: boolean;
  /** The final answer text. */
  result: string;
  sessionId?: string;
  denials: Denial[];
  /** A short reason when `ok` is false (never a secret: the CLI's own error text, cut). */
  error?: string;
}

const MAX_LINE = 1_000_000;
const MAX_RESULT = 20_000;
/** Environment variables the CLI never gets: an API key must never bill or read as a sign-in, and Node stays in Node mode. */
export const DROP_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ELECTRON_RUN_AS_NODE"];

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A short, one-line description of a tool call's input (the file, the command, the pattern). */
export function summarizeInput(input: unknown): string {
  if (!isObj(input)) return "";
  for (const k of ["file_path", "path", "command", "pattern", "url", "query"]) {
    if (typeof input[k] === "string") return cut(input[k].replace(/\s+/g, " ").trim(), 120);
  }
  return "";
}

/** What one line of the CLI's stream-json output means to us. */
export interface ParsedLine {
  events: RunEvent[];
  sessionId?: string;
  /** Set on the final `result` line. */
  final?: { ok: boolean; result: string; denials: Denial[] };
}

/**
 * Reads one line of `--output-format stream-json`. Unknown or damaged lines are ignored (the format grows).
 *
 * @param line - One line of stdout.
 * @returns The progress events, the session id and, for the last line, the result; undefined when the line means nothing.
 */
export function parseStreamLine(line: string): ParsedLine | undefined {
  let j: unknown;
  try {
    j = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isObj(j)) return undefined;
  const out: ParsedLine = { events: [] };
  if (typeof j.session_id === "string") out.sessionId = j.session_id;
  if (j.type === "assistant" && isObj(j.message) && Array.isArray(j.message.content)) {
    for (const c of j.message.content as unknown[]) {
      if (!isObj(c)) continue;
      if (c.type === "tool_use" && typeof c.name === "string") out.events.push({ kind: "tool", tool: cut(c.name, 40), summary: summarizeInput(c.input) });
      else if (c.type === "text" && typeof c.text === "string" && c.text.trim()) out.events.push({ kind: "text", text: cut(c.text.trim(), 400) });
    }
  }
  if (j.type === "result") {
    const denials: Denial[] = [];
    if (Array.isArray(j.permission_denials)) {
      for (const d of j.permission_denials.slice(0, 10) as unknown[]) {
        if (!isObj(d) || typeof d.tool_name !== "string") continue;
        const command = isObj(d.tool_input) && typeof d.tool_input.command === "string" ? d.tool_input.command : undefined;
        denials.push({ tool: cut(d.tool_name, 40), summary: summarizeInput(d.tool_input), ...(command !== undefined ? { command } : {}) });
      }
    }
    out.final = { ok: j.is_error !== true && (j.subtype === undefined || j.subtype === "success"), result: typeof j.result === "string" ? cut(j.result, MAX_RESULT) : "", denials };
  }
  return out.events.length || out.sessionId || out.final ? out : undefined;
}

/** The default way to kill a process tree: `taskkill /T` on Windows, the process group elsewhere. */
export const defaultKillTree: KillTree = async (pid, force) => {
  if (process.platform === "win32") {
    await new Promise<void>((done) => execFile("taskkill.exe", ["/PID", String(pid), "/T", ...(force ? ["/F"] : [])], { windowsHide: true }, () => done()));
    return;
  }
  try {
    process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
  } catch {
    /* already gone */
  }
};

/** The default way to start the program: no shell, own process group (so the tree can be killed), no window. */
export const defaultSpawn: Spawn = (cmd, args, { cwd, env }) =>
  spawn(cmd, args, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });

/** The program's file name on this system. */
export const defaultBin = (): string => (process.platform === "win32" ? "claude.exe" : "claude");

/** Builds the command line (exported for the tests). */
export function buildArgs(o: RunOptions): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--max-turns", String(Math.max(1, Math.min(o.maxTurns ?? 6, 15)))];
  if (o.allowedTools.length) args.push("--allowedTools", o.allowedTools.join(","));
  if (o.appendSystemPrompt) args.push("--append-system-prompt", o.appendSystemPrompt);
  if (o.resume) args.push("--resume", o.resume);
  return args;
}

/** Runs the official Claude CLI, one message at a time. */
export class ClaudeCliRunner {
  /** @param d - What the runner needs from the computer. */
  constructor(private readonly d: RunnerDeps) {}

  /**
   * Runs one message and waits for the end (result, timeout, stop or crash). Never rejects.
   *
   * @param o - The request.
   * @returns How it ended.
   */
  async run(o: RunOptions): Promise<RunOutcome> {
    const env: NodeJS.ProcessEnv = { ...(this.d.env ?? process.env) };
    for (const k of DROP_ENV) delete env[k];
    const outcome: RunOutcome = { ok: false, timedOut: false, aborted: false, result: "", denials: [] };
    let child: ChildLike;
    try {
      child = this.d.spawn(this.d.bin, buildArgs(o), { cwd: o.cwd, env });
    } catch (err) {
      return { ...outcome, error: cut((err as Error).message, 200) };
    }
    const grace = this.d.graceMs ?? 3000;
    return new Promise<RunOutcome>((resolve) => {
      let buf = "";
      let stderr = "";
      let done = false;
      let gotFinal = false;
      const finish = (extra: Partial<RunOutcome>): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
        // Sweep anything the CLI left behind (a dev server it started...): the tree dies with it.
        if (child.pid !== undefined) void this.d.killTree(child.pid, true).catch(() => undefined);
        resolve({ ...outcome, ...extra });
      };
      const stop = (why: "timedOut" | "aborted"): void => {
        outcome[why] = true;
        if (child.pid !== undefined) {
          void this.d.killTree(child.pid, false).catch(() => undefined);
          setTimeout(() => finish({ error: why === "timedOut" ? "Timed out." : "Stopped." }), grace).unref();
          // The polite stop usually ends it; force kill after the grace time even if it did not.
          setTimeout(() => void this.d.killTree(child.pid as number, true).catch(() => undefined), grace - 1).unref();
        } else finish({ error: why === "timedOut" ? "Timed out." : "Stopped." });
      };
      const onAbort = (): void => stop("aborted");
      const timer = setTimeout(() => stop("timedOut"), o.timeoutMs);
      timer.unref();
      if (o.signal?.aborted) onAbort();
      else o.signal?.addEventListener("abort", onAbort, { once: true });

      const line = (text: string): void => {
        const p = parseStreamLine(text);
        if (!p) return;
        if (p.sessionId) outcome.sessionId = p.sessionId;
        for (const e of p.events) o.onEvent?.(e);
        if (p.final) {
          gotFinal = true;
          outcome.ok = p.final.ok;
          outcome.result = p.final.result;
          outcome.denials = p.final.denials;
        }
      };
      child.stdout?.on("data", (b: Buffer | string) => {
        buf += b.toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          line(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
        // A line that never ends is not our format: drop it instead of growing without a limit.
        if (buf.length > MAX_LINE) buf = "";
      });
      child.stderr?.on("data", (b: Buffer | string) => {
        if (stderr.length < 2000) stderr += b.toString();
      });
      child.on("error", (err: Error) => finish({ error: cut(err.message, 200) }));
      child.on("close", (code: number | null) => {
        if (buf.trim()) line(buf);
        if (outcome.timedOut || outcome.aborted) return finish({ ok: false, error: outcome.timedOut ? "Timed out." : "Stopped." });
        finish(gotFinal ? {} : { ok: false, error: cut(stderr.trim() || `The CLI ended without an answer (exit ${String(code)}).`, 300) });
      });
      child.stdin?.end(o.prompt);
    });
  }
}
