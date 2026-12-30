/**
 * The code half of the autonomy loop (Roee, 30.11: "KesherAI works almost on its own so Claude spends almost no
 * tokens"). Every few minutes ({@link AutonomyLoop.tick}):
 *
 * 1. Every finished code task of the PC agents becomes a pull request on its own branch: inbox tasks (Antigravity,
 *    OpenCode Go, GhostCLI, Claude Code; already pushed by the inbox) and self-work runs (the local model; their
 *    `kesher-self/*` branch is pushed here). Never main. The PR body has the goal, the "how to check" line, the test
 *    results and the diff stats, through the leak guard (no emails, user names or personal paths).
 * 2. CI is the gate: the repo's CI workflow runs on pull requests; the loop reads the head commit's checks.
 * 3. A PR merges by itself (squash) only when all of {@link autoMergeWhy} holds and CI is green; everything else waits in
 *    the "Needs Roee" list (a phone note once a day with the count, channel "קוד"), with Merge / Close from the phone.
 * 4. Failed CI on an automatic PR: the task goes back to its executor once with the failing log; a second failure
 *    goes to "Needs Roee".
 * 5. Self-release ({@link releaseDue}): after K merges or H hours, with CI on main green, the version is bumped in the 6
 *    package.json files, the release commit (Desktop-he / Phone-he from the local model) is pushed to main and the
 *    `release` branch is force-updated (the project's release recipe; the only force push), then the Release workflow
 *    is watched. Dry run first (default): it only writes what it would do.
 *
 * The state is a JSON file in KesherAI's data folder. Everything that talks to GitHub, git or a model is a dependency,
 * so the tests run it against fakes.
 */
import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autonomySettingsOf, failedRunAlerts, isSecurityFile, isStalePr, prAgeDays, redactLeaks, REVIEW_BACKOFF_MS, REVIEW_MAX_TRIES, type AutomergePolicyView, type AutonomyPr, type AutonomySettings, type AutonomyView, type InboxCheck, type InboxTaskView, type ReleasePlan } from "@kesher/shared";
import { parseReview, reviewPrompt, type ReviewVerdict } from "./agent-watch.js";
import { githubRepo } from "./git-panel.js";
import type { Checks, PrInfo } from "./github-pr.js";
import { checkPaths } from "./inbox-policy.js";
import { folderRegistry } from "./folder-registry.js";
import { AUTOMERGE_POLICY_FILE, deletedFromDiff, policyWhy, readPolicyView, tightenSettings } from "./automerge-policy.js";
import { pushAllowed, taskSize, validBranchName } from "./task-inbox.js";
import type { SelfWorkState } from "./self-work.js";
import { AUTO_MERGE_BRANCH, detectMainBranch } from "./project-layout.js";
import { removeFolder } from "./session-worktrees.js";
import { writeFileSafe } from "./replace-file.js";

/** The title prefix of the loop's notes (like research's "🔬 מחקר:"). */
export const CODE_PREFIX = "🧩 קוד:";

/** Where the notes open: the task inbox's Code view (the "Needs Roee" list). */
export const CODE_PATH = "#/task-inbox?code";

/** The 6 package.json files a release bumps (the Companion's is the sixth: its in-app version is the app's) (the project's release recipe, AGENTS.md). */
export const VERSION_FILES = ["package.json", "apps/desktop/package.json", "apps/web/package.json", "packages/agent/package.json", "packages/core/package.json", "packages/companion/package.json"] as const;

/**
 * Version files that follow the release from whatever they hold: hand releases (AGENTS.md lists five files) left the
 * Companion's behind (0.6.569 while the app was 0.6.632, found 13.12), and the strict check then stopped every
 * self-release. The others must hold the version being replaced.
 */
export const FOLLOW_VERSION_FILES: ReadonlySet<string> = new Set(["packages/companion/package.json"]);

/** Why a change for another main branch (`master`) stays with the owner. */
const OTHER_BRANCH_WHY = `auto-merge is only for a branch named ${AUTO_MERGE_BRANCH}`;

/** What a change looks like for the policy. */
export interface ChangeFacts {
  size: "S" | "M" | "L";
  files: ReadonlyArray<{ path: string; added: number; removed: number }>;
  allowedPaths: string[];
  forbiddenPaths: string[];
  /** The task's own checks (the inbox's, self-work's) all passed. */
  checksOk: boolean;
  /** The second review pass ("ok" lets it merge; anything else, or none, keeps it for Roee). */
  review?: "ok" | "doubtful" | "reject";
}

/**
 * Why a change may not merge by itself (empty: it may, once CI is green). CI itself is checked by the loop.
 *
 * @param c - The change.
 * @param s - The settings (the file and line limits, auto-merge on or off).
 * @returns Short English reasons, for the review list.
 */
export function autoMergeWhy(c: ChangeFacts, s: Pick<AutonomySettings, "autoMerge" | "maxFiles" | "maxLines">): string[] {
  const why: string[] = [];
  if (!s.autoMerge) why.push("auto-merge is off");
  if (c.size !== "S") why.push(`size ${c.size}, not S`);
  if (c.files.length > s.maxFiles) why.push(`${c.files.length} files (more than ${s.maxFiles})`);
  const lines = linesOf(c.files);
  if (lines > s.maxLines) why.push(`${lines} lines (more than ${s.maxLines})`);
  const sensitive = c.files.map((f) => f.path).filter(isSecurityFile);
  if (sensitive.length) why.push(`security-sensitive: ${sensitive.slice(0, 3).join(", ")}`);
  const owner = c.files.map((f) => f.path).filter((p) => OWNER_REVIEW_PATH.test(p));
  if (owner.length) why.push(`needs Roee's review: ${owner.slice(0, 3).join(", ")}`);
  const outside = checkPaths(c.files.map((f) => f.path), { allowedPaths: c.allowedPaths, forbiddenPaths: c.forbiddenPaths, maxFiles: 10_000 }).outside;
  if (outside.length) why.push(`outside the allowed paths: ${outside.slice(0, 3).join(", ")}`);
  if (!c.checksOk) why.push("its own checks did not all pass");
  if (c.review !== "ok") why.push(c.review ? `reviewer: ${c.review}` : "no review");
  return why;
}

/**
 * Files that never merge by themselves even when small (security scan 30.11): dependencies and their lock file (a new
 * package runs code at install), build and release scripts, the hub, the server's routes and entry points, and the
 * desktop app's main process and preload: what other devices or the internet reach, or what runs with full rights.
 * Also the repository's own policy folder `.kesher/` (automerge.yml): a PR never loosens the rules that judge it.
 */
const OWNER_REVIEW_PATH = /^\.kesher\/|(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.yarnrc\.yml)$|^scripts\/|^apps\/hub\/src\/|^apps\/android\/plugins\/|(^|\/)src\/routes\/|(^|\/)src\/(server|main|preload)\.c?ts$|(^|\/)(oauth|mcp|tunnel|firewall|guests?|remote-[\w-]+|privacy-[\w-]+|web-build-server)\.ts$/;

