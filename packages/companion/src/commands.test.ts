import test from "node:test";
import assert from "node:assert/strict";
import { commandHandler, isCommand, type CommandDeps } from "./commands.js";
import type { CommandResult, CompanionStatus } from "./types.js";
import { Watchdog } from "./watchdog.js";

function status(running: boolean, answering = running): CompanionStatus {
  return {
    at: 0,
    companion: { version: "1", pid: 1, startedAt: 0 },
    app: { running, apiAnswering: answering },
    disk: { drive: "C:", lowForUpdate: false },
    watchdog: { used: 0, max: 3, stoppedByUser: false },
    update: { phase: "idle" },
    autostart: false,
  };
}

function setup(running: boolean, answering = running) {
  const calls: string[] = [];
  const watchdog = new Watchdog();
  const deps: CommandDeps = {
    watchdog,
    now: () => 1000,
    status: async () => status(running, answering),
    startApp: async (h) => void calls.push(`start:${h}`),
    stopApp: async () => void calls.push("stop"),
    updateApp: async (): Promise<CommandResult> => (calls.push("update"), { ok: true, say: { en: "u", he: "u" } }),
    setAutostart: async (on) => void calls.push(`autostart:${on}`),
  };
  return { calls, watchdog, run: commandHandler(deps) };
}

test("only the known commands run", async () => {
  assert.equal(isCommand("restart"), true);
  assert.equal(isCommand("rm -rf"), false);
  const { run, calls } = setup(true);
  const r = await run("format-disk");
  assert.equal(r.ok, false);
  assert.deepEqual(calls, []);
});

test("start does nothing when KesherAI already runs; open starts it again (brings the window up)", async () => {
  const a = setup(true);
  assert.equal((await a.run("start")).ok, true);
  assert.deepEqual(a.calls, []);
  await a.run("open");
  assert.deepEqual(a.calls, ["start:false"]);
});

test("stop closes KesherAI and tells the watchdog it was on purpose", async () => {
  const { run, calls, watchdog } = setup(true);
  await run("stop");
  assert.deepEqual(calls, ["stop"]);
  assert.equal(watchdog.usage(0).stoppedByUser, true);
  assert.equal(watchdog.tick(false, 0).kind, "idle");
});

test("restart stops, then starts, and holds the watchdog", async () => {
  const { run, calls, watchdog } = setup(true);
  await run("restart");
  assert.deepEqual(calls, ["stop", "start:false"]);
  assert.equal(watchdog.tick(false, 2000).kind, "idle");
});

test("repair leaves a healthy KesherAI alone, starts a closed one, restarts a hung one", async () => {
  const healthy = setup(true, true);
  await healthy.run("repair");
  assert.deepEqual(healthy.calls, []);
  const down = setup(false);
  await down.run("repair");
  assert.deepEqual(down.calls, ["start:false"]);
  const hung = setup(true, false);
  await hung.run("repair");
  assert.deepEqual(hung.calls, ["stop", "start:false"]);
});

test("update runs the updater and holds the watchdog", async () => {
  const { run, calls, watchdog } = setup(true);
  await run("update");
  assert.deepEqual(calls, ["update"]);
  assert.equal(watchdog.tick(false, 5000).kind, "idle");
});

test("autostart needs a true or false", async () => {
  const { run, calls } = setup(false);
  assert.equal((await run("autostart", "yes")).ok, false);
  assert.equal((await run("autostart", true)).ok, true);
  assert.deepEqual(calls, ["autostart:true"]);
});

test("chat is a stub for stage 2", async () => {
  const r = await setup(false).run("chat");
  assert.equal(r.ok, false);
  assert.match(r.say.en, /stage 2/);
});

test("a second command while one runs is told to wait", async () => {
  let release = () => undefined as void;
  const gate = new Promise<void>((r) => (release = r));
  const calls: string[] = [];
  const run = commandHandler({
    watchdog: new Watchdog(),
    now: () => 0,
    status: async () => status(true),
    startApp: async () => undefined,
    stopApp: async () => {
      calls.push("stop");
      await gate;
    },
    updateApp: async () => ({ ok: true, say: { en: "", he: "" } }),
    setAutostart: async () => undefined,
  });
  const first = run("restart");
  await new Promise((r) => setTimeout(r, 5));
  const second = await run("restart");
  assert.equal(second.ok, false);
  release();
  assert.equal((await first).ok, true);
  assert.deepEqual(calls, ["stop"]);
});

test("a failing command reports the error instead of throwing", async () => {
  const run = commandHandler({
    watchdog: new Watchdog(),
    now: () => 0,
    status: async () => status(false),
    startApp: async () => {
      throw new Error("no exe");
    },
    stopApp: async () => undefined,
    updateApp: async () => ({ ok: true, say: { en: "", he: "" } }),
    setAutostart: async () => undefined,
  });
  const r = await run("open");
  assert.equal(r.ok, false);
  assert.match(r.say.en, /no exe/);
});
