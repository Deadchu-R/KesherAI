/**
 * Runs the tools that only read (`list_files`, `read_file`, `read_document`, `code_map`, `find_symbol`, `find_assets`)
 * on made-up files and checks the fixture kesherd's Rust port replays
 * (apps/kesherd/crates/kesher-tools/tests/tools_read.rs) still says so. After changing a tool:
 * `KESHER_GOLDEN_WRITE=1 pnpm test`, then `cargo test` in apps/kesherd.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { CODE_TOOLS, type AgentTool, type ToolContext } from "./tools.js";

/** Path under the made-up base folder, text, how many times the text is repeated. `ws` is the project. */
const FILES: Array<[string, string, number?]> = [
  ["ws/notes.txt", "one\ntwo\nthree\n"],
  ["ws/crlf.txt", "a\r\nb שלום 😀\r\n"],
  ["ws/long.ts", "export function alpha() {}\nexport class Beta {}\n// filler\n", 200],
  ["ws/huge.log", "line\n", 3000],
  ["ws/wide.txt", "w", 5000],
  ["ws/src/gamma.ts", "import { alpha } from '../long';\nexport function gamma() { alpha(); }\n"],
  ["ws/pages.md", "first page about apples. ", 400],
  ["ws/bin.dat", "a\u0000b"],
  ["ws/Assets/Player.prefab", "x"],
  ["ws/.env", "k=v"],
  ["given/extra.txt", "granted\n"],
  ["out/secret.txt", "secret\n"],
];

const CALLS: Array<[string, Record<string, unknown>]> = [
  ["list_files", {}],
  ["list_files", { path: "src" }],
  ["list_files", { path: "", glob: "**/*.ts" }],
  ["list_files", { glob: "nothing*" }],
  ["list_files", { path: "<base>/given" }],
  ["list_files", { path: "../out" }],
  ["list_files", { path: 3 }],
  ["list_files", { glob: null }],
  ["read_file", { path: "notes.txt" }],
  ["read_file", { path: "crlf.txt" }],
  ["read_file", { path: "long.ts" }],
  ["read_file", { path: "long.ts", offset: 590 }],
  ["read_file", { path: "long.ts", limit: 2 }],
  ["read_file", { path: "long.ts", offset: "3", limit: "60" }],
  ["read_file", { path: "long.ts", offset: null, limit: null }],
  ["read_file", { path: "long.ts", offset: -4, limit: -4 }],
  ["read_file", { path: "long.ts", offset: 2, limit: 0 }],
  ["read_file", { path: "huge.log" }],
  ["read_file", { path: "wide.txt" }],
  ["read_file", { path: "bin.dat" }],
  ["read_file", { path: "src" }],
  ["read_file", { path: "no.txt" }],
  ["read_file", { path: "extra.txt" }],
  ["read_file", { path: "<base>/given/extra.txt" }],
  ["read_file", { path: "<base>/out/secret.txt" }],
  ["read_file", { path: "../out/secret.txt" }],
  ["read_file", {}],
  ["read_file", { path: 7 }],
  ["read_document", { path: "pages.md" }],
  ["read_document", { path: "pages.md", from_page: 2, to_page: 3 }],
  ["read_document", { path: "pages.md", to_page: 1 }],
  ["read_document", { path: "pages.md", query: "  APPLES page " }],
  ["read_document", { path: "pages.md", query: "pears" }],
  ["read_document", { path: "<base>/out/secret.txt" }],
  ["code_map", {}],
  ["code_map", { query: "gamma" }],
  ["code_map", { path: "src" }],
  ["code_map", { path: "../out" }],
  ["find_symbol", { name: " alpha " }],
  ["find_symbol", { name: "nothing" }],
  ["find_assets", {}],
  ["find_assets", { query: "player" }],
];

test("the read tools answer as the fixture says", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kesher-read-tools-")));
  try {
    for (const [path, text, times] of FILES) {
      await mkdir(dirname(join(base, path)), { recursive: true });
      await writeFile(join(base, path), text.repeat(times ?? 1));
      await utimes(join(base, path), 1_700_000_000, 1_700_000_000);
    }
    const named = new Map<string, AgentTool>(CODE_TOOLS.map((t) => [t.spec.name, t]));
    const ctx = { workspace: join(base, "ws"), extraRoots: [join(base, "given")], signal: new AbortController().signal } as unknown as ToolContext;
    const plain = (text: string) => text.replaceAll(base, "<base>").replaceAll("\\", "/");
    const cases: unknown[] = [{ op: "files", files: FILES.map(([path, text, times]) => [path, text, times ?? 1]) }];
    for (const [tool, input] of CALLS) {
      const given = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" ? v.replaceAll("<base>", base) : v]));
      try {
        const out = await named.get(tool)!.run(given, ctx);
        cases.push({ op: "call", tool, input, output: plain(typeof out === "string" ? out : out.output) });
      } catch (err) {
        cases.push({ op: "call", tool, input, error: plain((err as Error).message) });
      }
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tools_read", cases);
    assert.deepEqual(readGolden("tools_read").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
