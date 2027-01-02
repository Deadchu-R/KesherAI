import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The shared claim list (docs/INBOX.md): one file per part on a git branch, so two workers on two machines do not build
 * the same part. A push that is not a fast-forward is refused by git, which makes the claim atomic.
 *
 * Only node: imports and erasable types: tools/claim.mjs loads this file without a build.
 */

/** `open`: free. `held`: being built (until `until`). `built`: on a branch, not merged. `merged`: in the product. */
export type ClaimState = "open" | "held" | "built" | "merged";

/** One part's record: who has it, in which state, on which branch; `until` ends a `held` one. */
export interface ClaimEntry {
  item: string;
  holder: string;
  state: ClaimState;
  at: number;
  until: number;
  branch?: string;
  /** The holder's own task, so its second task for the same part is refused too. */
  task?: string;
}

/** What is recorded with a claim. */
export type ClaimInfo = Pick<ClaimEntry, "branch" | "task">;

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

/** Taken (or ended), or refused with the record that stands in the way. */
export type ClaimAnswer = { ok: true } | { ok: false; by: string; item: string; state: ClaimState; branch?: string };

export const CLAIM_LEASE_MS = 6 * 3_600_000;
/** The `until` of a built or merged record: far off, so a release that only reads `until` (0.6.701) keeps off too. */
const KEPT_MS = 36_500 * 86_400_000;

const DIR = "claims";
const TRIES = 6;

/** `<category>-<PART>[-<slug>]`, e.g. `13-F4-quads`; the categories are WORK_LIST's, the parts WORK_PARTS'. */
const CATEGORY = "(0a2|0a|0b|0c|1[0-7]|[1-9])";
const PART = "([A-Z]{1,3}\\d{1,2}(?:\\.\\d{1,2})?|NS-[A-D]|LS-[A-D]|RN[a-d])";
const SLUG = "(?:-([A-Za-z0-9]+(?:-[A-Za-z0-9]+){0,5}))?";
/** What may stand before the part in a title: "[Inbox c-…]", "Inbox r-…:", "partial:", "cat", "[". */
const BEFORE = "^\\s*(?:(?:\\[Inbox [^\\]]{1,40}\\]|Inbox [\\w-]{1,40}:|partial:)\\s*){0,3}\\[?(?:[Cc]at\\.?\\s*)?";
const ID_FORM = new RegExp(`${BEFORE}${CATEGORY}-${PART}${SLUG}(?![A-Za-z0-9])`);
/** "13 F4: …", "13 – F4: …", "13 – עורכים: F4 – …": an end mark, so "8 S3 upload" is no part. */
const TITLE_FORM = new RegExp(`${BEFORE}${CATEGORY}(?:\\s*[–—:-]\\s*|\\s+)(?:[^:–—\\d]{1,40}:\\s*)?${PART}${SLUG}(?=\\s*(?:[:)\\]–—]|$)|\\s-\\s)`);

/** The part id a title names, in its one written form (`13-F4`, `13-F4-quads`), else undefined. */
export function partIdOf(title: string): string | undefined {
  const m = ID_FORM.exec(title) ?? TITLE_FORM.exec(title);
  return m ? `${m[1]}-${m[2]}${m[3] ? `-${m[3].toLowerCase()}` : ""}` : undefined;
}

/** The item a task stands for: its part id, else the board id that starts its title ("A2: …"), else its own id. */
export function claimItem(id: string, title: string): string {
  return partIdOf(title) ?? (/^\s*([A-Za-z]{1,3}-?\d{1,4}):\s/.exec(title)?.[1] ?? id).toLowerCase();
}

/** A whole part's id (no slug), lower case. */
const WHOLE = new RegExp(`^${CATEGORY}-${PART}$`, "i");

/** Whether two items are the same work: the same id, or one is a whole part and the other a piece of it. */
export function sameWork(a: string, b: string): boolean {
  const [short, long] = [a.toLowerCase(), b.toLowerCase()].sort((x, y) => x.length - y.length) as [string, string];
  return short === long || (WHOLE.test(short) && long.startsWith(`${short}-`));
}

/** Whether a record keeps `holder`'s `task` from building it. */
export function claimBlocks(e: ClaimEntry, holder: string, task: string | undefined, now: number): boolean {
  if (e.state === "open") return false;
  if (e.state === "merged") return true;
  if (e.holder === holder && (!e.task || !task || e.task === task)) return false;
  return e.state === "built" || e.until > now;
}

function fileOf(item: string): string {
  const name = item.toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]{0,60}$/.test(name)) throw new Error(`Bad claim item: ${item.slice(0, 80)}`);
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

  /** Whether the inbox branch is there at all (as last fetched): then a part's claim makes `claims/`. */
  async branchThere(): Promise<boolean> {
    return (await this.d.git(this.d.repo(), ["ls-tree", "--name-only", this.ref()])).code === 0;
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
   * @returns Refused, with the record, while it (or an overlapping part) is held, built or merged by other work.
   * @throws When the claim could not be written; then it is not held.
   */
  claim(item: string, info: ClaimInfo = {}): Promise<ClaimAnswer> {
    return this.write(item, "held", info);
  }

  /** Records where a claim ended: `built` and `merged` keep others off, `open` frees the item. */
  finish(item: string, state: Exclude<ClaimState, "held">, info: ClaimInfo = {}): Promise<ClaimAnswer> {
    return this.write(item, state, info);
  }

  private write(item: string, state: ClaimState, info: ClaimInfo): Promise<ClaimAnswer> {
    const path = fileOf(item);
    const id = partIdOf(item) ?? item.toLowerCase();
    const next = this.turn.then(() => this.commit(path, id, state, info));
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** The record in a work folder that refuses `held` on `item`, if any. */
  private async inTheWay(wt: string, item: string, task: string | undefined): Promise<ClaimEntry | undefined> {
    const names = await readdir(join(wt, DIR)).catch(() => [] as string[]);
    for (const name of names.sort()) {
      if (!name.endsWith(".json") || !sameWork(name.slice(0, -5), item)) continue;
      const e = parse(await readFile(join(wt, DIR, name), "utf8"));
      if (e && claimBlocks(e, this.d.holder, task, this.now())) return { ...e, item: typeof e.item === "string" ? e.item : name.slice(0, -5) };
    }
    return undefined;
  }

  private async commit(path: string, item: string, state: ClaimState, info: ClaimInfo): Promise<ClaimAnswer> {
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
        if (state === "held") {
          const other = await this.inTheWay(wt, item, info.task);
          if (other) return { ok: false, by: other.holder, item: other.item, state: other.state ?? "held", ...(other.branch ? { branch: other.branch } : {}) };
        } else if (state !== "merged" && (old ? old.holder !== this.d.holder || old.state === "merged" : state === "open")) {
          // Nothing of ours to end. A merge is recorded by whoever did it.
          return { ok: true };
        }
        const at = this.now();
        const branch = info.branch || old?.branch;
        const task = info.task || (old?.holder === this.d.holder ? old.task : undefined);
        const entry: ClaimEntry = { item, holder: this.d.holder, state, at, until: at + (state === "held" ? CLAIM_LEASE_MS : state === "open" ? 0 : KEPT_MS), ...(branch ? { branch } : {}), ...(task ? { task } : {}) };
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
