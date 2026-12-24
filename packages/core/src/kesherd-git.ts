/**
 * The git reading moved into kesherd (docs/KESHERD.md): what the code page's Changes panel polls. With
 * `kesherd.enabled` on and kesherd running, its `GET /v1/git-state` runs the git commands and counts the lines of new
 * files itself, where this process would start one git per new file. The output is read by the same code as
 * {@link gitState}'s. Off (the default), not running, too old, too slow or an odd answer: {@link gitState} does it here.
 */
import { isKesherdGitBranches, isKesherdGitState } from "@kesher/shared";
import { gitBranches, gitState, stateFromGit, type GitState } from "./git-panel.js";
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

/** The JSON answer of a kesherd GET for `repo`; undefined when it cannot answer. */
async function getJson(path: string, repo: string, o: KesherdGitOptions): Promise<unknown> {
  if (!o.enabled) return undefined;
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const r = await (o.fetch ?? fetch)(`${target.url}${path}?${new URLSearchParams({ repo })}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 31_000) });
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
  try {
    const body = await getJson("/v1/git-state", repo, o);
    if (!isKesherdGitState(body)) return undefined;
    const state = stateFromGit({ status: body.status, numstat: body.numstat, head: body.head, ...(body.remote ? { remote: body.remote } : {}) });
    const added = new Map(body.untracked.map((f) => [f.path, f.added]));
    for (const f of state.files) if (f.state === "?") f.added = added.get(f.path) ?? 0;
    return state;
  } catch {
    return undefined;
  }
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

/**
 * {@link gitBranches}, done by kesherd when it is on and answers; the same names in the same order.
 *
 * @param repo - The project folder (a full path).
 * @param kesherd - Whether and where kesherd runs.
 */
export async function gitBranchesFast(repo: string, kesherd: KesherdGitOptions): Promise<{ current?: string; local: string[]; remote: string[] }> {
  const body = await getJson("/v1/git-branches", repo, kesherd);
  if (!isKesherdGitBranches(body)) return gitBranches(repo);
  const lines = (s: string): string[] => s.split("\n").filter(Boolean);
  return { ...(body.current ? { current: body.current } : {}), local: lines(body.local), remote: lines(body.remote) };
}
