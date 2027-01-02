import { runNoteAllowed } from "../run-notify.js";
import { freeBytesOf } from "../drive-guard.js";
import { batchProvidersFrom } from "../batch-runner.js";
import { spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { homedir, setPriority, userInfo } from "node:os";
import { join } from "node:path";
import { AGENT_GIT_IDENTITY, searchWeb, webFetchTool, type ModelTurn, type ToolContext } from "@kesher/agent";
import { keyRefusals, type ProviderRegistry } from "@kesher/providers";
import { type StuckStopRecord, inAutonomousWindow, FREE_PROVIDERS, leadAlertSettings, RELAY_PROVIDERS, OPENCODE_PROVIDER, inboxModelAllowed, redactLeaks, trainingRiskOf, autonomySettingsOf, type InboxBusy } from "@kesher/shared";
import { DispatchLog, DispatchRuns } from "../dispatch-runs.js";
import { FINISH_NOW, turnEnd, WRITE_SOON, WRITE_SOON_AFTER } from "../task-run-steps.js";
import { privacyContext } from "../privacy-guard.js";
import { UsageLog } from "../usage-log.js";
import type { WatchdogModel } from "../watchdog-model.js";
import { fetchFreeUsage } from "../openrouter-free.js";
import { AcpAgent } from "../acp.js";
import { agyPath } from "../agy-path.js";
import { checkClaude, claudeArgs, claudeEnv, claudeOnce, fileExists, findClaude, killTree, mergeClaudeLimit, readClaudeQuota, runClaude, writeClaudeSettings } from "../claude-exec.js";
import { quotaCostRecorder } from "../claude-quota-cost.js";
import { checkCodex, codexArgs, codexAskArgs, codexEnv, findCodex, runCodex, runCodexAsk } from "../codex-exec.js";
import type { KesherConfig } from "../config.js";
import { modelTurnFor, withFilter, type ConversationManager } from "../conversations.js";
import { researchReport } from "../deep-research.js";
import { isModelGone } from "../model-gone.js";
import { geminiResearchOrder, tryGeminiModels } from "../gemini-research.js";
import { researchSearch } from "../research-search.js";
import type { FreeCloudPool } from "../free-cloud.js";
import type { GameSignal } from "../game-signal.js";
import type { GpuGuard } from "../gpu-guard.js";
import { busyPrograms, inboxBusy, ProgramsCache, PROGRAMS_FRESH_MS, PROGRAMS_VIEW_MS } from "../inbox-busy.js";
import type { TaskEngine } from "../inbox-engine.js";
import { TaskInbox, claimHolder, isQuotaError, type RunCmd, type TaskInboxDeps } from "../inbox-runner.js";
import { writeGuardFor } from "../inbox-policy.js";
import type { Notifier } from "../notify.js";
import { inboxAskButtons } from "../notify.js";
import { inboxRunAnswer } from "../ask-note.js";
import { commandPlan, findGit, gitPlan, startErrorText } from "../inbox-spawn.js";
import { inboxGit } from "../bg-git.js";
import { kesherdTarget, type KesherdLink } from "../kesherd-probe.js";
import { askKesherdLineOrder } from "../kesherd-line.js";
import { listWorktreesFast } from "../kesherd-worktrees.js";
import { listPrograms } from "../program-source.js";
import { batchReader } from "../git-blobs.js";
import { githubTokenEnv } from "../git-credential.js";
import { handedKeys } from "../kesherd-keys.js";
import type { TaskBoard } from "../task-board.js";
import { readAntigravityQuota } from "../antigravity-quota.js";
import { ttlCached } from "../ttl-cache.js";
import { gpuShare } from "../chat-checks/gpu-share.js";
import { AutonomyLoop, CODE_PREFIX } from "../autonomy.js";
import { autonomyDesk, type AutonomyDesk } from "../kesherd-autonomy.js";
import type { WorkSwitch } from "../kesherd-work.js";
import { INBOX_DEFAULTS } from "../task-inbox.js";
import { GitHubApi } from "../github-pr.js";
import type { SelfWorkState } from "../self-work.js";
import { bi, chosenLang, fromHe, oneLanguage } from "../ui-lang.js";
import { KesherdTaskEngine, type LoopApp } from "../kesherd-task-engine.js";
import { kesherdRunsTasks, kesherdSettings, seatTaskEngine } from "../task-engine-switch.js";
import { getWorktreesRoot } from "../session-worktrees.js";
import { heavyGate } from "../heavy-gate.js";
import { localRuns } from "../local-runs.js";

/** git commands that talk to the remote (the only ones given the GitHub token). */
const NETWORK_GIT = new Set(["push", "fetch", "pull", "ls-remote"]);

/**
 * Runs a program at (optionally) low priority, keeping up to 4 MB of output (a diff or a task file must not be cut).
 *
 * @param kind - "git": the arguments are git's own and git runs as itself, never through a shell (on Windows the
 *   inbox once ran `fetch …` through cmd.exe and never got a task); "run": a check command, program first
 *   (inbox-spawn.ts `commandPlan`).
 * @param lowPriority - Lower the child's priority (checks and builds), so the PC stays responsive.
 * @param extraEnv - Extra environment for one run, from its arguments.
 */
function runner(kind: "git" | "run", lowPriority: boolean, extraEnv: (args: string[]) => Record<string, string> = () => ({})): RunCmd {
  let git: string | undefined;
  const once: RunCmd = (cwd, args, timeoutMs = 10 * 60_000) =>
    new Promise((resolve) => {
      const plan = kind === "git" ? gitPlan((git ??= findGit()), args) : commandPlan(args);
      if ("refused" in plan) return resolve({ code: -1, out: plan.refused });
      const isGit = kind === "git" || /^git(\.exe)?$/i.test(plan.program);
      let out = "";
      const child = spawn(plan.program, plan.args, { cwd, shell: plan.shell, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...AGENT_GIT_IDENTITY, ...extraEnv(args) } });
      if (lowPriority && child.pid) {
        try {
          setPriority(child.pid, 10);
        } catch {
          /* not allowed: runs at normal priority */
        }
      }
      const add = (b: Buffer) => {
        out += b.toString("utf8");
        if (out.length > 4_000_000) out = out.slice(-4_000_000);
      };
      // Said in the output: a check stopped by the clock is not one that found something.
      const timer = setTimeout(() => {
        add(Buffer.from(`\n[KesherAI] Stopped: it did not finish within ${Math.round(timeoutMs / 60_000)} minutes.\n`));
        killTree(child);
      }, timeoutMs);
      child.stdout?.on("data", add);
      child.stderr?.on("data", add);
      child.on("error", (e) => {
        clearTimeout(timer);
        // Git not installed: look for it again next time (it may be installed while KesherAI runs).
        if (kind === "git" && (e as NodeJS.ErrnoException).code === "ENOENT") git = undefined;
        resolve({ code: -1, out: startErrorText(e, isGit) });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, out });
      });
    });
  // The inbox's git waits in its own line (bg-git.ts `inboxGit`, two at a time); check commands run as before.
  return kind === "git" ? (cwd, args, timeoutMs) => inboxGit.run(() => once(cwd, args, timeoutMs)) : once;
}

