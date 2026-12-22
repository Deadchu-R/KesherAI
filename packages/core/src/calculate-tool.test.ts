import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateTools } from "./calculate-tool.js";

test("calculate answers exactly, marks a rounded value and says what it cannot do", async () => {
  const run = (expression: string) => calculateTools()[0]!.run({ expression }, {} as never);
  assert.equal((await run("0.1+0.2")).output, "3/10 = 0.3");
  assert.equal((await run("6*7")).output, "42");
  assert.match((await run("2/3")).output, /^2\/3 ≈ 0\.6{30}$/);
  assert.match((await run("sqrt(2)")).output, /^≈ 1\.41421356/);
  assert.equal((await run("1/0")).isError, true);
});
