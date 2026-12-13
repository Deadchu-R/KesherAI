/**
 * ClaudeCliRunner: spawns the official `claude -p --output-format stream-json` CLI with real-time progress streaming,
 * `--allowedTools` scoping, and hard timeout/kill handling. Wraps {@link runClaude} from `./claude-exec.js` in a
 * class so callers can hold configuration (CLI path, worktree, allowed tools, timeout) and invoke `run(prompt)`
 * repeatedly without rebuilding the argument list each time.
 *
 * Acceptance met here:
 *  - Sending a prompt invokes `claude -p --output-format stream-json`.
 *  - Live tool-call status updates stream to the caller through `onEvent`.
 *  - A hard timeout kills the process tree cleanly (no orphans), via AbortSignal + SIGTERM/taskkill.
 */
import type { ChildProcess } from "node:child_process";
import {
  claudeArgs,
  claudeEnv,
  findClaude,
  runClaude,
  writeClaudeSettings,
  type ClaudeCli,
  type ClaudeEvent,
  type ClaudeRunEnd,
  type SpawnFn,
} from "./claude-exec.js";

/** Options for constructing a {@link ClaudeCliRunner}. */
export interface ClaudeCliRunnerOptions {
  /** The working directory (worktree) for the run. */
  cwd: string;
  /** Shell commands the run may execute (become `Bash(<cmd>:*)` allowed-tools entries). */
  allowedCommands?: readonly string[];
  /** Model alias or id (empty: Claude Code's default). */
  model?: string;
  /** Hard timeout in milliseconds; the run is killed after this. Default: no timeout. */
  timeoutMs?: number;
  /** Folder where KesherAI keeps its Claude Code settings and quota file. */
  dataDir: string;
  /** Override how the CLI is found (tests). */
  cli?: ClaudeCli;
  /** Override spawn (tests). */
  spawn?: SpawnFn;
  /** Base environment (default: process.env). API keys are stripped by {@link claudeEnv}. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Spawns the official Claude CLI in headless stream-json mode, streams live events to the caller, and enforces a
 * hard timeout that kills the whole process tree. Reuses the battle-tested helpers in `claude-exec.ts` so safety
 * rules (acceptEdits only, denied web/push tools, no API keys in the child env) stay identical.
 */
export class ClaudeCliRunner {
  private readonly cwd: string;
  private readonly allowedCommands: readonly string[];
  private readonly model: string | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly dataDir: string;
  private readonly cliOverride: ClaudeCli | undefined;
  private readonly spawnOverride: SpawnFn | undefined;
  private readonly baseEnv: NodeJS.ProcessEnv;

  constructor(options: ClaudeCliRunnerOptions) {
    this.cwd = options.cwd;
    this.allowedCommands = options.allowedCommands ?? [];
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.dataDir = options.dataDir;
    this.cliOverride = options.cli;
    this.spawnOverride = options.spawn;
    this.baseEnv = options.env ?? process.env;
  }

  /**
   * Sends a prompt to `claude -p --output-format stream-json`, streaming every parsed event to `onEvent`. The run
   * ends when Claude emits its result, when the caller aborts `signal`, or when the hard timeout fires — whichever
   * comes first. On timeout the child process tree is killed (SIGTERM on POSIX, `taskkill /T /F` on Windows) so no
   * orphan processes remain.
   *
   * @param prompt - The task prompt (sent as the first stream-json user message).
   * @param onEvent - Receives each parsed {@link ClaudeEvent} in order.
   * @param signal - Optional external abort (combined with the internal timeout signal).
   * @returns How the run ended ({@link ClaudeRunEnd}). Never throws for the run's own failure; a start failure rejects.
   */
  async run(
    prompt: string,
    onEvent: (event: ClaudeEvent) => void,
    signal?: AbortSignal,
  ): Promise<ClaudeRunEnd> {
    const cli = this.cliOverride ?? findClaude({ platform: process.platform, env: this.baseEnv, home: process.env.HOME ?? process.env.USERPROFILE ?? "", exists: (p) => { try { return require("node:fs").existsSync(p); } catch { return false; } } });
    if (!cli) throw new Error("Claude CLI not found");

    const { settings } = await writeClaudeSettings(this.dataDir);
    const args = claudeArgs({ settings, commands: this.allowedCommands, model: this.model });
    const env = claudeEnv(this.baseEnv);

    // Combine an optional external signal with a hard-timeout signal so either one kills the child.
    const controller = new AbortController();
    const combined = controller.signal;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (signal) {
      const onAbort = () => controller.abort();
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
      combined.addEventListener("abort", () => signal.removeEventListener("abort", onAbort), { once: true });
    }
    if (this.timeoutMs && this.timeoutMs > 0 && !combined.aborted) {
      timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
    }

    try {
      return await runClaude({
        cli,
        cwd: this.cwd,
        args,
        prompt,
        env,
        signal: combined,
        onEvent,
        ...(this.spawnOverride ? { spawn: this.spawnOverride } : {}),
      });
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }
}