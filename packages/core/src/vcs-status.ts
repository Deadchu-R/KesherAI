import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git, gitState, type ChangedFile } from "./git-panel.js";

/**
 * One version-control view of a project folder, found by itself (no setting): Git (with Git LFS when the project uses
 * it) or an Epic Lore repository (a `.lore` folder, read with the `lore` command when it is installed).
 */

/** What the project's version control says. */
export interface VcsStatus {
  kind: "git" | "lore" | "none";
  /** The active branch (or stream); empty on a detached HEAD. */
  branch?: string;
  /** The active revision: the short commit for git, the revision `lore` prints for Lore. */
  revision?: string;
  /** The last commit's subject (git). */
  subject?: string;
  ahead?: number;
  behind?: number;
  files: ChangedFile[];
  /** Git LFS: whether the project uses it, whether git-lfs is installed, and how many files it tracks. */
  lfs?: { used: boolean; installed: boolean; files: number };
  /** Lore: whether the `lore` command ran, and a short note when it did not. */
  lore?: { installed: boolean; note?: string };
}

/** Runs a program in a folder; never throws. */
function run(cwd: string, cmd: string, args: string[], timeout = 15_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve({ ok: !err, out: String(stdout).trimEnd() }));
  });
}

/** Whether a path exists. */
async function exists(p: string): Promise<boolean> {
  return stat(p).then(() => true, () => false);
}

/**
 * Finds the Lore repository root above a folder (a `.lore` folder).
 *
 * @param dir - The project folder.
 * @returns The folder that holds `.lore`, or undefined.
 */
export async function findLoreRoot(dir: string): Promise<string | undefined> {
  let cur = dir;
  for (;;) {
    if (await exists(join(cur, ".lore"))) return cur;
    const up = dirname(cur);
    if (up === cur) return undefined;
    cur = up;
  }
}

/**
 * Reads `lore status` lines like `M path`, `A path`, `D path`, `? path` (a leading `modified:` word is accepted too).
 *
 * @param text - Its output.
 * @returns The branch and revision when printed (`branch: x`, `revision: y`), and the changed files.
 */
export function parseLoreStatus(text: string): { branch?: string; revision?: string; files: ChangedFile[] } {
  const out: { branch?: string; revision?: string; files: ChangedFile[] } = { files: [] };
  const words: Record<string, ChangedFile["state"]> = { added: "A", modified: "M", changed: "M", edited: "M", deleted: "D", removed: "D", renamed: "R", new: "?", untracked: "?" };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^(?:branch|stream)\s*[:=]\s*(.+)$/i.exec(line);
    if (head) {
      out.branch = head[1]!.trim();
      continue;
    }
    const rev = /^(?:revision|rev|changelist|commit)\s*[:=]\s*#?(\S+)$/i.exec(line);
    if (rev) {
      out.revision = rev[1]!;
      continue;
    }
    const word = /^(added|modified|changed|edited|deleted|removed|renamed|new|untracked)\s*:\s*(.+)$/i.exec(line);
    if (word) {
      out.files.push({ path: word[2]!.trim(), state: words[word[1]!.toLowerCase()]!, added: 0, removed: 0 });
      continue;
    }
    const code = /^([AMDR?])\s+(\S.*)$/.exec(line);
    if (code) out.files.push({ path: code[2]!.trim(), state: code[1] as ChangedFile["state"], added: 0, removed: 0 });
  }
  return out;
}

/** Git LFS facts for a git project. */
async function lfsOf(repo: string): Promise<NonNullable<VcsStatus["lfs"]>> {
  const attrs = await readFile(join(repo, ".gitattributes"), "utf8").catch(() => "");
  if (!/filter=lfs/.test(attrs)) return { used: false, installed: false, files: 0 };
  const list = await git(repo, ["lfs", "ls-files", "--name-only"]);
  // A failed run means git-lfs is missing ("'lfs' is not a git command").
  if (!list.ok) return { used: true, installed: false, files: 0 };
  return { used: true, installed: true, files: list.out ? list.out.split(/\r?\n/).length : 0 };
}

/**
 * Detects the version control of a project folder and reads its branch, revision, changed files and LFS/Lore status.
 *
 * @param dir - The project folder.
 * @returns The unified status (`kind: "none"` when neither git nor Lore is found).
 */
export async function vcsStatus(dir: string): Promise<VcsStatus> {
  const g = await gitState(dir);
  if (g.repo) {
    const s: VcsStatus = { kind: "git", ahead: g.ahead, behind: g.behind, files: g.files };
    if (g.branch) s.branch = g.branch;
    if (g.head) {
      s.revision = g.head.sha;
      s.subject = g.head.subject;
    }
    s.lfs = await lfsOf(dir);
    return s;
  }
  const root = await findLoreRoot(dir);
  if (!root) return { kind: "none", files: [] };
  const res = await run(root, "lore", ["status"]);
  if (!res.ok) return { kind: "lore", files: [], lore: { installed: false, note: "The lore command did not run." } };
  const p = parseLoreStatus(res.out);
  const s: VcsStatus = { kind: "lore", files: p.files, lore: { installed: true } };
  if (p.branch) s.branch = p.branch;
  if (p.revision) s.revision = p.revision;
  return s;
}
