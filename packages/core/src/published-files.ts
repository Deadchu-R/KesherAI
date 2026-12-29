/**
 * Which test files of a project are already public (privacy-guard.ts: their sample values are still hidden from a
 * service that may train, but do not stop an unattended run). Nothing here trusts the working copy:
 * - the project is one the user switched on in Settings › Privacy: its folder and its GitHub repository. Another
 *   folder never matches, whatever its remote says;
 * - GitHub is asked anonymously (so only a public repository answers) for its default branch's commit, and this
 *   folder's `origin/<that branch>` must be that commit;
 * - a file counts only when it is a test or fixture path, a regular file with no symbolic link on the way, and its
 *   bytes hash to that commit's blob.
 * Anything that cannot be checked (no network, not fetched, another branch) counts as not published.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { findLeaks, isTestDataPath, type LeakContext, type LeakHit, type ToolCall } from "@kesher/shared";
import { codeFolderKey } from "./code-consent.js";

/** A public repository's default branch and its newest commit. */
export interface RemoteTip {
  branch: string;
  sha: string;
}

/** What {@link PublishedFiles} needs. */
export interface PublishedDeps {
  /** The projects switched on: folder key (code-consent.ts) to `owner/name` on GitHub. */
  projects: () => Readonly<Record<string, string>>;
  /** Asks the repository's host (tests replace it). */
  tip?: (github: string) => Promise<RemoteTip>;
  now?: () => number;
}

const SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;

/**
 * `owner/name` of a GitHub remote address (`https://github.com/o/n.git`, `git@github.com:o/n`), else undefined.
 *
 * @param url - The remote's address.
 */
export function githubSlug(url: string): string | undefined {
  const slug = /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])(.+?)(?:\.git)?\/?$/.exec(url.trim())?.[1];
  return slug && SLUG.test(slug) ? slug : undefined;
}

/**
 * The default branch and newest commit of a public GitHub repository, over plain HTTPS with no credentials and no git
 * configuration (so a private repository, or a rewritten address, cannot answer).
 *
 * @param github - `owner/name`.
 * @throws When the repository cannot be read anonymously.
 */