/** A `cargo` check is built as CI builds it: without debug information or incremental state, which a new work folder never reuses. */
export function cargoEnv(args: string[]): Record<string, string> {
  return /^cargo(\.exe)?$/i.test(args[0] ?? "") ? { CARGO_PROFILE_DEV_DEBUG: "0", CARGO_PROFILE_TEST_DEBUG: "0", CARGO_INCREMENTAL: "0" } : {};
}

/**
 * What a run is told about the shell of this computer (30.12: runs on Windows kept calling tail, ls and grep).
 *
 * @param platform - `process.platform`.
 */
export function shellNote(platform: NodeJS.Platform): string {
  return platform === "win32" ? "\n\nThis computer runs Windows and run_command uses cmd.exe: there is no tail, ls, grep, cat or sed. Use read_file and search for files; dir for ls, findstr for grep, type for cat. For the end of a long output, run it with background:true and read command_output with tail_lines." : "";
}

/** How a task run removes its own temporary folder (temp-cleanup.ts): the delete alone, in its own command. */
export function cleanupNote(platform: NodeJS.Platform): string {
  const command = platform === "win32" ? "rmdir /s /q .kesher-tmp" : "rm -rf .kesher-tmp";
  return `\n\nTemporary files: make a folder with tmp in its name (e.g. .kesher-tmp) inside the project folder. To remove it, run only the delete, as a command of its own (${command}), with nothing chained before or after it.`;
}

/** How long a finished turn waits for its own background command. */
const COMMAND_WAIT_MS = 10 * 60_000;
/** A model that sent nothing for this long, with no command running, is taken as not answering. */
const SILENT_MS = 5 * 60_000;

/**
 * OpenCode Go code tasks for the inbox (the `opencode` executor): each task runs in its own code chat the way
 * self-work's do (auto mode, unattended, in the task's worktree), on an `opencode-go/<model>` model through the
 * user's saved connection. No key passes through here: the chat uses the connection as any chat does.
 *
 * @param p - The config, the provider registry and the chats.
 * @returns The inbox's `coder`.
 */
