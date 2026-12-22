/**
 * kesher-code's per-session Git worktrees and undo (the Coding Agent side app, research 15.12 "Modular side apps").
 *
 * Each code session gets its own worktree (detached at the repo's HEAD when it opens), so two sessions on one repo
 * never write the same files. Undo points are commits written from a private index file into refs under
 * `refs/kesher-code/<session>/`, so a session's snapshot or undo never touches the user's branch, index or stash,
 * nor another session's worktree or refs. Calls for one session run one at a time.
 */
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fastGitArgs } from "./bg-git.js";

/** The result of one git run. */
export interface GitResult {
  code: number;
  out: string;
  err: string;
}

/** Runs git in a folder (with extra environment); swapped in tests. */
export type GitRunner = (cwd: string, args: string[], env?: Record<string, string>) => Promise<GitResult>;

/** The default runner: the `git` on PATH, with the light per-run settings of bg-git.ts. */
export const runGit: GitRunner = (cwd, args, env) =>
  new Promise((done) => {
    const p = spawn("git", fastGitArgs(args), { cwd, windowsHide: true, env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    p.stdout.on("data", (b: Buffer) => (out += b.toString()));
    p.stderr.on("data", (b: Buffer) => (err += b.toString()));
    p.on("error", (e) => done({ code: -1, out, err: err || e.message }));
    p.on("close", (code) => done({ code: code ?? -1, out, err }));
  });

/** One undo point of a session. */
export interface CodeSnapshot {
  /** 1, 2, 3… in the order they were taken. */
  n: number;
  commit: string;
  label: string;
}

/** One open code session. */
export interface CodeSession {
  id: string;
  /** The repo the session was opened from. */
  repo: string;
  /** The session's own worktree (its terminal and agent work here). */
  dir: string;
  snapshots: CodeSnapshot[];
}

/** Session ids are short and safe in a path and a ref name. */
export const SESSION_ID = /^[\w-]{1,80}$/;

/**
 * The ref prefix of one session's undo points.
 *
 * @param id - The session id (checked with {@link SESSION_ID}).
 * @returns `refs/kesher-code/<id>/`.
 */
export function sessionRefPrefix(id: string): string {
  if (!SESSION_ID.test(id)) throw new Error("Bad session id.");
  return `refs/kesher-code/${id}/`;
}

/** Per-session Git worktrees with snapshot and undo. */
export class CodeWorktrees {
  private readonly sessions = new Map<string, CodeSession>();
  private readonly locks = new Map<string, Promise<unknown>>();

  /** @param git - Runs git (default: the system git). */
  constructor(private readonly git: GitRunner = runGit) {}

  /** Runs `job` after the session's earlier calls finished (one at a time per session, sessions in parallel). */
  private serial<T>(id: string, job: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(job, job);
    this.locks.set(id, next.catch(() => undefined));
    return next;
  }

  private async must(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
    const r = await this.git(cwd, args, env);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.err || r.out).trim().slice(0, 300)}`);
    return r.out.trim();
  }

  /** The open session, or undefined. */
  get(id: string): CodeSession | undefined {
    return this.sessions.get(id);
  }

  /** Every open session. */
  list(): CodeSession[] {
    return [...this.sessions.values()];
  }

  /**
   * Opens a session on a repo: makes (or reuses) its own worktree, detached at the repo's HEAD.
   *
   * @param id - Session id.
   * @param repo - Any folder inside the repo.
   * @returns The session.
   */
  open(id: string, repo: string): Promise<CodeSession> {
    const prefix = sessionRefPrefix(id);
    return this.serial(id, async () => {
      const have = this.sessions.get(id);
      if (have) return have;
      const top = await this.must(repo, ["rev-parse", "--show-toplevel"]);
      const common = await this.must(top, ["rev-parse", "--git-common-dir"]);
      const gitDir = isAbsolute(common) ? common : resolve(top, common);
      const dir = join(gitDir, "kesher-code", id);
      const exists = (await this.git(dir, ["rev-parse", "--show-toplevel"]).catch(() => undefined))?.code === 0;
      if (!exists) {
        await mkdir(join(gitDir, "kesher-code"), { recursive: true });
        await this.git(top, ["worktree", "prune"]);
        await this.must(top, ["worktree", "add", "--detach", dir, "HEAD"]);
      }
      // Undo points left from an earlier run of this session (refs survive a restart).
      const refs = await this.git(top, ["for-each-ref", "--format=%(refname) %(objectname) %(contents:subject)", prefix]);
      const snapshots: CodeSnapshot[] = [];
      for (const line of refs.out.split(/\r?\n/)) {
        const m = /^\S+\/(\d+) ([0-9a-f]{7,64}) ?(.*)$/.exec(line.trim());
        if (m) snapshots.push({ n: Number(m[1]), commit: m[2]!, label: m[3] ?? "" });
      }
      snapshots.sort((a, b) => a.n - b.n);
      const session: CodeSession = { id, repo: top, dir, snapshots };
      this.sessions.set(id, session);
      return session;
    });
  }

  /**
   * Takes an undo point of the session's worktree (tracked and new files; ignored files are left out).
   * Written through a private index file, so the worktree's own index and the repo's branches are not touched.
   *
   * @returns The new undo point.
   */
  snapshot(id: string, label = "snapshot"): Promise<CodeSnapshot> {
    return this.serial(id, async () => {
      const s = this.need(id);
      const index = join(s.dir, "..", `${id}.snap-index`);
      const env = { GIT_INDEX_FILE: index };
      try {
        await this.must(s.dir, ["read-tree", "HEAD"], env);
        await this.must(s.dir, ["add", "-A", "--", "."], env);
        const tree = await this.must(s.dir, ["write-tree"], env);
        const parent = s.snapshots.at(-1)?.commit ?? (await this.must(s.dir, ["rev-parse", "HEAD"]));
        const text = label.replace(/[\r\n]+/g, " ").slice(0, 120) || "snapshot";
        const commit = await this.must(s.dir, ["-c", "user.name=kesher-code", "-c", "user.email=kesher-code@localhost", "commit-tree", tree, "-p", parent, "-m", text]);
        const n = (s.snapshots.at(-1)?.n ?? 0) + 1;
        await this.must(s.dir, ["update-ref", `${sessionRefPrefix(id)}${n}`, commit]);
        const snap = { n, commit, label: text };
        s.snapshots.push(snap);
        return snap;
      } finally {
        await rm(index, { force: true }).catch(() => undefined);
      }
    });
  }

  /**
   * Puts the session's worktree back to an undo point (the last one by default) and drops the later points.
   * Only this session's worktree and refs change.
   *
   * @param to - The undo point's number.
   * @returns The point restored.
   */
  undo(id: string, to?: number): Promise<CodeSnapshot> {
    return this.serial(id, async () => {
      const s = this.need(id);
      const snap = to === undefined ? s.snapshots.at(-1) : s.snapshots.find((x) => x.n === to);
      if (!snap) throw new Error("No undo point to go back to.");
      await this.must(s.dir, ["restore", `--source=${snap.commit}`, "--staged", "--worktree", "--", "."]);
      // Files made after the point: not in its tree (now the index), so they go; ignored files stay.
      await this.must(s.dir, ["clean", "-fd", "--", "."]);
      // The index back to the worktree's HEAD, so `git status` shows the restored files as changes, as before.
      await this.must(s.dir, ["reset", "-q", "--", "."]);
      for (const later of s.snapshots.filter((x) => x.n > snap.n)) await this.git(s.dir, ["update-ref", "-d", `${sessionRefPrefix(id)}${later.n}`]);
      s.snapshots = s.snapshots.filter((x) => x.n <= snap.n);
      return snap;
    });
  }

  /**
   * Closes a session: removes its worktree and its undo refs.
   *
   * @returns Whether a session was open.
   */
  close(id: string): Promise<boolean> {
    return this.serial(id, async () => {
      const s = this.sessions.get(id);
      if (!s) return false;
      for (const x of s.snapshots) await this.git(s.repo, ["update-ref", "-d", `${sessionRefPrefix(id)}${x.n}`]);
      await this.git(s.repo, ["worktree", "remove", "--force", s.dir]);
      await this.git(s.repo, ["worktree", "prune"]);
      this.sessions.delete(id);
      return true;
    });
  }

  private need(id: string): CodeSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error("This code session is not open.");
    return s;
  }
}

/** The server's one set of code sessions (the kesher-code routes and the terminal share it). */
export const codeWorktrees = new CodeWorktrees();
