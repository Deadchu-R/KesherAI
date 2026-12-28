/**
 * A task whose work folder is gone, and a task whose work is already on main (28.12: r-20261220-15 waited for the owner
 * although its report was merged). Also the check made before a run's folder is removed. When git cannot answer, the
 * answer here is always the careful one: keep the folder, leave the task as it is.
 */
import { existsSync } from "node:fs";
import type { InboxTaskView } from "@kesher/shared";
import { OWNER_HELD, validTaskId } from "./task-inbox.js";

type Git = (cwd: string, args: string[]) => Promise<{ code: number; out: string }>;

const MAIN = "refs/remotes/origin/main";
const SHA = /^[0-9a-f]{40}$/;

// The folder itself is what is gone: "the worktree is missing the model file" and "remove the worktree" do not count.
const GONE = /(?:work(?:ing)?[ -]?(?:folder|tree|directory)|worktree)(?:\s*\(?`[^`]*`\)?|\s+\(?\S*[\\/]\S*)?\s+(?:(?:is|was|has been|had been)\s+(?:gone|missing|deleted|removed)(?!\s+(?:the|an?)\b)|no longer (?:exists|there|present)|does(?:n't| not) exist|(?:has )?disappeared)|תיקיית העבודה\s+(?:נעלמה|נמחקה|איננה|אינה קיימת|לא קיימת)/i;
/** Needs only a person can give: with one of these beside it, the task still waits. */
const PERSON = /\b(?:install|download|internet|network access|sign.?in|log.?in|password|token|secret|key|licen[cs]e|approv\w*|allow|permission|confirm|decide|choose)\b/i;

/**
 * Whether a task waits for the owner only because a run found its work folder gone.
 *
 * @param note - The task's note ({@link OWNER_HELD}, then `Needed: …`).
 */
export function waitsForGoneFolder(note: string | undefined): boolean {
  if (!note?.includes(OWNER_HELD)) return false;
  const need = note.slice(note.indexOf("Needed: ") + 8);
  return note.includes("Needed: ") && GONE.test(need) && !PERSON.test(need);
}

/**
 * Whether a run's folder may go: nothing uncommitted in it, and its commits are on a remote or it added none to `base`.
 * A folder that is already gone has nothing to keep.
 *
 * @param git - Runs git.
 * @param worktree - The run's folder.
 * @param base - What the run started from.
 */
export async function safeToDrop(git: Git, worktree: string, base: string): Promise<boolean> {
  if (!existsSync(worktree)) return true;
  const status = await git(worktree, ["status", "--porcelain"]);
  if (status.code !== 0 || status.out.trim()) return false;
  const remote = await git(worktree, ["branch", "-r", "--contains", "HEAD"]);
  if (remote.code === 0 && remote.out.trim()) return true;
  return (await git(worktree, ["merge-base", "--is-ancestor", "HEAD", base])).code === 0;
}

/** Whether a commit is on origin/main. False when there is no origin/main or git cannot say. */
async function onMain(git: Git, repo: string, sha: string): Promise<boolean> {
  const main = await git(repo, ["rev-parse", "--verify", "--quiet", MAIN]);
  if (main.code !== 0 || !SHA.test(main.out.trim())) return false;
  return (await git(repo, ["merge-base", "--is-ancestor", sha, MAIN])).code === 0;
}

/** The merge commit on origin/main that names the task (`Merge <id> …`), when someone merged it by hand. */
async function mergedByName(git: Git, repo: string, id: string): Promise<string | undefined> {
  const r = await git(repo, ["log", MAIN, "--merges", "-n", "1", "--format=%H", "-E", `--grep=^Merge ${id}($|[ :(])`]);
  const sha = r.out.trim();
  return r.code === 0 && SHA.test(sha) ? sha : undefined;
}

/** The task's run branches on origin (`<lane>/<id>-…`), the newest commit first. */
async function pushedBranches(git: Git, repo: string, id: string): Promise<Array<{ branch: string; sha: string }>> {
  const r = await git(repo, ["for-each-ref", "--sort=-committerdate", "--format=%(objectname) %(refname)", "refs/remotes/origin/"]);
  if (r.code !== 0) return [];
  return r.out.split(/\r?\n/).flatMap((line) => {
    const [sha = "", ref = ""] = line.trim().split(" ");
    const branch = ref.replace(/^refs\/remotes\/origin\//, "");
    const [lane, name, more] = branch.split("/");
    const ours = !more && lane !== "rejected" && lane !== "wip" && name?.startsWith(`${id}-`);
    return ours && SHA.test(sha) ? [{ branch, sha }] : [];
  });
}

/** What {@link settleTask} did: `closed` (the work is on main) or `continue` (waiting again, from its pushed branch). */
export type Settled = "closed" | "continue";

/**
 * Settles an ended task (failed or partial) without the owner when git shows there is nothing to ask:
 * - its last pushed commit is on main: closed;
 * - it waits only because its work folder is gone: closed when main has its merge (or all its pushed branches), else
 *   waiting again from its newest pushed branch, once. With no pushed branch it keeps waiting for the owner.
 * A task held for anything else, or with changes that were never pushed, keeps waiting. The task is changed in place; the caller saves it.
 *
 * @param t - The task.
 * @param git - Runs git.
 * @param repo - The project (fetched).
 * @param now - The time (ms).
 */
export async function settleTask(t: InboxTaskView, git: Git, repo: string, now = Date.now()): Promise<Settled | undefined> {
  if ((t.status !== "failed" && t.status !== "partial") || t.standing || !validTaskId(t.id)) return undefined;
  const gone = waitsForGoneFolder(t.note);
  if (!gone && t.note?.includes(OWNER_HELD)) return undefined;
  const close = (where: string): Settled => {
    Object.assign(t, { status: "done", merged: where, resultWritten: false, note: "The work is already on main, so the task is closed. / העבודה כבר ב-main, ולכן המשימה נסגרה." });
    delete t.handoff;
    return "closed";
  };
  if (t.headSha && SHA.test(t.headSha) && (await onMain(git, repo, t.headSha))) return close(t.headSha.slice(0, 12));
  // Changes that were never pushed (blocked, or the push failed) may exist only here: the owner looks.
  if (!gone || (t.files?.length && !t.pushed)) return undefined;
  const merge = await mergedByName(git, repo, t.id);
  if (merge) return close(merge.slice(0, 12));
  const branches = await pushedBranches(git, repo, t.id);
  let open: { branch: string; sha: string } | undefined;
  for (const b of branches) if (!(await onMain(git, repo, b.sha))) {
    open = b;
    break;
  }
  if (!open) return branches.length ? close("main") : undefined;
  if (t.folderGone) return undefined;
  const note = `The work folder of an earlier run is gone; this run starts from its pushed branch ${open.branch}. Look at what is already done there (git log, git diff against the base) and finish only what is left.`;
  Object.assign(t, { status: "waiting", folderGone: true, branch: open.branch, headSha: open.sha, pushed: true, resultWritten: false, note: `The work folder is gone; it continues from ${open.branch}. / תיקיית העבודה נעלמה; המשימה ממשיכה מהענף שנדחף.` });
  t.handoff = { from: t.runBy as NonNullable<InboxTaskView["handoff"]>["from"], to: t.runBy as NonNullable<InboxTaskView["handoff"]>["to"], at: now, branch: open.branch, note };
  delete t.endedAt;
  delete t.queuedByUser;
  return "continue";
}
