import { test } from "node:test";
import assert from "node:assert/strict";
import { DownloadSlots } from "./download-slots.js";

test("one caller can hold at most each slots", () => {
  const slots = new DownloadSlots(2, 4);

  assert.ok(slots.take("first"));
  assert.ok(slots.take("first"));
  assert.equal(slots.take("first"), undefined);
  assert.ok(slots.take("second"));
});

test("all callers together can hold at most total slots", () => {
  const slots = new DownloadSlots(2, 3);

  assert.ok(slots.take("first"));
  assert.ok(slots.take("first"));
  assert.ok(slots.take("second"));
  assert.equal(slots.take("second"), undefined);
  assert.equal(slots.take("third"), undefined);
});

test("releasing a slot opens it for the same caller or another caller", () => {
  const slots = new DownloadSlots(1, 1);
  const release = slots.take("first");
  assert.ok(release);
  assert.equal(slots.take("first"), undefined);
  assert.equal(slots.take("second"), undefined);

  release();
  const releaseAgain = slots.take("first");
  assert.ok(releaseAgain);
  assert.equal(slots.take("second"), undefined);

  releaseAgain();
  assert.ok(slots.take("second"));
});

test("releasing the same slot twice does not increase either limit", () => {
  const slots = new DownloadSlots(1, 2);
  const release = slots.take("first");
  assert.ok(release);

  release();
  release();

  assert.ok(slots.take("first"));
  assert.equal(slots.take("first"), undefined);
  assert.ok(slots.take("second"));
  assert.equal(slots.take("third"), undefined);
});
