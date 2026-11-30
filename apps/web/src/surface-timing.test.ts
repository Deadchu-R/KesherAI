import assert from "node:assert/strict";
import { test } from "node:test";
import { KEEP, noteOpen, noteShown, surfaceTimes, timedLoader } from "./surface-timing";

test("an open is kept with its load time only the first time, and only the last opens", async () => {
  assert.equal(noteShown("code"), undefined);
  noteOpen("code");
  const load = timedLoader("code", async () => ({ default: 1 }));
  assert.deepEqual(await load(), { default: 1 });
  const first = noteShown("code")!;
  assert.equal(first.id, "code");
  assert.ok(typeof first.loadMs === "number" && first.openMs >= 0);
  noteOpen("code");
  assert.equal(noteShown("code")!.loadMs, undefined);
  for (let i = 0; i < KEEP + 5; i++) {
    noteOpen("video");
    noteShown("video");
  }
  const all = surfaceTimes();
  assert.equal(all.length, KEEP);
  assert.ok(all.every((t) => t.id === "video"));
  assert.equal(typeof (globalThis as { kesherSurfaceTimes?: unknown }).kesherSurfaceTimes, "function");
});
