import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Hit = { line: number };
const scan = (await import(pathToFileURL(join(import.meta.dirname, "../../../scripts/test-flake-scan.mjs")).href)) as {
  scanImports(t: string): Hit[];
  scanShortLiterals(t: string): Hit[];
  scanFixedWaits(t: string): Hit[];
};

test("flake scan: import of a variable path is flagged, a file URL or a literal is not", () => {
  assert.equal(scan.scanImports("const m = await import(join(dir, 'a.js'));").length, 1);
  assert.equal(scan.scanImports("const m = await import(pathToFileURL(join(dir, 'a.js')).href);").length, 0);
  assert.equal(scan.scanImports("const m = await import('./a.js');").length, 0);
  assert.equal(scan.scanImports("// flake-scan-ok: bare name\nconst m = await import(name);").length, 0);
});

test("flake scan: a short base64-looking literal against random text is flagged, a long or non-base64 one is not", () => {
  assert.equal(scan.scanShortLiterals('assert.ok(!rec.ct.includes("pnpm"));').length, 1);
  assert.equal(scan.scanShortLiterals('assert.equal(env.ct.includes("abc"), false);').length, 1);
  assert.equal(scan.scanShortLiterals('assert.ok(!rec.ct.includes("Run pnpm test"));').length, 0);
  assert.equal(scan.scanShortLiterals('assert.ok(!rec.ct.includes("kh_"));').length, 1);
  assert.equal(scan.scanShortLiterals('assert.ok(!list.includes("pnpm"));').length, 0);
});

test("flake scan: a fixed sleep straight before an assertion is flagged; a polled one, a loop or a marked one is not", () => {
  assert.equal(scan.scanFixedWaits("  await new Promise((r) => setTimeout(r, 30));\n  assert.equal(n, 1);").length, 1);
  assert.equal(scan.scanFixedWaits("  await wait(20);\n\n  // then\n  assert.ok(x);").length, 1);
  assert.equal(scan.scanFixedWaits("  await sleep(5);\n  const y = 1;\n  assert.ok(y);").length, 0);
  assert.equal(scan.scanFixedWaits("  for (let i = 0; i < 9 && !ok; i++) await wait(10);\n  assert.ok(ok);").length, 0);
  assert.equal(scan.scanFixedWaits("  await waitFor(() => n === 1);\n  assert.equal(n, 1);").length, 0);
  assert.equal(scan.scanFixedWaits("  // flake-scan-ok: absence\n  await wait(20);\n  assert.equal(n, 0);").length, 0);
});
