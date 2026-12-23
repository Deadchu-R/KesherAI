import { test } from "node:test";
import assert from "node:assert/strict";
import { TailRemote } from "./tailremote.js";

test("TailRemote only executes commands when explicitly enabled", async () => {
  const previous = process.env.KESHER_TAILREMOTE_ENABLED;
  const calls: string[][] = [];
  const run = async (executable: string, command: string) => {
    calls.push([executable, command]);
    return command;
  };
  try {
    for (const value of [undefined, "0", "true"]) {
      if (value === undefined) delete process.env.KESHER_TAILREMOTE_ENABLED;
      else process.env.KESHER_TAILREMOTE_ENABLED = value;
      const tool = new TailRemote(undefined, run);
      assert.deepEqual(await tool.status(), { state: "disabled" });
      assert.deepEqual(await tool.wake(), { state: "disabled" });
    }
    assert.deepEqual(calls, []);

    process.env.KESHER_TAILREMOTE_ENABLED = "1";
    const tool = new TailRemote(undefined, run);
    assert.deepEqual(calls, []);
    assert.deepEqual(await tool.status(), { state: "ok", output: "status" });
    assert.deepEqual(await tool.wake(), { state: "ok", output: "wake" });
    assert.deepEqual(calls, [["tailremote", "status"], ["tailremote", "wake"]]);
  } finally {
    if (previous === undefined) delete process.env.KESHER_TAILREMOTE_ENABLED;
    else process.env.KESHER_TAILREMOTE_ENABLED = previous;
  }
});

test("TailRemote reports a missing executable for status and wake", async () => {
  const tool = new TailRemote(true, async () => {
    throw Object.assign(new Error("spawn tailremote ENOENT"), { code: "ENOENT" });
  });
  assert.deepEqual(await tool.status(), { state: "missing" });
  assert.deepEqual(await tool.wake(), { state: "missing" });
});

test("TailRemote distinguishes command failure from a missing executable", async () => {
  const tool = new TailRemote(true, async () => {
    throw Object.assign(new Error("tailremote exited with code 1"), { code: 1 });
  });
  assert.deepEqual(await tool.status(), { state: "failed" });
});
