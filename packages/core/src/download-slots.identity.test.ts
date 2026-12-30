import assert from "node:assert/strict";
import { test } from "node:test";

import { DownloadSlots } from "./download-slots.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** One step of a scenario: take a slot for `who`, or give back the slot taken at `slot` (in take order). */
type Step = { op: "take"; who: string } | { op: "release"; slot: number };

/**
 * Runs one scenario through the TypeScript class and records what each step gave back: `true` when a take
 * got a slot or a release was the first for its slot, `false` when a take got none or a release was a repeat.
 *
 * @param each - The most one caller holds at once.
 * @param total - The most all of them hold at once.
 * @param steps - The scenario, in order.
 * @returns The result of each step.
 */
function run(each: number, total: number, steps: Step[]): boolean[] {
  const slots = new DownloadSlots(each, total);
  const releases: Array<() => void> = [];
  const released: boolean[] = [];
  const out: boolean[] = [];
  for (const step of steps) {
    if (step.op === "take") {
      const release = slots.take(step.who);
      if (release) {
        releases.push(release);
        released.push(false);
        out.push(true);
      } else {
        out.push(false);
      }
    } else {
      const release = releases[step.slot];
      if (released[step.slot]) {
        release();
        out.push(false);
      } else {
        released[step.slot] = true;
        release();
        out.push(true);
      }
    }
  }
  return out;
}

/** The scenarios, made up: per-caller and total limits, zero and negative limits, fractions, Hebrew names. */
const scenarios: Array<{ each: number; total: number; steps: Step[] }> = [
  {
    each: 1,
    total: 10,
    steps: [
      { op: "take", who: "a" },
      { op: "take", who: "a" },
      { op: "take", who: "b" },
      { op: "release", slot: 0 },
      { op: "take", who: "a" },
      { op: "release", slot: 0 },
      { op: "release", slot: 1 },
      { op: "take", who: "a" },
    ],
  },
  {
    each: 10,
    total: 2,
    steps: [
      { op: "take", who: "a" },
      { op: "take", who: "b" },
      { op: "take", who: "c" },
      { op: "release", slot: 0 },
      { op: "take", who: "c" },
      { op: "release", slot: 1 },
      { op: "take", who: "d" },
    ],
  },
  { each: 0, total: 10, steps: [{ op: "take", who: "a" }] },
  { each: 10, total: 0, steps: [{ op: "take", who: "a" }] },
  {
    each: -1,
    total: 5,
    steps: [{ op: "take", who: "a" }],
  },
  {
    each: 5,
    total: -1,
    steps: [{ op: "take", who: "a" }],
  },
  {
    each: 1.5,
    total: 2.5,
    steps: [
      { op: "take", who: "a" },
      { op: "take", who: "a" },
      { op: "take", who: "a" },
      { op: "take", who: "b" },
      { op: "take", who: "c" },
      { op: "release", slot: 0 },
      { op: "take", who: "a" },
      { op: "release", slot: 1 },
    ],
  },
  {
    each: 1,
    total: 10,
    steps: [
      { op: "take", who: "אבי" },
      { op: "take", who: "אבי" },
      { op: "take", who: "נועה" },
      { op: "release", slot: 0 },
      { op: "take", who: "אבי" },
      { op: "release", slot: 1 },
      { op: "take", who: "נועה" },
    ],
  },
  {
    each: 1,
    total: 2,
    steps: [
      { op: "take", who: "" },
      { op: "take", who: "" },
      { op: "take", who: "x" },
      { op: "release", slot: 0 },
      { op: "take", who: "" },
    ],
  },
  {
    each: 2,
    total: 3,
    steps: [
      { op: "take", who: "a" },
      { op: "take", who: "a" },
      { op: "take", who: "b" },
      { op: "take", who: "a" },
      { op: "take", who: "c" },
      { op: "release", slot: 0 },
      { op: "take", who: "c" },
      { op: "release", slot: 1 },
      { op: "take", who: "a" },
    ],
  },
  {
    each: 1,
    total: 1,
    steps: [
      { op: "take", who: "a" },
      { op: "take", who: "b" },
      { op: "release", slot: 0 },
      { op: "release", slot: 0 },
      { op: "take", who: "b" },
      { op: "release", slot: 1 },
    ],
  },
];

test("download_slots golden fixture matches the TypeScript", () => {
  const cases = scenarios.map((scenario) => ({
    each: scenario.each,
    total: scenario.total,
    steps: scenario.steps,
    out: run(scenario.each, scenario.total, scenario.steps),
  }));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("download_slots", cases);
  const golden = readGolden("download_slots");
  assert.equal(golden.length, cases.length, "fixture case count");
  for (let i = 0; i < cases.length; i++) {
    assert.equal(JSON.stringify(golden[i]), JSON.stringify(cases[i]), `case ${i}`);
  }
});
