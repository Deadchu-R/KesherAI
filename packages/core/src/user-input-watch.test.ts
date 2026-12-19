import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { HOOK_SCRIPT, readHookLines, UserInputWatch } from "./user-input-watch.js";
import { OWN_ECHO_MS, TakeOverWatch } from "./control-instant.js";

test("the hook reports only esc and input, never which key, and skips injected (the task's own) events", () => {
  const got: string[] = [];
  readHookLines("ready\r\nesc\r\ninput\nA\n13\n", (k) => got.push(k));
  assert.deepEqual(got, ["esc", "input"]);
  assert.match(HOOK_SCRIPT, /0x10\) == 0/, "keyboard: injected events skipped");
  assert.match(HOOK_SCRIPT, /0x01\) == 0/, "mouse: injected events skipped");
  assert.ok(!/vkCode.*Say|Say\(.*ReadInt32/.test(HOOK_SCRIPT), "no key code is printed");
});

test("the watch runs a hook child only while a task runs, only on Windows", () => {
  const events: string[] = [];
  let started = 0;
  let killed = 0;
  const fakeChild = () => {
    started++;
    const c = new EventEmitter() as unknown as ChildProcess & EventEmitter;
    const out = new PassThrough();
    Object.assign(c, { stdout: out, kill: () => ((killed++, c.emit("exit", 0)), true) });
    setImmediate(() => out.write("esc\n"));
    return c;
  };
  const w = new UserInputWatch((k) => events.push(k), "win32", fakeChild);
  w.set(true);
  w.set(true);
  assert.equal(started, 1, "one child");
  assert.ok(w.running);
  w.set(false);
  assert.equal(killed, 1);
  assert.equal(w.running, false);
  const mac = new UserInputWatch(() => undefined, "darwin", fakeChild);
  mac.set(true);
  assert.equal(started, 1, "nothing on other systems");
});

test("input right after the task's own action is its echo, not the owner; Esc still counts", () => {
  const w = new TakeOverWatch();
  w.own(1000);
  w.event("input", 1000 + OWN_ECHO_MS - 1);
  assert.equal(w.check(1000 + OWN_ECHO_MS - 1), "go");
  w.event("input", 1000 + OWN_ECHO_MS + 1);
  assert.equal(w.check(1000 + OWN_ECHO_MS + 1), "pause");
  w.own(10_000);
  w.event("esc", 10_001);
  w.event("esc", 10_100);
  assert.equal(w.check(10_100), "stop");
});
