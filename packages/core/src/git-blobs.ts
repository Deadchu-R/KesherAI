/**
 * Reads many files out of git with ONE process (`git cat-file --batch`) instead of two per file (`cat-file -s` then
 * `show`). On Windows every spawn costs 50-200 ms and an antivirus scan, so the old pair per file starved the PC
 * (0.6.572: 185 pairs in 20 minutes made every screen switch slow).
 */
import { spawn } from "node:child_process";

/** One file read from git: its size, and its text unless it is over the limit. */
export interface BlobRead {
  /** Size in bytes. */
  size: number;
  /** The text (UTF-8); absent when the file is bigger than the limit asked for. */
  text?: string;
}

/** Reads the files `specs` (`<ref>:<path>` or a blob id) of a repository; a missing one is absent from the result. */
export type BlobReader = (repo: string, specs: readonly string[], maxBytes: number) => Promise<Map<string, BlobRead>>;

/**
 * Parses the output of `git cat-file --batch`: per object a header line (`<id> <type> <size>` or `<name> missing`),
 * then (for an object) its bytes and a newline.
 *
 * @param out - The whole output.
 * @param specs - The names asked for, in order (the output keeps the order).
 * @param maxBytes - Text over this many bytes is not decoded (its size is still reported).
 * @returns Each found object by its spec.
 */
export function parseBatch(out: Buffer, specs: readonly string[], maxBytes: number): Map<string, BlobRead> {
  const res = new Map<string, BlobRead>();
  let pos = 0;
  for (const spec of specs) {
    const nl = out.indexOf(10, pos);
    if (nl < 0) break;
    const header = out.toString("utf8", pos, nl).split(" ");
    pos = nl + 1;
    const size = Number(header[2]);
    if (header[1] === "missing" || header[1] === "ambiguous" || !Number.isInteger(size)) continue;
    if (header[1] === "blob") res.set(spec, size > maxBytes ? { size } : { size, text: out.toString("utf8", pos, pos + size) });
    pos += size + 1;
  }
  return res;
}

/**
 * Reads files from git with a single `git cat-file --batch` process.
 *
 * @param git - The git program.
 * @param env - The environment for it.
 * @returns A {@link BlobReader}.
 */
export function batchReader(git: () => string, env: () => NodeJS.ProcessEnv = () => process.env): BlobReader {
  return (repo, specs, maxBytes) =>
    new Promise((resolve) => {
      // A name with a line break would be read as two names.
      const names = [...new Set(specs)].filter((s) => s && !/[\r\n]/.test(s));
      if (!names.length) return resolve(new Map());
      const child = spawn(git(), ["cat-file", "--batch"], { cwd: repo, windowsHide: true, env: { ...env(), GIT_TERMINAL_PROMPT: "0" } });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => child.kill(), 60_000);
      child.stdout.on("data", (b: Buffer) => chunks.push(b));
      child.stderr.on("data", () => undefined);
      child.stdin.on("error", () => undefined);
      child.on("error", () => {
        clearTimeout(timer);
        resolve(new Map());
      });
      child.on("close", () => {
        clearTimeout(timer);
        resolve(parseBatch(Buffer.concat(chunks), names, maxBytes));
      });
      child.stdin.end(`${names.join("\n")}\n`);
    });
}

/**
 * The slow way, one pair of commands per file: for tests with a fake git, and where the batch process cannot start.
 *
 * @param git - Runs git with arguments in a folder.
 * @returns A {@link BlobReader}.
 */
export function pairReader(git: (cwd: string, args: string[]) => Promise<{ code: number; out: string }>): BlobReader {
  return async (repo, specs, maxBytes) => {
    const res = new Map<string, BlobRead>();
    for (const spec of new Set(specs)) {
      const size = await git(repo, ["cat-file", "-s", spec]);
      const n = Number(size.out.trim());
      if (size.code !== 0 || !Number.isFinite(n)) continue;
      if (n > maxBytes) {
        res.set(spec, { size: n });
        continue;
      }
      const body = await git(repo, ["show", spec]);
      if (body.code === 0) res.set(spec, { size: n, text: body.out });
    }
    return res;
  };
}
