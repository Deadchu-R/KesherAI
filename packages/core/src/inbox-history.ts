import { changesVersion, scanDiff, type ScanFinding } from "./inbox-policy.js";

/** Runs git in a folder. */
type Git = (cwd: string, args: string[]) => Promise<{ code: number; out: string }>;

/** What the commits of a run hold, for the checks before a push. */
export interface RunHistory {
  /** Findings of the secrets and privacy scan, in the added lines and the messages. */
  found: ScanFinding[];
  /** Every path a commit touches, also one a later commit put back. */
  files: string[];
  /** A commit changed a package.json version field. */
  version: boolean;
  /** git could not say what the commits hold: nothing may be pushed. */
  error?: string;
}

/** The git runners keep at most this much output: a longer answer is cut. */
const OUTPUT_LIMIT = 4_000_000;
/** A run with more commits than this is not read one by one. */
const MAX_COMMITS = 500;
const SHOW = ["-c", "core.quotepath=false", "show", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-show-signature", "--src-prefix=a/", "--dst-prefix=b/"];

/**
 * Reads every commit a push of `head` would add on top of `base`: the ones already on `origin` (the remote base, an
 * earlier push) are left out. A merge is read for what it changes beyond the automatic merge of its parents.
 *
 * @param git - Runs git.
 * @param dir - The project or the task's work folder.
 * @param base - The commit the run's work is measured from.
 * @param head - What would be pushed.
 * @param me - This computer's user name and home folder.
 */
export async function runHistory(git: Git, dir: string, base: string, head: string, me: { username?: string; home?: string } = {}): Promise<RunHistory> {
  const out: RunHistory = { found: [], files: [], version: false };
  const files = new Set<string>();
  const fail = (why: string): RunHistory => ({ ...out, files: [...files], error: why });
  const read = async (args: string[]): Promise<string | undefined> => {
    const r = await git(dir, args);
    return r.code === 0 && r.out.length < OUTPUT_LIMIT ? r.out : undefined;
  };
  const list = await read(["rev-list", "--parents", head, "--not", base, "--remotes=origin"]);
  if (list === undefined) return fail("the run's commits could not be listed");
  const commits = list.split(/\r?\n/).filter((l) => /^[0-9a-f]{40,64}( [0-9a-f]{40,64})*$/.test(l)).map((l) => l.split(" "));
  if (commits.length > MAX_COMMITS) return fail(`the run has more than ${MAX_COMMITS} commits`);
  const add = (found: ScanFinding[]) => {
    for (const f of found) if (!out.found.some((x) => x.file === f.file && x.kind === f.kind)) out.found.push(f);
  };
  for (const [sha, ...parents] of commits) {
    const merge = parents.length > 1 ? ["--diff-merges=remerge"] : [];
    const message = await read(["show", "-s", "--no-show-signature", "--format=%B", sha!]);
    const names = await read([...SHOW, ...merge, "--format=", "--name-only", sha!]);
    const patch = await read([...SHOW, ...merge, "--format=", sha!]);
    if (message === undefined || names === undefined || patch === undefined) return fail(`commit ${sha!.slice(0, 12)} could not be read`);
    for (const name of names.split(/\r?\n/).filter(Boolean)) files.add(name);
    add(scanDiff(patch, me));
    // A no-reply address in a trailer is not a person's.
    add(scanDiff(["+++ commit message", ...message.replace(/<noreply@[^>\s]*>/gi, "").split("\n").map((l) => `+ ${l}`)].join("\n"), me));
    out.version ||= changesVersion(patch);
  }
  out.files = [...files];
  return out;
}
