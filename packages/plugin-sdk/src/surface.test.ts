import { test } from "node:test";
import assert from "node:assert/strict";
import { surfaceAddress, surfaceResult } from "./surface.js";

test("a surface address is built from valid parts only", () => {
  assert.equal(surfaceAddress("example-notes", "note", "n_1.v2"), "#/s/example-notes/note/n_1.v2");
  assert.throws(() => surfaceAddress("Example", "note", "n1"));
  assert.throws(() => surfaceAddress("p", "note", "../x"));
  assert.throws(() => surfaceAddress("p", "note", "a b"));
});

test("a tool result names the address in the sentence the chat reads, and the chat's reader finds the same item", () => {
  const out = surfaceResult('Made the note "Plan".  ', "example-notes", "note", "n1");
  assert.equal(out, 'Made the note "Plan".\nThe user sees it at #/s/example-notes/note/n1.');
  // The same pattern the chat uses (apps/web/src/plugin-surfaces.ts), including the full stop after the address.
  const m = /#\/s\/([a-z0-9-]{1,60})\/([a-z0-9-]{1,60})\/([\w-](?:[\w.-]{0,78}[\w-])?)(?![\w-])/.exec(out)!;
  assert.deepEqual([m[1], m[2], m[3]], ["example-notes", "note", "n1"]);
});
