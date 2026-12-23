/**
 * Builds a small project, asks the `read_file` and `list_files` tools about it, and checks the file kesherd's Rust port
 * replays (apps/kesherd/crates/kesher-core/tests/agent_files.rs) still says so. After changing a tool:
 * `KESHERD_FIXTURES=1 pnpm test`, then `cargo test` in apps/kesherd.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CODE_TOOLS, type ToolContext } from "./tools.js";

const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/agent-files.tsv", import.meta.url);
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

/** Files: path (under the base folder), text, how many times the text is repeated. `ws` is the project. */
const FILES: Array<[string, string, number?]> = [
  ["ws/a.txt", "one\ntwo\r\nthree\n"],
  ["ws/B.txt", "\uFEFFbom\rlone"],
  ["ws/b2.txt", ""],
  ["ws/_x.txt", "x"],
  ["ws/.env", "k=v"],
  ["ws/a-b.txt", "x"],
  ["ws/a_b.txt", "x"],
  ["ws/a b.txt", "x"],
  ["ws/A.md", "x"],
  ["ws/10.txt", "x"],
  ["ws/9.txt", "x"],
  ["ws/src/app.ts", "const a = 1;\n"],
  ["ws/src/deep/b.cs", "class B {}\n"],
  ["ws/src/שלום.txt", "שלום\n"],
  ["ws/node_modules/no.js", "x"],
  ["ws/.git/HEAD", "x"],
  ["ws/logs/600.txt", "line\n", 599],
  ["ws/logs/601.txt", "line\n", 600],
  ["ws/logs/long.txt", `${"y".repeat(5000)}\n`, 12],
  ["ws/logs/big.txt", "0123456789 abcdefghij\n", 3000],
  ["ws/logs/tie.txt", "z".repeat(1024), 1280],
  ["ws/bin.dat", "a\u0000b"],
  ["ws/huge.txt", "0123456789abcdef", 330_000],
  ["ws/..dots", "x"],
  ["given/Assets/A.cs", "a\n"],
  ["given/only.txt", "o\n"],
  ["out/secret.txt", "secret\n"],
];
/** Links: path, what it points to (relative to the link's folder). */
const LINKS: Array<[string, string]> = [
  ["ws/in-link", "src"],
  ["ws/out-link", "../out"],
  ["ws/out-file", "../out/secret.txt"],
  ["ws/dangling-out", "../out/new.txt"],
  ["ws/dangling-in", "src/new.txt"],
  // Links through links: refused when the end is outside.
  ["ws/chain", "dangling-out"],
  ["ws/through", "out-link/new.txt"],
  ["ws/back", "out-link/../x"],
  ["ws/hop", "dangling-in"],
];

const LISTS: Array<[string, string]> = [["", ""], [".", "**/*.ts"], ["", "*.txt"], ["", "src/*.{ts,cs}"], ["", "**/*.TXT"], ["", "a?b.txt"], ["src", ""], ["src", "src/**"], ["in-link", ""], ["a.txt", ""], ["nope", ""], ["..", ""], ["out-link", ""], ["$B/given", ""], ["$B/given", "Assets/*"], ["$B/out", ""], ["node_modules", ""]];
/** path, offset, limit ("" = not given). */
const READS: Array<[string, string, string]> = [
  ...["a.txt", "B.txt", "b2.txt", "src/app.ts", "src/../a.txt", "in-link/app.ts", "$B/ws/a.txt", "$B/given/only.txt", "only.txt", "Assets/A.cs", "..dots", "logs/600.txt", "logs/601.txt", "logs/long.txt", "logs/big.txt", "bin.dat", "huge.txt", "nope.txt", "src", "", "../out/secret.txt", "$B/out/secret.txt", "out-link/secret.txt", "out-file", "dangling-out", "dangling-in", "a.txt/x", "src/../../out/secret.txt", "chain", "through", "back", "hop"].map((p): [string, string, string] => [p, "", ""]),
  ["logs/601.txt", "1", ""],
  ["logs/601.txt", "", "5"],
  ["logs/big.txt", "2990", "1"],
  ["logs/big.txt", "100", "200"],
  ["logs/big.txt", "9999", ""],
  ["logs/big.txt", "0", "0"],
  ["logs/long.txt", "3", "100"],
  ["a.txt", "4", ""],
];

async function answers(): Promise<string[]> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kesherd-files-")));
  try {
    const out: string[] = [];
    const add = (...f: string[]) => out.push(f.map(esc).join("\t"));
    for (const [path, text, times] of FILES) {
      await mkdir(dirname(join(base, path)), { recursive: true });
      await writeFile(join(base, path), text.repeat(times ?? 1));
      add("file", path, text, String(times ?? 1));
    }
    for (const [path, to] of LINKS) {
      await symlink(to, join(base, path));
      add("link", path, to);
    }
    const ctx: ToolContext = { workspace: join(base, "ws"), extraRoots: [join(base, "given")], signal: new AbortController().signal, recordChange: () => {} };
    const run = async (name: string, input: Record<string, unknown>) => {
      const tool = CODE_TOOLS.find((t) => t.spec.name === name)!;
      try {
        return ["ok", (await tool.run(input, ctx)).output.replaceAll(base, "$B")];
      } catch (err) {
        // The system's own words for a failed call differ between Node and Rust.
        const message = (err as NodeJS.ErrnoException).code || /^E[A-Z]+: /.test((err as Error).message) ? "system" : (err as Error).message.replaceAll(base, "$B");
        return ["error", message];
      }
    };
    const here = (p: string) => p.replace("$B", base);
    for (const [path, glob] of LISTS) add("list", path, glob, ...(await run("list_files", { path: here(path), ...(glob ? { glob } : {}) })));
    for (const [path, offset, limit] of READS) {
      add("read", path, offset, limit, ...(await run("read_file", { path: here(path), ...(offset ? { offset: Number(offset) } : {}), ...(limit ? { limit: Number(limit) } : {}) })));
    }
    return out;
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

// Links need no special rights only on POSIX; the fixture is made and checked there.
test("kesherd's file tools fixture matches these tools", { skip: process.platform === "win32" }, async () => {
  const now = `${(await answers()).join("\n")}\n`;
  if (process.env.KESHERD_FIXTURES) await writeFile(FIXTURE, now);
  const saved = (await readFile(FIXTURE, "utf8")).replace(/\r\n/g, "\n");
  assert.ok(saved === now, "apps/kesherd's agent-files.tsv is stale: run with KESHERD_FIXTURES=1, then cargo test");
});
