/**
 * The look at a task's likely files before a run on a service that may train. The app's own runner and the kesherd task
 * engine's runs (kesherd-agent-run.ts) use the same one.
 */
import type { LikelyFile } from "./privacy-guard.js";
import { fileThatStops } from "./privacy-guard.js";
import { likelyReads, readWhole } from "./likely-reads.js";
import type { Git } from "./session-worktrees.js";

/**
 * The first file the task will likely read, at its base commit, that the privacy guard would stop the run on.
 *
 * @param git - Runs git; rejects on a failure.
 * @param project - The project (its published test files count).
 * @param checkout - The folder git reads in.
 * @param base - The commit or branch the run starts from.
 * @param task - The task.
 * @returns The file and what it holds, or undefined.
 */
export async function fileStoppingTask(git: Git, project: string, checkout: string, base: string, task: Parameters<typeof likelyReads>[0]): Promise<{ path: string; what: string } | undefined> {
  const tree = new Map<string, string>();
  for (const entry of (await git(checkout, ["ls-tree", "-r", "-z", "--full-tree", base])).split("\0")) {
    const m = /^100(?:644|755) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (m) tree.set(m[2]!, m[1]!);
  }
  const files: LikelyFile[] = [];
  for (const path of likelyReads(task, [...tree.keys()])) {
    const text = await git(checkout, ["cat-file", "blob", tree.get(path)!]);
    if (readWhole(path, text)) files.push({ path, text, blob: tree.get(path)! });
  }
  return fileThatStops(project, files);
}