/** Lines added + removed. */
export function linesOf(files: ReadonlyArray<{ added: number; removed: number }>): number {
  return files.reduce((n, f) => n + f.added + f.removed, 0);
}

/** The reasons that only mean "the reviewer pass has not answered yet" (see {@link autoMergeWhy}). */
const NO_REVIEW_WHY = /^(no review|reviewer: (none|undefined|<none>))$/i;

/**
 * Whether the ONLY thing keeping a PR from merging is that no reviewer answered (so it can be asked again later).
 * Every other reason (size, sensitive paths, failed own checks, a real "doubtful" or "reject") returns false.
 *
 * @param why - The PR's reasons.
 */
export function onlyReviewMissing(why: readonly string[]): boolean {
  return why.length > 0 && why.every((w) => NO_REVIEW_WHY.test(w.trim()));
}

/**
 * Whether the reviewer pass should be tried again for a PR now: it waits in "needs-roee" with only "no review" as its
 * blocker, is small (size S, inside the file and line limits), CI is green, auto-merge is on, it has tries left and its
 * backoff has passed. (Owner-review and security paths are already in `why`, so such a PR never matches.)
 *
 * @param p - The PR.
 * @param s - The settings.
 * @param now - Now (ms).
 */
export function reReviewDue(p: Pick<AutonomyPr, "stage" | "why" | "ci" | "size" | "files" | "lines" | "reviewTries" | "nextReviewAt">, s: Pick<AutonomySettings, "autoMerge" | "maxFiles" | "maxLines">, now: number): boolean {
  return p.stage === "needs-roee" && onlyReviewMissing(p.why) && p.ci === "success" && s.autoMerge && p.size === "S" && p.files <= s.maxFiles && p.lines <= s.maxLines
    && (p.reviewTries ?? 0) < REVIEW_MAX_TRIES && now >= (p.nextReviewAt ?? 0);
}

/**
 * The next time to try the reviewer again after a pass that got no answer.
 *
 * @param tries - Passes tried so far, this one included (1 or more).
 * @param now - Now (ms).
 */
export function nextReviewAt(tries: number, now: number): number {
  return now + (REVIEW_BACKOFF_MS[Math.min(Math.max(tries, 1), REVIEW_BACKOFF_MS.length) - 1] ?? REVIEW_BACKOFF_MS[REVIEW_BACKOFF_MS.length - 1]!);
}

/**
 * The reviewer's verdict as the one-line reason the review list shows (instead of "no review").
 *
 * @param v - The verdict and its reasons.
 */
export function reviewWhyLine(v: Pick<ReviewVerdict, "verdict" | "reasons">): string {
  const why = v.reasons[0]?.replace(/\s+/g, " ").trim().slice(0, 160);
  return `reviewer: ${v.verdict}${why ? ` — ${why}` : ""}`;
}

/** The most of a diff the reviewer is shown. */
const DIFF_MAX = 60_000;

/** Re-review passes per tick (each may load a model: a long backlog is worked through over several ticks). */
export const REVIEWS_PER_TICK = 3;

/**
 * From when the PRs of the next release count: after the loop's own last release, or (when main's version is not the
 * one the loop released, so a release happened some other way) after the commit that last changed package.json.
 *
 * @param o - `lastRelease` (the loop's), `since` (the loop's start), `mainVersion` (the repo's current version) and
 *   `versionCommitAt` (when package.json last changed on main, ms; undefined when unknown).
 */
export function releaseBaseline(o: { lastRelease?: { at: number; version: string }; since: number; mainVersion: string; versionCommitAt?: number }): number {
  const own = o.lastRelease?.at ?? o.since;
  return o.lastRelease && o.lastRelease.version === o.mainVersion ? own : Math.max(own, o.versionCommitAt ?? 0);
}

/**
 * The GitHub "owner/repo" of a remote URL, or undefined when it is not a GitHub remote.
 *
 * @param url - `git remote get-url origin` (https or ssh form).
 */
export function githubSlug(url: string): string | undefined {
  return githubRepo(url);
}

/**
 * Whether the loop may push this branch: the inbox's agent branches, or a self-work run's `kesher-self/*`.
 * Never main or release (the release has its own two pushes).
 *
 * @param ref - The branch.
 */
export function prPushAllowed(ref: string): boolean {
  return pushAllowed(ref, "kesher-inbox") || (validBranchName(ref) && /^kesher-self\/[\w.-]+$/.test(ref));
}

/** What the PR text is made of. */
export interface PrSource {
  id: string;
  title: string;
  goal: string;
  check: string;
  executor: string;
  checks: ReadonlyArray<Pick<InboxCheck, "name" | "ok" | "note">>;
  files: ReadonlyArray<{ path: string; added: number; removed: number }>;
}

/**
 * The PR's title and body, through the leak guard: no emails, no user name, no home folder or other personal paths.
 *
 * @param t - The task.
 * @param why - Why it will not merge by itself (empty: it may once CI is green).
 * @param me - This computer's user name and home folder (what the leak guard looks for in paths).
 */
export function prText(t: PrSource, why: readonly string[], me: { username?: string; home?: string }): { title: string; body: string } {
  const added = t.files.reduce((n, f) => n + f.added, 0);
  const removed = t.files.reduce((n, f) => n + f.removed, 0);
  const body = [
    "## Goal",
    t.goal.trim().slice(0, 2000) || t.title,
    "",
    "## How to check",
    t.check.trim().slice(0, 500) || "(none given)",
    "",
    "## Test results",
    ...(t.checks.length ? t.checks.slice(0, 12).map((c) => `- ${c.ok ? "✅" : "❌"} ${c.name}: ${c.note.replace(/\s+/g, " ").slice(0, 160)}`) : ["- (no checks ran)"]),
    "",
    "## Diff",
    `${t.files.length} file${t.files.length === 1 ? "" : "s"}, +${added} −${removed}`,
    ...t.files.slice(0, 30).map((f) => `- \`${f.path}\` (+${f.added} −${f.removed})`),
    ...(t.files.length > 30 ? [`- … and ${t.files.length - 30} more`] : []),
    "",
    "---",
    `Opened by KesherAI's autonomy loop for ${t.id}, done by ${t.executor}.`,
    why.length ? `Waits for a human review: ${why.join("; ")}.` : "Merges by itself once CI is green.",
  ].join("\n");
  const scrub = (s: string) => redactLeaks(s, me).text;
  return { title: scrub(t.title.replace(/\s+/g, " ").trim()).slice(0, 120) || t.id, body: scrub(body).slice(0, 60_000) };
}

/**
 * The next patch version: "0.6.538" → "0.6.539".
 *
 * @param v - The current version (x.y.z).
 * @throws When it is not x.y.z.
 */
