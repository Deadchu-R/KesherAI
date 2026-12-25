import { test } from "node:test";
import assert from "node:assert/strict";
import { calcCorrect, doseByWeight, dropRate, infusionRate, practiceProblem, pumpRate, tabletsToGive, volumeToGive, type CalcKind } from "./study-clinical.js";

const invalidNumber = /Every number must be above zero/;

test("volumeToGive divides by stock strength and scales by stock volume", () => {
  assert.deepEqual(volumeToGive(75, 50, 2), {
    value: 3, unit: "mL", steps: ["75 mg ÷ 50 mg × 2 mL = 3 mL"],
  });
  assert.equal(volumeToGive(2, 3, 1).value, 0.67);
  assert.throws(() => volumeToGive(NaN, 50, 2), invalidNumber);
  assert.throws(() => volumeToGive(75, 0, 2), invalidNumber);
  assert.throws(() => volumeToGive(75, 50, 0), invalidNumber);
});

test("tabletsToGive returns a fractional tablet count rounded to two decimals", () => {
  assert.deepEqual(tabletsToGive(75, 50), {
    value: 1.5, unit: "tab", steps: ["75 mg ÷ 50 mg = 1.5"],
  });
  assert.equal(tabletsToGive(50, 150).value, 0.33);
  assert.throws(() => tabletsToGive(NaN, 50), invalidNumber);
  assert.throws(() => tabletsToGive(75, 0), invalidNumber);
});

test("doseByWeight multiplies by weight and applies a maximum dose", () => {
  assert.equal(doseByWeight(2, 30).value, 60);
  assert.equal(doseByWeight(2, 30, 80).value, 60);
  assert.equal(doseByWeight(2, 30, 60).steps.length, 1);
  assert.deepEqual(doseByWeight(2, 30, 50), {
    value: 50, unit: "mg", steps: ["2 mg/kg × 30 kg = 60 mg", "60 mg > 50 mg (max) → 50 mg"],
  });
  assert.equal(doseByWeight(0.125, 9).value, 1.13);
  assert.throws(() => doseByWeight(NaN, 30), invalidNumber);
  assert.throws(() => doseByWeight(2, 0), invalidNumber);
});

test("doseByWeight rejects a negative maximum dose", { todo: "The optional maximum bypasses input validation" }, () => {
  assert.throws(() => doseByWeight(2, 30, -1), invalidNumber);
});

test("pumpRate divides volume by hours and rounds to one decimal", () => {
  assert.deepEqual(pumpRate(500, 4), {
    value: 125, unit: "mL/h", steps: ["500 mL ÷ 4 h = 125 mL/h"],
  });
  assert.equal(pumpRate(500, 12).value, 41.7);
  assert.throws(() => pumpRate(NaN, 4), invalidNumber);
  assert.throws(() => pumpRate(500, 0), invalidNumber);
});

test("dropRate rounds drops per minute to whole drops", () => {
  assert.equal(dropRate(120, 60, 20).value, 40);
  assert.equal(dropRate(100, 60, 20).value, 33);
  assert.deepEqual(dropRate(75, 40, 20), {
    value: 38, unit: "gtt/min", steps: ["75 mL × 20 gtt/mL ÷ 40 min = 37.5 → 38 gtt/min"],
  });
  assert.throws(() => dropRate(NaN, 60, 20), invalidNumber);
  assert.throws(() => dropRate(120, 0, 20), invalidNumber);
  assert.throws(() => dropRate(120, 60, 0), invalidNumber);
});

test("infusionRate converts micrograms per minute before dividing by concentration", () => {
  assert.equal(infusionRate(5, 80, 400, 500).value, 30);
  assert.deepEqual(infusionRate(5, 70, 400, 500), {
    value: 26.3, unit: "mL/h", steps: [
      "5 mcg/kg/min × 70 kg = 350 mcg/min",
      "350 mcg/min × 60 ÷ 1000 = 21 mg/h",
      "400 mg ÷ 500 mL = 0.8 mg/mL",
      "21 mg/h ÷ 0.8 mg/mL = 26.3 mL/h",
    ],
  });
  assert.throws(() => infusionRate(NaN, 70, 400, 500), invalidNumber);
  assert.throws(() => infusionRate(5, 0, 400, 500), invalidNumber);
  assert.throws(() => infusionRate(5, 70, 0, 500), invalidNumber);
  assert.throws(() => infusionRate(5, 70, 400, 0), invalidNumber);
});

