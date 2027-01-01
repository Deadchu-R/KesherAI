import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GeminiReader } from "./gemini-reader.js";
import { identityPaths } from "./test-identity-paths.js";

/** The runner of the `gemini_reader_*` identity cases the Rust tests replay (`tests/reader_replay/mod.rs`). */
export interface ReaderCase {
  name: string;
  files: Record<string, string>;
  /** The clock, ms (default 1000). */
  now?: number;
  /** What the design and code queues offer; absent: not wired. */
  design?: { designs: unknown[]; ending: string };
  code?: { codes: unknown[]; ending: string };
  steps: Array<[string, ...unknown[]]>;
}

export const READER_STATE = "/R/data/reader.json";
/** UTC+3, as the Rust tests' hooks say. */
const ZONE = "Etc/GMT-3";

/** The operations a case's steps name. */
export type ReaderOps = Record<string, (reader: GeminiReader, ...args: never[]) => Promise<unknown>>;

/**
 * Runs every case on the real `GeminiReader`.
 *
 * @param cases - The cases.
 * @param ops - The operations their steps name.
 * @returns Each case with what every step gave: the result, the state file and what the reader told its host.
 */
export async function runReaderCases(cases: ReaderCase[], ops: ReaderOps): Promise<unknown[]> {
  const zone = process.env.TZ;
  process.env.TZ = ZONE;
  const out = [];
  try {
    for (const c of cases) {
      const { root, real, plain } = identityPaths(await mkdtemp(join(tmpdir(), "reader-")));
      try {
        for (const [path, text] of Object.entries(c.files)) {
          await mkdir(dirname(real(path)), { recursive: true });
          await writeFile(real(path), real(text));
        }
        let calls: unknown[][] = [];
        const { design, code } = c;
        const reader = new GeminiReader({
          file: real(READER_STATE), dataDir: real("/R/data"), pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, record: async () => undefined, now: () => c.now ?? 1000,
          notify: (title, body, opts) => void calls.push(["notify", title, body, (opts as { path?: string } | undefined)?.path]),
          agentsChanged: () => void calls.push(["changed"]),
          codeLeases: async (events) => void calls.push(["codeLeases", events]),
          ...(design ? { designQueue: async () => design as never } : {}),
          ...(code ? { codeQueue: async () => code as never } : {}),
        });
        Object.assign(reader, { resetReaderData: async () => {}, dropStaleDuplicates: async () => {}, adoptInboxTasks: async () => {} });
        await reader.view();
        const seen: Array<[string, string, string]> = [];
        for (const [op, ...args] of c.steps) {
          calls = [];
          let result: unknown;
          try {
            result = await ops[op]!(reader, ...(args as never[]));
          } catch (e) {
            result = { error: (e as Error).message };
          }
          const file = await readFile(real(READER_STATE), "utf8").catch(() => "");
          seen.push([plain(JSON.stringify(result ?? null)), plain(file), plain(JSON.stringify(calls))]);
        }
        out.push({ ...c, seen });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  return out;
}
