import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { opencodeCoder, shellNote } from "./server/build-inbox.js";

test("an inbox run does not end while its own background command runs", async () => {
  const events = [{ type: "assistant", text: "Started the tests." }];
  const session = Object.assign(new EventEmitter(), { events, info: () => ({ status: "idle" }), setUnattended: () => undefined, setWriteGuard: () => undefined });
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