const highestRandom = 1 - Number.EPSILON / 2;
const practiceCases: Array<[kind: CalcKind, random: number, values: Record<string, number>, value: number, unit: string]> = [
  ["volume", 0, { doseMg: 12.5, haveMg: 25, perMl: 1 }, 0.5, "mL"],
  ["volume", 0.5, { doseMg: 150, haveMg: 100, perMl: 5 }, 7.5, "mL"],
  ["volume", highestRandom, { doseMg: 125, haveMg: 500, perMl: 10 }, 2.5, "mL"],
  ["tablets", 0, { doseMg: 2.5, tabletMg: 5 }, 0.5, "tab"],
  ["tablets", 0.5, { doseMg: 100, tabletMg: 50 }, 2, "tab"],
  ["tablets", highestRandom, { doseMg: 1500, tabletMg: 500 }, 3, "tab"],
  ["weight", 0, { mgPerKg: 0.1, kg: 8 }, 0.8, "mg"],
  ["weight", 0.5, { mgPerKg: 2, kg: 50 }, 100, "mg"],
  ["weight", highestRandom, { mgPerKg: 15, kg: 85 }, 1275, "mg"],
  ["rate", 0, { volumeMl: 250, hours: 2 }, 125, "mL/h"],
  ["rate", 0.5, { volumeMl: 500, hours: 8 }, 62.5, "mL/h"],
  ["rate", highestRandom, { volumeMl: 1000, hours: 24 }, 41.7, "mL/h"],
  ["drops", 0, { volumeMl: 100, minutes: 30, dropFactor: 20 }, 67, "gtt/min"],
  ["drops", 0.5, { volumeMl: 500, minutes: 120, dropFactor: 60 }, 250, "gtt/min"],
  ["drops", highestRandom, { volumeMl: 1000, minutes: 480, dropFactor: 60 }, 125, "gtt/min"],
  ["infusion", 0, { mcgPerKgMin: 2, kg: 50, drugMg: 200, bagMl: 250 }, 7.5, "mL/h"],
  ["infusion", 0.5, { mcgPerKgMin: 5, kg: 70, drugMg: 400, bagMl: 500 }, 26.3, "mL/h"],
  ["infusion", highestRandom, { mcgPerKgMin: 10, kg: 90, drugMg: 800, bagMl: 500 }, 33.8, "mL/h"],
];

for (const [kind, random, values, value, unit] of practiceCases) {
  test(`practiceProblem generates a ${kind} calculation with random input ${random}`, () => {
    const problem = practiceProblem(kind, () => random);
    assert.equal(problem.kind, kind);
    assert.deepEqual(problem.values, values);
    assert.equal(problem.result.value, value);
    assert.equal(problem.result.unit, unit);
  });
}

test("calcCorrect accepts both 1% boundaries and uses a minimum tolerance of 0.05", () => {
  const result = { value: 100, unit: "mL/h", steps: [] };
  assert.deepEqual([98.99, 99, 100, 101, 101.01].map((answer) => calcCorrect(answer, result)),
    [false, true, true, true, false]);
  const smallResult = { value: 0.5, unit: "tab", steps: [] };
  assert.equal(calcCorrect(0.46, smallResult), true);
  assert.equal(calcCorrect(0.56, smallResult), false);
  assert.equal(calcCorrect(NaN, smallResult), false);
  assert.equal(calcCorrect(Infinity, smallResult), false);
  assert.equal(calcCorrect(0, { ...smallResult, value: 0 }), true);
});

test("calcCorrect includes the decimal tolerance boundary", { todo: "Floating-point subtraction can exceed the tolerance at the boundary" }, () => {
  assert.equal(calcCorrect(0.55, { value: 0.5, unit: "tab", steps: [] }), true);
});

test("calcCorrect checks the whole-drop answer without a percentage allowance", () => {
  const result = { value: 250, unit: "gtt/min", steps: [] };
  assert.equal(calcCorrect(250, result), true);
  assert.equal(calcCorrect(249, result), false);
  assert.equal(calcCorrect(251, result), false);
});

test("calcCorrect requires a whole number for drops", { todo: "Fractional answers that round to the expected count are accepted" }, () => {
  assert.equal(calcCorrect(249.5, { value: 250, unit: "gtt/min", steps: [] }), false);
});
