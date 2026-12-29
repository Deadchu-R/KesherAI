import { existsSync } from "node:fs";
import { EVERY_FILE, guideFile, type HasFile } from "@kesher/shared";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { folderRegistry } from "./folder-registry.js";
import { projectFiles } from "./project-files.js";
import { detectMainBranch } from "./project-layout.js";
import { limitsFor, rescuePrompt, RunGuard, RunWatch, stopNote, type AgentStep, type GuardHooks, type StopReason } from "./agent-watch.js";
import { heavyGate } from "./heavy-gate.js";
import { addWorktreeOnBranch } from "./session-worktrees.js";
import { isOwnWorktree } from "./worktree-guard.js";
import { EXPLORE_STEPS, ExploreBudget, planFrom, withItemPlan, type GateCall } from "./explore-budget.js";
import { isRateLimitError, limitBackoffMs } from "@kesher/providers";
import { writeFileSafe } from "./replace-file.js";

/**
 * Self-work: KesherAI works on a git project by itself (its own code, on the
 * user's computer) for hours, the way background coding agents do (Codex,
 * OpenHands, Cursor): on its own branch, one item at a time, a plan file the
 * user can read and edit, the project's checks after every item, a commit only
 * when they pass, a phone notification per item, and hard stop rules (goal met,
 * blocked, repeated failures, time or step budget). It never pushes, merges or
 * touches other branches; git push and history rewrites always ask the user.
 */

/** One run's settings. */
export interface SelfWorkStart {
  /** The git project folder on this computer. */
  repo: string;
  /** What to do, in the user's words. */
  goal: string;
  /** Stop after this many hours (0.25–12). */
  hours?: number;
  /** Run after every item, e.g. "pnpm test"; empty = no check. */
  check?: string;
  modelId?: string;
  /** Where the run's copy goes (a folder per run inside it); next to the project when not set. */
  worktrees?: string;
}

/** What a run did, for the page and the phone. */
export interface SelfWorkState {
  id: string;
  repo: string;
  goal: string;
  branch: string;
  /** The separate working folder (a git worktree) the run works in; the user's own checkout is not touched. */
  worktree: string;
  check: string;
  modelId?: string;
  convId: string;
  status: "running" | "waiting" | "done" | "blocked" | "stopped" | "failed";
  startedAt: number;
  until: number;
  steps: number;
  /** Items finished and committed. */
  items: Array<{ at: number; text: string; commit?: string; /** How long it took and the tokens it used (VISION: cost per finished item). */ ms?: number; tokens?: number }>;
  /** The chat's token total when the last item ended (for the next item's cost). */
  tokensAt?: number;
  /** Why it ended, or what it waits for. */
  note?: string;
  failures: number;
  /** The current item passed its check and was sent back once for the model to review its own diff (see REVIEW). */
  reviewing?: boolean;
  /** What the item was called before its review (the review turn may only say "ITEM DONE"). */
  reviewLabel?: string;
  /** Plan lines already ticked when the last item was committed (the plan file is not in git: .gitignore). */
  planTicked?: string[];
  /** Items given up on (their changes undone) so the run could go on with the next one. */
  skipped?: Array<{ at: number; why: string }>;
  /** When the run last ended (stopped, blocked, failed or done); the watchdog counts its backoff from here. */
  endedAt?: number;
  /** The last error text the model's chat ended with (what the "stopped with errors" note used to leave out). */
  lastError?: string;
  /** Concurrency or rate limits met in a row (they wait and retry; they are not failures). */
  limitHits?: number;
  /** Models the run already used and gave up on, in order (the first is the one it started with). */
  triedModels?: string[];
  /** What the run guard (agent-watch.ts) did: rescues and stops, newest last. */
  watchLog?: Array<{ at: number; text: string }>;
  /** The current item's plan was given (or asked for once and not given): the turns that follow do the change. */
  itemPlanned?: boolean;
  /** The current item was already asked once for its plan. */
  planNudged?: boolean;
  /** The current item's plan (also in .kesher-self/plan.md), for the board note when the item is given up on. */
  itemPlan?: string[];
}

/** What self-work needs from KesherAI (injected, so it can be tested). */
export interface SelfWorkDeps {
  /** Starts a code chat in the folder (auto-approve file edits and safe commands); `extra`: more folders it may read (the task board and handoff). */
  createChat: (folder: string, title: string, modelId?: string, extra?: string[]) => Promise<string>;
  send: (convId: string, text: string) => Promise<void>;
  /** The chat's state, its last answer, and how many events it has (progress: it grows while the model works). */
  state: (convId: string) => Promise<{ status: string; last: string; events?: number }>;
  /** Stops the chat's current turn (a stuck one). */
  stopTurn?: (convId: string) => void;
  /** Runs git (arguments as a list, no shell). */
  git: (repo: string, args: string[]) => Promise<{ code: number; out: string }>;
  /** Runs the check command in the folder. */
  check: (repo: string, command: string) => Promise<{ code: number; out: string }>;
  notify: (title: string, body: string, link: string) => Promise<void>;
  /** Waits (tests replace it). */
  sleep?: (ms: number) => Promise<void>;
  /** The time (tests replace it). */
  now?: () => number;
  /** The folder with the shared task board and the handoff notes (board.json, handoff.md), if any. */
  shared?: string;
  /** Runs after each committed item (a worker may move to a newer version here; the run is saved first). */
  between?: () => Promise<void>;
  /** The chat's tokens so far, read and written together (for each item's cost). */
  tokens?: (convId: string) => Promise<number>;
  /** The models to fall back to when the model keeps stopping with errors, best first (the loaded local model, then the free providers); the run skips the ones it already tried. */
  fallbackModels?: () => Promise<string[]>;
  /** The error text the chat's last turn ended with (empty when it has none). */
  lastError?: (convId: string) => Promise<string>;
  /**
   * The run guard (agent-watch.ts), as in the task inbox: calls `onStep` for every tool call the chat makes. Absent: no
   * guard. Resolves to a function that stops it.
   */
  watch?: (convId: string, onStep: (s: AgentStep) => void) => Promise<() => void>;
  /** The guard's numbers: the task inbox's settings (`stallMinutes`, `maxRequests`, `maxMinutes`; unset: the defaults). */
  guardLimits?: () => { maxMinutes?: number; stallMinutes?: number; maxRequests?: number };
  /** Asks a different model for ONE hint for a stuck turn (agent-watch.ts rescuePrompt); undefined: none could answer. */
  rescue?: (o: { system: string; prompt: string; signal: AbortSignal }) => Promise<{ text: string; model: string } | undefined>;
  /** Puts a hint into the running turn (read at its next step); absent: it is sent as the next message. */
  steer?: (convId: string, text: string) => Promise<void>;
  /** Writes a note on the board task self-work is working on (when the guard stops a turn). */
  boardNote?: (text: string) => Promise<void>;
  /** Sets (or clears, with undefined) the chat's tool-call gate: the exploration budget (explore-budget.ts). Absent: no budget. */
  gate?: (convId: string, gate: ((c: GateCall) => string | undefined) | undefined) => Promise<void>;
  /** Read/search steps an item may take before its first write (config `selfWork.exploreSteps`; unset: 12). */
  exploreSteps?: () => number | undefined;
  /**
   * Whether the run's folder is still its own worktree of the project (worktree-guard.ts), checked before its changes
   * are thrown away. Tests replace it; unset: the real check with `git`.
   */
  ownWorktree?: (worktree: string, repo: string) => Promise<boolean>;
}

