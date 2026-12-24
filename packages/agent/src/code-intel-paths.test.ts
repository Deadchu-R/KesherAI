import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { codeMapTool } from "./code-intel.js";
import type { ToolContext } from "./tools.js";

test("code_map's path stays inside the project and the granted folders", async () => {
  const base = await mkdtemp(join(tmpdir(), "kesher-codemap-"));
  try {
    for (const [file, name] of [["ws/src/a.ts", "inside"], ["given/b.ts", "given"], ["out/c.ts", "secretName"]] as const) {
      await mkdir(join(base, file, ".."), { recursive: true });
      await writeFile(join(base, file), `export function ${name}() {}\n`);
    }
    const ctx: ToolContext = { workspace: join(base, "ws"), extraRoots: [join(base, "given")], signal: new AbortController().signal, recordChange: () => {} };
    const map = async (path: string) => (await codeMapTool.run({ path }, ctx)).output as string;
    assert.match(await map("src"), /inside/);
    assert.match(await map(join(base, "given")), /given/);
    await assert.rejects(map("../out"), /outside/);
    await assert.rejects(map(join(base, "out")), /outside/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
