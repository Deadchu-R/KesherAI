import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findReceiptFiles } from "./playtest-receipt.js";
import { playtestReceiptsTool } from "./playtest-tool.js";

/** Runs the tool in a fresh chat folder and data folder (cleaned afterwards). */
async function withTool(files: Record<string, string>, input: Record<string, unknown>, check: (out: string, dataDir: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "playtest-tool-"));
  try {
    const workspace = join(root, "chat"), dataDir = join(root, "data");
    await mkdir(workspace, { recursive: true });
    for (const [n, c] of Object.entries(files)) await writeFile(join(workspace, n), c);
    const tool = playtestReceiptsTool({ dataDir });
    const r = await tool.run(input, { workspace, signal: new AbortController().signal, recordChange() {} } as never);
    await check(r.output, dataDir);
  } finally { await rm(root, { recursive: true, force: true }); }
}

const line = (t: number, x: number) => JSON.stringify({ t_ms: t, position: { x, y: 1, z: 0 }, velocity: { x: 5, y: 0, z: 0 }, fps: 60 });

test("a CLIP jump makes one receipt file", async () => {
  await withTool({ "s.jsonl": [line(0, 0), line(100, 1), line(200, 500)].join("\n") }, { project: "demo", stream: "s.jsonl" }, async (out, dataDir) => {
    assert.match(out, /Clipped through geometry/);
    assert.equal((await findReceiptFiles(dataDir, "demo")).length, 1);
  });
});

test("a path outside the chat folder is refused", async () => {
  await withTool({}, { project: "demo", stream: "../secret.jsonl" }, async (out, dataDir) => {
    assert.match(out, /outside this chat's folder/);
    await assert.rejects(readdir(dataDir));
  });
});

test("an empty stream makes no receipt", async () => {
  await withTool({ "s.jsonl": "" }, { project: "demo", stream: "s.jsonl" }, async (out, dataDir) => {
    assert.match(out, /No position samples/);
    await assert.rejects(readdir(dataDir));
  });
});
