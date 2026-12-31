import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error the golden helper is plain JavaScript
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { parseProblem } from "./sympy-parse.js";

const TEXTS = [
  "x + 2 = 5",
  "2x = 10",
  "x^2 - 4 = 0",
  "x**2 = 9",
  "3(x + 1) = 12",
  "x/2 + y = 3; x - y = 0",
  "x + y = 3\ny - x = 1",
  "sqrt(x) = 3",
  "log(x) = 1",
  "ln(x) + abs(y) = sin(z) + cos(a) + tan(b)",
  "asin(x) + acos(y) + atan(z) + exp(w) = 1",
  "pi * r^2 = 10",
  "0.5x = 2",
  ".25 x = 1",
  "1.50x = 3",
  "x = 1.",
  "x = .",
  "-x = -3",
  "+-+x = 1",
  "--x = 1",
  "x^-1 = 2",
  "x^(1/2) = 3",
  "x^0.5 = 3",
  "2^3 = x",
  "2^101 = x",
  "2^100 = x",
  "(2^10)^2 = x",
  "(2^10)^11 = x",
  "x^y = 4",
  "2^(1/0) = x",
  "2^(0*1/0) = x",
  "2^(2^2) = x",
  "2^(x^2) = 4",
  "x^2^3 = 8",
  "A + b = 1",
  "z + a + m = 0",
  "x = x",
  "x +",
  "x + * 2 = 1",
  "(x = 1",
  "x) = 1",
  "xy = 3",
  "foo = 3",
  "sin x = 1",
  "sqrt = 1",
  "x = 1 = 2",
  "x + 1",
  "",
  "   ",
  ";;\n",
  "1 = 1",
  "x = 1; y = 2; z = 3; a = 4; b = 5; c = 6",
  "x = 1; y = 2; z = 3; a = 4; b = 5; c = 6; d = 7",
  "a = 1; b = 2; c = 3; d = 4; e = 5; f = 6",
  "a+b+c+d+e+f+g = 1",
  "x = " + "9".repeat(30),
  "x = " + "9".repeat(31),
  "x = 0." + "1".repeat(29),
  "x = 0." + "1".repeat(30),
  "x = " + "(".repeat(30) + "1" + ")".repeat(30),
  "x = " + "(".repeat(70) + "1" + ")".repeat(70),
  "x = " + "-".repeat(59) + "1",
  "x = " + "-".repeat(70) + "1",
  "x = " + "1+".repeat(260) + "1",
  "x = 1 +\t2 + 3",
  "x = 1 $ 2",
  "x = 1 ; ; y = 2",
  "x é = 1",
  "שלום = 3",
  "x + 1 = ש",
  "x = 'שלום'",
  "x = 3 א",
  "x + 2 = 5;\nשלום",
  "x === 3",
  "x = 3 !",
  "1.2.3 = x",
];

const cases = TEXTS.map((text) => {
  try {
    return { text, result: parseProblem(text) };
  } catch (e) {
    return { text, error: (e as Error).message };
  }
});

test("sympy_parse: the Rust port gives the same trees and messages", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("sympy_parse", cases);
  const golden = readGolden("sympy_parse") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c)));
});