export function opencodeCoder(p: { config: KesherConfig; registry: ProviderRegistry; chats: () => ConversationManager }): NonNullable<TaskInboxDeps["coder"]> {
  let cache: { at: number; list: string[] } | undefined;
  return {
    // A refused key is not ready, as for the free services below (a subscription that ended still has its key saved).
    ready: () => !!p.registry.get(OPENCODE_PROVIDER) && !!p.config.providers.find((x) => x.id === OPENCODE_PROVIDER)?.apiKey && !keyRefusals.get(OPENCODE_PROVIDER),
    // The connection's chat models, asked at most every 10 minutes (the settings card's pickers).
    models: async () => {
      if (cache && Date.now() - cache.at < 10 * 60_000) return cache.list;
      const provider = p.registry.get(OPENCODE_PROVIDER);
      if (!provider) return [];
      const list = (await provider.listModels(AbortSignal.timeout(5000))).filter((m) => m.category === "chat").map((m) => m.id);
      cache = { at: Date.now(), list };
      return list;
    },
    // The free services (OpenRouter, Z.ai, Mistral, NVIDIA): each connection's chat models (asked at most every 10 minutes)
    // and, for OpenRouter, today's free request count (at most once a minute). The key is read only for that one call.
    free: Object.fromEntries(
      [...FREE_PROVIDERS, ...RELAY_PROVIDERS].filter((f) => f.id !== OPENCODE_PROVIDER).map((f) => {
        let list: { at: number; ids: string[] } | undefined;
        let use: { at: number; v: Awaited<ReturnType<typeof fetchFreeUsage>> } | undefined;
        // Connections keep their key in the config; the free cloud helpers' (`fc-…`) live with their own registry entry.
        const key = () => p.config.providers.find((x) => x.id === f.id)?.apiKey ?? p.registry.list().find((r) => r.config.id === f.id)?.config.apiKey;
        return [
          f.id,
          {
            // A key the service refused (401) is not ready: tasks wait instead of failing one a minute (GhostCLI, 16.12).
            // Saving the connection again or a good health check clears it (keyRefusals).
            ready: () => !!p.registry.get(f.id) && !!key()?.trim() && !keyRefusals.get(f.id),
            // The key was refused: the relay check still probes it (an authed chat), and a good answer clears the mark.
            refused: () => !!p.registry.get(f.id) && !!key() && !!keyRefusals.get(f.id),
            models: async () => {
              if (list && Date.now() - list.at < 10 * 60_000) return list.ids;
              const provider = p.registry.get(f.id);
              if (!provider) return [];
              const ids = (await provider.listModels(AbortSignal.timeout(5000))).filter((m) => m.category === "chat").map((m) => m.id);
              list = { at: Date.now(), ids };
              return ids;
            },
            // A small "reply with ok" (the relay's availability check): the answer's text, or a throw.
            probe: async (model: string, signal: AbortSignal) => {
              const provider = p.registry.get(f.id);
              if (!provider?.chatWithTools) throw new Error("This connection cannot chat.");
              const r = await provider.chatWithTools({ providerModelId: model.slice(f.id.length + 1), messages: [{ role: "user", content: "Reply with: ok" }], tools: [], maxTokens: 1024 }, signal);
              return r.text;
            },
            ...(f.id === "openrouter"
              ? {
                  usage: async () => {
                    if (use && Date.now() - use.at < 60_000) return use.v;
                    const k = key();
                    use = { at: Date.now(), v: k ? await fetchFreeUsage(k) : undefined };
                    return use.v;
                  },
                }
              : {}),
          },
        ];
      }),
    ),
    run: async ({ worktree, title, prompt, model, signal, onStep, attach, paths, run, thinking, pulse, since = Date.now() }) => {
      // Only models the inbox may use run here (the free ones of OpenRouter, Z.ai, ...): a last guard. The runner has
      // already checked the task itself for the services that may train; here only the setting is known.
      // The relay's models pass here: the runner already checked the task with safeForRelay and the relay's last answer.
      if (!inboxModelAllowed(model, p.config.taskInbox?.opencode?.freeTrainingOk !== false, true)) throw new Error(`The task inbox may not use ${model}.`);
      const chats = p.chats();
      // A run, not a chat the user opened: it lives on the Runs page, not in the chat list (runs.ts).
      const c = await chats.create({ kind: "code", workspace: worktree, mode: "auto", title, modelId: model, ...(run ? { run: { ...run, model, status: "working" as const, startedAt: Date.now() } } : {}) });
      // The executor's reasoning setting, read at every turn of this run's chat.
      if (thinking) await chats.update(c.id, { thinking });
      /** Follows the run's chat until its turn ends: the steps for the run guard, then the model's last answer. */
      const follow = async (): Promise<{ text: string }> => {
        const session = async () => (await chats.open(c.id))?.session;
        // No one watches it: its questions and access requests are answered at once, as for self-work.
        (await session())?.setUnattended(true);
        (await session())?.setTempCleanup(since);
        // A write outside the task's allowed paths is refused when it is made, naming what it may change (inbox-policy's rule).
        if (paths?.allowed.length) (await session())?.setWriteGuard(writeGuardFor(paths.allowed, paths.forbidden));
        signal.addEventListener("abort", () => chats.stop(c.id), { once: true });
        await chats.send(c.id, `${prompt}${shellNote(process.platform)}${cleanupNote(process.platform)}`);
        // The run guard's rescue hint joins the running turn at its next step (steer).
        attach?.(async (text) => void (await chats.send(c.id, text, { steer: true })));
        const startedAt = Date.now();
        let reported = 0;
        let sentAt = startedAt;
        let toldToWrite = false;
        let toldToFinish = false;
        // Signs of life for the run guard: streamed text, a running command, and how long the model said nothing.
        let deltas = 0;
        const hear = (e: { type: string }) => void (e.type.endsWith("_delta") && deltas++);
        let heard: NonNullable<Awaited<ReturnType<typeof session>>> | undefined;
        let seen = { deltas: 0, done: 0, stepAt: startedAt, heardAt: startedAt };
        let waitingSince: number | undefined;
        for (;;) {
          await new Promise((r) => setTimeout(r, 2000));
          if (signal.aborted) throw new Error("Stopped.");
          const s = await session();
          if (!s) throw new Error("The OpenCode Go chat is gone.");
          if (s !== heard) {
            heard?.off("event", hear);
            s.on("event", hear);
            heard = s;
          }
          const status = s.info().status;
          const events = s.events;
          // Each new tool call is one step for the run guard: its tool, arguments and (when it failed) the error.
          const calls = events.filter((e): e is Extract<typeof e, { type: "tool_call" }> => e.type === "tool_call");
          for (; reported < calls.length; reported++) {
            const call = calls[reported]!;
            const res = events.find((e): e is Extract<typeof e, { type: "tool_result" }> => e.type === "tool_result" && e.callId === call.callId);
            onStep(reported + 1, { tool: call.name, args: call.input, ...(s.isTempCleanup(call.callId) ? { tempCleanup: true } : {}), ...(res && !res.ok ? { error: String(res.output).slice(0, 200) } : {}) });
          }
          if (!toldToWrite && status === "running" && calls.length >= WRITE_SOON_AFTER && !calls.some((e) => e.name === "write_file" || e.name === "edit_file")) {
            toldToWrite = true;
            await chats.send(c.id, WRITE_SOON, { steer: true });
          }
          const results = events.filter((e) => e.type === "tool_result").length;
          const now = Date.now();
          const commandRunning = chats.commandRunning?.(c.id) === true;
          const streamed = deltas !== seen.deltas;
          if (calls.length + results !== seen.done) seen.stepAt = now;
          if (streamed || calls.length + results !== seen.done) seen.heardAt = now;
          seen = { ...seen, deltas, done: calls.length + results };
          // Streamed text counts only once no step came for a while: a loop of quick calls is still stopped.
          const busy = commandRunning || calls.length > results || (streamed && now - seen.stepAt >= 60_000);
          pulse?.(busy ? "busy" : now - seen.heardAt >= SILENT_MS ? "silent" : "active");
          if (status === "running" || status === "waiting") {
            waitingSince = undefined;
            continue;
          }
          // The turn may not have started yet right after the send.
          if (status === "idle" && !events.some((e) => e.type === "assistant") && Date.now() - startedAt < 15_000) continue;
          if (status === "error") {
            const last = [...events].reverse().find((e) => e.type === "status" && e.status === "error");
            throw new Error((last && last.type === "status" && last.message) || "The OpenCode Go model failed.");
          }
          // A turn that stopped at the step cap only says what it was doing: one more turn to write the result, and a
          // second stop is a failure with its reason (22.12: GhostCLI design tasks "ended" mid-step with no error).
          const end = turnEnd(events);
          if (end === "starting" && Date.now() - sentAt < 15_000) continue;
          if (end === "step-cap") {
            if (toldToFinish) throw new Error(`Stopped at the step cap twice without finishing (${reported} tool calls).`);
            toldToFinish = true;
            sentAt = Date.now();
            await chats.send(c.id, FINISH_NOW);
            continue;
          }
          // The turn ended while its own command still runs: the run waits for it (its end wakes the chat), for a limit
          // (a server left running would otherwise hold the run for good).
          if (commandRunning && now - (waitingSince ??= now) < COMMAND_WAIT_MS) continue;
          // A task run without tools cannot change a file: it fails with what the service said, not "changed no files".
          if (s.toolsRefusal) throw new Error(`The service refused the request with tools, so no file could be changed: ${s.toolsRefusal}`);
          const answer = [...events].reverse().find((e) => e.type === "assistant");
          return { text: answer && answer.type === "assistant" ? answer.text : "" };
        }
      };
      // How the run ended goes on its mark ("Continue as a chat" may have taken the mark off: then nothing changes).
      const ended = (status: "done" | "failed") => void chats.setRun(c.id, { status, endedAt: Date.now() }).catch(() => undefined);
      try {
        const r = await follow();
        ended("done");
        return r;
      } catch (e) {
        ended("failed");
        throw e;
      }
    },
  };
}

