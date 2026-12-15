import { test } from "node:test";
import assert from "node:assert/strict";
import { isUnreachable, OFFLOAD_RELAY_MAX_BYTES, offloadKind, offloadPlan, outboxAdd, outboxBackoffMs, outboxDone, outboxDue, OUTBOX_MAX, OUTBOX_MAX_AGE_MS, type PhoneOutboxItem } from "./phone-outbox.js";

const item = (id: string, at = 0): PhoneOutboxItem<string> => ({ id, kind: "share", at, tries: 0, nextAt: at, payload: id });

test("outboxAdd keeps the newest, replaces the same id and drops old items", () => {
  let box: PhoneOutboxItem<string>[] = [];
  for (let i = 0; i < OUTBOX_MAX + 5; i++) box = outboxAdd(box, item(`a${i}`, i), i);
  assert.equal(box.length, OUTBOX_MAX);
  assert.equal(box[0]!.id, "a5");
  box = outboxAdd(box, { ...item("a5", 100), payload: "new" }, 100);
  assert.equal(box.filter((i) => i.id === "a5").length, 1);
  assert.equal(box.at(-1)!.payload, "new");
  assert.equal(outboxAdd([item("old", 0)], item("x", OUTBOX_MAX_AGE_MS), OUTBOX_MAX_AGE_MS).length, 1);
});

test("a failed send waits longer each time; a good one leaves", () => {
  let box = [item("a")];
  box = outboxDone(box, "a", false, 1000);
  assert.equal(box[0]!.tries, 1);
  assert.equal(box[0]!.nextAt, 1000 + outboxBackoffMs(1));
  assert.deepEqual(outboxDue(box, 1000), []);
  assert.equal(outboxDue(box, 1000 + outboxBackoffMs(1)).length, 1);
  assert.ok(outboxBackoffMs(2) > outboxBackoffMs(1));
  assert.equal(outboxBackoffMs(50), 10 * 60 * 1000);
  assert.deepEqual(outboxDone(box, "a", true, 2000), []);
});

test("isUnreachable tells network failures from refusals", () => {
  assert.equal(isUnreachable(new TypeError("Failed to fetch")), true);
  assert.equal(isUnreachable(new Error("503")), true);
  assert.equal(isUnreachable(503), true);
  assert.equal(isUnreachable(401), false);
  assert.equal(isUnreachable(new Error("unauthorized")), false);
});

test("offloadPlan sends heavy jobs to the computer when it answers", () => {
  const big = { kind: "transcribe" as const, bytes: 5 * 1024 * 1024 };
  const small = { kind: "vision" as const, bytes: 100 * 1024 };
  assert.equal(offloadPlan(big, "lan", true), "desktop");
  assert.equal(offloadPlan(big, "tailscale", false), "desktop");
  assert.equal(offloadPlan(big, "relay", false), "desktop");
  assert.equal(offloadPlan({ ...big, bytes: OFFLOAD_RELAY_MAX_BYTES + 1 }, "relay", false), "queue");
  assert.equal(offloadPlan({ ...big, bytes: OFFLOAD_RELAY_MAX_BYTES + 1 }, "relay", true), "phone");
  assert.equal(offloadPlan(big, undefined, true), "queue");
  assert.equal(offloadPlan(small, undefined, true), "phone");
  assert.equal(offloadPlan(small, undefined, false), "queue");
});

test("offloadKind by the file's type", () => {
  assert.equal(offloadKind("audio/ogg"), "transcribe");
  assert.equal(offloadKind("video/mp4"), "transcribe");
  assert.equal(offloadKind("image/jpeg"), "vision");
  assert.equal(offloadKind("application/pdf"), undefined);
});
