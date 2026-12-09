import {
  activeDecision,
  hasReview,
  parseUnifiedDiff,
  REVIEW_LIMITS,
  reviewActions,
  type InboxTaskView,
  type OwnerReview,
  type ReviewDecision,
  type TaskReview,
} from "@kesher/shared";
import { redactReport } from "./inbox-policy.js";
import { validBranchName } from "./task-inbox.js";

/**
 * The review pane's core (WORK_LIST 04): reads what an agent changed (its branch against its base) and turns the
 * owner's answer into a state change. git runs with argument arrays and no shell, on commits that were resolved first,
 * so a branch name can never become an option. Nothing in the answer shows a personal path or the user name.
 */

/** Runs git in a folder (the inbox's `git`: the argument list starts with the git command, never a shell line). */
export type ReviewGit = (cwd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;

const SHA = /^[0-9a-f]{7,40}$/;

/**
 * The commit a ref name points to, or undefined (missing, or a name that is not a plain ref).
 *
 * @param git - Runs git.
 * @param repo - The project folder.
 * @param ref - A full ref (`refs/...`) or a commit id.
 */
async function commitOf(git: ReviewGit, repo: string, ref: string): Promise<string | undefined> {
  if (!SHA.test(ref) && !(ref.startsWith("refs/") && validBranchName(ref))) return undefined;
  const r = await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const out = r.out.trim();
  return r.code === 0 && SHA.test(out) ? out : undefined;
}

/** The first of the refs that resolves to a commit. */
async function firstCommit(git: ReviewGit, repo: string, refs: string[]): Promise<string | undefined> {
  for (const ref of refs) {
    const c = await commitOf(git, repo, ref);
    if (c) return c;
  }
  return undefined;
}

/**
 * What the owner sees for a task: the files and the diff of its branch against its base, capped by
 * {@link REVIEW_LIMITS}. Reads the branch with git when it is there (pushed or local); else the diff KesherAI stored
 * when the run ended (`source: "stored"`, already cut to about 60 KB).
 *
 * @param git - Runs git.
 * @param repo - The project folder (undefined: only the stored diff).
 * @param t - The task.
 * @param me - This computer's user name and home folder, scrubbed from every text.
 * @param openPr - The number of the task's open pull request, if it has one.
 */
export async function readReview(git: ReviewGit, repo: string | undefined, t: InboxTaskView, me: { username?: string; home?: string } = {}, openPr?: number): Promise<TaskReview> {
  const scrub = (s: string) => redactReport(s, me).text;
  let text = "";
  let source: TaskReview["source"] = "stored";
  let base = t.base;
  if (repo && t.branch && validBranchName(t.branch)) {
    const head = await firstCommit(git, repo, t.pushed ? [`refs/remotes/origin/${t.branch}`, `refs/heads/${t.branch}`] : [`refs/heads/${t.branch}`, `refs/remotes/origin/${t.branch}`]);
    const from = await firstCommit(git, repo, [...(t.baseSha ? [t.baseSha] : []), ...(validBranchName(t.base) ? [`refs/remotes/${t.base}`, `refs/heads/${t.base}`] : []), ...(SHA.test(t.base) ? [t.base] : [])]);
    if (head && from) {
      const r = await git(repo, ["-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", `${from}...${head}`, "--"], 60_000);
      if (r.code === 0) {
        text = r.out;
        source = "git";
        base = SHA.test(t.base) ? t.base.slice(0, 12) : t.base;
      }
    }
  }
  if (source === "stored") text = t.diff ?? "";
  const parsed = parseUnifiedDiff(text);
  // A stored diff cut at 60 KB may have lost files: the task's own file list says how many there were.
  const totalFiles = Math.max(parsed.totalFiles, source === "stored" ? t.files?.length ?? 0 : 0);
  const files = parsed.files.map((f) => ({ ...f, path: scrub(f.path), ...(f.oldPath ? { oldPath: scrub(f.oldPath) } : {}), ...(f.patch ? { patch: scrub(f.patch) } : {}) }));
  const decision = activeDecision(t);
  return {
    id: t.id,
    title: scrub(t.title),
    branch: t.branch,
    base: scrub(base),
    files,
    totalFiles,
    truncated: parsed.truncated || totalFiles > files.length,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    source,
    ...(decision ? { decision } : {}),
    actions: reviewActions(t),
    ...(openPr ? { prNumber: openPr } : {}),
  };
}

/** A refusal with an HTTP-style code (the routes turn it into the answer's status). */
function refuse(message: string, code: number): Error {
  return Object.assign(new Error(message), { code });
}

/** The cleaned "ask for changes" note: control characters out (new lines stay), cut, never empty. */
export function cleanChangeNote(raw: unknown, me: { username?: string; home?: string } = {}): string {
  const text = typeof raw === "string" ? raw.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : " ")).trim() : "";
  if (!text) throw refuse("Write what to change.", 400);
  return redactReport(text.slice(0, REVIEW_LIMITS.noteChars), me).text;
}

