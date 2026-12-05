/**
 * ClaudeCliRunner: spawns the user's installed `claude -p --output-format stream-json` with real-time progress
 * streaming, `--allowedTools` scoping, and a hard timeout that kills the whole process tree on expiry. Built for
 * Kesher Companion (docs/research/gemini/gemini-2026-12-01-kesherai-0a-a-separate-tiny-ke.md) on top of the existing
 * headless runner in claude-exec.ts; this module adds only the companion-specific surface (timeout, simpler tool
 * allow-list, no inbox settings file).
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { findClaude, runClaude, type ClaudeCli, type ClaudeEvent, type SpawnFn } from "./claude-exec.js";

/** One progress event emitted by {@link ClaudeCliRunner.run}. Reuses the existing ClaudeEvent shape. */
export type ClaudeCliRunnerEvent = ClaudeEvent;

/** How one {@link ClaudeCliRunner.run} ended. */
export interface ClaudeCliRunnerResult {
  /** Exit code (null when killed before it exited). */
  code: number | null;
  /** The final `result` event, if any. */
  result?: { ok: boolean; text: string; subtype?: string };
  /** A subscription limit stopped it (`until` is ms epoch when known). */
  limit?: { until?: number };
  /** True when the hard timeout fired and the process tree was killed. */
  timedOut: boolean;
  /** Tail of stderr (up to 4 KB), for diagnostics. */
  stderr: string;
}

/** Options for one {@link ClaudeCliRunner.run}. */
export interface ClaudeCliRunnerOptions {
  /** The prompt to send as the first stream-json user message. */
  prompt: string;
  /** Working directory (the workspace / approved folder). */
  cwd: string;
  /** Tool names allowed via `--allowedTools` (e.g. `["Read", "Grep", "Glob"]`). Empty = acceptEdits default set. */
  allowedTools?: readonly string[];
  /** Hard timeout in milliseconds; the process tree is killed when it fires. Default 180_000 (3 min). */
  timeoutMs?: number;
  /** Optional model alias or id passed through to `--model`. */
  model?: string;
  /** An AbortSignal that also stops the run (in addition to the timeout). */
  signal?: AbortSignal;
  /** Called for every parsed stream event, in order. */
  onEvent: (e: ClaudeCliRunnerEvent) => void;
  /** Overrides how the CLI is found (tests). */
  cli?: ClaudeCli;
  /** Overrides spawn (tests). */
  spawn?: SpawnFn;
  /** Overrides `findClaude` (tests). */
  find?: typeof findClaude;
}

const PAID_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDECODE"];

/**
 * Spawns `claude -p --output-format stream-json` with the given tool scope and a hard timeout, streaming parsed
 * events to `onEvent`. On timeout the child and its descendants are killed (Windows: `taskkill /T /F`; POSIX: SIGTERM
 * via the existing kill helper in claude-exec.ts through abort), so no orphans survive.
 */
export class ClaudeCliRunner {
  async run(o: ClaudeCliRunnerOptions): Promise<ClaudeCliRunnerResult> {
    const finder = o.find ?? findClaude;
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    const cli = o.cli ?? finder({ platform: process.platform, env: process.env, home, exists: existsSync });
    if (!cli) throw new Error("Claude CLI not found");

    const timeoutMs = Math.max(1_000, o.timeoutMs ?? 180_000);
    const controller = new AbortController();
    const external = o.signal;
    const onExternalAbort = () => controller.abort();
    external?.addEventListener("abort", onExternalAbort, { once: true });

    let timedOut = false;
    let childRef: ChildProcess | undefined;
    const spawnWithCapture: SpawnFn = (program, args, opts) => {
      const child = (o.spawn ?? ((p, a, oo) => nodeSpawn(p, a, { cwd: oo.cwd, env: oo.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })))(program, args, opts);
      childRef = child;
      return child;
    };

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const args = buildArgs(o.allowedTools, o.model);
      const end = await runClaude({
        cli,
        cwd: o.cwd,
        args,
        prompt: o.prompt,
        env: safeEnv(),
        signal: controller.signal,
        onEvent: o.onEvent,
        spawn: spawnWithCapture,
      });

      return {
        code: end.code,
        ...(end.result ? { result: end.result } : {}),
        ...(end.limit ? { limit: end.limit } : {}),
        timedOut,
        stderr: end.stderr,
      };
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  }
}

function buildArgs(tools: readonly string[] | undefined, model: string | undefined): string[] {
  const base = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--permission-mode", "acceptEdits",
    "--setting-sources", "project",
    "--strict-mcp-config",
  ];
  if (tools && tools.length > 0) base.push("--allowedTools", ...tools);
  if (model?.trim()) base.push("--model", model.trim());
  return base;
}

function safeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of PAID_ENV) delete env[k];
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  return env;
}