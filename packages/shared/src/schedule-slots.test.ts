import assert from "node:assert/strict";
import { test } from "node:test";
import { canAddSchedule, MAX_SCHEDULES_PER_ACCOUNT, nextSlot, type SlotSchedule } from "./schedule-slots.js";

const H = 3_600_000;

test("the cap is ten per account", () => {
  const list: SlotSchedule[] = Array.from({ length: MAX_SCHEDULES_PER_ACCOUNT }, (_, i) => ({ account: "a", startMs: i * H }));
  assert.equal(canAddSchedule(list, "a"), false);
  assert.equal(canAddSchedule(list, "b"), true);
  assert.equal(nextSlot(list, "a", 0, false), undefined);
});

test("heavy runs spread across 5-hour windows", () => {
  assert.equal(nextSlot([], "a", 0, true), 0);
  const one: SlotSchedule[] = [{ account: "a", startMs: 0, heavy: true }];
  assert.equal(nextSlot(one, "a", H, true), 5 * H);
  assert.equal(nextSlot(one, "a", H, false), H);
});