export async function githubTip(github: string): Promise<RemoteTip> {
  if (!SLUG.test(github)) throw new Error("Not a GitHub repository name.");
  const res = await fetch(`https://github.com/${github}.git/info/refs?service=git-upload-pack`, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  const text = await res.text();
  const branch = /symref=HEAD:refs\/heads\/([A-Za-z0-9][\w./-]*)/.exec(text)?.[1];
  const sha = branch ? new RegExp(`[0-9a-f]{4}([0-9a-f]{40}) refs/heads/${branch.replace(/[.]/g, "\\.")}\\n`).exec(text)?.[1] : undefined;
  if (!branch || !sha) throw new Error("GitHub's answer names no default branch.");
  return { branch, sha };
}

/** Runs git in a folder, without replace refs, grafts or an inherited GIT_DIR. */
function git(folder: string, args: string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"]) delete env[k];
  return new Promise((done, fail) => execFile("git", ["-C", folder, ...args], { env, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, out) => (err ? fail(err) : done(out))));
}

/** A folder as one comparable key (links resolved), or undefined when it is not there. */
function folderKey(folder: string): string | undefined {
  try {
    return codeFolderKey(realpathSync.native(folder));
  } catch {
    return undefined;
  }
}

/** A tool's path as a path inside the folder (forward slashes), or undefined when it leaves it or uses `..`. */
function inside(folder: string, path: string): string | undefined {
  if (path.split(/[\\/]+/).includes("..")) return undefined;
  const rel = relative(resolve(folder), resolve(folder, path)).split(sep).join("/");
  return rel && !rel.startsWith("../") && !isAbsolute(rel) ? rel : undefined;
}

/** The bytes of a regular file reached without any symbolic link (or Windows junction) below the folder. */
function plainBytes(folder: string, rel: string): Buffer | undefined {
  try {
    let at = realpathSync.native(folder);
    const parts = rel.split("/");
    for (const [i, part] of parts.entries()) {
      at = join(at, part);
      const info = lstatSync(at);
      if (info.isSymbolicLink() || (i === parts.length - 1 && (!info.isFile() || info.size > 5 * 1024 * 1024))) return undefined;
    }
    return readFileSync(at);
  } catch {
    return undefined;
  }
}

interface Snapshot {
  github: string;
  commit: string;
  /** Test files of the commit: path to blob id. */
  blobs: ReadonlyMap<string, string>;
  /** The project folder and its git worktrees. */
  folders: ReadonlySet<string>;
}

/** The published test files of the switched-on projects: read again by {@link PublishedFiles.refresh}, asked synchronously. */
export class PublishedFiles {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly tips = new Map<string, RemoteTip & { at: number }>();
  /** `owner/name commit` pairs GitHub itself reported: public history stays public. */
  private readonly verified = new Set<string>();

  /** @param deps - The switched-on projects, and how their host is asked. */
  constructor(private readonly deps: PublishedDeps) {}

  /** Reads again what each switched-on project has published. Never throws: what fails is not published. */
  async refresh(): Promise<void> {
    const projects = this.deps.projects();
    for (const folder of this.snapshots.keys()) if (!Object.hasOwn(projects, folder)) this.snapshots.delete(folder);
    for (const [folder, github] of Object.entries(projects)) {
      const next = await this.load(folder, github).catch(() => undefined);
      if (next) this.snapshots.set(folder, next);
      else this.snapshots.delete(folder);
    }
  }

  private async load(folder: string, github: string): Promise<Snapshot | undefined> {
    const head = async (branch: string) => (await git(folder, ["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`])).trim();
    const now = (this.deps.now ?? Date.now)();
    let remote = this.tips.get(github);
    let commit = remote ? await head(remote.branch) : undefined;
    if (!commit || !this.verified.has(`${github} ${commit}`)) {
      if (!remote || now - remote.at >= 5000) {
        remote = { ...(await (this.deps.tip ?? githubTip)(github)), at: now };
        this.tips.set(github, remote);
      }
      commit = await head(remote.branch);
      if (commit !== remote.sha) return undefined;
      this.verified.add(`${github} ${commit}`);
    }
    const old = this.snapshots.get(folder);
    let blobs = old?.commit === commit && old.github === github ? old.blobs : undefined;
    if (!blobs) {
      const map = new Map<string, string>();
      for (const entry of (await git(folder, ["ls-tree", "-r", "-z", "--full-tree", commit])).split("\0")) {
        const m = /^100(?:644|755) blob ([0-9a-f]{40})\t([\s\S]+)$/.exec(entry);
        if (m && isTestDataPath(m[2]!)) map.set(m[2]!, m[1]!);
      }
      blobs = map;
    }
    const trees = (await git(folder, ["worktree", "list", "--porcelain"])).split("\n").filter((l) => l.startsWith("worktree "));
    const folders = new Set([folder, ...trees.map((l) => l.slice("worktree ".length).trim())].map(folderKey).filter((k): k is string => !!k));
    return { github, commit, blobs, folders };
  }

  /**
   * The published blob of a test file of a switched-on project (for a file not yet checked out).
   *
   * @param project - The project's folder.
   * @param rel - The path inside it.
   */
  blob(project: string, rel: string): string | undefined {
    const key = codeFolderKey(project);
    const snap = this.snapshots.get(key);
    return snap && this.deps.projects()[key] === snap.github ? snap.blobs.get(rel) : undefined;
  }

  /**
   * A file's text, only when it is a published test file unchanged in this working folder.
   *
   * @param workFolder - Where the run works (the project or one of its worktrees).
   * @param path - The file as the tool was given it.
   */
  text(workFolder: string, path: string): string | undefined {
    const here = folderKey(workFolder);
    const rel = inside(workFolder, path);
    if (!here || !rel || !isTestDataPath(rel)) return undefined;
    const projects = this.deps.projects();
    for (const [folder, snap] of this.snapshots) {
      const want = snap.blobs.get(rel);
      if (!want || projects[folder] !== snap.github || !snap.folders.has(here)) continue;
      const bytes = plainBytes(workFolder, rel);
      if (bytes && createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") === want) return bytes.toString("utf8");
    }
    return undefined;
  }
}

/** A tool result whose findings are to be matched with published files. */
export interface ReadResult {
  call: ToolCall;
  content: string;
  workFolder: string;
}

/** Values already matched for a tool call, so a later edit of the file does not turn an earlier read into a new one. */
const matched = new WeakMap<ToolCall, Set<string>>();

/** The file each finding came from: `read_file`'s own path, or the `path:line:` in front of a `search` line. */
function sourceOf(r: ReadResult, hit: LeakHit): string | undefined {
  if (r.call.name === "read_file") return typeof r.call.arguments.path === "string" ? r.call.arguments.path : undefined;
  if (r.call.name !== "search") return undefined;
  const from = r.content.lastIndexOf("\n", hit.start) + 1;
  const end = r.content.indexOf("\n", hit.start);
  if (end >= 0 && hit.end > end) return undefined;
  return /^(.+?):\d+: /.exec(r.content.slice(from, end < 0 ? undefined : end))?.[1];
}

/**
 * The findings of a `read_file` or `search` result that are values of a published, unchanged test file. Every other
 * tool (commands above all) matches nothing.
 *
 * @param files - The published files.
 * @param r - The call, its result and the working folder.
 * @param hits - The findings in the result.
 * @param ctx - As for {@link findLeaks}.
 */
export function publishedHits(files: PublishedFiles, r: ReadResult, hits: readonly LeakHit[], ctx: LeakContext): Set<LeakHit> {
  const out = new Set<LeakHit>();
  const known = matched.get(r.call) ?? new Set<string>();
  const inFile = new Map<string, Set<string>>();
  for (const h of hits) {
    const path = sourceOf(r, h);
    if (path === undefined) continue;
    const value = r.content.slice(h.start, h.end);
    const key = `${r.workFolder}\0${path}\0${value}`;
    if (!known.has(key)) {
      let values = inFile.get(path);
      if (!values) {
        const text = files.text(r.workFolder, path) ?? "";
        values = new Set(findLeaks(text, ctx).map((x) => text.slice(x.start, x.end)));
        inFile.set(path, values);
      }
      if (!values.has(value)) continue;
      known.add(key);
    }
    out.add(h);
  }
  matched.set(r.call, known);
  return out;
}
