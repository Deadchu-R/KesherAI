import { test } from "node:test";
import assert from "node:assert/strict";
import { calculate } from "./exact-math.js";

const exact = (s: string) => calculate(s).exact;

test("calculate keeps fractions and long numbers exact", () => {
  assert.deepEqual(calculate("0.1 + 0.2"), { exact: "3/10", decimal: "0.3", isExact: true });
  assert.equal(exact("123456789 * 987654321"), "121932631112635269");
  assert.equal(exact("1/3 + 1/6"), "1/2");
  assert.equal(calculate("1/3").isExact, false);
  assert.equal(calculate("-1/3").decimal, `-0.${"3".repeat(30)}`);
});

test("calculate follows the order of operations", () => {
  assert.equal(exact("2 + 3 * 4"), "14");
  assert.equal(exact("-2^2"), "-4");
  assert.equal(exact("2^3^2"), "512");
  assert.equal(exact("2^-2"), "1/4");
  assert.equal(exact("(1 + 2) × 4 ÷ 2"), "6");
  assert.equal(exact("5! + 17% * 100"), "137");
});

test("calculate's functions", () => {
  assert.equal(exact("sqrt(16/9)"), "4/3");
  assert.equal(calculate("sqrt(2)").decimal.slice(0, 22), "1.41421356237309504880");
  assert.equal(calculate("sqrt(2)").isExact, false);
  assert.equal(exact("mod(-7, 3)"), "2");
  assert.equal(exact("gcd(84, 30) + lcm(4, 6)"), "18");
  assert.equal(exact("max(1, 5/2, 2) - min(3, -1)"), "7/2");
  assert.equal(exact("round(-2.5) + floor(-0.5) + ceil(0.5)"), "-3");
});

test("calculate refuses what it cannot do", () => {
  assert.throws(() => calculate("1/0"), /zero/);
  assert.throws(() => calculate("9^9^9"), /too large/);
  assert.throws(() => calculate("2000!"), /0 to 1000/);
  assert.throws(() => calculate("process.exit()"), /Cannot read|Expected|Unexpected/);
  assert.throws(() => calculate("sin(1)"), /Unknown function/);
  assert.throws(() => calculate("2 2"), /Unexpected/);
  assert.throws(() => calculate("("), /too early/);
  assert.throws(() => calculate("(".repeat(100) + "1"), /nested/);
  assert.equal(exact("1^999999999999"), "1");
});

test("calculate reduces long fractions without overflowing, and refuses longer ones quickly", () => {
  assert.ok(calculate("2^9999/3^6300").exact.includes("/"));
  assert.throws(() => calculate("2^49999/3^31000"), /too large/);
});