/**
 * The second models of the run guard (agent-watch.ts): `ask` (a rescue hint, the end review) goes to the local chat model
 * when it is loaded and idle, else to the free cloud helpers (never a paid model); a pool whose services may train on
 * prompts is used only when `canTrain` says the text may go there. `look` (the watchdog) uses the small local router
 * model, on loan (CPU only, loaded for the check); when it is not on this computer the check is skipped.
 *
 * @param p - The config, the providers, the free cloud pool, which local chat model is loaded now and the watchdog's model.
 */
export function inboxHelpers(p: { config: KesherConfig; registry: ProviderRegistry; freeCloud?: FreeCloudPool; localChat?: () => string | undefined; watchdog?: WatchdogModel; checksBusy?: () => boolean; onLocalOverlap?: () => void }): NonNullable<TaskInboxDeps["helpers"]> {
  const run = async (turn: ModelTurn, o: { system: string; prompt: string; signal: AbortSignal }): Promise<string> => {
    const signal = AbortSignal.any([o.signal, AbortSignal.timeout(60_000)]);
    const r = await turn({ messages: [{ role: "system", content: o.system }, { role: "user", content: o.prompt }], tools: [] }, signal, () => undefined);
    return r.text;
  };
  return {
    ask: async (o) => {
      const local = p.localChat?.();
      const checksBusy = p.checksBusy ? p.checksBusy() : gpuShare.checks;
      if (local && !checksBusy) {
        try {
          return { text: await run(modelTurnFor(p.registry, local, { temperature: 0.2 }, "helper"), o), model: local };
        } catch {
          // Not loaded after all or busy: the free cloud helpers next.
        }
      } else if (local && checksBusy) {
        if (p.onLocalOverlap) p.onLocalOverlap();
        else gpuShare.overlaps++;
      }
      const pool = p.freeCloud;
      if (!pool?.candidates("background").length) return undefined;
      // A service that may train never gets what the task says it must not (the `:free` probe matches OpenRouter's rule).
      if (!o.canTrain && pool.candidates("background").some((id) => trainingRiskOf(`${id}/x:free`))) return undefined;
      try {
        return { text: await run(pool.turn("background"), o), model: "free cloud helper" };
      } catch {
        return undefined;
      }
    },
    // The watchdog's small model is on loan (watchdog-model.ts): CPU only, loaded for the check, unloaded after a minute.
    look: async (o) => p.watchdog?.ask(o.system, o.prompt, AbortSignal.any([o.signal, AbortSignal.timeout(60_000)])),
  };
}

/**
 * OpenAI Codex CLI on this PC for the inbox (the `codex` executor, codex-exec.ts; the ChatGPT Plus trial, 14.12): the
 * user's own `codex` program and ChatGPT sign-in (never read; only `codex login status`), no API key in its
 * environment, and its last message written to a file in KesherAI's own folder (`<data>/codex`), never the worktree.
 *
 * @param p.root - KesherAI's data folder.
 * @returns The inbox's `codex`.
 */
