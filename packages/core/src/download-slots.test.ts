import assert from "node:assert/strict";
import test from "node:test";
import { DownloadSlots } from "./download-slots.js";

test("take gives a release function while both limits have room", () => {
  const slots = new DownloadSlots(2, 3);
  assert.equal(typeof slots.take("a"), "function");
});

test("take refuses a caller that already holds each slots", () => {
  const slots = new DownloadSlots(2, 5);
  assert.ok(slots.take("a"));
  assert.ok(slots.take("a"));
  assert.equal(slots.take("a"), undefined);
  assert.ok(slots.take("b"), "another caller still has room");
});

test("take refuses everyone once all callers together hold total", () => {
  const slots = new DownloadSlots(2, 3);
  assert.ok(slots.take("a"));
  assert.ok(slots.take("a"));
  assert.ok(slots.take("b"));
  assert.equal(slots.take("c"), undefined);
  assert.equal(slots.take("b"), undefined);
});

test("calling the release function frees the slot", () => {
  const slots = new DownloadSlots(1, 1);
  const release = slots.take("a");
  assert.ok(release);
  assert.equal(slots.take("a"), undefined);
  release();
  assert.ok(slots.take("a"), "the slot is free again");
});

test("calling the same release function twice frees only one slot", () => {
  const slots = new DownloadSlots(2, 2);
  const first = slots.take("a");
  assert.ok(first);
  assert.ok(slots.take("a"));
  first();
  first();
  assert.equal(slots.take("a"), undefined, "the second slot is still held");
  assert.equal(slots.take("b"), undefined, "the total is still full");
});
