/**
 * The git reading moved into kesherd (docs/KESHERD.md): what the code page's Changes panel polls. With
 * `kesherd.enabled` on and kesherd running, its `GET /v1/git-state` runs the git commands and counts the lines of new
 * files itself, where this process would start one git per new file. The output is read by the same code as
 * {@link gitState}'s. Off (the default), not running, too old, too slow or an odd answer: {@link gitState} does it here.
 */
import { isKesherdGitBranches, isKesherdGitDiff, isKesherdGitState } from "@kesher/shared";
import { branchesFromGit, gitBranches, gitDiff, gitState, stateFromGit, type GitBranches, type GitState } from "./git-panel.js";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdGitOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 31 s: it gives up by itself after 30 s). */
  timeoutMs?: number;
}

/** kesherd's parsed answer of one of its git reads; undefined when it cannot answer. */
async function fetchJson(path: string, query: Record<string, string>, o: KesherdGitOptions): Promise<unknown> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const r = await (o.fetch ?? fetch)(`${target.url}${path}?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 31_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    return await r.json();
  } catch {
    return undefined;
  }
}

/** The state from kesherd; undefined when it cannot answer. */
async function ask(repo: string, o: KesherdGitOptions): Promise<GitState | undefined> {
  const body = await fetchJson("/v1/git-state", { repo }, o);
  if (!isKesherdGitState(body)) return undefined;
  const state = stateFromGit({ status: body.status, numstat: body.numstat, head: body.head, ...(body.remote ? { remote: body.remote } : {}) });
  const added = new Map(body.untracked.map((f) => [f.path, f.added]));
  for (const f of state.files) if (f.state === "?") f.added = added.get(f.path) ?? 0;
  return state;
}

/**
 * {@link gitDiff} of the tracked files, done by kesherd when it is on and answers. A new file's diff stays here.
 *
 * @param repo - The project folder (a full path).
 * @param path - One changed file; all files when empty.
 * @param kesherd - Whether and where kesherd runs.
 */
export async function gitDiffFast(repo: string, path: string | undefined, kesherd: KesherdGitOptions): Promise<{ diff: string; cut: boolean }> {
  const body = await fetchJson("/v1/git-diff", { repo, ...(path ? { path } : {}) }, kesherd);
  return isKesherdGitDiff(body) ? { diff: body.diff, cut: body.cut } : gitDiff(repo, path);
}

/**
 * {@link gitBranches}, done by kesherd when it is on and answers.
 *
 * @param repo - The project folder (a full path).
 * @param kesherd - Whether and where kesherd runs.
 */
export async function gitBranchesFast(repo: string, kesherd: KesherdGitOptions): Promise<GitBranches> {
  const body = await fetchJson("/v1/git-branches", { repo }, kesherd);
  return isKesherdGitBranches(body) ? branchesFromGit(body.current, body.refs) : gitBranches(repo);
}

/**
 * {@link gitState}, done by kesherd when it is on and answers.
 *
 * @param repo - The project folder (a full path).
 * @param kesherd - Whether and where kesherd runs.
 */
export async function gitStateFast(repo: string, kesherd: KesherdGitOptions): Promise<GitState> {
  return (await ask(repo, kesherd)) ?? gitState(repo);
}
