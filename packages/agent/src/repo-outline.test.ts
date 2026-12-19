import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { rmRetry } from "../../core/src/test-util.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportsByLine, exportsWithTs, loadTypeScript, repoOutline, repoOutlineTool } from "./repo-outline.js";
import { CODE_TOOLS } from "./tools.js";

const SAMPLE = [
  "import { x } from './x.js';",
  "export function codeMap(root: string): string { return root; }",
  "export async function load(): Promise<void> {}",
  "export class Session {}",
  "export interface Options { a: number }",
  "export type Kind = 'a' | 'b';",
  "export enum Mode { A }",
  "export const MAX = 3, MIN = 1;",
  "const hidden = 2;",
  "function inner() {}",
  "export { x as y, hidden };",
  "export * from './more.js';",
].join("\n");

test("the TypeScript API lists only exported names", async () => {
  const ts = await loadTypeScript();
  assert.ok(ts, "typescript is a dev dependency of the repo");
  assert.deepEqual(exportsWithTs(ts, SAMPLE, "a.ts"), ["fn codeMap", "fn load", "class Session", "interface Options", "type Kind", "enum Mode", "const MAX", "const MIN", "y", "hidden", "* from ./more.js"]);
});

test("without the compiler, export lines are read one by one", () => {
  assert.deepEqual(exportsByLine(SAMPLE), ["fn codeMap", "fn load", "class Session", "interface Options", "type Kind", "enum Mode", "const MAX", "y", "hidden", "* from ./more.js"]);
});

test("the outline lists exported API, skips tests, and keeps the 1,024-token ceiling", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-outline-"));
  try {
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "a.ts"), SAMPLE);
    await writeFile(join(root, "src", "a.test.ts"), "export const inTest = 1;\n");
    await writeFile(join(root, "src", "Player.py"), "class Player:\n  def jump(self):\n    pass\n");
    for (let i = 0; i < 300; i++) await writeFile(join(root, "src", `file${i}.ts`), `export function someLongExportedFunctionName${i}() {}\nexport const anotherQuiteLongConstantName${i} = ${i};\n`);
    const out = await repoOutline(root);
    assert.ok(out.length <= 1_024 * 4, `outline is ${out.length} characters`);
    assert.match(out, /more files/);
    assert.doesNotMatch(out, /inTest/);
    const hit = await repoOutline(root, ".", "session");
    assert.match(hit.split("\n")[0]!, /^src\/a\.ts: fn codeMap, .*class Session/);
    assert.doesNotMatch(hit, /hidden = 2|inner/);
    const py = await repoOutline(root, ".", "player", 64);
    assert.match(py.split("\n")[0]!, /^src\/Player\.py: class Player/);
    assert.ok(py.length <= 64 * 4);
  } finally {
    await rmRetry(root);
  }
});

test("get_repo_outline is a read tool among the code tools", () => {
  assert.equal(repoOutlineTool.risk, "read");
  assert.ok(CODE_TOOLS.some((t) => t.spec.name === "get_repo_outline"));
});
