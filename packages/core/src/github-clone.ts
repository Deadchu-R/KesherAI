import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { githubTokenEnv, gitRunner, type GitRun } from "./git-credential.js";

/** A repository the signed-in account reaches, for the picker on the GitHub card. */
export interface RepoEntry {
  /** `owner/name`. */
  name: string;
  private: boolean;
  /** When it was last pushed (ISO), if GitHub said. */
  pushedAt?: string;
}

/** `owner/name` with GitHub's own allowed characters; no `..`, no path tricks, no URL. */
const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

/**
 * Checks a repository name from the picker before it reaches git.
 *
 * @param repo - `owner/name` as the user picked it.
 * @returns The name, trimmed, or undefined when it is not a plain GitHub repository name.
 */
export function cleanRepoName(repo: unknown): string | undefined {
  const r = typeof repo === "string" ? repo.trim().replace(/\.git$/i, "") : "";
  if (!REPO_NAME.test(r)) return undefined;
  const name = r.split("/")[1]!;
  if (name === "." || name === ".." || name.startsWith(".")) return undefined;
  return r;
}

/** @returns The folder new clones go to when none is chosen: `Projects` in the home folder. */
export function defaultCloneParent(home: string = homedir()): string {
  return join(home, "Projects");
}

/**
 * Turns GitHub's `/user/repos` answer into picker entries (bad rows dropped).
 *
 * @param list - The JSON array GitHub returned.
 * @returns Entries in GitHub's order (most recently pushed first when asked with `sort=pushed`).
 */
export function toRepoEntries(list: unknown): RepoEntry[] {
  if (!Array.isArray(list)) return [];
  const out: RepoEntry[] = [];
  for (const r of list as Array<{ full_name?: unknown; private?: unknown; pushed_at?: unknown }>) {
    if (typeof r?.full_name !== "string" || !cleanRepoName(r.full_name)) continue;
    out.push({ name: r.full_name, private: r.private === true, ...(typeof r.pushed_at === "string" ? { pushedAt: r.pushed_at } : {}) });
  }
  return out;
}

/** The outcome of {@link cloneRepo}. */
export interface CloneResult {
  /** The new folder (`<parent>/<name>`). */
  folder: string;
}

/**
 * Clones one GitHub repository into `<parent>/<name>` with the signed-in account. With a device token the token
 * reaches only this git process (through {@link githubTokenEnv}); with Git Credential Manager git asks GCM itself.
 * Never overwrites: a folder that exists and is not empty is refused.
 *
 * @param opts.repo - `owner/name` (checked with {@link cleanRepoName}).
 * @param opts.parent - Absolute folder to clone into (created when missing); default {@link defaultCloneParent}.
 * @param opts.token - The device token, when signed in with a code (undefined with GCM).
 * @param opts.run - Runs git (a fake in tests).
 * @param opts.web - GitHub's web address (tests pass a local one).
 * @returns The new folder.
 * @throws Error with a plain message when the name or folder is refused or git fails.
 */
export async function cloneRepo(opts: { repo: string; parent?: string; token?: string; run?: GitRun; web?: string }): Promise<CloneResult> {
  const repo = cleanRepoName(opts.repo);
  if (!repo) throw new Error("That is not a GitHub repository name (owner/name).");
  const parent = (opts.parent ?? "").trim() || defaultCloneParent();
  if (!isAbsolute(parent)) throw new Error("Use the full path of the folder to clone into.");
  const folder = join(parent, repo.split("/")[1]!);
  const there = await stat(folder).catch(() => undefined);
  if (there && (!there.isDirectory() || (await readdir(folder)).length > 0)) throw new Error(`${folder} already exists. Choose another folder.`);
  await mkdir(parent, { recursive: true });
  const run = opts.run ?? gitRunner();
  const url = `${opts.web ?? "https://github.com"}/${repo}.git`;
  const env = { GIT_TERMINAL_PROMPT: "0", ...(opts.token ? githubTokenEnv(opts.token) : {}) };
  const r = await run(["-c", "core.askPass=", "clone", "--quiet", "--", url, folder], { env, timeoutMs: 15 * 60_000 });
  if (r.code !== 0) throw new Error(`git clone failed: ${r.out.split("\n").filter(Boolean).pop() ?? `code ${r.code}`}`);
  return { folder };
}
