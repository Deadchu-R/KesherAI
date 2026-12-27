import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The shared claim list (docs/INBOX.md): one file per item on a git branch, so two workers on two machines do not take
 * the same item. A push that is not a fast-forward is refused by git, which makes the claim atomic.
 *
 * Only node: imports and erasable types: tools/claim.mjs loads this file without a build.
 */

/** One item's file: who has it, in which state, and until when that counts. */
export interface ClaimEntry {
  item: string;
  holder: string;
  state: "held" | "done" | "released";
  at: number;
  until: number;
}

/** What the list needs: git, where the branch is, how to push it and who is asking. */
export interface ClaimListDeps {
  git: (cwd: string, args: string[]) => Promise<{ code: number; out: string }>;
  repo: () => string;
  branch: () => string;
  /** Pushes the work folder's HEAD to the branch, without force; throws when refused. */
  push: (worktree: string, branch: string) => Promise<void>;
  /** `-c user.name=… -c user.email=…` of the commits. */
  author: readonly string[];
  holder: string;
  now?: () => number;
}

/** Taken (or ended), or refused with the holder's name. */
export type ClaimAnswer = { ok: true } | { ok: false; by: string };

export const CLAIM_LEASE_MS = 6 * 3_600_000;
export const CLAIM_DONE_MS = 14 * 86_400_000;

const DIR = "claims";
const TRIES = 6;

/** The item a task stands for: the board id that starts its title ("A2: …", "t26: …"), else its own id. */
export function claimItem(id: string, title: string): string {
  return (/^\s*([A-Za-z]{1,3}-?\d{1,4}):\s/.exec(title)?.[1] ?? id).toLowerCase();
}

function fileOf(item: string): string {
  const name = item.toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name)) throw new Error(`Bad claim item: ${item.slice(0, 80)}`);
  return `${DIR}/${name}.json`;
}

function parse(text: string): ClaimEntry | undefined {
  try {
    const e = JSON.parse(text) as ClaimEntry;
    return typeof e.holder === "string" && typeof e.until === "number" ? e : undefined;
  } catch {
    return undefined;
  }
}

/** The claim list as one holder sees it; its own writes go one at a time. */
export class ClaimList {
  private readonly d: ClaimListDeps;
  private turn: Promise<unknown> = Promise.resolve();

  /** @param deps - Git, the branch and this holder. */
  constructor(deps: ClaimListDeps) {
    this.d = deps;
  }

  /** This holder's name in the list. */
  get holder(): string {
    return this.d.holder;
  }

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  private ref(): string {
    return `refs/remotes/origin/${this.d.branch()}`;
  }

  /** Whether the list is in use, by the branch as last fetched (no network). */
  async enabled(): Promise<boolean> {
    const r = await this.d.git(this.d.repo(), ["ls-tree", "--name-only", this.ref(), `${DIR}/`]);
    return r.code === 0 && r.out.trim() !== "";
  }

  /** This holder's running claims, by the branch as last fetched (one git call, however many files there are). */
  async held(): Promise<ClaimEntry[]> {
    const r = await this.d.git(this.d.repo(), ["grep", "-h", "-F", `"holder":${JSON.stringify(this.d.holder)},"state":"held"`, this.ref(), "--", DIR]);
    return r.code === 0 ? r.out.split(/\r?\n/).map(parse).filter((e): e is ClaimEntry => !!e) : [];
  }

  /** The entries of the branch as last fetched (no network). */
  async entries(): Promise<ClaimEntry[]> {
    const repo = this.d.repo();
    const ls = await this.d.git(repo, ["ls-tree", "--name-only", this.ref(), `${DIR}/`]);
    if (ls.code !== 0) return [];
    const out: ClaimEntry[] = [];
    for (const path of ls.out.split(/\r?\n/).filter((l) => l.endsWith(".json"))) {
      const e = parse((await this.d.git(repo, ["show", `${this.ref()}:${path}`])).out);
      if (e) out.push(e);
    }
    return out;
  }

  /**
   * Reads the branch from origin.
   *
   * @throws When it cannot be fetched.
   */
  async fetch(): Promise<void> {
    const br = this.d.branch();
    const r = await this.d.git(this.d.repo(), ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${br}:${this.ref()}`]);
    if (r.code !== 0) throw new Error(`git fetch failed: ${r.out.slice(0, 200)}`);
  }

  /**
   * Takes (or renews) an item.
   *
   * @returns Refused, with the holder, while another holds it or finished it lately.
   * @throws When the claim could not be written; then it is not held.
   */
  claim(item: string): Promise<ClaimAnswer> {
    return this.write(item, "held", CLAIM_LEASE_MS);
  }

  /** Ends this holder's claim: `done` keeps others off for a while, `released` frees the item. */
  finish(item: string, state: "done" | "released"): Promise<ClaimAnswer> {
    return this.write(item, state, state === "done" ? CLAIM_DONE_MS : 0);
  }

  private write(item: string, state: ClaimEntry["state"], forMs: number): Promise<ClaimAnswer> {
    const path = fileOf(item);
    const next = this.turn.then(() => this.commit(path, item.toLowerCase(), state, forMs));
    this.turn = next.catch(() => undefined);
    return next;
  }

  private async commit(path: string, item: string, state: ClaimEntry["state"], forMs: number): Promise<ClaimAnswer> {
    const repo = this.d.repo();
    let refused: unknown;
    for (let i = 0; i < TRIES; i++) {
      await this.fetch();
      const root = await mkdtemp(join(tmpdir(), "kesher-claim-"));
      const wt = join(root, "wt");
      try {
        const made = await this.d.git(repo, ["worktree", "add", "--quiet", "--detach", wt, this.ref()]);
        if (made.code !== 0) throw new Error(made.out.slice(0, 300));
        const file = join(wt, path);
        const old = existsSync(file) ? parse(await readFile(file, "utf8")) : undefined;
        if (old && old.holder !== this.d.holder && old.state !== "released" && old.until > this.now()) return { ok: false, by: old.holder };
        // Nothing of ours to end.
        if (state !== "held" && old?.holder !== this.d.holder) return { ok: true };
        const at = this.now();
        const entry: ClaimEntry = { item, holder: this.d.holder, state, at, until: at + forMs };
        await mkdir(join(wt, DIR), { recursive: true });
        await writeFile(file, `${JSON.stringify(entry)}\n`);
        for (const args of [["add", "--", path], [...this.d.author, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", `claim: ${item} ${state} (${this.d.holder})`]]) {
          const r = await this.d.git(wt, args);
          if (r.code !== 0) throw new Error(r.out.slice(0, 300));
        }
        try {
          await this.d.push(wt, this.d.branch());
          return { ok: true };
        } catch (e) {
          // Another push may have come first: read again.
          refused = e;
        }
      } finally {
        await this.d.git(repo, ["worktree", "remove", "--force", wt]).catch(() => undefined);
        await rm(root, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    throw refused;
  }
}
