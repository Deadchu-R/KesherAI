import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IPC_CHANNELS } from "./ipc-channels.js";

const source = (name: string): string => readFileSync(join(import.meta.dirname, name), "utf8");

/** The `CH` map written in preload.cts, as key → channel. */
function preloadMap(): Record<string, string> {
  const text = source("preload.cts");
  const body = /const CH = \{([\s\S]*?)\} as const;/.exec(text)?.[1];
  assert.ok(body, "preload.cts has its `const CH = { … } as const` map");
  const map: Record<string, string> = {};
  for (const m of body.matchAll(/^\s*(\w+):\s*"([^"]+)",?\s*$/gm)) map[m[1]!] = m[2]!;
  return map;
}

test("every channel starts with kesher: and none is used twice", () => {
  const values = Object.values(IPC_CHANNELS);
  for (const v of values) assert.match(v, /^kesher:[a-z-]+$/);
  assert.equal(new Set(values).size, values.length);
});

test("preload.cts keeps the same map as ipc-channels.ts", () => {
  assert.deepEqual(preloadMap(), { ...IPC_CHANNELS });
});

test("no channel name is written outside the maps", () => {
  // main.ts uses IPC_CHANNELS only; preload.cts only inside its CH map.
  assert.doesNotMatch(source("main.ts"), /["'`]kesher:/);
  const preload = source("preload.cts").replace(/const CH = \{[\s\S]*?\} as const;/, "");
  assert.doesNotMatch(preload, /["'`]kesher:/);
});

test("every channel in the map is used by both sides", () => {
  const main = source("main.ts");
  const preload = source("preload.cts");
  for (const key of Object.keys(IPC_CHANNELS)) {
    assert.ok(main.includes(`IPC_CHANNELS.${key}`), `main.ts uses ${key}`);
    assert.ok(preload.includes(`CH.${key}`), `preload.cts uses ${key}`);
  }
});