export function codexCode(p: { root: string }): NonNullable<TaskInboxDeps["codex"]> {
  const dir = join(p.root, "codex");
  // Looked up each time: Roee may install or sign in while KesherAI runs.
  const cli = () => findCodex({ platform: process.platform, env: process.env, home: homedir(), exists: fileExists });
  return {
    check: async () => {
      const c = cli();
      return c ? checkCodex(claudeOnce(c, codexEnv(process.env))) : { installed: false };
    },
    run: async (o) => {
      const c = cli();
      if (!c) throw new Error("Codex is not installed on this PC.");
      await mkdir(dir, { recursive: true });
      const lastFile = join(dir, `last-${process.pid}-${Date.now()}.txt`);
      try {
        return await runCodex({ cli: c, cwd: o.worktree, args: codexArgs({ cwd: o.worktree, lastFile, model: o.model, ...(o.effort ? { effort: o.effort } : {}) }), lastFile, prompt: o.prompt, env: codexEnv(process.env), signal: o.signal, onEvent: o.onEvent });
      } finally {
        await rm(lastFile, { force: true }).catch(() => undefined);
      }
    },
    ask: async (o) => {
      const c = cli();
      if (!c) throw new Error("Codex is not installed on this PC.");
      // An empty folder of its own, removed afterwards; a run that tries a command is stopped (runCodexAsk).
      const cwd = join(dir, `ask-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      await mkdir(cwd, { recursive: true });
      const lastFile = join(cwd, "answer.txt");
      try {
        return await runCodexAsk({ cli: c, cwd, args: codexAskArgs({ cwd, lastFile, effort: o.effort, model: o.model }), lastFile, prompt: o.prompt, env: codexEnv(process.env), signal: o.signal });
      } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

/**
 * Claude Code on this PC for the inbox (the `claude` executor, claude-exec.ts): the user's own `claude` program and
 * login, KesherAI's status-line settings in its own folder (`<data>/claude-code`, never the user's global settings),
 * and the quota file that status line and the stream's rate-limit events write.
 *
 * @param p.root - KesherAI's data folder.
 * @returns The inbox's `claude`.
 */
export function claudeCode(p: { root: string }): NonNullable<TaskInboxDeps["claude"]> {
  const dir = join(p.root, "claude-code");
  const quotaFile = join(dir, "quota.json");
  // Looked up each time: Roee may install or sign in while KesherAI runs.
  const cli = () => findClaude({ platform: process.platform, env: process.env, home: homedir(), exists: fileExists });
  let files: ReturnType<typeof writeClaudeSettings> | undefined;
  return {
    check: async () => {
      const c = cli();
      return c ? checkClaude(claudeOnce(c, claudeEnv(process.env))) : { installed: false };
    },
    quota: () => readClaudeQuota(quotaFile),
    observe: quotaCostRecorder(join(dir, "quota-history.json")),
    run: async (o) => {
      const c = cli();
      if (!c) throw new Error("Claude Code is not installed on this PC.");
      // Written once per start of KesherAI (the Node path changes with an update).
      const f = await (files ??= writeClaudeSettings(dir));
      return runClaude({
        cli: c,
        cwd: o.worktree,
        args: claudeArgs({ settings: f.settings, commands: o.commands, model: o.model, maxTurns: o.maxTurns, effort: o.effort }),
        prompt: o.prompt,
        env: claudeEnv(process.env),
        signal: o.signal,
        attach: o.attach,
        onEvent: (e) => {
          if (e.kind === "limit") void mergeClaudeLimit(f.quota, e, Date.now()).catch(() => undefined);
          o.onEvent(e);
        },
      });
    },
  };
}

/** What the task inbox is built from. */
export type TaskInboxParts = { dispatchModel?: TaskInboxDeps["dispatchModel"]; config: KesherConfig; root: string; board: TaskBoard; notifier: Notifier; guard: GpuGuard; registry: ProviderRegistry; freeCloud?: FreeCloudPool; chats?: () => ConversationManager; localChat?: () => string | undefined; watchdog?: WatchdogModel; githubToken?: () => string | undefined; draining?: () => boolean; lowSpace?: () => boolean; forClaude?: (kind: string, text: string) => void; lightPaused?: () => string[]; games?: () => Pick<GameSignal, "playing" | "installedGames" | "active"> | undefined; onStuckStop?: (r: StuckStopRecord) => void; selfWorkDown?: () => boolean; chatCodeChanged?: () => void; saveReport?: (name: string, text: string) => Promise<unknown>; kesherdLink?: () => KesherdLink | undefined; loops?: LoopApp };

/**
 * What the task runner is given, whichever engine runs it: git and checks as argument lists, the unmodified `agy acp`,
 * the executors, the shared board, notifications and the busy check.
 *
 * @param p - The parts of the app (see {@link buildTaskInbox}).
 */
function inboxDeps(p: TaskInboxParts): TaskInboxDeps {
  // The inbox's own fetches and pushes use the GitHub device sign-in's token when there is one (through the
  // environment only, never the remote URL); task programs ("run") never get it.
  const git = runner("git", false, (args) => {
    const token = NETWORK_GIT.has(args[0] ?? "") ? p.githubToken?.() : undefined;
    return token ? githubTokenEnv(token) : {};
  });
  const programs = new ProgramsCache(listPrograms);
  let gpuHighSince: number | undefined;
  const busy = async (opts?: { view?: boolean }): Promise<InboxBusy> => {
    const now = Date.now();
    const s = p.config.taskInbox;
    // Editors from the program list; games only from the shared game signal (game-signal.ts), so the inbox, the CPU
    // pool and the light profile never disagree about whether someone plays.
    const list = s.notWhileEditor ? await programs.get(opts?.view ? PROGRAMS_VIEW_MS : PROGRAMS_FRESH_MS, opts?.view) : [];
    const found = { games: s.notWhileGame ? await (p.games?.()?.playing() ?? Promise.resolve([])).catch(() => []) : [], editors: busyPrograms(list, []).editors };
    const cards = p.guard.status().cards;
    const gpu = cards.length ? Math.max(...cards.map((c) => c.util)) : undefined;
    if (gpu !== undefined && s.gpuBusyPercent > 0 && gpu >= s.gpuBusyPercent) gpuHighSince ??= now;
    else gpuHighSince = undefined;
    const base = inboxBusy({ ...found, ...(gpu !== undefined ? { gpu } : {}), ...(gpuHighSince !== undefined ? { gpuHighSince } : {}), now }, s);
    // The light profile's "pause the inbox's local runs" (heavy-app.ts; Settings › Computer).
    const light = p.lightPaused?.() ?? [];
    if (light.length) base.reasons.push(`light profile: ${light.slice(0, 2).join(", ")}`);
    return { ...base, free: base.reasons.length === 0, games: p.games?.()?.installedGames() ?? 0 };
  };
  // Research's search (research-search.ts): the web backends, then Google Search grounding on the free Gemini key when
  // every backend failed. One instance, so grounding's daily cap and its rest after a limit hold across tasks.
  const researchSearchFn = researchSearch({
    web: (q, sig) => searchWeb(q, withFilter(undefined, p.config.webFilter, false), sig, undefined, { strict: true }),
    grounded: () => {
      const g = p.registry.get("gemini");
      return g?.webSearch ? (q, sig) => g.webSearch!(q, sig) : undefined;
    },
    redact: (q) => redactLeaks(q, privacyContext().ctx).text,
  });
  return {
    settings: () => p.config.taskInbox,
    // "Stop what is stuck" (stuck-stop.ts): a running game pauses the clock; each stop is recorded once (stuck-stops.ts).
    gameActive: () => p.games?.()?.active() === true,
    ...(p.onStuckStop ? { onStuckStop: p.onStuckStop } : {}),
    ...(p.forClaude ? { forClaude: p.forClaude } : {}),
    ...(p.draining ? { draining: p.draining } : {}),
    ...(p.lowSpace ? { lowSpace: p.lowSpace } : {}),
    freeBytes: freeBytesOf,
    file: join(p.root, "task-inbox.json"),
    sharedQueue: () => p.config.kesherd.enabled === true,
    geminiDir: join(p.root, "gemini-research"),
    // New-task pushes in one burst (a research report) go out as one digest after 90 s, at most one per 15 minutes.
    burstMs: 90_000,
    // Inbox files are written at once; their commit, pull and push go out 2 minutes after the last write, at most
    // 5 minutes after the first (commit-batch.ts; 06.12: ~28 commits in 17 minutes at 20 s).
    commitBatchMs: 120_000,
    commitBatchMaxMs: 5 * 60_000,
    // The dispatcher's run results (dispatch-runs.ts), next to the queue in the data folder.
    runs: new DispatchRuns(join(p.root, "dispatch-runs.jsonl")),
    // The dispatcher's decision log (D6): each "auto" assignment and reorder, newest 1000 kept.
    dispatchLog: new DispatchLog(join(p.root, "dispatch-log.jsonl")),
    ...(p.dispatchModel ? { dispatchModel: p.dispatchModel } : {}),
    // Antigravity's quota from its own local language server, read-only (antigravity-quota.ts).
    // The plain look is kept 90 s (it lists processes with PowerShell and netstat); a look that asks why is fresh.
    agQuota: ((kept) => (why) => (why ? readAntigravityQuota({ why }) : kept()))(ttlCached(() => readAntigravityQuota(), 90_000)),
    git,
    worktreeList: (repo, roots) => {
      const link = p.kesherdLink?.();
      return listWorktreesFast(repo, roots, { enabled: p.config.kesherd.enabled === true, target: kesherdTarget(p.config.kesherd, process.env), ...(link ? { link } : {}) });
    },
    lineOrder: (tasks) => {
      if (p.config.kesherd.enabled !== true) return undefined;
      const link = p.kesherdLink?.();
      return askKesherdLineOrder(tasks(), { enabled: true, target: kesherdTarget(p.config.kesherd, process.env), ...(link ? { link } : {}) });
    },
    // Many files out of git with one process (git-blobs.ts), not two per file.
    blobs: batchReader(() => findGit()),
    run: runner("run", true, cargoEnv),
    // Owner, 26.12: a task that is surely neither security-sensitive nor private starts without the Run tap.
    agyByItself: true,
    // The unmodified Antigravity CLI in ACP mode, in the task's worktree only; no token or key passes through KesherAI.
    startAgent: async (cwd, h) => {
      const local = agyPath();
      const command = local && (await stat(local).catch(() => undefined)) ? local : "agy";
      return AcpAgent.spawn(command, ["acp", "--add-dir", cwd], cwd, h);
    },
    // Small research tasks (route B) run by themselves on the user's free "gemini" provider (a free AI Studio key).
    // That key must stay without a billing account, so it can never charge; a limit error defers the task.
    // Generalized to the free cloud: the Gemini key first, and when it is at its limit or busy, the free cloud helpers
    // (Groq, OpenRouter :free, Cloudflare, Mistral, Zhipu) in the user's order, inside their free limits.
    research: {
      ready: () => !!p.registry.get("gemini") || !!p.freeCloud?.candidates("background").length,
      run: async (question, signal) => {
        const prefs = withFilter(undefined, p.config.webFilter, false);
        const tools = { search: researchSearchFn, read: async (url: string, sig: AbortSignal) => (await webFetchTool.run({ url }, { signal: sig, web: prefs } as unknown as ToolContext)).output };
        const viaPool = () => researchReport(question, { model: p.freeCloud!.turn("background"), ...tools }, signal);
        const provider = p.registry.get("gemini");
        if (!provider) {
          if (!p.freeCloud) throw new Error("No Gemini connection.");
          return viaPool();
        }
        try {
          return await geminiResearch(provider);
        } catch (e) {
          // Gemini's limit, a busy or a retired model is not the end: the free cloud helpers go on (never a paid one).
          if (signal.aborted || !p.freeCloud || !p.freeCloud.candidates("background").length || !(isQuotaError((e as Error).message) || isModelGone((e as Error).message) || /\b(500|502|503|504)\b|UNAVAILABLE|overloaded/i.test((e as Error).message))) throw e;
          return viaPool();
        }
        async function geminiResearch(provider: NonNullable<ReturnType<typeof p.registry.get>>): Promise<string> {
        // Retired models are skipped and a 404 "no longer available" moves on to the next (gemini-research.ts).
        const order = geminiResearchOrder(await provider.listModels(signal));
        return tryGeminiModels(order, (pick) => researchReport(question, { model: modelTurnFor(p.registry, pick.id, undefined, "helper"), ...tools }, signal), () => signal.aborted);
        }
      },
      // The same research on one chosen model (GhostCLI's): every request passes the privacy guard (modelTurnFor, the
      // run counts as unattended), and each page it reads is scanned too before it joins a request.
      viaModel: async (question, model, signal) => {
        const prefs = withFilter(undefined, p.config.webFilter, false);
        const { ctx } = privacyContext();
        return researchReport(question, {
          model: modelTurnFor(p.registry, model, undefined, "helper", { unattended: () => true }),
          search: researchSearchFn,
          read: async (url: string, sig: AbortSignal) => redactLeaks((await webFetchTool.run({ url }, { signal: sig, web: prefs } as unknown as ToolContext)).output, ctx).text,
        }, signal);
      },
    },
    // The Batch API (batch-runner.ts): the Anthropic and Gemini connections' keys, read per request; used only when
    // Settings › Task inbox › batchApi is on (or batches sent earlier are still open).
    batchProvider: batchProvidersFrom(() => p.config.providers),
    ...(p.chats ? { coder: opencodeCoder({ config: p.config, registry: p.registry, chats: p.chats }) } : {}),
    claude: claudeCode({ root: p.root }),
    codex: codexCode({ root: p.root }),
    usage: new UsageLog(join(p.root, "usage-log")),
    helpers: inboxHelpers({ config: p.config, registry: p.registry, ...(p.freeCloud ? { freeCloud: p.freeCloud } : {}), ...(p.localChat ? { localChat: p.localChat } : {}), ...(p.watchdog ? { watchdog: p.watchdog } : {}) }),
    board: p.board,
    // A note that asks to Run a task is an ask notification (ask-note.ts): the task's title with "▶ Run" / "Not now".
    // It is sent even when its end-of-run kind is off (it waits for the user's answer, like an approval).
    notify: (title, body, opts) => opts?.ask ? void p.notifier.ask({ kind: "run", ref: opts.ref ?? `ask-${opts.ask.requestId}`, group: opts.ask.requestId, title, body, question: opts.ask.question, path: opts.path ?? "#/task-inbox", ms: opts.ask.until - Date.now(), buttons: inboxAskButtons(opts.ask.requestId, p.notifier.lang()) }).catch(() => undefined)
      : !runNoteAllowed(opts?.kind, p.config.notifications) ? undefined : void p.notifier.send({ title, body, path: opts?.path ?? "#/task-inbox", tags: ["inbox_tray"], ...(opts?.actions ? { actions: opts.actions } : {}), ...(opts?.ref ? { ref: opts.ref } : {}), ...(opts?.phone ? { phone: true } : {}), ...(opts?.category ? { category: opts.category } : {}) }).catch(() => undefined),
    // A running task's live progress: the phone app only (one notification per task, updated in place).
    // An ask ended (answered anywhere, run, expired): its phone notification is cleared and its buttons stop.
    asksClosed: (ids) => ids.forEach((id) => p.notifier.askAnswered(id)),
    progress: (n) => void p.notifier.phone({ title: n.title, body: n.body, ref: n.ref, path: `#/task-inbox/${n.taskId}`, tags: ["inbox_tray"], progress: n.progress, stopTask: n.taskId, category: "bigTasks" }).catch(() => undefined),
    progressEnd: (ref) => p.notifier.progressEnd(ref),
    busy,
    ...(p.selfWorkDown ? { selfWorkDown: p.selfWorkDown } : {}),
    ...(p.chatCodeChanged ? { chatCodeChanged: p.chatCodeChanged } : {}),
    ...(p.saveReport ? { saveReport: p.saveReport } : {}),
    me: { username: (() => {
      try {
        return userInfo().username;
      } catch {
        return undefined;
      }
    })(), home: homedir() },
  };
}

/** How each seated inbox is closed (task-engine-switch.ts). */
const closers = new WeakMap<TaskEngine, () => Promise<void>>();

/**
 * Builds the task inbox: git and checks as argument lists, the unmodified `agy acp` (it signs in by itself), the
 * shared board, notifications to this PC and the phone, and the busy check (games, editors, the graphics card). The
 * runner lives here unless the settings hand it to kesherd (task-engine-switch.ts).
 *
 * @param p - The config, data folder, board, notifier, the graphics card guard and the provider registry (small research
 *   tasks run on its "gemini" provider), and the chats (OpenCode Go code tasks run in code chats).
 * @returns The inbox (fetching starts when it is on).
 */
export function buildTaskInbox(p: TaskInboxParts): TaskEngine {
  const seat = seatTaskEngine({
    file: join(p.root, "task-inbox.json"),
    chosen: kesherdRunsTasks(p.config),
    app: (held) => {
      const deps = inboxDeps(p);
      // Under an owner lock nothing starts once the inbox is no longer this process's.
      const engine = new TaskInbox(held ? { ...deps, draining: () => p.draining?.() === true || !held() } : deps);
      engine.start();
      return engine;
    },
    kesherd: () => buildKesherdTaskInbox(p),
    say: (what) => {
      const body = what === "waiting"
        ? bi("המשימות ממתינות: המנוע ברקע עוד מחזיק בהן.", "Tasks wait: the background engine still has them.")
        : bi("המנוע ברקע נעצר; המשימות חזרו לאפליקציה.", "The background engine was gone; the app took the tasks back.");
      console.info(`[task-inbox] ${what === "waiting" ? "kesherd still holds the task inbox; waiting" : "took the task inbox over from a kesherd that was gone"}`);
      void p.notifier.send({ title: bi("תיבת המשימות", "Task inbox"), body: oneLanguage(body), path: "#/task-inbox", tags: ["inbox_tray"] }).catch(() => undefined);
    },
  });
  closers.set(seat.engine, seat.close);
  return wireNotifier(p, seat.engine);
}

/** Ends what the switch keeps running (the app closes); the runs themselves are not touched. */
export function closeTaskInbox(engine: TaskEngine): Promise<void> {
  return closers.get(engine)?.() ?? Promise.resolve();
}

/**
 * The same runner living in kesherd (WORK_PARTS TR9): its host calls are served with the same executor code.
 *
 * @param p - The parts of the app (see {@link buildTaskInbox}).
 * @returns The engine, connecting to kesherd.
 */
export function buildKesherdTaskInbox(p: TaskInboxParts): KesherdTaskEngine {
  // When this run of the server started: kesherd keeps the lead session and the resume card per run.
  const startedAt = Date.now();
  const engine = new KesherdTaskEngine({
    target: kesherdTarget(p.config.kesherd, process.env),
    ...(p.kesherdLink ? { link: p.kesherdLink } : {}),
    dataDir: p.root,
    host: { ...inboxDeps(p), settings: () => kesherdSettings(p.config), heavy: () => heavyGate.runningLabel()?.en, localRuns: () => localRuns.active(), ...(p.loops ? { loops: p.loops } : {}) },
    copy: () => {
      const lang = chosenLang();
      const worktreesRoot = getWorktreesRoot();
      // Minutes ahead of UTC: a reset time an agent words as a clock time is this computer's.
      return { startedAt, zone: -new Date().getTimezoneOffset(), includeText: p.config.notifications?.includeText === true, claimHolder: claimHolder(join(p.root, "task-inbox.json")), ...(lang ? { lang } : {}), ...(worktreesRoot ? { worktreesRoot } : {}) };
    },
    ...(p.githubToken ? { githubToken: p.githubToken } : {}),
    providerKeys: () => handedKeys(p.config.providers),
  });
  engine.start();
  return engine;
}

/** Gives the notifications their buttons. */
function wireNotifier(p: TaskInboxParts, inbox: TaskEngine): TaskEngine {
  // The progress note's "Stop task" (phone and watch): the same stop as the hub's button, only for a task that is running
  // now, so a late or repeated tap changes nothing (told "Already answered").
  p.notifier.stopTask = async (id) => {
    const t = (await inbox.list()).find((x) => x.id === id);
    return !!t && (t.status === "running" || t.status === "needs-approval") && inbox.stop(id);
  };
  // The notification's Run / Not now: the same answerRun as the hub's button (a message ask first, as the hub does).
  p.notifier.runAnswer = inboxRunAnswer(inbox, (why) => void p.notifier.send({ title: `✕ ${bi("ההרצה לא התחילה", "Run did not start")}`, body: oneLanguage(why), path: "#/task-inbox", tags: ["warning"] }).catch(() => undefined));
  return inbox;
}

/**
 * The autonomy loop's code half (autonomy.ts): PRs for the agents' finished work, CI as the gate, auto-merge of small
 * tasks and the self-release (dry run first). It passes every 5 minutes while the task inbox is on; its git commands
 * get the GitHub token like the inbox's own (the remote ones only), and its model is the cheap inbox helper (the local
 * model first), never told it may train on the diff.
 *
 * @returns The loop (the routes read and act on it).
 */
export function buildAutonomy(p: { config: KesherConfig; root: string; inbox: TaskEngine; notifier: Notifier; registry: ProviderRegistry; freeCloud?: FreeCloudPool; localChat?: () => string | undefined; githubToken?: () => string | undefined; forClaude?: (kind: string, text: string) => void; github: { getToken: () => Promise<string | undefined>; connected: boolean }; selfWork?: () => SelfWorkState | undefined; releaseHold?: () => string | undefined; mayReview?: () => Promise<boolean>; askOnDemand?: (o: { system: string; prompt: string }) => Promise<string | undefined>; work?: WorkSwitch }): AutonomyDesk {
  const git = runner("git", false, (args) => {
    const token = NETWORK_GIT.has(args[0] ?? "") ? p.githubToken?.() : undefined;
    return token ? githubTokenEnv(token) : {};
  });
  const helpers = inboxHelpers({ config: p.config, registry: p.registry, ...(p.freeCloud ? { freeCloud: p.freeCloud } : {}), ...(p.localChat ? { localChat: p.localChat } : {}) });
  const loop = new AutonomyLoop({
    file: join(p.root, "autonomy.json"),
    settings: () => p.config.taskInbox.autonomy,
    inbox: p.inbox,
    paths: () => ({ allowedPaths: [...(p.config.taskInbox.allowedPaths ?? INBOX_DEFAULTS.allowedPaths)], forbiddenPaths: [...(p.config.taskInbox.forbiddenPaths ?? INBOX_DEFAULTS.forbiddenPaths)] }),
    ...(p.selfWork ? { selfWork: p.selfWork } : {}),
    ...(p.releaseHold ? { releaseHold: p.releaseHold } : {}),
    ...(p.mayReview ? { mayReview: p.mayReview } : {}),
    ...(p.askOnDemand ? { askOnDemand: p.askOnDemand } : {}),
    gh: new GitHubApi(() => p.github.getToken(), fetch, () => p.github.connected),
    ...(p.forClaude ? { alerts: { on: () => leadAlertSettings(p.config.taskInbox.leadAlerts).on, send: p.forClaude } } : {}),
    git,
    ask: async (o) => (await helpers.ask({ ...o, signal: AbortSignal.timeout(90_000), canTrain: false }))?.text,
    notify: (n) => void p.notifier.send({ title: n.title.replace(CODE_PREFIX, fromHe(CODE_PREFIX, "🧩 Code:")), body: oneLanguage(n.body), path: n.path, kind: "code" }).catch(() => undefined),
    me: (() => {
      try {
        return { username: userInfo().username, home: homedir() };
      } catch {
        return { home: homedir() };
      }
    })(),
  });
  // PRs, merges and self-release follow the autonomous work hours, whatever computes them (not heldByHours).
  const start = () => loop.start(5 * 60_000, () => !!p.config.taskInbox.enabled && !p.config.taskInbox.paused && inAutonomousWindow(new Date(), p.config.taskInbox.autonomousHours));
  if (p.work) return autonomyDesk(loop, p.work, start, () => autonomySettingsOf(p.config.taskInbox.autonomy));
  start();
  return loop;
}
