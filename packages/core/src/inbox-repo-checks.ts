/**
 * The task inbox's repo-driven steps before a commit, for the things a repo's CI checks that a task's own check misses:
 * committed generated files (the repo lists how to rebuild them in its root `package.json` script
 * {@link GENERATE_SCRIPT}) and lint errors in the files the run changed (a scratch helper script left behind).
 * A repo without these (no script, no `eslint.config.*`, not pnpm) is left alone.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The root `package.json` script that rewrites the repo's committed generated files. */
export const GENERATE_SCRIPT = "inbox:generate";

/** Files eslint is asked about. */
const LINTABLE = /\.(c|m)?(j|t)sx?$/;
/** Only plain names are passed to a command (on Windows pnpm runs through cmd.exe). */
const PLAIN_PATH = /^[\w@./-]+$/;
const ESLINT_CONFIGS = ["js", "mjs", "cjs", "ts", "mts", "cts"].map((e) => `eslint.config.${e}`);

const isPnpm = (dir: string): boolean => existsSync(join(dir, "pnpm-lock.yaml"));

/**
 * The command that rebuilds the repo's generated files.
 *
 * @param dir - The task's worktree.
 * @returns The argument list, or undefined when the repo has none.
 */
export async function generateCommand(dir: string): Promise<string[] | undefined> {
  if (!isPnpm(dir)) return undefined;
  try {
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
    return typeof pkg.scripts?.[GENERATE_SCRIPT] === "string" ? ["pnpm", "-s", "run", GENERATE_SCRIPT] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The command that lints only the files a run changed. Never anything under `.claude/`, never a deleted file.
 *
 * @param dir - The task's worktree.
 * @param files - The changed files, relative to it, with `/`.
 * @returns The argument list, or undefined when there is nothing to lint or the repo does not use eslint.
 */
export function lintCommand(dir: string, files: readonly string[]): string[] | undefined {
  if (!isPnpm(dir) || !ESLINT_CONFIGS.some((c) => existsSync(join(dir, c)))) return undefined;
  const lint = files.filter((f) => LINTABLE.test(f) && PLAIN_PATH.test(f) && !f.split("/").includes(".claude") && existsSync(join(dir, f)));
  // "./" so that a file named like an option stays a file.
  return lint.length ? ["pnpm", "-s", "exec", "eslint", "--no-warn-ignored", ...lint.slice(0, 200).map((f) => `./${f}`)] : undefined;
}

/**
 * A failed command's output as one short line for the next run: the first lines, with the worktree's path as ".".
 *
 * @param out - The command's output.
 * @param dir - The task's worktree.
 */
export function failureLine(out: string, dir: string): string {
  let text = out;
  for (const d of [dir, dir.replace(/\\/g, "/")]) text = text.split(d).join(".");
  return text.split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean).slice(0, 8).join(" | ").slice(0, 280);
}
