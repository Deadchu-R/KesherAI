import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportedSymbols, formatOutline, repoOutline } from "./repo-outline.js";

test("exportedSymbols finds exports only (regex fallback)", () => {
  const src = "export function a() {}\nfunction hidden() {}\nexport class B {}\nexport type C = 1;\nexport const d = 1;";
  assert.deepEqual(exportedSymbols(src, "x.ts"), ["function a", "class B", "type C", "const d"]);
});

test("formatOutline stays under the token ceiling and says what is left out", () => {
  const entries = Array.from({ length: 500 }, (_, i) => ({ path: `src/file${i}.ts`, symbols: ["function alpha", "class Beta"] }));
  const out = formatOutline(entries, 100);
  assert.ok(out.length <= 100 * 4);
  assert.match(out, /more files not shown/);
});

test("repoOutline outlines a folder, skips tests and ignored folders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "outline-"));
  try {
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "node_modules"));
    await writeFile(join(dir, "src", "a.ts"), "export function go() {}\nexport interface Opts { x: number }\n");
    await writeFile(join(dir, "src", "a.test.ts"), "export const t = 1;\n");
    await writeFile(join(dir, "node_modules", "z.ts"), "export const z = 1;\n");
    const out = await repoOutline(dir);
    assert.match(out, /src\/a\.ts: .*go/);
    assert.match(out, /interface Opts/);
    assert.doesNotMatch(out, /a\.test|node_modules/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
