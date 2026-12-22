/**
 * The worktree listing moved into kesherd (docs/KESHERD.md): the preview of the task worktree cleanup. With
 * `kesherd.enabled` on and kesherd running, its `GET /v1/worktrees` lists the worktrees and reads their status, so those
 * git runs are not this process's work. Read-only: creating and removing worktrees stays in session-worktrees.ts and
 * worktree-cleanup.ts. Off (the default), not running, too old, too slow or an odd answer: the caller asks git itself.
 */
import { isKesherdWorktrees } from "@kesher/shared";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";
import type { ListedWorktree } from "./worktree-cleanup.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdWorktreesOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 65 s: it gives up by itself after 60 s). */
  timeoutMs?: number;
}

/**
 * The worktrees of `repo` that lie inside `roots`, from kesherd.
 *
 * @param repo - The repo root (a full path).
 * @param roots - The worktree folders (full paths).
 * @param o - Whether and where kesherd runs.
 * @returns The worktrees; undefined when kesherd cannot answer. Never throws.
 */
export async function listWorktreesFast(repo: string, roots: string[], o: KesherdWorktreesOptions): Promise<ListedWorktree[] | undefined> {
  // One path per line in the query, so a folder with a line break in its name cannot be sent.
  if (!o.enabled || roots.some((r) => r.includes("\n"))) return undefined;
  const { target } = await pickKesherd(o.target, o.link);
  if (!target.token || !isLoopbackUrl(target.url)) return undefined;
  const params = new URLSearchParams({ repo, roots: roots.join("\n") });
  try {
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/worktrees?${params}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 65_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    return isKesherdWorktrees(body) ? body.worktrees : undefined;
  } catch {
    return undefined;
  }
}
