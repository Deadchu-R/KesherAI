import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// The screen imports ui/Button, which imports a stylesheet node cannot load.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { sentences } = await import("./ReadAlong.js");

test("read-along splits into sentences and leaves out code and markup", () => {
  assert.deepEqual(sentences("## כותרת\nאינסולין מוריד סוכר. הוא הורמון!\n```js\nx()\n```\n- **נקודה** אחת"), ["כותרת", "אינסולין מוריד סוכר.", "הוא הורמון!", "נקודה אחת"]);
});
