/**
 * Runs the `search` tool on made-up files and checks the fixture kesherd's Rust port replays
 * (apps/kesherd/crates/kesher-tools/tests/tools_search.rs) still says so. After changing the tool:
 * `KESHER_GOLDEN_WRITE=1 pnpm test`, then `cargo test` in apps/kesherd.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { CODE_TOOLS, type ToolContext } from "./tools.js";

/** Path under the made-up base folder, text, how many times the text is repeated. `ws` is the project. Lower-case names: both sides order them alike. */
const FILES: Array<[string, string, number?]> = [
  ["ws/src/alpha.ts", "export function alpha() {}\nexport class Beta {}\n// foo( in a note\nconst a = alpha();\n"],
  ["ws/src/deep/user.ts", "import { alpha } from \"../alpha\";\r\nexport const user = () => alpha();\r\n"],
  ["ws/notes.md", "Alpha plan.\nSecond line abc 12.\nשלום עולם\n"],
  ["ws/many.txt", "needle\n", 400],
  ["ws/wide.txt", "wide ", 100],
  ["ws/bin.dat", "alpha\u0000"],
  ["given/extra.ts", "export function gamma() {}\n"],
];

const CALLS: Array<Record<string, unknown>> = [
  { pattern: "alpha" },
  { pattern: "\\bfunction\\s+\\w+\\(", path: "src" },
  { pattern: "alpha", glob: "**/*.md" },
  { pattern: "alpha", glob: "*.ts", path: "src" },
  { pattern: "foo(" },
  { pattern: "[a" },
  { pattern: "*alpha" },
  { pattern: "line \\w+ \\d{2}\\.$" },
  { pattern: "שלום" },
  { pattern: "needle" },
  { pattern: "wide" },
  { pattern: "gamma", path: "<base>/given" },
  { pattern: "gamma" },
  { pattern: "zzz", path: "src" },
  { pattern: "alpha", path: "missing" },
  { pattern: "alpha", glob: 7 },
  {},
];

test("the search tool answers as the fixture says", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kesher-search-")));
  try {
    for (const [path, text, times] of FILES) {
      await mkdir(dirname(join(base, path)), { recursive: true });
      await writeFile(join(base, path), text.repeat(times ?? 1));
    }
    const search = CODE_TOOLS.find((t) => t.spec.name === "search")!;
    const ctx = { workspace: join(base, "ws"), extraRoots: [join(base, "given")], signal: new AbortController().signal } as unknown as ToolContext;
    const plain = (text: string) => text.replaceAll(base, "<base>").replace(/<base>[^\s:,)]*/g, (p) => p.replaceAll("\\", "/"));
    const cases: unknown[] = [{ op: "files", files: FILES.map(([path, text, times]) => [path, text, times ?? 1]) }];
    for (const input of CALLS) {
      const given = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" ? v.replaceAll("<base>", base) : v]));
      try {
        const out = await search.run(given, ctx);
        cases.push({ op: "call", tool: "search", input, output: plain(typeof out === "string" ? out : out.output) });
      } catch (err) {
        cases.push({ op: "call", tool: "search", input, error: plain((err as Error).message) });
      }
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tools_search", cases);
    assert.deepEqual(readGolden("tools_search").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
