import { test } from "node:test";
import assert from "node:assert/strict";
import { copyWithSteps, type CopyStep } from "./clipboard.js";

const log: string[] = [];
const step = (name: string, result: boolean | "throw"): CopyStep => async () => {
  log.push(name);
  if (result === "throw") throw new Error("denied");
  return result;
};

test("stops at the first step that succeeds", async () => {
  log.length = 0;
  assert.equal(await copyWithSteps("x", [step("cap", true), step("web", true), step("exec", true)]), true);
  assert.deepEqual(log, ["cap"]);
});

test("falls through unavailable and throwing steps, in order", async () => {
  log.length = 0;
  assert.equal(await copyWithSteps("x", [step("cap", false), step("web", "throw"), step("exec", true)]), true);
  assert.deepEqual(log, ["cap", "web", "exec"]);
});

test("reports failure when every step fails", async () => {
  log.length = 0;
  assert.equal(await copyWithSteps("x", [step("cap", false), step("web", "throw"), step("exec", false)]), false);
  assert.deepEqual(log, ["cap", "web", "exec"]);
});
