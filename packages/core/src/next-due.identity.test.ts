import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { NextDue } from "./next-due.js";

type Deadline = number | "Infinity" | null;
type Step =
  | ["plan", Deadline, number]
  | ["tick", number, Deadline?]
  | ["stop"];

const scenarios: { name: string; steps: Step[] }[] = [
  {
    name: "replace the wake-up and cancel it when empty",
    steps: [
      ["plan", 900, 0], ["plan", 500, 0], ["tick", 499], ["tick", 1],
      ["plan", 800, 500], ["plan", null, 500], ["tick", 1_200_000],
    ],
  },
  {
    name: "keep the safety deadline across replans and rearm from the callback",
    steps: [
      ["plan", null, 0], ["plan", 30 * 86_400_000, 0], ["tick", 599_999],
      ["plan", 30 * 86_400_000, 599_999], ["tick", 1, 30 * 86_400_000],
      ["tick", 599_999], ["tick", 1], ["stop"],
    ],
  },
  {
    name: "round the delay up and wait at least one millisecond",
    steps: [
      ["plan", 102.25, 100], ["tick", 2], ["tick", 1],
      ["plan", 90, 100], ["tick", 1], ["plan", 100, 100], ["tick", 1],
    ],
  },
  {
    name: "use elapsed time after a wall-clock jump and reset it on stop",
    steps: [
      ["plan", "Infinity", 100], ["tick", 250.5],
      ["plan", 1_000, -10_000_000], ["stop"], ["stop"],
      ["tick", 599_749.5], ["plan", "Infinity", 1_000],
      ["tick", 599_999], ["tick", 1],
    ],
  },
];

function deadline(value: Deadline): number | undefined {
  if (value === "Infinity") return Infinity;
  return value ?? undefined;
}

test("NextDue matches the golden timer traces", async (t) => {
  const cases = [];
  for (const { name, steps } of scenarios) {
    await t.test(name, (scenario) => {
      scenario.mock.timers.enable({ apis: ["setTimeout"] });
      const arms = scenario.mock.method(globalThis, "setTimeout");
      const cancels = scenario.mock.method(globalThis, "clearTimeout");
      let elapsed = 0;
      let replan: Deadline | undefined;
      scenario.mock.method(performance, "now", () => elapsed);
      const wakes: number[] = [];
      const timer = new NextDue(() => {
        wakes.push(elapsed);
        if (replan !== undefined) timer.plan(deadline(replan), elapsed);
      });

      const out = steps.map((step) => {
        switch (step[0]) {
          case "plan":
            timer.plan(deadline(step[1]), step[2]);
            break;
          case "stop":
            timer.stop();
            break;
          case "tick":
            elapsed += step[1];
            replan = step[2];
            scenario.mock.timers.tick(step[1]);
            break;
        }
        const result = {
          delays: arms.mock.calls.map(({ arguments: [, delay] }) => delay),
          cancels: cancels.mock.callCount(),
          wakes: wakes.splice(0),
        };
        arms.mock.resetCalls();
        cancels.mock.resetCalls();
        return result;
      });
      cases.push({ name, steps, out });
    });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("next_due", cases);
  assert.deepEqual(
    readGolden("next_due").map((value) => JSON.stringify(value)),
    cases.map((value) => JSON.stringify(value)),
  );
});