export function bumpVersion(v: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  if (!m) throw new Error(`Not a version: ${v.slice(0, 30)}`);
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

/**
 * A package.json's text with its own "version" changed (only the first one, the package's own; the rest stays byte
 * for byte).
 *
 * @param text - The file.
 * @param from - The version it has.
 * @param to - The new one.
 * @throws When the file does not have `from`.
 */
export function setVersion(text: string, from: string, to: string): string {
  const re = /("version"\s*:\s*")([^"]+)(")/;
  const m = re.exec(text);
  if (!m || m[2] !== from) throw new Error(`The version is not ${from} (${m?.[2] ?? "none"}).`);
  return text.replace(re, `$1${to}$3`);
}

/**
 * Whether a release is due: K merges since the last one, or H hours with at least one merge.
 *
 * At night (23:00-08:00 on the PC's clock) there is one version only, near the morning (Roee): nothing from
 * 23:00 to 07:00, then from 07:00 one release with everything merged, whatever the count.
 *
 * @param merged - PRs merged since the last release.
 * @param lastAt - When the last release (or the loop's start) was.
 * @param s - The settings.
 * @param now - Now (ms).
 */
export function releaseDue(merged: number, lastAt: number, s: Pick<AutonomySettings, "release" | "releaseAfter" | "releaseHours">, now: number): boolean {
  if (s.release === "off" || merged <= 0) return false;
  const hour = new Date(now).getHours();
  if (hour >= 23 || hour < NIGHT_RELEASE_HOUR) return false;
  if (hour < NIGHT_END_HOUR) return lastAt < new Date(now).setHours(NIGHT_RELEASE_HOUR, 0, 0, 0);
  return merged >= s.releaseAfter || now - lastAt >= s.releaseHours * 3_600_000;
}

/** From this local hour the night's one version may go out. */
const NIGHT_RELEASE_HOUR = 7;
/** The local hour the night ends; the usual release rule holds again. */
const NIGHT_END_HOUR = 8;

/** Clean merges needed before the self-release is offered as ready to go from dry run to real (Roee 30.11: "2–3"). */
export const CLEAN_MERGES_FOR_REAL = 3;

/**
 * The PRs that merged cleanly: merged with green CI, no CI fix run, and nothing that sent them to Roee.
 * A PR merged on GitHub by hand (CI unknown) or after a "Needs Roee" reason does not count.
 *
 * @param prs - The loop's PR list.
 */
export function cleanMerges(prs: readonly AutonomyPr[]): AutonomyPr[] {
  return prs.filter((p) => p.stage === "merged" && p.ci === "success" && p.fixes === 0 && p.why.length === 0);
}

/**
 * Whether the self-release is ready to go from dry run to real: it is still a dry run and enough PRs merged cleanly.
 * Only a suggestion: the switch itself stays Roee's (Settings › Task inbox › Autonomy).
 *
 * @param prs - The loop's PR list.
 * @param mode - The release setting.
 * @param need - Clean merges needed (default {@link CLEAN_MERGES_FOR_REAL}).
 */
export function readyForRealRelease(prs: readonly AutonomyPr[], mode: AutonomySettings["release"], need = CLEAN_MERGES_FOR_REAL): boolean {
  return mode === "dry-run" && cleanMerges(prs).length >= need;
}

/** What the local model is asked for the release's two Hebrew lines. */
export function releaseNotesPrompt(titles: readonly string[]): { system: string; prompt: string } {
  return {
    system: "You write release notes in Hebrew for a desktop app with a phone companion. Answer with exactly two lines and nothing else:\nDesktop-he: <one short Hebrew sentence: what changed on the computer>\nPhone-he: <one short Hebrew sentence: what changed on the phone, or that nothing visible changed>",
    prompt: `Merged changes:\n${titles.slice(0, 30).map((t) => `- ${t.slice(0, 160)}`).join("\n")}`,
  };
}

/**
 * The release commit's message.
 *
 * @param version - The new version.
 * @param prs - The merged PRs it carries (number and title).
 * @param said - The local model's answer (undefined: the plain fallback lines).
 */
export function releaseMessage(version: string, prs: ReadonlyArray<{ number: number; title: string }>, said?: string): string {
  const pick = (k: string) => new RegExp(`^\\s*${k}:\\s*(.+)$`, "m").exec(said ?? "")?.[1]?.trim().replace(/\s+/g, " ").slice(0, 200);
  const list = prs.map((p) => p.title).join("; ");
  const desktop = pick("Desktop-he") || `עדכונים מעבודת הסוכנים: ${list}`.slice(0, 200);
  const phone = pick("Phone-he") || "אותם עדכונים גם בטלפון.";
  return [`${version}: ${list || "agent work"}`.slice(0, 100), "", "Released by KesherAI's autonomy loop. Merged PRs:", ...prs.map((p) => `- #${p.number} ${p.title}`), "", `Desktop-he: ${desktop}`, `Phone-he: ${phone}`].join("\n");
}

/** The kept state (autonomy.json). */
interface State {
  /** When the loop first ran: work finished before it is not turned into PRs. */
  since: number;
  prs: AutonomyPr[];
  mergedSinceRelease: number;
  lastRelease?: { at: number; version: string };
  plan?: ReleasePlan;
  /** When the dry-run plan was last compared with main's version (ms). */
  planCheckedAt?: number;
  releaseWatch?: AutonomyView["releaseWatch"];
  /** Why the self-release waits (a rolled-back update), noted once per reason. */
  held?: string;
  /** The day ("YYYY-MM-DD") and count of the last "Needs Roee" note. */
  noteDay?: string;
  noteCount?: number;
  /** The "ready for the real self-release" note went out (once; again only after the mode leaves dry run and comes back). */
  realReadyNoted?: boolean;
}

/** GitHub as the loop uses it (github-pr.ts GitHubApi; a fake in tests). */
export interface AutonomyGitHub {
  readonly connected: boolean;
  prFor(slug: string, branch: string): Promise<PrInfo | undefined>;
  createPr(slug: string, o: { head: string; base: string; title: string; body: string }): Promise<PrInfo>;
  pr(slug: string, n: number): Promise<PrInfo>;
  checks(slug: string, sha: string): Promise<Checks>;
  failedLogs(slug: string, runId: number, maxPerJob?: number): Promise<string>;
  /** The latest completed runs on main, newest first (the alert to Claude for a failed build or security check). */
  recentRuns?(slug: string): Promise<Array<{ id: number; name: string; conclusion: string }>>;
  merge(slug: string, n: number, method?: "squash", sha?: string): Promise<void>;
  close(slug: string, n: number): Promise<void>;
}

/** What the loop needs from KesherAI. */
export interface AutonomyDeps {
  /** The state file. */
  file: string;
  /** The alert to Claude (lead-alerts.ts): `on` is the settings switch; `send` puts one message in the lead channel. */
  alerts?: { on: () => boolean; send: (kind: string, text: string) => void };
  settings: () => Partial<AutonomySettings> | undefined;
  /** The inbox: its tasks, its project folder and paths, and the one CI fix. */
  inbox: {
    list(): Promise<InboxTaskView[]>;
    repoFolder(): string | undefined;
    ciFix(id: string, note: string): Promise<unknown>;
  };
  /** The inbox's allowed and forbidden paths (Settings › Task inbox). */
  paths: () => { allowedPaths: string[]; forbiddenPaths: string[] };
  /** The current or last self-work run (the local model), if any. */
  selfWork?: () => SelfWorkState | undefined;
  /**
   * Why the self-release must wait (update-guard.ts): an update was rolled back and no newer healthy version runs yet.
   * Undefined: it may go on.
   */
  releaseHold?: () => string | undefined;
  gh: AutonomyGitHub;
  /** Runs git (no shell; the remote commands get the GitHub token). */
  git: (cwd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;
  /** A cheap model (the local one first): the review pass and the release lines. Undefined when none answered. */
  ask?: (o: { system: string; prompt: string }) => Promise<string | undefined>;
  /**
   * The re-review pass's own model (a small one loaded on demand and unloaded by its idle timer, watchdog-model.ts), used
   * when `ask` has no loaded or free model. Undefined: only `ask`.
   */
  askOnDemand?: (o: { system: string; prompt: string }) => Promise<string | undefined>;
  /**
   * Whether a re-review pass may use a model now: false inside quiet hours, while a game runs or the light profile is on.
   * Absent: allowed (tests).
   */
  mayReview?: () => Promise<boolean>;
  notify: (n: { title: string; body: string; path: string }) => void;
  /** This computer's user name and home folder, for the leak guard. */
  me: { username?: string; home?: string };
  now?: () => number;
}

/** One finished piece of work that can become a PR. */
interface Candidate extends PrSource {
  key: string;
  branch: string;
  sha: string;
  size: "S" | "M" | "L";
  diff: string;
  /** The branch still has to be pushed (self-work). */
  push: boolean;
  /** An inbox task (it can go back once for a CI fix). */
  inbox: boolean;
  review?: "ok" | "doubtful" | "reject";
}

/** The loop. One instance per KesherAI; {@link tick} is called by the inbox's work loop (every few minutes). */
export class AutonomyLoop {
  private st?: State;
  private busy = false;

  private timer?: ReturnType<typeof setInterval>;

  /** @param d - What the loop needs from KesherAI (GitHub, git, the inbox, a cheap model, the notifier). */
  constructor(private readonly d: AutonomyDeps) {}

  /**
   * Ticks every `ms` while `on()` says so (build-inbox.ts); {@link stop} ends it when the server closes.
   *
   * @param ms - The gap between ticks.
   * @param on - Whether a tick runs now (the task inbox on and not paused).
   */
  start(ms: number, on: () => boolean): void {
    this.timer ??= setInterval(() => {
      if (on()) void this.tick().catch(() => undefined);
    }, ms);
    this.timer.unref?.();
  }

  /** Stops the ticks (the server closed: nothing may touch the data folder after that). */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private settings(): AutonomySettings {
    return autonomySettingsOf(this.d.settings());
  }

  private async load(): Promise<State> {
    if (this.st) return this.st;
    let saved: State | undefined;
    let there = true;
    try {
      const read = JSON.parse(await readFile(this.d.file, "utf8")) as State;
      if (Array.isArray(read?.prs)) saved = read;
    } catch (e) {
      there = (e as NodeJS.ErrnoException).code !== "ENOENT";
    }
    // The next save writes a new file: an unreadable one is kept beside it.
    if (!saved && there) {
      await rename(this.d.file, this.d.file.replace(/(\.json)?$/, `.broken-${this.now()}.json`)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      });
    }
    this.st ??= saved ?? { since: this.now(), prs: [], mergedSinceRelease: 0 };
    return this.st;
  }

  private async save(): Promise<void> {
    if (this.st) await writeFileSafe(this.d.file, JSON.stringify(this.st, null, 1));
  }

  private note(title: string, body: string): void {
    this.d.notify({ title: `${CODE_PREFIX} ${title}`.slice(0, 120), body: body.slice(0, 400), path: CODE_PATH });
  }

  /** The project and its GitHub "owner/repo", or why the loop cannot work. */
  private async where(): Promise<{ repo: string; slug: string } | { blocked: string }> {
    if (!this.d.gh.connected) return { blocked: "No GitHub account is connected (Settings › GitHub)." };
    const repo = this.d.inbox.repoFolder();
    if (!repo) return { blocked: "No project folder is chosen for the task inbox." };
    const url = await this.d.git(repo, ["remote", "get-url", "origin"]);
    const slug = url.code === 0 ? githubSlug(url.out) : undefined;
    return slug ? { repo, slug } : { blocked: "The project's origin is not a GitHub repository." };
  }

  /** The project's main branch (project-layout.ts). */
  private mainBranch(repo: string): Promise<string> {
    return detectMainBranch(this.d.git, repo);
  }

  /** The policy file as the last pass read it. */
  private policy?: AutomergePolicyView;

  /**
   * Reads `.kesher/automerge.yml` from the base branch (origin's first, then the local one), never from a PR's branch.
   *
   * @param repo - The project folder.
   * @returns The policy's view; undefined when the base branch has no such file.
   */
  private async readPolicy(repo: string): Promise<AutomergePolicyView | undefined> {
    const branch = await this.mainBranch(repo);
    for (const ref of [`origin/${branch}`, branch]) {
      const r = await this.d.git(repo, ["show", `${ref}:${AUTOMERGE_POLICY_FILE}`]).catch(() => ({ code: 1, out: "" }));
      if (r.code === 0) return readPolicyView(r.out);
    }
    return undefined;
  }

  /** The review list, the settings and the release state (GET /api/autonomy). */
  async view(): Promise<AutonomyView> {
    const st = await this.load();
    const w = await this.where().catch(() => ({ blocked: "The project could not be read." }));
    const policy = "blocked" in w ? undefined : await this.readPolicy(w.repo);
    return {
      settings: this.settings(),
      ...(policy ? { policy } : {}),
      ...("blocked" in w ? { blocked: w.blocked } : {}),
      prs: st.prs.slice(-60).reverse().map((p) => ({ ...p, ageDays: prAgeDays(p.openedAt, this.now()), ...(isStalePr(p, this.now()) ? { stale: true } : {}) })),
      mergedSinceRelease: st.mergedSinceRelease,
      ...(st.lastRelease ? { lastRelease: st.lastRelease } : {}),
      ...(st.plan ? { plan: st.plan } : {}),
      ...(st.releaseWatch ? { releaseWatch: st.releaseWatch } : {}),
      ...(this.d.releaseHold?.() ? { releaseHold: this.d.releaseHold()! } : {}),
    };
  }

  /**
   * One pass: open PRs for new work, follow open PRs (merge, send back, or keep for Roee), the daily note, the release.
   * Never runs twice at once; errors end the pass quietly (the next one tries again).
   */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const st = await this.load();
      const w = await this.where();
      if ("blocked" in w) return;
      // The repository's .kesher/automerge.yml (from the base branch) can only make the settings stricter.
      this.policy = await this.readPolicy(w.repo);
      const s = tightenSettings(this.settings(), this.policy);
      if (s.prs) await this.openNew(w, s, st);
      await this.follow(w, s, st);
      // After follow, so the CI it just read is current; an "ok" is merged by the next pass's follow.
      await this.reReview(w, s, st);
      this.dailyNote(st);
      this.realReadyNote(s, st);
      await this.watchRelease(w.slug, st);
      await this.watchRuns(w.slug);
      if (releaseDue(st.mergedSinceRelease, st.lastRelease?.at ?? st.since, s, this.now())) await this.release(w, s, st);
      else await this.refreshPlan(w, s, st);
      await this.save();
    } finally {
      this.busy = false;
    }
  }

  /** GitHub run ids already told to Claude (the first look only records what already failed: no flood after a restart). */
  private toldRuns?: Set<number>;

  /** Tells Claude once about each failed run on main (a release build or the security check), when the alert is on. */
  private async watchRuns(slug: string): Promise<void> {
    const a = this.d.alerts;
    if (!a || !this.d.gh.recentRuns) return;
    const runs = await this.d.gh.recentRuns(slug).catch(() => undefined);
    if (!runs) return;
    const first = !this.toldRuns;
    this.toldRuns ??= new Set();
    const msgs = failedRunAlerts(runs, this.toldRuns);
    if (!first && a.on()) for (const m of msgs) a.send(m.kind, m.text);
  }

  /** Finished work not yet in a PR (inbox tasks and the last self-work run), newest work only. */
  private async candidates(repo: string, st: State): Promise<Candidate[]> {
    const out: Candidate[] = [];
    for (const t of await this.d.inbox.list()) {
      if (t.kind === "research" || t.status !== "done" || !t.pushed || !t.headSha || !t.branch || (t.endedAt ?? 0) < st.since || !prPushAllowed(t.branch)) continue;
      if (st.prs.some((p) => p.taskId === t.id && p.branch === t.branch && p.sha === t.headSha)) continue;
      out.push({
        key: t.id, id: t.id, title: t.title, goal: t.goal, check: t.check, executor: t.runBy, checks: t.checks ?? [], files: t.files ?? [],
        branch: t.branch, sha: t.headSha, size: taskSize(t), diff: t.diff ?? "", push: false, inbox: true,
        ...(t.review ? { review: t.review.verdict } : {}),
      });
    }
    const sw = this.d.selfWork?.();
    if (sw && (sw.status === "done" || sw.status === "stopped" || sw.status === "blocked") && sw.items.some((i) => i.commit) && sw.startedAt >= st.since && prPushAllowed(sw.branch)) {
      const key = `self:${sw.id}`;
      const sha = (await this.d.git(repo, ["rev-parse", `refs/heads/${sw.branch}`])).out.trim();
      if (/^[0-9a-f]{40}$/.test(sha) && !st.prs.some((p) => p.taskId === key && p.sha === sha)) {
        const main = await this.mainBranch(repo);
        await this.d.git(repo, ["fetch", "--quiet", "origin", main]);
        const numstat = (await this.d.git(repo, ["diff", "--numstat", "--no-renames", `origin/${main}...${sw.branch}`])).out;
        const files = numstat.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
          const [a, r, ...p] = l.split("\t");
          return { path: p.join("\t"), added: Number(a) || 0, removed: Number(r) || 0 };
        });
        const diff = (await this.d.git(repo, ["diff", "--no-renames", `origin/${main}...${sw.branch}`])).out.slice(0, DIFF_MAX);
        const items = sw.items.filter((i) => i.commit).map((i) => i.text);
        out.push({
          key, id: key, title: items.length === 1 ? items[0]! : `Self-work: ${items.length} items`, goal: [sw.goal, "", ...items.map((i) => `- ${i}`)].join("\n"), check: sw.check,
          executor: "local", checks: [{ name: "self-work check after every item", ok: true, note: sw.check || "the project's checks" }], files,
          branch: sw.branch, sha, size: files.length <= 3 ? "S" : "M", diff, push: true, inbox: false,
        });
      }
    }
    return out;
  }

  /** The second review pass on the diff (the cheap reviewer); undefined when no model answered. */
  private async reviewPass(c: Candidate): Promise<ReviewVerdict | undefined> {
    if (!this.d.ask || !c.diff) return undefined;
    const p = reviewPrompt({ goal: `${c.title}\n${c.goal}`, allowedPaths: this.d.paths().allowedPaths, diff: c.diff });
    const text = await this.d.ask(p).catch(() => undefined);
    return text ? parseReview(text) : undefined;
  }

  /**
   * The re-review of a PR the first pass could not judge: its diff is read from its branch, then the usual cheap reviewer
   * is asked and, when none is loaded or free, the on-demand small model.
   *
   * @returns The verdict, or undefined when nothing answered (or the branch moved since the PR was read).
   */
  private async reviewAgain(repo: string, p: AutonomyPr, goal: string): Promise<ReviewVerdict | undefined> {
    if ((!this.d.ask && !this.d.askOnDemand) || !prPushAllowed(p.branch)) return undefined;
    const git = (args: string[]) => this.d.git(repo, args, 2 * 60_000);
    if ((await git(["fetch", "--quiet", "origin", `refs/heads/${p.branch}`])).code !== 0) return undefined;
    if ((await git(["rev-parse", "FETCH_HEAD"])).out.trim() !== p.sha) return undefined;
    const main = await this.mainBranch(repo);
    await git(["fetch", "--quiet", "origin", main]);
    const diff = (await git(["diff", `origin/${main}...${p.sha}`])).out;
    // A diff too long to show whole gets no verdict.
    if (diff.length >= DIFF_MAX - 1 || !diff.trim()) return undefined;
    const q = reviewPrompt({ goal: `${p.title}\n${goal}`, allowedPaths: this.d.paths().allowedPaths, diff });
    const text = (await this.d.ask?.(q).catch(() => undefined)) ?? (await this.d.askOnDemand?.(q).catch(() => undefined));
    return text ? parseReview(text) : undefined;
  }

  /**
   * Asks the reviewer again for PRs that wait only because no reviewer answered (the models are closed at night, so the
   * pass at open time often got nothing). Gated by `mayReview` (hours, games, light profile), at most
   * {@link REVIEWS_PER_TICK} per tick, with a backoff and a cap of tries per PR. "ok" puts the PR back to "watching", so
   * the normal path merges it (CI is read again there); anything else stays for Roee with the reviewer's one-line reason.
   */
  private async reReview(w: { repo: string; slug: string }, s: AutonomySettings, st: State): Promise<void> {
    const now = this.now();
    const due = st.prs.filter((p) => reReviewDue(p, s, now)).slice(0, REVIEWS_PER_TICK);
    if (!due.length || !(await (this.d.mayReview?.() ?? Promise.resolve(true)).catch(() => false))) return;
    const tasks = await this.d.inbox.list().catch(() => [] as InboxTaskView[]);
    for (const p of due) {
      const v = await this.reviewAgain(w.repo, p, tasks.find((t) => t.id === p.taskId)?.goal ?? "");
      if (!v) {
        p.reviewTries = (p.reviewTries ?? 0) + 1;
        p.nextReviewAt = nextReviewAt(p.reviewTries, now);
        continue;
      }
      p.review = { verdict: v.verdict, ...(v.reasons[0] ? { reason: v.reasons[0].slice(0, 160) } : {}), at: now };
      if (v.verdict === "ok") {
        p.why = [];
        p.stage = "watching";
      } else p.why = [reviewWhyLine(v)];
    }
  }

  private async openNew(w: { repo: string; slug: string }, s: AutonomySettings, st: State): Promise<void> {
    for (const c of await this.candidates(w.repo, st)) {
      // A CI fix that pushed to the same branch: the PR follows the new commit, judged again below.
      const same = st.prs.find((p) => p.taskId === c.key && p.branch === c.branch && (p.stage === "fixing" || p.stage === "watching" || p.moved));
      const paths = this.d.paths();
      // The repository's policy (or its defaults without a file): protected paths, allowed paths, no deleted tests.
      const gone = new Set(deletedFromDiff(c.diff));
      const base = same ? AUTO_MERGE_BRANCH : await this.mainBranch(w.repo);
      const policy = [...policyWhy(c.files.map((f) => ({ ...f, deleted: gone.has(f.path) })), this.policy), ...(base === AUTO_MERGE_BRANCH ? [] : [OTHER_BRANCH_WHY])];
      let why = [...autoMergeWhy({ ...c, ...paths, checksOk: c.checks.every((k) => k.ok), review: "ok" }, s), ...policy];
      // What the path rules and the reviewer cannot read in full never merges by itself.
      if (!why.length) {
        // git writes a rename as `a => b` and quotes unusual names.
        if (c.files.some((f) => f.path.includes(" => ") || f.path.startsWith('"'))) why.push("a renamed file or an unusual file name");
        if (!c.files.length) why.push("no list of changed files");
        if (c.diff.length >= DIFF_MAX - 1) why.push("the change is too large to check as a whole");
      }
      if (same) {
        // A reviewed entry is judged again: that review was of another commit, so the re-review reads this one.
        const reviewed = !!same.review || !!same.moved;
        if (reviewed && !why.length) why.push("no review");
        Object.assign(same, { sha: c.sha, ci: "pending", stage: reviewed ? "needs-roee" : "watching", size: c.size, files: c.files.length, lines: linesOf(c.files), ...(reviewed ? { why } : {}) });
        if (reviewed) {
          delete same.review;
          delete same.reviewTries;
          delete same.nextReviewAt;
          delete same.moved;
        }
        continue;
      }
      // The second review pass runs only when everything else allows an automatic merge (it costs a model turn).
      let verdict: ReviewVerdict | undefined;
      if (!why.length) {
        verdict = await this.reviewPass(c);
        why = [...autoMergeWhy({ size: c.size, files: c.files, ...paths, checksOk: true, ...(verdict ? { review: verdict.verdict } : {}) }, s), ...policy];
        // The reviewer's one-line reason replaces the bare verdict.
        if (verdict && verdict.verdict !== "ok") why = [reviewWhyLine(verdict)];
      }
      if (c.push) {
        const r = await this.d.git(w.repo, ["push", "--no-verify", "origin", `refs/heads/${c.branch}:refs/heads/${c.branch}`]);
        if (r.code !== 0) continue;
      }
      const { title, body } = prText(c, why, this.d.me);
      const pr = (await this.d.gh.prFor(w.slug, c.branch).then((p) => (p?.state === "open" ? p : undefined))) ?? (await this.d.gh.createPr(w.slug, { head: c.branch, base, title, body }));
      // A CI fix on a new branch replaces the old PR (closed, its fix count carried on).
      const old = st.prs.find((p) => p.taskId === c.key && p.stage === "fixing");
      if (old) {
        await this.d.gh.close(w.slug, old.number).catch(() => undefined);
        Object.assign(old, { stage: "closed", endedAt: this.now() });
      }
      st.prs.push({ taskId: c.key, number: pr.number, url: pr.url, title, branch: c.branch, sha: c.sha, executor: c.executor, size: c.size, files: c.files.length, lines: linesOf(c.files), ci: "pending", stage: why.length ? "needs-roee" : "watching", why, fixes: old?.fixes ?? 0, openedAt: this.now(), ...(verdict ? { review: { verdict: verdict.verdict, ...(verdict.reasons[0] ? { reason: verdict.reasons[0].slice(0, 160) } : {}), at: this.now() } } : {}) });
      st.prs = st.prs.slice(-200);
    }
  }

  /** Follows every open PR: CI, merge, a CI fix, or "Needs Roee"; picks up what was merged or closed on GitHub. */
  private async follow(w: { repo: string; slug: string }, s: AutonomySettings, st: State): Promise<void> {
    for (const p of st.prs) {
      if (p.stage === "merged" || p.stage === "closed" || p.stage === "fixing") continue;
      const info = await this.d.gh.pr(w.slug, p.number).catch(() => undefined);
      if (info && info.state !== "open") {
        Object.assign(p, { stage: info.state === "merged" ? "merged" : "closed", endedAt: this.now() });
        if (info.state === "merged") {
          st.mergedSinceRelease++;
          void folderRegistry()?.merged(p.branch);
        }
        continue;
      }
      if (info?.sha && info.sha !== p.sha) {
        // Whatever may still merge by itself was judged at another commit.
        if ((p.stage === "watching" && p.review) || onlyReviewMissing(p.why)) Object.assign(p, { stage: "needs-roee", moved: true, why: ["the branch changed after it was checked"] });
        else p.sha = info.sha;
      }
      const checks = await this.d.gh.checks(w.slug, p.sha).catch(() => undefined);
      if (!checks) continue;
      p.ci = checks.state;
      // A CI fix that was pushed and failed again, while its new commit waits for a review.
      if (p.stage === "needs-roee" && checks.state === "failure" && p.fixes > 0 && onlyReviewMissing(p.why)) p.why = ["CI failed again after one fix"];
      if (p.stage !== "watching") continue;
      if (checks.state === "success") {
        // Merge only what is still allowed now (the settings may have changed since it opened).
        const other = (await this.mainBranch(w.repo)) !== AUTO_MERGE_BRANCH;
        if (other || !s.autoMerge || p.size !== "S" || p.files > s.maxFiles || p.lines > s.maxLines) {
          p.stage = "needs-roee";
          p.why = [...p.why, other ? OTHER_BRANCH_WHY : "the auto-merge settings changed"];
          continue;
        }
        try {
          await this.d.gh.merge(w.slug, p.number, "squash", p.sha);
          Object.assign(p, { stage: "merged", endedAt: this.now() });
          st.mergedSinceRelease++;
          void folderRegistry()?.merged(p.branch);
        } catch (e) {
          p.stage = "needs-roee";
          p.why = [...p.why, `the merge failed: ${(e as Error).message.slice(0, 120)}`];
        }
      } else if (checks.state === "failure") {
        const inbox = !p.taskId.startsWith("self:");
        if (inbox && p.fixes < 1) {
          const run = checks.runs.find((r) => r.conclusion && !["success", "skipped", "neutral"].includes(r.conclusion));
          const log = run ? await this.d.gh.failedLogs(w.slug, run.id, 3000).catch(() => "") : "";
          try {
            await this.d.inbox.ciFix(p.taskId, redactLeaks(log || "(the failing log could not be read)", this.d.me).text);
            p.fixes++;
            p.stage = "fixing";
            continue;
          } catch {
            // The executor cannot take it: Roee decides.
          }
        }
        p.stage = "needs-roee";
        p.why = [...p.why, p.fixes ? "CI failed again after one fix" : "CI failed"];
      }
    }
    // A fix run that did not finish: Roee decides.
    const tasks = st.prs.some((p) => p.stage === "fixing") ? await this.d.inbox.list() : [];
    for (const p of st.prs.filter((x) => x.stage === "fixing")) {
      const t = tasks.find((x) => x.id === p.taskId);
      if (t && (t.status === "failed" || t.status === "partial" || t.status === "skipped" || t.status === "declined")) {
        p.stage = "needs-roee";
        p.why = [...p.why, `the CI fix run ended ${t.status}`];
      }
    }
  }

  /** "N PRs wait for you": at most once a day, or sooner when the count grows. */
  private dailyNote(st: State): void {
    const n = st.prs.filter((p) => p.stage === "needs-roee").length;
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (!n) {
      st.noteCount = 0;
      return;
    }
    if (st.noteDay === today && n <= (st.noteCount ?? 0)) return;
    st.noteDay = today;
    st.noteCount = n;
    this.note(n === 1 ? "בקשת מיזוג אחת מחכה לך / 1 PR waits for you" : `${n} בקשות מיזוג מחכות לך / ${n} PRs wait for you`, "Tap to Merge or Close them from here: no GitHub sign-in needed.");
  }

  /**
   * Once enough PRs merged cleanly while the release is a dry run, tells Roee's phone and Claude's lead channel that
   * the self-release can be switched to real. Nothing is switched here.
   */
  private realReadyNote(s: AutonomySettings, st: State): void {
    if (s.release !== "dry-run") {
      st.realReadyNoted = false;
      return;
    }
    if (st.realReadyNoted || !readyForRealRelease(st.prs, s.release)) return;
    st.realReadyNoted = true;
    const n = cleanMerges(st.prs).length;
    const body = `${n} PRs merged cleanly (green CI, no fix run). Switch the self-release from dry run to real in Settings › Task inbox › Autonomy.`;
    this.note(`השחרור העצמי מוכן לגרסה אמיתית / Self-release ready to go real`, body);
    const a = this.d.alerts;
    if (a?.on()) a.send("release-ready", `Self-release ready to go real: ${body}`);
  }

  /**
   * Merge or Close from the review list (the phone's one tap, through the hub like every other page).
   *
   * @param n - The PR's number (one the loop opened).
   * @param action - "merge" (squash) or "close".
   */
  async act(n: number, action: "merge" | "close"): Promise<AutonomyPr> {
    const st = await this.load();
    const p = st.prs.find((x) => x.number === n && (x.stage === "needs-roee" || x.stage === "watching" || x.stage === "fixing"));
    if (!p) throw Object.assign(new Error("No such open PR in the list."), { code: 404 });
    const w = await this.where();
    if ("blocked" in w) throw Object.assign(new Error(w.blocked), { code: 409 });
    if (action === "merge") {
      await this.d.gh.merge(w.slug, n, "squash");
      st.mergedSinceRelease++;
      void folderRegistry()?.merged(p.branch);
    } else await this.d.gh.close(w.slug, n);
    Object.assign(p, { stage: action === "merge" ? "merged" : "closed", endedAt: this.now() });
    await this.save();
    return p;
  }

  /** After a real release: tells when the Release workflow on the release commit ends. */
  private async watchRelease(slug: string, st: State): Promise<void> {
    const rw = st.releaseWatch;
    if (!rw || rw.state !== "pending") return;
    const checks = await this.d.gh.checks(slug, rw.sha).catch(() => undefined);
    const run = checks?.runs.find((r) => /^release$/i.test(r.name));
    if (!run || run.status !== "completed") return;
    rw.state = run.conclusion === "success" ? "success" : "failure";
    this.note(rw.state === "success" ? `גרסה ${rw.version} מוכנה / ${rw.version} is out` : `הבנייה של ${rw.version} נכשלה / ${rw.version} failed to build`, rw.state === "success" ? "The Release workflow finished; installed copies update from it." : `The Release workflow failed: ${run.url}`);
  }

  /**
   * What a release of the current `main` would carry: the version is read from the repo's own package.json on
   * `origin/main` (never from a stored plan), and the PRs are those merged since the last release (the loop's own, or one
   * made some other way: see {@link releaseBaseline}).
   *
   * @returns Undefined when main could not be fetched.
   */
  private async planFacts(w: { repo: string; slug: string }, st: State): Promise<{ sha: string; ci: ReleasePlan["mainCi"]; from: string; version: string; prs: Array<{ number: number; title: string }> } | undefined> {
    const git = (args: string[]) => this.d.git(w.repo, args, 5 * 60_000);
    const main = await this.mainBranch(w.repo);
    if ((await git(["fetch", "--quiet", "origin", main])).code !== 0) return undefined;
    const sha = (await git(["rev-parse", `origin/${main}`])).out.trim();
    const ci = (await this.d.gh.checks(w.slug, sha).catch(() => undefined))?.state;
    const from = (JSON.parse((await git(["show", `origin/${main}:package.json`])).out || "{}") as { version?: string }).version ?? "";
    const version = bumpVersion(from);
    const at = Number((await git(["log", "-1", "--format=%ct", `origin/${main}`, "--", "package.json"])).out.trim()) * 1000;
    const since = releaseBaseline({ ...(st.lastRelease ? { lastRelease: st.lastRelease } : {}), since: st.since, mainVersion: from, ...(at > 0 ? { versionCommitAt: at } : {}) });
    const prs = st.prs.filter((p) => p.stage === "merged" && (p.endedAt ?? 0) >= since).map((p) => ({ number: p.number, title: p.title }));
    return { sha, ci: ci ?? "none", from, version, prs };
  }

  /** The dry-run plan for {@link planFacts} (the release lines come from the cheap model when it answers). */
  private async buildPlan(f: { ci: ReleasePlan["mainCi"]; from: string; version: string; prs: Array<{ number: number; title: string }> }): Promise<ReleasePlan> {
    const said = this.d.ask ? await this.d.ask(releaseNotesPrompt(f.prs.map((p) => p.title))).catch(() => undefined) : undefined;
    const message = redactLeaks(releaseMessage(f.version, f.prs, said), this.d.me).text;
    return { at: this.now(), from: f.from, version: f.version, message, prs: f.prs.map((p) => p.number), result: "dry-run", ...(f.ci ? { mainCi: f.ci } : {}) };
  }

  /**
   * While the release is a dry run, keeps its shown plan current: at most every 30 minutes main is compared with the
   * plan, and a plan made for an older version or a different set of PRs is made again (no note, nothing pushed).
   */
  private async refreshPlan(w: { repo: string; slug: string }, s: AutonomySettings, st: State): Promise<void> {
    if (s.release !== "dry-run" || st.plan?.result !== "dry-run" || this.now() - (st.planCheckedAt ?? 0) < 30 * 60_000) return;
    st.planCheckedAt = this.now();
    const f = await this.planFacts(w, st);
    if (!f || (st.plan.from === f.from && st.plan.prs.join() === f.prs.map((p) => p.number).join())) return;
    st.plan = await this.buildPlan(f);
  }

  /**
   * "Plan now": makes the release plan again for the current `main` (its version, CI and merged PRs) and keeps it as the
   * shown plan. Whatever the release setting is, it never publishes: nothing is pushed.
   *
   * @throws With code 409 when a pass is running, the loop is blocked or main cannot be read.
   */
  async planNow(): Promise<ReleasePlan> {
    if (this.busy) throw Object.assign(new Error("The loop is in the middle of a pass; try again in a minute."), { code: 409 });
    this.busy = true;
    try {
      const st = await this.load();
      const w = await this.where();
      if ("blocked" in w) throw Object.assign(new Error(w.blocked), { code: 409 });
      const f = await this.planFacts(w, st);
      if (!f) throw Object.assign(new Error("Could not read the current main from GitHub."), { code: 409 });
      st.plan = await this.buildPlan(f);
      st.planCheckedAt = this.now();
      await this.save();
      return st.plan;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Closes every stale PR (open more than 14 days with failed CI) in one go. Only called from Roee's tap
   * (`POST /api/autonomy/stale/close`); the loop never closes anything by itself.
   *
   * @returns How many were closed, and how many GitHub refused.
   */
  async closeStale(): Promise<{ closed: number; failed: number }> {
    const st = await this.load();
    const w = await this.where();
    if ("blocked" in w) throw Object.assign(new Error(w.blocked), { code: 409 });
    let closed = 0;
    let failed = 0;
    for (const p of st.prs.filter((x) => isStalePr(x, this.now()))) {
      try {
        await this.d.gh.close(w.slug, p.number);
        Object.assign(p, { stage: "closed", endedAt: this.now() });
        closed++;
      } catch {
        failed++;
      }
    }
    await this.save();
    return { closed, failed };
  }

  /**
   * The self-release: CI on main must be green; bump the 6 versions, write the release commit, push main (never forced),
   * force-update `release`. In dry-run mode it only writes the plan (once per set of merged PRs).
   */
  private async release(w: { repo: string; slug: string }, s: AutonomySettings, st: State): Promise<void> {
    // A rolled-back update pauses the self-release until a newer version runs well (autonomy loop 4/5).
    const hold = this.d.releaseHold?.();
    if (hold) {
      if (st.held !== hold) this.note("השחרור העצמי מושהה / Self-release paused", hold);
      st.held = hold;
      return;
    }
    delete st.held;
    // The self-release pushes: only from the branch it always pushed.
    if ((await this.mainBranch(w.repo)) !== AUTO_MERGE_BRANCH) return;
    const git = (args: string[], cwd = w.repo) => this.d.git(cwd, args, 5 * 60_000);
    const facts = await this.planFacts(w, st);
    if (!facts || facts.ci !== "success") return;
    const { sha, from, version, prs } = facts;
    if (s.release === "dry-run" && st.plan?.result === "dry-run" && st.plan.from === from && st.plan.version === version && st.plan.prs.join() === prs.map((p) => p.number).join()) return;
    const plan = await this.buildPlan(facts);
    if (s.release === "dry-run") {
      st.plan = plan;
      this.note(`גרסה ${version} מוכנה ליציאה (ניסיון) / ${version} would be released (dry run)`, `${prs.length} merged PR${prs.length === 1 ? "" : "s"}. Dry run: nothing was pushed. Turn the self-release on in Settings › Task inbox › Autonomy.`);
      return;
    }
    const dir = await mkdtemp(join(tmpdir(), "kesher-release-"));
    try {
      if ((await git(["worktree", "add", "--detach", dir, sha])).code !== 0) throw new Error("could not make the release copy");
      for (const f of VERSION_FILES) {
        const file = join(dir, ...f.split("/"));
        const text = await readFile(file, "utf8");
        const own = FOLLOW_VERSION_FILES.has(f) ? /"version"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? from : from;
        await writeFile(file, setVersion(text, own, version));
      }
      if ((await git(["add", "--", ...VERSION_FILES], dir)).code !== 0) throw new Error("git add failed");
      if ((await git(["commit", "--quiet", "--no-verify", "-m", plan.message], dir)).code !== 0) throw new Error("git commit failed");
      const head = (await git(["rev-parse", "HEAD"], dir)).out.trim();
      // main: a plain push (refused if main moved on; the next pass tries again from the new main).
      const main = await git(["push", "--no-verify", "origin", `HEAD:refs/heads/${AUTO_MERGE_BRANCH}`], dir);
      if (main.code !== 0) throw new Error(`push to main refused: ${main.out.slice(0, 160)}`);
      // release: the only branch that may be force-pushed (the project's release recipe).
      const rel = await git(["push", "--no-verify", "--force", "origin", "HEAD:refs/heads/release"], dir);
      if (rel.code !== 0) throw new Error(`push to release failed: ${rel.out.slice(0, 160)}`);
      st.plan = { ...plan, result: "pushed" };
      st.lastRelease = { at: this.now(), version };
      st.mergedSinceRelease = 0;
      st.releaseWatch = { sha: head, version, state: "pending" };
      this.note(`גרסה ${version} נבנית ב-GitHub / ${version} is building`, `${prs.length} merged PR${prs.length === 1 ? "" : "s"}. You hear again when the build ends.`);
    } catch (e) {
      st.plan = { ...plan, result: "failed", note: redactLeaks((e as Error).message, this.d.me).text.slice(0, 300) };
      this.note(`הגרסה לא יצאה / The release did not go out`, st.plan.note ?? "");
    } finally {
      // Long-path safe and never through a junction (session-worktrees.ts); then git forgets the copy.
      await removeFolder(dir);
      await git(["worktree", "prune"]).catch(() => undefined);
    }
  }
}
