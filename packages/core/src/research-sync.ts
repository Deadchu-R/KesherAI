import { createHash } from "node:crypto";
import { redactReport } from "./inbox-policy.js";
import { RESEARCH_SYNTHESIS_PATH, synthesisWithReport } from "./research-publish.js";

/**
 * Gemini research reports that the PC saves (its `gemini-research` folder) reach the repository by themselves
 * (Roee 2026-12-01: the cloud helpers could not see them): copied into `docs/research/gemini/`, scrubbed of e-mail
 * addresses, the user name and personal paths, committed in one batch at most every 30 minutes and pushed as a
 * fast-forward to main (never forced). Nothing new: nothing is done. The pure parts are here, the git runner is
 * {@link syncReports}.
 */

type Git = (cwd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;

/** Where the reports go in the repository. */
export const REPORT_DIR = "docs/research/gemini";

/** The shortest gap between two batches. */
export const SYNC_GAP_MS = 30 * 60_000;

/** The most reports in one commit (the rest follow in the next batch). */
export const MAX_BATCH = 40;

/** The paths a report sync may touch: a plain `.md` file directly in {@link REPORT_DIR}. */
export function reportPathAllowed(path: string): boolean {
  return /^docs\/research\/gemini\/[A-Za-z0-9][\w.-]{0,120}\.md$/.test(path) && !path.includes("..");
}

/** Whether a batch may run now: the first time, or {@link SYNC_GAP_MS} after the last one. */
export function syncDue(now: number, last: number | undefined, gap = SYNC_GAP_MS): boolean {
  return last === undefined || now - last >= gap;
}

/** A short fingerprint of a report's text, to tell new or changed from already sent. */
export function reportHash(text: string): string {
  return createHash("sha256").update(text).digest("base64url").slice(0, 22);
}

/**
 * A report as it may enter git: personal paths and the user name (inbox-policy's `redactReport`) and every e-mail
 * address removed.
 *
 * @param me - This computer's user name and home folder.
 */
export function scrubReport(text: string, me: { username?: string; home?: string } = {}): string {
  return redactReport(text, me).text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "<email>");
}

/**
 * The reports that are new or changed since the last batch, oldest name first, at most {@link MAX_BATCH}.
 *
 * @param files - Report files in the folder (`name`, `text` as saved).
 * @param sent - Name to hash of what was already sent.
 */
export function newReports(files: Array<{ name: string; text: string }>, sent: Record<string, string>): Array<{ name: string; text: string; hash: string }> {
  return files
    // The reader's folder also holds its log and lists (RESEARCH_LOG.md, WORK_LIST.md): only the reports go.
    .filter((f) => f.name.startsWith("gemini-") && reportPathAllowed(`${REPORT_DIR}/${f.name}`) && f.text.trim())
    .map((f) => ({ ...f, hash: reportHash(f.text) }))
    .filter((f) => sent[f.name] !== f.hash)
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_BATCH);
}

/**
 * Commits the scrubbed reports and their coverage rows together on top of origin/main, then pushes the commit.
 * Retries when main moves and refuses paths outside the Gemini report folder and synthesis.
 *
 * @param git - Runs git.
 * @param wt - A worktree used only for this (detached HEAD).
 * @param reports - `{ name, text }`, text already scrubbed.
 * @param author - Git `-c user.name=… -c user.email=…` arguments.
 * @param write - Writes a file in the worktree (path relative to it).
 * @param read - Reads a file in the worktree (path relative to it).
 * @returns The pushed commit, or undefined when main already had every report as it is.
 */
export async function syncReports(
  git: Git,
  wt: string,
  reports: Array<{ name: string; text: string }>,
  author: string[],
  write: (path: string, text: string) => Promise<void>,
  read: (path: string) => Promise<string>,
): Promise<string | undefined> {
  const files = reports.map((r) => `${REPORT_DIR}/${r.name}`);
  if (!files.length || files.some((f) => !reportPathAllowed(f))) throw new Error("Not a research report path.");
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await git(wt, ["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"], 60_000);
    if (f.code !== 0) throw new Error(`git fetch: ${f.out.slice(0, 200)}`);
    await git(wt, ["checkout", "--quiet", "--detach", "refs/remotes/origin/main"]);
    await git(wt, ["reset", "--quiet", "--hard", "refs/remotes/origin/main"]);
    const synthesis = await read(RESEARCH_SYNTHESIS_PATH);
    let covered = synthesis;
    for (const r of reports) {
      await write(`${REPORT_DIR}/${r.name}`, r.text.endsWith("\n") ? r.text : `${r.text}\n`);
      covered = synthesisWithReport(covered, `gemini/${r.name}`, r.text);
    }
    if (covered !== synthesis) await write(RESEARCH_SYNTHESIS_PATH, covered);
    await git(wt, ["add", "--", ...files, RESEARCH_SYNTHESIS_PATH]);
    const c = await git(wt, [...author, "commit", "--quiet", "--no-verify", "-m", `Research reports from the PC (${reports.length})\n\nDesktop-he: אין שינוי.\nPhone-he: אין שינוי.`]);
    if (c.code !== 0) {
      if (/nothing to commit|no changes added/i.test(c.out)) return undefined;
      throw new Error(c.out.slice(0, 300));
    }
    const names = await git(wt, ["diff", "--name-only", "refs/remotes/origin/main", "HEAD"]);
    const bad = names.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).filter((p) => p !== RESEARCH_SYNTHESIS_PATH && !reportPathAllowed(p));
    if (names.code !== 0 || bad.length) throw new Error(`A report sync may change only ${REPORT_DIR} and the synthesis; refused: ${bad.join(", ").slice(0, 200)}`);
    const p = await git(wt, ["push", "--no-verify", "origin", "HEAD:refs/heads/main"], 60_000);
    if (p.code === 0) return (await git(wt, ["rev-parse", "HEAD"])).out.trim();
    last = p.out;
    if (!/rejected|non-fast-forward|fetch first/i.test(p.out)) break;
  }
  throw new Error(`git push to main failed: ${last.slice(0, 300)}`);
}
