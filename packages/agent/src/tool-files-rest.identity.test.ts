/**
 * Runs `view_image`, `send_file` and `open_in_chat` on made-up files and checks the fixture kesherd's Rust port replays
 * (apps/kesherd/crates/kesher-tools/tests/tools_files_rest.rs) still says so. After changing a tool:
 * `KESHER_GOLDEN_WRITE=1 pnpm test`, then `cargo test` in apps/kesherd.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { openInChatTool, sendFileTool } from "./send-file.js";
import { viewImageTool, type AgentTool, type ToolContext } from "./tools.js";

/** Path under the made-up base folder, text, how many times the text is repeated. `ws` is the project. */
const FILES: Array<[string, string, number?]> = [
  ["ws/shot.png", "png bytes"],
  ["ws/photo.JPG", "x", 1536],
  ["ws/half.webp", "x", 512],
  ["ws/a.jpeg", "x", 511],
  ["ws/big.gif", "0123456789abcdef", 524_289],
  ["ws/notes.txt", "notes\n"],
  ["ws/sub/שלום.md", "שלום\n"],
  ["ws/..dots", "dots"],
  ["ws/dir.png/inner.txt", "x"],
  ["given/pic.png", "granted"],
  ["given/report.pdf", "%PDF"],
  ["given/.env", "k=v"],
  ["given/noext", "n"],
  ["out/secret.png", "secret"],
];

const CALLS: Array<[string, Record<string, unknown>]> = [
  ...["shot.png", "[Attached: shot.png]", "[ מצורף : photo.JPG ] ", "attached:half.webp", "a.jpeg", "big.gif", "notes.txt", "no.png", "dir.png", "pic.png", "<base>/given/pic.png", "<base>/out/secret.png", "../out/secret.png", ""].map(
    (path): [string, Record<string, unknown>] => ["view_image", { path }],
  ),
  ["view_image", {}],
  ["view_image", { path: 7 }],
  ["send_file", { path: "notes.txt" }],
  ["send_file", { path: "sub/שלום.md", caption: "  one\n two\t\tthree ", display: "attach" }],
  ["send_file", { path: "shot.png", caption: 5, display: "other" }],
  ["send_file", { path: "shot.png", caption: `${"c".repeat(299)}  tail` }],
  ["send_file", { path: "..dots" }],
  ["send_file", { path: "<base>/given/report.pdf" }],
  ["send_file", { path: "<base>/given/report.pdf" }],
  ["send_file", { path: "<base>/given/report.pdf", caption: "again" }],
  ["send_file", { path: "<base>/given/.env" }],
  ["send_file", { path: "<base>/given/.env" }],
  ["send_file", { path: "<base>/given/noext" }],
  ["send_file", { path: "<base>/given/noext" }],
  ["send_file", { path: "dir.png" }],
  ["send_file", { path: "missing.txt" }],
  ["send_file", { path: "<base>/out/secret.png" }],
  ["send_file", {}],
  ...Array.from({ length: 10 }, (): [string, Record<string, unknown>] => ["send_file", { path: "notes.txt" }]),
  ["open_in_chat", { path: "notes.txt" }],
  ["open_in_chat", { path: " <base>/given/pic.png " }],
  ["open_in_chat", {}],
  ["open_in_chat", { path: "notes.txt", item: "#/docs/a" }],
  ["open_in_chat", { path: "missing.txt" }],
  ["open_in_chat", { path: 3, item: "  " }],
  ...[
    "#/docs/abc_-1", "  #/sheets/x\n", "#/slides/y", "#/study", "#/study/course.1/part", "#/study/.x", "#/canvas/c1", "#/usage", "#/settings", "#/settings/privacy", "#/settings/nope",
    "#/p/plugin-1/page", "#/panel/a/b", "#/s/plug/surface/item.v2", "#/s/plug/surface/item.", "#/docs/שלום", "#/docs/", "#/docs/a/b", "https://example.com/#/usage", "#/usage\n#/docs/a", `#/docs/${"a".repeat(81)}`,
  ].map((item): [string, Record<string, unknown>] => ["open_in_chat", { item }]),
];

const TOOLS: Record<string, AgentTool> = { view_image: viewImageTool, send_file: sendFileTool, open_in_chat: openInChatTool };

test("view_image, send_file and open_in_chat answer as the fixture says", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kesher-files-rest-")));
  try {
    for (const [path, text, times] of FILES) {
      await mkdir(dirname(join(base, path)), { recursive: true });
      await writeFile(join(base, path), text.repeat(times ?? 1));
    }
    const ctx = { workspace: join(base, "ws"), extraRoots: [join(base, "given")], signal: new AbortController().signal } as unknown as ToolContext;
    const plain = (text: string) => text.replaceAll(base, "<base>").replaceAll("\\", "/");
    const cases: unknown[] = [{ op: "files", files: FILES.map(([path, text, times]) => [path, text, times ?? 1]) }];
    for (const [tool, input] of CALLS) {
      const given = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" ? v.replaceAll("<base>", base) : v]));
      try {
        const out = await TOOLS[tool]!.run(given, ctx);
        const result = typeof out === "string" ? { output: out } : out;
        cases.push({ op: "call", tool, input, result: { ...result, output: plain(result.output) } });
      } catch (err) {
        cases.push({ op: "call", tool, input, error: plain((err as Error).message) });
      }
    }
    // The copies of granted files are in sent/, each under its own name.
    const copies = await Promise.all(["..dots", "report.pdf", "report (2).pdf", "report (3).pdf", ".env", ".env (2)", "noext (2)"].map((n) => readFile(join(base, "ws/sent", n), "utf8")));
    cases.push({ op: "copies", copies });
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tools_files_rest", cases);
    assert.deepEqual(readGolden("tools_files_rest").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
