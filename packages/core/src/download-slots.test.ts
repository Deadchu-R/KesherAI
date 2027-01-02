import assert from "node:assert/strict";
import { test } from "node:test";

import { DownloadSlots } from "./download-slots.js";

test("one caller gets no more than `each` slots", () => {
  const slots = new DownloadSlots(2, 10);
  assert.ok(slots.take("a"));
  assert.ok(slots.take("a"));
  assert.equal(slots.take("a"), undefined);
  assert.ok(slots.take("b"), "another caller still gets a slot");
});

test("all callers together get no more than `total` slots", () => {
  const slots = new DownloadSlots(2, 3);
  assert.ok(slots.take("a"));
  assert.ok(slots.take("a"));
  assert.ok(slots.take("b"));
  assert.equal(slots.take("b"), undefined, "the total is full, so even b gets none");
  assert.equal(slots.take("c"), undefined, "a new caller gets none either");
});

test("the release function frees one slot, and a second call frees nothing more", () => {
  const slots = new DownloadSlots(2, 2);
  const first = slots.take("a");
  const second = slots.take("a");
  assert.ok(first && second);
  assert.equal(slots.take("a"), undefined);
  first();
  first();
  assert.ok(slots.take("a"), "the freed slot can be taken");
  assert.equal(slots.take("a"), undefined, "the second call did not free a second slot");
  second();
  assert.ok(slots.take("a"), "the slot from the second release can be taken");
});

test("after a caller frees all its slots it can take up to `each` again", () => {
  const slots = new DownloadSlots(2, 5);
  const held = [slots.take("a"), slots.take("a")];
  assert.equal(slots.take("a"), undefined);
  for (const give of held) give?.();
  assert.ok(slots.take("a"));
  assert.ok(slots.take("a"));
  assert.equal(slots.take("a"), undefined, "still no more than `each` at once");
});
