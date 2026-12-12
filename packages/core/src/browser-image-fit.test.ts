import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// The browser extension's picture size math (apps/browser-extension/image-fit.js, a classic script), run in a bare
// context: no DOM or canvas is needed for kesherFitSize.
const FILE = fileURLToPath(new URL("../../../apps/browser-extension/image-fit.js", import.meta.url));

type Fit = (w: number, h: number, max?: number) => { width: number; height: number; scaled: boolean };

async function load(): Promise<Fit> {
  const ctx = vm.createContext({});
  vm.runInContext(`${await readFile(FILE, "utf8")}\nthis.fit = kesherFitSize;`, ctx);
  return (ctx as { fit: Fit }).fit;
}

test("image-fit: a large picture shrinks so its long side is 1568 px, keeping its shape", async () => {
  const fit = await load();
  assert.deepEqual({ ...fit(3136, 1764) }, { width: 1568, height: 882, scaled: true });
  assert.deepEqual({ ...fit(1000, 4000) }, { width: 392, height: 1568, scaled: true });
  assert.deepEqual({ ...fit(2560, 1440) }, { width: 1568, height: 882, scaled: true });
});

test("image-fit: a picture at or under the limit is left as it is, never enlarged", async () => {
  const fit = await load();
  assert.deepEqual({ ...fit(1568, 1000) }, { width: 1568, height: 1000, scaled: false });
  assert.deepEqual({ ...fit(800, 600) }, { width: 800, height: 600, scaled: false });
});

test("image-fit: odd input stays at least 1x1, and a custom limit is honoured", async () => {
  const fit = await load();
  assert.deepEqual({ ...fit(0, Number.NaN) }, { width: 1, height: 1, scaled: false });
  assert.deepEqual({ ...fit(20000, 10) }, { width: 1568, height: 1, scaled: true });
  assert.deepEqual({ ...fit(1000, 500, 100) }, { width: 100, height: 50, scaled: true });
});