/** How often the run guard looks at the clock and the worktree during a turn (ms). */
export const GUARD_EVERY_MS = 30_000;

/** The start of the note of a run paused for a game ({@link SelfWork.pauseForGame}). */
export const GAME_PAUSE_NOTE = "Paused for a game";

/** What the run says about its model and the last error, appended to why it ended. */
export function modelErrorNote(modelId: string | undefined, error: string | undefined, tried: readonly string[] = []): string {
  const e = (error ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const t = tried.length > 1 ? ` Models tried: ${tried.join(", ")}.` : "";
  return ` [model ${modelId || "default"}${e ? `; last error: ${e}` : "; no error text"}]${t}`;
}

/**
 * The next model to try: the first candidate the run has not used yet.
 *
 * @param tried - Models already used (the first is the one the run started with).
 * @param candidates - The fallback list, best first.
 * @returns The model id, or undefined when every one was tried.
 */
export function nextFallbackModel(tried: readonly string[], candidates: readonly string[]): string | undefined {
  const norm = (m: string) => m.replace(/^main\//, "");
  const used = new Set(tried.map(norm));
  return candidates.find((c) => c && !used.has(norm(c)));
}

const MAX_STEPS = 80;
const MAX_FAILURES = 3;
/** Concurrency or rate limits in a row after which the run moves to the next model (each one waits 30-90 s first). */
const LIMIT_SWITCH_AFTER = 3;
/** Limits in a row after which, with no other model to move to, the limit counts as a failure (about 10 minutes of waiting). */
const LIMIT_GIVE_UP = 9;
/** Items a run may give up on before it stops (a long unattended run should not end at the first hard item). */
const MAX_SKIPS = 3;
const L_SKIP = "Skipped an item";
/** How long one item may run, and how long an approval may wait. */
/** A turn that still moves (new steps keep coming) may run this long; a stuck one is caught sooner by STALL_MS. A slow
 * local model can need most of an hour for one item (found on the PC: Qwen3.6 at 18 tokens/s), so this is only a cap. */
const STEP_MS = 120 * 60_000;
/** How long past its end time a run may go on with the item it is in (found on the PC: items ran 45+ minutes past it,
 *  holding back an update that waited for self-work to finish). */
const OVERRUN_MS = 20 * 60_000;
const WAIT_MS = 30 * 60_000;
/** A turn with no new step (no tool call, no answer) for this long is stuck: it is stopped and the item resumed. */
const STALL_MS = 12 * 60_000;

/**
 * The self-review an item gets after its check passes and before it is committed, from the small bugs Claude's
 * reviews found in self-work's commits (2026-11-11): broken indentation, a key name in the wrong case ("enter"),
 * a task done again that already existed, and commits that did not say which item they were.
 */
export const REVIEW = [
  "The check passed. Before KesherAI commits, review your own change once:",
  "1. Read the whole diff (run_command: git diff, or read_file on each file you changed) as a reviewer would.",
  "2. Indentation and style match the lines around them exactly (spaces, quotes, semicolons, line length); no code reformatted that you did not need to touch.",
  "3. Names are exact: event keys (\"Enter\", \"Escape\"), CSS classes and API paths exist where you use them (search for them), props and imports are used.",
  "4. Anything new a user sees has Hebrew and English (L(he, en)), and works at 390 px on a phone; every new exported function has a TSDoc comment.",
  "5. Nothing left over: debug output, commented-out code, unrelated edits, files you did not mean to add.",
  "Fix what you find (run check_code again if you changed anything), then end with the same line: ITEM DONE: <task id if it has one>: <the item>.",
].join("\n");

/**
 * The plan's ticked lines ("- [x] …").
 *
 * @param plan - .kesher-self/plan.md.
 * @returns Their text.
 */
export function tickedLines(plan: string): string[] {
  return [...plan.matchAll(/^\s*-\s*\[x\]\s*(.+)$/gim)].map((m) => m[1]!.trim());
}

/**
 * Names an item the model finished without saying so: a plan line it ticked since the last commit.
 *
 * @param plan - The plan now.
 * @param before - Lines ticked at the last commit.
 * @returns The item's text, or undefined.
 */
export function tickedItem(plan: string, before: string[] = []): string | undefined {
  return tickedLines(plan).find((l) => !before.includes(l))?.slice(0, 150) || undefined;
}

/** The rules the model gets with the goal. */
export function selfWorkBrief(s: Pick<SelfWorkState, "goal" | "branch" | "check">, hours: number, shared?: string, explore = EXPLORE_STEPS, has: HasFile = EVERY_FILE): string {
  const guide = guideFile(has);
  const notes = !!shared && projectFiles(shared)("handoff.md");
  return [
    `Self-work mode: you work on this project by yourself for up to ${hours} hours, in a separate copy of it (a git worktree) on the branch ${s.branch}; KesherAI commits for you. The user's own copy and the running app are not touched.`,
    `The goal: ${s.goal}`,
    ...(shared ? ["", `First read ${notes ? `${shared}/handoff.md (the project's rules, the owner's preferences, the priority list) and ` : ""}the task_board (read). Which tasks are yours: first any marked {for self-work} (the owner handed them to you), then open {small} ones, lowest p number first. {big} ones are Claude Opus's and {fable} ones Claude Fable's: never take those unless marked {for self-work}. Claim a task before you start it. Work only on tasks you claimed; Claude works on the same board, so never take a task Claude claimed, and mark yours done with the commit and how you tested it.`] : []),
    "",
    "How to work:",
    "1. First write .kesher-self/plan.md: a checklist (- [ ] item) of small, separate items that reach the goal, plus Decisions and Blockers sections. Keep it up to date: it is how the user follows you.",
    `2. Each item: look only at the code you need (at most ${explore} reads/searches before your first edit; after that reads are refused until you edit), then END THAT TURN with a short plan: a line "PLAN:" and 3-6 lines naming each file you will change and what changes. KesherAI keeps it in .kesher-self/plan.md (Current item plan; if one is there from an earlier try, start from it). The next turn: make the change, run check_code, mark it - [x] in the plan.`,
    `3. End every turn with one line: "ITEM DONE: <the item>", or "ALL DONE" when the goal is met, or "BLOCKED: <why>" when you need the user (a decision, a password, an approval). When no task on the board is left for you, that is ALL DONE, not BLOCKED.${s.check ? ` After ITEM DONE KesherAI runs \`${s.check}\`; if it fails you get its output to fix first.` : ""}`,
    "4. Never push, merge, switch branches, rewrite history or delete files you did not create. Do not install programs. Stay inside this project.",
    "5. Small and safe beats big: if an item is too large, split it in the plan.",
    "6. Before building a task, search whether it already exists. If it does, check it works and mark it done on the board with where it is, instead of building it again.",
    `7. Follow the project's own rules${guide ? ` (${guide})` : ""} and the code around you: same indentation, naming and patterns; change only what the item needs.`,
    "8. Name the item: ITEM DONE: <task id>: <what changed> (for example: ITEM DONE: t26: access log keeps the key kind). After the check passes KesherAI asks you once to review your diff before it commits.",
  ].join("\n");
}

/** Sent once when an item's first turn ends without its plan. */
export const PLAN_NUDGE = 'Before you change anything: end this turn with a short plan, a line "PLAN:" and 3-6 lines naming each file you will change and what changes (or BLOCKED: <why>). Then the next turn makes the change.';

/** A BLOCKED that only says no task is left for self-work (English or Hebrew). */
const NOTHING_LEFT = /\bno (next |open |more )?(item|task)s?\b.*\b(for (self-work|you)|left)\b|\bnothing (left|more) (for|to)\b|אין (item|פריט|משימ)\S* (פנוי|פתוח|נוס)/i;

/** Reads the model's last line: ITEM DONE / ALL DONE / BLOCKED. */
export function readOutcome(text: string): { kind: "item" | "all" | "blocked" | "none"; text: string } {
  const lines = text.trim().split("\n").map((l) => l.replace(/^[\s*_>`#-]+|[\s*_`]+$/g, "")).reverse();
  for (const l of lines.slice(0, 6)) {
    let m = /^ALL DONE\b[:.\s-]*(.*)$/i.exec(l);
    if (m) return { kind: "all", text: m[1]!.trim() };
    m = /^BLOCKED\b[:.\s-]*(.*)$/i.exec(l);
    if (m) {
      // The reason may be on the lines before (seen: "BLOCKED" alone after a paragraph), and in Markdown bold.
      const why = (m[1]!.trim() || text.trim().split(/\n\s*\n/).slice(0, -1).pop()?.trim() || "").replace(/\*\*|__|`/g, "").trim().slice(0, 400);
      // Nothing left for self-work on the board is the goal met, not something for the user (seen: three
      // "Self-work needs you" in a row, the last with no reason).
      if (NOTHING_LEFT.test(why)) return { kind: "all", text: "Nothing left for self-work on the board." };
      return { kind: "blocked", text: why || "No reason given." };
    }
    m = /^ITEM DONE\b[:.\s-]*(.*)$/i.exec(l);
    if (m) return { kind: "item", text: m[1]!.trim() || "An item" };
  }
  return { kind: "none", text: "" };
}

/**
 * Commits the item: stages everything and commits it; when nothing is staged
 * (a plan-only change: .kesher-self/plan.md is gitignored) the commit is not
 * made and the short hash comes back undefined.
 *
 * @param git - Runs git (arguments as a list, no shell).
 * @param repo - The repo or worktree.
 * @param message - The commit subject (the item) and body (the goal).
 * @returns The short commit hash, or undefined when nothing was committed.
 */
export async function commitItem(
  git: (repo: string, args: string[]) => Promise<{ code: number; out: string }>,
  repo: string,
  message: { subject: string; body: string },
): Promise<string | undefined> {
  await git(repo, ["add", "-A"]);
  const committed = await git(repo, ["commit", "-m", message.subject, "-m", message.body]);
  return committed.code === 0 ? (await git(repo, ["rev-parse", "--short", "HEAD"])).out.trim() : undefined;
}

/** Runs self-work, one run at a time, kept in a file so a restart can continue it. */
export class SelfWork {
  private run_?: SelfWorkState;
  private stopRequested = false;
  private loop?: Promise<void>;

  /**
   * @param file - Where the run is kept (KesherAI's data folder).
   * @param d - What self-work needs from KesherAI.
   */
  constructor(
    private readonly file: string,
    private readonly d: SelfWorkDeps,
  ) {}

  /** The current or last run. */
  get current(): SelfWorkState | undefined {
    return this.run_;
  }

  /** Loads the last run; one that was working when KesherAI closed carries on. */
  async load(): Promise<void> {
    const raw = await readFile(this.file, "utf8").catch(() => "");
    if (!raw) return;
    try {
      this.run_ = JSON.parse(raw) as SelfWorkState;
    } catch {
      return;
    }
    if ((this.run_.status === "running" || this.run_.status === "waiting") && Date.now() < this.run_.until) {
      this.loop = this.work(false);
    } else if (this.run_.status === "running" || this.run_.status === "waiting") {
      this.run_.status = "stopped";
      this.run_.note = "KesherAI was closed past the time limit.";
      await this.save();
    }
  }

  /**
   * Starts a run: checks the folder is a git project, makes its own working folder (a git worktree) on a new branch, opens the chat and sends the goal.
   */
  async start(o: SelfWorkStart): Promise<SelfWorkState> {
    if (this.run_ && (this.run_.status === "running" || this.run_.status === "waiting")) throw new Error("Self-work is already running. Stop it first.");
    const goal = o.goal.trim().slice(0, 4000);
    if (!goal) throw new Error("Say what to work on.");
    // Outside agents (Antigravity) run only in chats the user drives: Google's terms forbid wrapping them in
    // another tool's automatic loop, and accounts have been suspended for it (docs/RESEARCH_LOG.md).
    if (o.modelId?.replace(/^main\//, "").startsWith("agent/")) throw new Error("Self-work cannot run on Antigravity: Google's terms allow it only in chats you drive yourself. Pick a local model.");
    if (!existsSync(join(o.repo, ".git"))) throw new Error("That folder is not a git project (no .git folder).");
    const head = await this.d.git(o.repo, ["rev-parse", "--verify", "HEAD"]);
    if (head.code !== 0) throw new Error(`git could not read the project: ${head.out.slice(0, 300)}`);
    const hours = Math.min(12, Math.max(0.25, Number(o.hours ?? 2) || 2));
    // To the minute, with the seconds added when that branch already exists (two starts in one minute).
    let stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const taken = await this.d.git(o.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/kesher-self/${stamp}`]);
    if (taken.code === 0 && /^[0-9a-f]{40}/.test(taken.out.trim())) stamp += new Date().toISOString().slice(17, 19);
    const wanted = `kesher-self/${stamp}`;
    // A separate working folder next to the project: the user's checkout (and the running app) stay as they are.
    const worktree = o.worktrees ? join(o.worktrees, basename(o.repo), stamp) : join(dirname(o.repo), `${basename(o.repo)}-self-work`, stamp);
    // Start from the newest code on GitHub when there is one (fetch only reads; nothing is pushed), else from this copy's HEAD.
    await this.d.git(o.repo, ["fetch", "--quiet", "origin"]).catch(() => undefined);
    const main = `origin/${await detectMainBranch(this.d.git, o.repo)}`;
    const remote = await this.d.git(o.repo, ["rev-parse", "--verify", "--quiet", main]);
    const base = remote.code === 0 && remote.out.trim() ? main : "HEAD";
    // A branch left by an earlier start is reused, reset or skipped the same way as the task inbox's (never deleted).
    const strict = async (cwd: string, args: string[]) => {
      const r = await this.d.git(cwd, args);
      if (r.code !== 0) throw new Error(r.out.slice(0, 300));
      return r.out;
    };
    const branch = await addWorktreeOnBranch(strict, o.repo, worktree, wanted, base).catch((e: Error) => {
      throw new Error(`Could not make the work folder for ${wanted}: ${e.message}`);
    });
    // A new worktree has the code but not its packages: install them the project's own way (from the package
    // manager's store, the lockfile as it is), so the check can build. Fixed commands only; a failure is left to the check to show.
    const install = existsSync(join(worktree, "pnpm-lock.yaml")) ? "pnpm install --frozen-lockfile --prefer-offline" : existsSync(join(worktree, "package-lock.json")) ? "npm ci --prefer-offline --no-audit --no-fund" : existsSync(join(worktree, "yarn.lock")) ? "yarn install --frozen-lockfile" : "";
    // Installing packages is a heavy job: it waits for a running build, and a build waits for it (heavy-gate.ts).
    if (install) await heavyGate.run({ en: "self-work: installing packages", he: "עבודה עצמית: התקנת חבילות" }, () => this.d.check(worktree, install)).catch(() => undefined);
    await folderRegistry()?.created(worktree, { kind: "task-folder", creator: "self-work", task: stamp, branch });
    const check = (o.check ?? "").trim().slice(0, 300);
    const convId = await this.d.createChat(worktree, `🤖 Self-work · ${goal.slice(0, 50)}`, o.modelId, this.d.shared ? [this.d.shared] : []);
    this.run_ = { id: stamp, repo: o.repo, goal, branch, worktree, check, ...(o.modelId ? { modelId: o.modelId } : {}), convId, status: "running", startedAt: Date.now(), until: Date.now() + hours * 3_600_000, steps: 0, items: [], failures: 0 };
    this.stopRequested = false;
    await this.save();
    await this.d.send(convId, selfWorkBrief(this.run_, hours, this.d.shared, this.exploreLimit(), projectFiles(this.run_.worktree)));
    await this.d.notify("🤖 Self-work started", `${goal.slice(0, 120)} (branch ${branch}, up to ${hours} h, in ${worktree})`, "#/self-work");
    this.loop = this.work(true);
    return this.run_;
  }

  /** Asks the run to stop after the current step (the chat is stopped too by the caller). */
  async stop(): Promise<void> {
    this.stopRequested = true;
    if (this.run_ && (this.run_.status === "running" || this.run_.status === "waiting")) await this.end("stopped", "Stopped by you.");
  }

  /**
   * Pauses the run for a game (game-signal.ts): it stops after the current step like {@link stop}, but its note says
   * why, so the watchdog does not take it for the user's stop and hand its tasks on; it is resumed when the game has
   * closed. No notification (the game mode's status says it).
   *
   * @param apps - The programs that hold the card.
   * @returns Whether a run was paused.
   */
  async pauseForGame(apps: readonly string[]): Promise<boolean> {
    const r = this.run_;
    if (!r || (r.status !== "running" && r.status !== "waiting")) return false;
    this.stopRequested = true;
    await this.end("stopped", `${GAME_PAUSE_NOTE}${apps[0] ? ` (${apps[0].slice(0, 80)})` : ""}: it goes on after the game closes.`, true);
    return true;
  }

  /**
   * Resumes the last run where it ended (stopped, blocked, failed, or cut short by a crash): same branch, worktree
   * and chat, with a new time limit. Its finished items stay; the model is told to read the plan and go on.
   *
   * @param hours - How long it may go on (1/4 to 12).
   * @param why - What the model is told first (the watchdog says it restarted the run).
   * @returns The run.
   * @throws When there is no run to resume, or one is still working.
   */
  async resume(hours = 2, why = "Resumed by you"): Promise<SelfWorkState> {
    const r = this.run_;
    if (!r) throw Object.assign(new Error("There is no run to resume."), { code: 404 });
    if (r.status === "running" || r.status === "waiting") throw Object.assign(new Error("The run is still working."), { code: 409 });
    if (r.status === "done") throw Object.assign(new Error("That run finished its goal: start a new one."), { code: 409 });
    if (r.worktree && !existsSync(r.worktree)) throw Object.assign(new Error("Its folder is gone: start a new run."), { code: 409 });
    await this.loop?.catch(() => undefined);
    const h = Math.min(12, Math.max(0.25, Number(hours) || 2));
    r.status = "running";
    r.failures = 0;
    r.until = Date.now() + h * 3_600_000;
    r.steps = Math.min(r.steps, MAX_STEPS - 20);
    delete r.note;
    delete r.endedAt;
    delete r.triedModels;
    this.stopRequested = false;
    await this.save();
    if (r.worktree) await folderRegistry()?.created(r.worktree, { kind: "task-folder", creator: "self-work", task: r.id, branch: r.branch });
    this.loop = this.work(false, why);
    return r;
  }

  /** For tests: waits until the loop ends. */
  async settled(): Promise<void> {
    await this.loop;
  }

  private async save(): Promise<void> {
    if (this.run_) await writeFileSafe(this.file, JSON.stringify(this.run_, null, 2)).catch(() => undefined);
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.d.sleep ? this.d.sleep(ms) : new Promise((r) => setTimeout(r, ms));
  }

  private async end(status: SelfWorkState["status"], note: string, quiet = false): Promise<void> {
    const r = this.run_;
    if (!r || (r.status !== "running" && r.status !== "waiting")) return;
    r.status = status;
    r.note = note;
    r.endedAt = this.now();
    await this.save();
    // Its commits are only on its branch until merged; measured in the background.
    if (r.worktree) void folderRegistry()?.ended(r.worktree, "keep");
    if (quiet) return;
    const title = status === "done" ? "✅ Self-work finished" : status === "blocked" ? "✋ Self-work needs you" : "⏹ Self-work stopped";
    await this.d.notify(title, `${note} ${r.items.length} item(s) committed on ${r.branch}.`, "#/self-work");
  }

  /** Waits for the chat to finish its turn, with the run guard watching it (when it is set up). */
  private async turn(): Promise<{ status: string; last: string } | undefined> {
    const g = await this.startGuard().catch(() => undefined);
    try {
      return await this.waitTurn(g);
    } finally {
      g?.end();
    }
  }

  /**
   * Starts the run guard for one turn (agent-watch.ts), the same as the task inbox does for its runs: the hard rules
   * (stall, repeat, request budget, safety ceiling) with the inbox's settings, one rescue hint from a different model
   * put into the turn, and a stop that ends the turn. The worktree's changes count as progress.
   *
   * @returns `check` (call it on each poll: the guard's look, and the stop when it ordered one) and `end`; undefined without a guard.
   */
  private async startGuard(): Promise<{ check: () => Promise<{ status: string; last: string } | undefined>; end: () => void } | undefined> {
    const r = this.run_!;
    if (!this.d.watch) return undefined;
    const convId = r.convId;
    const wt = r.worktree ?? r.repo;
    const lim = limitsFor(0, this.d.guardLimits?.() ?? {});
    const probe = async () => {
      const status = (await this.d.git(wt, ["status", "--porcelain"])).out;
      const diff = (await this.d.git(wt, ["diff", "HEAD"])).out;
      return { fp: createHash("sha1").update(status).update("\0").update(diff).digest("hex"), files: status.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.slice(3).trim()).slice(0, 40) };
    };
    const signal = new AbortController();
    const rescue = this.d.rescue;
    let why: StopReason | undefined;
    const hooks: GuardHooks = {
      log: (text) => {
        r.watchLog = [...(r.watchLog ?? []), { at: this.now(), text }].slice(-30);
        void this.save();
      },
      stop: (reason) => {
        why = reason;
        this.d.stopTurn?.(convId);
      },
      ...(rescue
        ? {
            rescue: async ({ reason, steps }) => {
              const a = await rescue({ ...rescuePrompt({ goal: r.goal, reason, steps }), signal: signal.signal });
              const hint = a?.text.trim();
              return a && hint ? { hint: hint.slice(0, 800), model: a.model } : undefined;
            },
            inject: async (hint) => {
              const text = `A second model looked at your last steps: ${hint}`;
              await (this.d.steer ? this.d.steer(convId, text) : this.d.send(convId, text));
            },
          }
        : {}),
    };
    const guard = new RunGuard(new RunWatch(lim, () => this.now(), probe), hooks, () => this.now());
    const unwatch = await this.d.watch(convId, (s) => guard.step(s));
    let lastLook = this.now();
    return {
      check: async () => {
        if (!why && this.now() - lastLook >= GUARD_EVERY_MS) {
          lastLook = this.now();
          await guard.tick().catch(() => undefined);
        }
        if (!why) return undefined;
        const note = stopNote(why, { stallMinutes: lim.stallMinutes, maxRequests: lim.maxRequests, ceilingMinutes: lim.ceilingMinutes });
        hooks.log(note);
        // The reason and the last plan go on the board, so the next try (or another executor) starts from them.
        const plan = r.itemPlan?.length ? ` Last plan: ${r.itemPlan.join(" | ").slice(0, 600)}` : "";
        await this.d.boardNote?.(`Self-work: ${note}${plan}`).catch(() => undefined);
        return { status: "guard", last: note };
      },
      end: () => {
        signal.abort();
        unwatch();
      },
    };
  }

  /** The poll loop of one turn; `g` is its run guard. */
  private async waitTurn(g?: { check: () => Promise<{ status: string; last: string } | undefined> }): Promise<{ status: string; last: string } | undefined> {
    const r = this.run_!;
    const end = this.now() + STEP_MS;
    let waitingSince = 0;
    let seen = -1;
    let movedAt = this.now();
    // The model may finish an item, commit it itself and go straight on to the next in the same turn (found on the PC:
    // Qwen3.6 did t8 and started t9 in one turn), and then KesherAI's check never ran between them. A new commit ends
    // the turn, so the check runs before the next item.
    const wt = r.worktree ?? r.repo;
    const headOf = async () => (await this.d.git(wt, ["rev-parse", "HEAD"]).catch(() => ({ code: 1, out: "" }))).out.trim();
    const head0 = this.d.stopTurn ? await headOf() : "";
    let polls = 0;
    for (;;) {
      await this.sleep(2000);
      if (this.stopRequested) return undefined;
      const st = await this.d.state(r.convId);
      // The run guard stopped the turn (stall, repeat, budget, ceiling): the item is given up on, with its note.
      const stopped = await g?.check();
      if (stopped) return stopped;
      // Well past the run's end: stop the item in progress and end the run. Its changes stay in the worktree,
      // unchecked and not committed (a later run can look at them).
      if (this.now() > r.until + OVERRUN_MS && (st.status === "running" || st.status === "waiting")) {
        this.d.stopTurn?.(r.convId);
        await this.end("stopped", "The time limit was reached: the item in progress was stopped 20 minutes after it (its changes are in the worktree, not committed).");
        return undefined;
      }
      if (head0 && st.status === "running" && ++polls % 15 === 0) {
        const head = await headOf();
        if (head && head !== head0) {
          this.d.stopTurn!(r.convId);
          const subject = (await this.d.git(wt, ["log", "-1", "--format=%s"]).catch(() => ({ code: 1, out: "" }))).out.trim();
          return { status: "idle", last: `ITEM DONE: ${subject || "committed in the chat"}` };
        }
      }
      if (st.events !== undefined && st.events !== seen) {
        seen = st.events;
        movedAt = this.now();
      }
      if (st.status === "waiting") {
        if (!waitingSince) {
          waitingSince = this.now();
          r.status = "waiting";
          r.note = "Waiting for your approval in the chat.";
          await this.save();
          await this.d.notify("✋ Self-work waits for your approval", r.goal.slice(0, 120), "#/self-work");
        } else if (this.now() - waitingSince > WAIT_MS) {
          await this.end("blocked", "An approval waited more than 30 minutes.");
          return undefined;
        }
        continue;
      }
      if (waitingSince) {
        waitingSince = 0;
        r.status = "running";
        delete r.note;
        await this.save();
      }
      if (st.status !== "running") return st;
      // Stuck (the engine hung, a command never returned): stop the turn and count it as an error, so the item is
      // resumed, and given up on after 3 (found on the PC: a run that waited with nothing happening).
      if (this.d.stopTurn && this.now() - movedAt > STALL_MS) {
        this.d.stopTurn(r.convId);
        return { status: "error", last: "" };
      }
      if (this.now() > end) {
        if (this.d.stopTurn) {
          // Two hours on one item: give up on it now (the error below makes it the third failure) and go on.
          this.d.stopTurn(r.convId);
          r.failures = MAX_FAILURES - 1;
          return { status: "error", last: "" };
        }
        await this.end("blocked", "One item ran for two hours without finishing.");
        return undefined;
      }
    }
  }

  /** The exploration budget of the item in progress (explore-budget.ts). */
  private budget?: ExploreBudget;

  /** Read/search steps an item may take before its first write (the setting, or the default). */
  private exploreLimit(): number {
    return Math.max(1, Math.round(this.d.exploreSteps?.() ?? EXPLORE_STEPS));
  }

  /** Sets the exploration budget on the run's chat (a new budget the first time; the same one after a model switch). */
  private async installGate(): Promise<void> {
    const r = this.run_;
    if (!r || !this.d.gate) return;
    this.budget ??= new ExploreBudget(this.exploreLimit());
    const budget = this.budget;
    await this.d.gate(r.convId, (c) => budget.gate(c)).catch(() => undefined);
  }

  /** The next item starts: a new plan and a fresh exploration budget. */
  private newItem(): void {
    const r = this.run_;
    if (r) {
      delete r.itemPlanned;
      delete r.planNudged;
      delete r.itemPlan;
    }
    this.budget?.reset();
  }

  /**
   * Gives up on the current item and goes on with the next (an unattended run, e.g. overnight, should not end at the
   * first item the model cannot do): its uncommitted changes are undone in the run's own worktree (never the
   * project's checkout), and the model is told to note it on the board and take the next item.
   *
   * @param why - What went wrong.
   * @returns Whether the run goes on (false after MAX_SKIPS items, or without a worktree of its own).
   */
  private async skip(why: string): Promise<boolean> {
    const r = this.run_!;
    r.skipped ??= [];
    if (!r.worktree || r.skipped.length >= MAX_SKIPS) return false;
    // The reset and clean below run only in the run's own worktree: one whose `.git` link is gone would make git walk
    // up to the user's own checkout and throw its changes away. Then nothing is undone and the run ends instead.
    const own = this.d.ownWorktree ?? ((wt, repo) => isOwnWorktree(wt, repo, async (cwd, args) => {
      const g = await this.d.git(cwd, args);
      return g.code === 0 ? g.out : "";
    }));
    if (!(await own(r.worktree, r.repo).catch(() => false))) return false;
    r.skipped.push({ at: Date.now(), why: why.slice(0, 300) });
    r.failures = 0;
    r.limitHits = 0;
    this.newItem();
    await this.d.git(r.worktree, ["reset", "--hard", "HEAD"]);
    // Keep the run's own notes (.kesher-self/plan.md): found on the PC, the plan was gone after a skip.
    await this.d.git(r.worktree, ["clean", "-fd", "-e", ".kesher-self"]);
    await this.save();
    await this.d.notify(`🤖 ${L_SKIP}`, `Self-work: ${why.slice(0, 120)}`, "#/self-work");
    await this.d.send(
      r.convId,
      `This item could not be finished (${why}). Its changes were undone. If it is a task on the board, mark it blocked there with the reason (task_board block), then take the next item (end with ITEM DONE / ALL DONE / BLOCKED).`,
    );
    return true;
  }

  /**
   * Moves the run to the next fallback model: a new chat in the same worktree on that model, told to read the plan and
   * go on. The change is saved and notified, with the error that caused it.
   *
   * @returns Whether a model was left to try.
   */
  private async switchModel(): Promise<boolean> {
    const r = this.run_!;
    if (!this.d.fallbackModels || !r.worktree) return false;
    r.triedModels ??= [r.modelId ?? "default"];
    const next = nextFallbackModel(r.triedModels, await this.d.fallbackModels().catch(() => []));
    if (!next) return false;
    const from = r.modelId ?? "default";
    const convId = await this.d.createChat(r.worktree, `🤖 Self-work · ${r.goal.slice(0, 50)}`, next, this.d.shared ? [this.d.shared] : []).catch(() => "");
    if (!convId) return false;
    r.triedModels.push(next);
    r.modelId = next;
    r.convId = convId;
    r.failures = 0;
    r.limitHits = 0;
    await this.installGate();
    await this.save();
    await this.d.notify("🤖 Self-work changed model", `${from} stopped with errors${r.lastError ? ` (${r.lastError.slice(0, 100)})` : ""}; it goes on with ${next}.`, "#/self-work");
    await this.d.send(convId, selfWorkBrief(r, Math.max(0.25, (r.until - this.now()) / 3_600_000), this.d.shared, this.exploreLimit(), projectFiles(r.worktree)));
    await this.d.send(convId, "You take over from another model that stopped. Read .kesher-self/plan.md and continue with the next item (end with ITEM DONE / ALL DONE / BLOCKED).");
    return true;
  }

  /** The loop: a turn, its outcome, the check, a commit, the next turn. */
  private async work(fresh: boolean, why = "KesherAI restarted"): Promise<void> {
    const r = this.run_!;
    await this.installGate();
    if (!fresh) await this.d.send(r.convId, `${why}. Read .kesher-self/plan.md and continue with the next item (end with ITEM DONE / ALL DONE / BLOCKED).`).catch(() => undefined);
    try {
      while (!this.stopRequested) {
        if (Date.now() > r.until) return await this.end("stopped", "The time limit was reached.");
        if (r.steps >= MAX_STEPS) return await this.end("stopped", `Stopped after ${MAX_STEPS} turns.`);
        const st = await this.turn();
        if (!st) return;
        r.steps++;
        if (st.status !== "error") r.limitHits = 0;
        if (st.status === "guard") {
          if (await this.skip(st.last)) continue;
          return await this.end("stopped", st.last);
        }
        if (st.status === "error") {
          // A concurrency or rate limit is not a failure: wait 30-90 s and go again; after repeated limits, another model.
          const seen = (await this.d.lastError?.(r.convId).catch(() => "")) || st.last || "";
          if (isRateLimitError(seen) && (r.limitHits ?? 0) < LIMIT_GIVE_UP) {
            r.limitHits = (r.limitHits ?? 0) + 1;
            r.lastError = seen.slice(0, 300);
            if (r.limitHits % LIMIT_SWITCH_AFTER === 0 && (await this.switchModel())) {
              r.limitHits = 0;
              continue;
            }
            await this.save();
            await this.sleep(limitBackoffMs(r.limitHits));
            await this.d.send(r.convId, "The service was busy (a limit on parallel chats or requests). Continue with the current item.");
            continue;
          }
          // Not a limit, or limits that never ended (and no other model to move to): a real failure now.
          if (isRateLimitError(seen)) r.failures = MAX_FAILURES - 1;
          else r.limitHits = 0;
          r.failures++;
          if (r.failures >= MAX_FAILURES) {
            r.lastError = ((await this.d.lastError?.(r.convId).catch(() => "")) || st.last || "").slice(0, 300);
            // Another model first (the PC's loaded one, then the free providers); only when none is left the item is skipped or the run fails.
            if (await this.switchModel()) continue;
            const why = `The model stopped with errors 3 times in a row.${modelErrorNote(r.modelId, r.lastError, r.triedModels)}`;
            if (await this.skip(why)) continue;
            return await this.end("failed", why);
          }
          await this.d.send(r.convId, "The last turn ended with an error. Continue with the current item.");
          continue;
        }
        let out = readOutcome(st.last);
        // Plan first: the item's first turn ends with a short plan naming its files (asked for once when it does not).
        if (!r.itemPlanned && out.kind !== "blocked" && out.kind !== "all") {
          const plan = planFrom(st.last);
          const changed = async () => !!(await this.d.git(r.worktree ?? r.repo, ["status", "--porcelain"])).out.trim();
          if (plan) {
            r.itemPlanned = true;
            r.itemPlan = plan;
            const file = join(r.worktree ?? r.repo, ".kesher-self", "plan.md");
            const before = await readFile(file, "utf8").catch(() => "");
            await mkdir(dirname(file), { recursive: true }).catch(() => undefined);
            await writeFile(file, withItemPlan(before, "", plan)).catch(() => undefined);
            await this.save();
            if (out.kind === "none" && !(await changed())) {
              await this.d.send(r.convId, "Plan saved in .kesher-self/plan.md. Now make the change in those files (edit them; do not read more than you need), run check_code, and end with ITEM DONE / BLOCKED.");
              continue;
            }
          } else if (!r.planNudged && out.kind === "none" && !(await changed())) {
            // Asked once, and only when nothing changed yet: a turn that already edited goes on to the check.
            r.planNudged = true;
            await this.save();
            await this.d.send(r.convId, PLAN_NUDGE);
            continue;
          } else {
            r.itemPlanned = true;
          }
        }
        if (out.kind === "blocked") {
          if (await this.skip(`Blocked: ${out.text}`)) continue;
          return await this.end("blocked", out.text);
        }
        // Local models often finish the work and forget the closing line (found on the PC with Qwen3 Coder): when the
        // worktree changed, the check decides, not the wording.
        if (out.kind === "none") {
          const changed = (await this.d.git(r.worktree ?? r.repo, ["status", "--porcelain"])).out.trim();
          // Named from the plan line it ticked, when it did.
          if (changed) out = { kind: "item", text: tickedItem(await readFile(join(r.worktree ?? r.repo, ".kesher-self", "plan.md"), "utf8").catch(() => ""), r.planTicked) ?? "Changes (the model did not name the item)" };
        }
        if (out.kind === "none") {
          r.failures++;
          if (r.failures >= MAX_FAILURES) {
            if (await this.skip("The model did not say what it finished 3 times in a row.")) continue;
            return await this.end("blocked", "The model did not say what it finished 3 times in a row.");
          }
          await this.d.send(r.convId, "End your turn with one line: ITEM DONE: <item>, ALL DONE, or BLOCKED: <why>. If the item is not finished, finish it first.");
          continue;
        }
        if (r.check) {
          const c = await this.d.check(r.worktree ?? r.repo, r.check);
          if (c.code !== 0) {
            r.failures++;
            await this.save();
            if (r.failures >= MAX_FAILURES) {
              if (await this.skip(`\`${r.check}\` failed 3 times in a row.`)) continue;
              return await this.end("blocked", `\`${r.check}\` failed 3 times in a row.`);
            }
            await this.d.send(r.convId, `\`${r.check}\` failed after your change. Fix it before the next item (end with ITEM DONE again):\n${c.out.slice(-3000)}`);
            continue;
          }
        }
        // Once per item: the model reviews its own diff before the commit (catches the small bugs a check does not).
        if (!r.reviewing && (out.kind === "item" || out.kind === "all") && (await this.d.git(r.worktree ?? r.repo, ["status", "--porcelain"])).out.trim()) {
          r.reviewing = true;
          r.reviewLabel = out.text;
          await this.save();
          await this.d.send(r.convId, REVIEW);
          continue;
        }
        const named = out.text && !/did not name the item|^An item$/.test(out.text) ? out.text : r.reviewLabel || out.text;
        r.reviewing = false;
        delete r.reviewLabel;
        r.planTicked = tickedLines(await readFile(join(r.worktree ?? r.repo, ".kesher-self", "plan.md"), "utf8").catch(() => ""));
        r.failures = 0;
        const label = named || "Plan";
        const sha = await commitItem(this.d.git, r.worktree ?? r.repo, { subject: `self-work: ${label.slice(0, 150)}`, body: `Goal: ${r.goal.slice(0, 500)}` });
        if (out.kind === "item" || sha) {
          // What this item cost: the time since the last one (or the start) and the chat's tokens since then.
          const now = Date.now();
          const since = r.items.at(-1)?.at ?? r.startedAt;
          const total = this.d.tokens ? await this.d.tokens(r.convId).catch(() => undefined) : undefined;
          const tokens = total !== undefined ? total - (r.tokensAt ?? 0) : undefined;
          if (total !== undefined) r.tokensAt = total;
          r.items.push({ at: now, text: label, ...(sha ? { commit: sha } : {}), ms: now - since, ...(tokens !== undefined && tokens >= 0 ? { tokens } : {}) });
          await this.save();
          await this.d.notify(`🤖 ${label.slice(0, 80)}`, `Self-work: item ${r.items.length}${sha ? ` (${sha})` : ""}. ${r.goal.slice(0, 80)}`, "#/self-work");
        }
        if (out.kind === "all") {
          // "ALL DONE" after nothing was finished and items were skipped is not a met goal (29.11: 0 items, 2 stopped at
          // the request budget, reported as "✅ The goal is met").
          const skipped = r.skipped?.length ?? 0;
          if (!r.items.length && skipped) return await this.end("failed", `Nothing was finished: ${skipped} item(s) were skipped (${r.skipped!.at(-1)!.why.slice(0, 120)}).`);
          return await this.end("done", out.text || `The goal is met. ${r.items.length} item(s) done${skipped ? `, ${skipped} skipped` : ""}.`);
        }
        this.newItem();
        await this.save();
        await this.d.between?.();
        await this.d.send(r.convId, "Checked. If that item is on the board and not marked done yet, mark it done now. Then take the next item from .kesher-self/plan.md, and end your turn after that one item with ITEM DONE / ALL DONE / BLOCKED.");
      }
    } catch (e) {
      await this.end("failed", (e as Error).message);
    }
  }
}