/** Why a decision cannot be made now (undefined: it can). */
export function decisionRefusal(t: InboxTaskView, decision: ReviewDecision): string | undefined {
  const open = reviewActions(t);
  const ok = decision === "approved" ? open.approve : decision === "rejected" ? open.reject : open.changes;
  if (ok) return undefined;
  if (!hasReview(t)) return "This task has no finished work to review.";
  if (activeDecision(t)) return "You already answered for this run.";
  if (decision === "approved") return "Only finished work can be approved.";
  if (decision === "changes") return "The work is not on a branch yet, so there is nothing to continue from.";
  return "This task cannot be rejected now.";
}

/**
 * The state change of an answer, applied to the task (no git, no merge: the caller did those first).
 * - approved: marks it; the task stays `done`.
 * - rejected: the task becomes `declined` ("kept for N days": the branch is not touched), and the note says so.
 * - changes: the caller put the task back in the queue with the note as its handoff; this records the answer.
 *
 * @param t - The task (changed in place).
 * @param decision - The answer.
 * @param by - Who answered (this computer or a paired phone's id).
 * @param now - The time (ms).
 * @param o.note - The "ask for changes" note (already cleaned).
 * @param o.prNumber - The pull request merged or closed with the answer.
 * @param o.keepDays - How long a rejected branch is kept.
 * @returns What was stored on the task.
 */
export function applyDecision(t: InboxTaskView, decision: ReviewDecision, by: string, now: number, o: { note?: string; prNumber?: number; keepDays?: number } = {}): OwnerReview {
  const keepUntil = decision === "rejected" ? now + (o.keepDays ?? REVIEW_LIMITS.keepDays) * 86_400_000 : undefined;
  const review: OwnerReview = { decision, at: now, by, ...(o.note ? { note: o.note } : {}), ...(o.prNumber ? { prNumber: o.prNumber } : {}), ...(keepUntil ? { keepUntil } : {}) };
  t.ownerReview = review;
  if (decision === "rejected") {
    t.status = "declined";
    t.endedAt = now;
    t.note = `Rejected by you after review. The branch ${t.branch} is kept for ${o.keepDays ?? REVIEW_LIMITS.keepDays} days.`;
  } else if (decision === "approved") {
    t.note = o.prNumber ? `Approved by you; pull request #${o.prNumber} merged.` : "Approved by you. No pull request is open for it, so nothing was merged: merge the branch when you are ready.";
  }
  return review;
}

/**
 * Whether a rejected task's kept branch may be deleted now (the keep days are over).
 *
 * @param t - The task.
 * @param now - The time (ms).
 */
export function keepExpired(t: Pick<InboxTaskView, "ownerReview">, now: number): boolean {
  const r = t.ownerReview;
  return r?.decision === "rejected" && !!r.keepUntil && now >= r.keepUntil;
}
