import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cargoEnv, opencodeCoder, shellNote } from "./server/build-inbox.js";
import { checkLimitMs, RUST_CHECK } from "./inbox-runner.js";

test("an inbox run does not end while its own background command runs", async () => {
  const events = [{ type: "assistant", text: "Started the tests." }];
  const session = Object.assign(new EventEmitter(), { events, info: () => ({ status: "idle" }), setUnattended: () => undefined, setTempCleanup: () => undefined, isTempCleanup: () => false, setWriteGuard: () => undefined });
  let looks = 0;
  const chats = {
    create: async () => ({ id: "c" }),
    open: async () => ({ session }),
    send: async () => undefined,
    stop: () => undefined,
    setRun: async () => undefined,
    commandRunning: () => {
      if (++looks < 2) return true;
      events.push({ type: "assistant", text: "The tests passed." });
      return false;
    },
  };
  const coder = opencodeCoder({ config: {} as never, registry: {} as never, chats: () => chats as never });
  const states: string[] = [];
  const r = await coder.run({ worktree: ".", title: "t", prompt: "p", model: "opencode-go/mimo-v2.6-pro", signal: new AbortController().signal, onStep: () => undefined, pulse: (s) => void states.push(s) });
  assert.equal(r.text, "The tests passed.");
  assert.equal(states[0], "busy");
});

test("on Windows the run is told the shell is cmd.exe", () => {
  assert.match(shellNote("win32"), /cmd\.exe.*findstr for grep/);
  assert.equal(shellNote("linux"), "");
});

test("a cargo check is given time for a cold build", () => {
  assert.equal(checkLimitMs(RUST_CHECK.split(" ")), 30 * 60_000);
  assert.equal(checkLimitMs(["pnpm", "test"]), 10 * 60_000);
  assert.equal(cargoEnv(["cargo", "test"]).CARGO_PROFILE_TEST_DEBUG, "0");
  assert.deepEqual(cargoEnv(["pnpm", "test"]), {});
});

test("an inbox run whose tools the service refused fails with the service's words", async () => {
  const events = [{ type: "assistant", text: "I cannot reach files." }];
  const session = Object.assign(new EventEmitter(), { events, toolsRefusal: "tools are not accepted", info: () => ({ status: "idle" }), setUnattended: () => undefined, setTempCleanup: () => undefined, isTempCleanup: () => false, setWriteGuard: () => undefined });
  const chats = { create: async () => ({ id: "c" }), open: async () => ({ session }), send: async () => undefined, stop: () => undefined, setRun: async () => undefined };
  const coder = opencodeCoder({ config: {} as never, registry: {} as never, chats: () => chats as never });
  await assert.rejects(coder.run({ worktree: ".", title: "t", prompt: "p", model: "opencode-go/mimo-v2.6-pro", signal: new AbortController().signal, onStep: () => undefined }), /refused the request with tools.*tools are not accepted/);
});
