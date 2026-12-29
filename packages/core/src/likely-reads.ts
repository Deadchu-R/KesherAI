/**
 * The files a task's run will likely read, to check them before an executor is chosen (inbox-runner.ts): the card's
 * source, the files its text names, its single-file allowed paths, and the tests beside those.
 */

/** The most files checked for one task. */
const MAX_FILES = 40;
/** read_file's own limit for a whole file (packages/agent tools.ts). */
const LARGE_FILE_LINES = 600;

/**
 * Whether a run takes this file in whole. A long document (the work list, a log) is searched, not read: read_file does
 * not return it whole, and nearly every card names one, so it does not decide the executor (the run's own guard still
 * covers what is found in it).
 *
 * @param path - The file.
 * @param text - Its content.
 */
export function readWhole(path: string, text: string): boolean {
  return text.length <= 1024 * 1024 && !text.includes("\0") && !(path.endsWith(".md") && text.split("\n").length > LARGE_FILE_LINES);
}

const NAMED = /[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,6}\b/g;

/**
 * @param task - The task's text and paths.
 * @param tree - The files of the run's base commit.
 * @returns The likely files, at most {@link MAX_FILES}, each a path of the tree.
 */
export function likelyReads(task: { title: string; goal: string; check?: string; acceptance?: string; source?: string; allowedPaths: readonly string[] }, tree: readonly string[]): string[] {
  const all = new Set(tree);
  const out = new Set<string>();
  const words = [task.source ?? "", task.title, task.goal, task.acceptance ?? "", task.check ?? "", ...task.allowedPaths.filter((p) => !p.includes("*"))].join("\n");
  for (const [raw] of words.matchAll(NAMED)) {
    const name = raw.replace(/^\.\//, "");
    if (all.has(name)) out.add(name);
    // A short name (`leak-guard.ts`) means every file called so, unless the name is too common to say which.
    else {
      const same = tree.filter((f) => f.endsWith(`/${name}`));
      if (same.length <= 3) for (const f of same) out.add(f);
    }
  }
  for (const f of [...out]) {
    const m = /^(.*)\.([cm]?[jt]sx?)$/.exec(f);
    if (m) for (const t of [`${m[1]}.test.${m[2]}`, `${m[1]}.spec.${m[2]}`]) if (all.has(t)) out.add(t);
  }
  return [...out].slice(0, MAX_FILES);
}
