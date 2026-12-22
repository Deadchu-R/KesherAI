import assert from "node:assert/strict";
import test from "node:test";
import { WEAR_TILE_DEEP_LINKS, WEAR_TILE_STATES, isWearTile, wearTileOf } from "./wear-tile.js";

const base = { online: true, approvals: 0, tasks: 0, quiet: false, now: 1000 };

test("every state is built and valid", () => {
  const cases = [
    [{}, "ok"],
    [{ tasks: 2 }, "busy"],
    [{ quiet: true }, "quiet"],
    [{ approvals: 1, tasks: 3 }, "attention"],
    [{ online: false }, "offline"],
    [{ error: true, online: false }, "error"],
  ] as const;
  for (const [over, state] of cases) {
    const t = wearTileOf({ ...base, ...over });
    assert.equal(t.state, state);
    assert.equal(t.at, 1000);
    assert.equal(t.deepLink, WEAR_TILE_DEEP_LINKS[state]);
    assert.equal(isWearTile(t), true);
  }
  assert.deepEqual(new Set(cases.map((c) => c[1])), new Set(WEAR_TILE_STATES));
});

test("values: approvals win, tasks while busy, none when ok; bad counts become zero", () => {
  assert.deepEqual(wearTileOf({ ...base, approvals: 2, tasks: 5 }).value, { n: 2, unit: "approvals" });
  assert.deepEqual(wearTileOf({ ...base, tasks: 4 }).value, { n: 4, unit: "tasks" });
  assert.deepEqual(wearTileOf({ ...base, quiet: true, tasks: 1 }).value, { n: 1, unit: "tasks" });
  assert.equal(wearTileOf(base).value, undefined);
  assert.equal(wearTileOf({ ...base, tasks: Number.NaN, approvals: -3 }).state, "ok");
});

test("isWearTile rejects malformed data", () => {
  const ok = wearTileOf(base);
  assert.equal(isWearTile(null), false);
  assert.equal(isWearTile({ ...ok, v: 2 }), false);
  assert.equal(isWearTile({ ...ok, state: "x" }), false);
  assert.equal(isWearTile({ ...ok, label: "" }), false);
  assert.equal(isWearTile({ ...ok, label: "x".repeat(13) }), false);
  assert.equal(isWearTile({ ...ok, at: Number.NaN }), false);
  assert.equal(isWearTile({ ...ok, deepLink: "https://x" }), false);
  assert.equal(isWearTile({ ...ok, value: { n: 1, unit: "bad" } }), false);
});
