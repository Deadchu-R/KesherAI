import assert from "node:assert/strict";
import { test } from "node:test";
import { setBounded } from "./bounded-cache.js";

test("setBounded: keeps at most max entries, dropping expired ones first and then the oldest", () => {
  const c = new Map<string, { at: number }>();
  setBounded(c, "a", { at: 0 }, 3, 1000, 10);
  setBounded(c, "b", { at: 900 }, 3, 1000, 910);
  setBounded(c, "c", { at: 950 }, 3, 1000, 960);
  setBounded(c, "d", { at: 1100 }, 3, 1000, 1100);
  assert.deepEqual([...c.keys()], ["b", "c", "d"], "a was expired");
  setBounded(c, "e", { at: 1110 }, 3, 1000, 1110);
  assert.deepEqual([...c.keys()], ["c", "d", "e"], "nothing expired: the oldest goes");
  setBounded(c, "d", { at: 1120 }, 3, 1000, 1120);
  assert.deepEqual([...c.keys()], ["c", "e", "d"], "a key stored again moves to the newest place");
});
