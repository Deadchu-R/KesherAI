import assert from "node:assert/strict";
import { test } from "node:test";
import { ComputerControl, type Backend } from "./computer.js";
import { KesherdComputer, machineHandedOver, startKesherdComputer } from "./kesherd-computer.js";
import type { UiaClient } from "./uia-worker.js";

const wire = { target: { url: "http://127.0.0.1:7429", token: "test-token-0123456789" }, dataDir: "/made/up", name: "Computer control" };

/** A computer control over a made-up screen and worker: `done` holds what would have touched the computer. */
function world() {
  const w = { done: [] as string[], enabled: true, paused: false, stoppedAt: 0, handed: true, front: { app: "notepad", title: "made up" }, idleMs: 1_000_000, onForeground: undefined as (() => void) | undefined };
  const note = async (what: string) => void w.done.push(what);
  const backend: Backend = {
    screenshot: async () => ({ png: Buffer.from("made up"), scale: 1, width: 10, height: 10 }),
    foreground: async () => (w.onForeground?.(), w.front),
    cursor: async () => [1, 1],
    inputState: async () => ({ cursor: [1, 1], idleMs: w.idleMs }),
    activate: async (app) => (w.done.push(`activate ${app}`), true),
    click: (x, y, button) => note(`click ${x},${y} ${button}`),
    move: (x, y) => note(`move ${x},${y}`),
    type: (t) => note(`type ${t}`),
    key: (k) => note(`key ${k}`),
    scroll: () => note("scroll"),
  };
  const uia: UiaClient = { call: async <T>(op: string) => (w.done.push(`uia ${op}`), {} as T), kill: () => void w.done.push("uia killed"), running: () => false };
  const computer = new ComputerControl(() => w.enabled, () => undefined, backend, { uia, peer: { stoppedAt: () => w.stoppedAt, stop: () => undefined, paused: () => w.paused } });
  const host = new KesherdComputer({ wire, computer, handedOver: () => w.handed });
  const run = (name: string, args: Record<string, unknown> = {}, signal = new AbortController().signal) => host.run(name, args, signal);
  return { w, computer, run };
}

const INPUTS: Array<[string, Record<string, unknown>]> = [
  ["screen.click", { x: 1, y: 1 }],
  ["screen.move", { x: 1, y: 1 }],
  ["screen.type", { text: "a" }],
  ["screen.key", { combo: "enter" }],
  ["screen.scroll", { x: 1, y: 1, amount: 3 }],
  ["screen.activate", { app: "notepad" }],
  ["uia.call", { op: "setValue", args: {}, timeoutMs: 1000 }],
];

test("only the machine group handed to kesherd starts and serves", async () => {
  assert.equal(machineHandedOver({}), false);
  assert.equal(machineHandedOver({ enabled: false, owners: { machine: "kesherd" } }), false);
  assert.equal(machineHandedOver({ enabled: true, owners: { tasks: "kesherd" } }), false);
  assert.equal(machineHandedOver({ enabled: true, owners: { machine: "kesherd" } }), true);
  const { w, computer, run } = world();
  assert.equal(startKesherdComputer({ wire, computer, handedOver: () => false }), undefined);
  w.handed = false;
  for (const [name, args] of [...INPUTS, ["screen.screenshot", { maxWidth: 800 }], ["screen.can", {}], ["person.resume", {}]] as typeof INPUTS) {
    await assert.rejects(run(name, args), /not handed over/, name);
  }
  assert.deepEqual(w.done, []);
});

test("reads and inputs reach the made-up computer while nothing forbids them", async () => {
  const { w, run } = world();
  assert.deepEqual(await run("screen.can"), { zoom: false, drag: false, activate: true, cursor: true, uia: true });
  assert.equal(((await run("screen.screenshot", { maxWidth: 800 })) as { png: string }).png, Buffer.from("made up").toString("base64"));
  assert.deepEqual(await run("screen.cursor"), { x: 1, y: 1 });
  await run("screen.click", { x: 2, y: 3, right: true });
  await run("screen.type", { text: "made up" });
  await run("uia.call", { op: "tree", args: {}, timeoutMs: 1000 });
  assert.deepEqual(w.done, ["click 2,3 right", "type made up", "uia tree"]);
});

test("off and paused refuse every read and input", async () => {
  for (const [set, why] of [[{ enabled: false }, /is off/], [{ paused: true }, /pause/i]] as const) {
    const { w, run } = world();
    Object.assign(w, set);
    for (const [name, args] of [...INPUTS, ["screen.screenshot", { maxWidth: 800 }], ["screen.foreground", {}], ["uia.call", { op: "tree", args: {}, timeoutMs: 1 }]] as typeof INPUTS) {
      await assert.rejects(run(name, args), why, name);
    }
    assert.deepEqual(w.done, []);
  }
});

test("a Stop holds input back until the person writes again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { w, computer, run } = world();
  computer.stop();
  w.done.length = 0;
  for (const [name, args] of INPUTS) await assert.rejects(run(name, args), /pressed Stop/, name);
  await assert.rejects(run("screen.screenshot", { maxWidth: 800 }), /pressed Stop/);
  t.mock.timers.tick(20_000);
  await run("screen.screenshot", { maxWidth: 800 });
  await assert.rejects(run("screen.type", { text: "a" }), /pressed Stop/, "still held after the ten seconds");
  computer.userSpoke("c1");
  await run("screen.type", { text: "a" });
  // The browser's Stop too.
  t.mock.timers.tick(1000);
  w.stoppedAt = Date.now();
  await assert.rejects(run("screen.click", { x: 1, y: 1 }), /pressed Stop/);
  assert.deepEqual(w.done, ["type a"]);
});

test("the person's hand holds input until Continue", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { w, run } = world();
  await run("screen.type", { text: "a" });
  t.mock.timers.tick(5000);
  w.idleMs = 0;
  assert.equal(await run("person.active"), true);
  await assert.rejects(run("screen.type", { text: "b" }), /mouse or keyboard/);
  w.idleMs = 1_000_000;
  await assert.rejects(run("screen.click", { x: 1, y: 1 }), /mouse or keyboard/);
  await run("person.resume");
  await run("screen.type", { text: "c" });
  assert.deepEqual(w.done, ["type a", "type c"]);
});

test("never types into a browser, a terminal, a password screen or a secure window", async () => {
  const { w, run } = world();
  for (const front of [{ app: "chrome", title: "x" }, { app: "WindowsTerminal", title: "x" }, { app: "notepad", title: "Sign in - password" }, { app: "consent", title: "User Account Control" }]) {
    w.front = front;
    await assert.rejects(run("screen.type", { text: "a" }), front.app);
    await assert.rejects(run("screen.key", { combo: "enter" }), front.app);
    await assert.rejects(run("uia.call", { op: "holdKey", args: {}, timeoutMs: 1 }), front.app);
  }
  assert.deepEqual(w.done, []);
});

test("a call given up, a Pause during the last read and a malformed call do nothing", async () => {
  const { w, run } = world();
  await assert.rejects(run("screen.type", { text: "a" }, AbortSignal.abort()), /given up/);
  w.onForeground = () => void (w.paused = true);
  await assert.rejects(run("screen.click", { x: 1, y: 1 }), /pause/i);
  w.onForeground = undefined;
  w.paused = false;
  for (const [name, args] of [["screen.click", { x: "1", y: 1 }], ["screen.type", {}], ["screen.activate", { app: "a;b" }], ["screen.activate", { app: "chrome" }], ["uia.call", { op: "quit", args: {}, timeoutMs: 1 }], ["uia.call", { op: "tree", args: [], timeoutMs: 1 }], ["files.delete", {}]] as typeof INPUTS) {
    await assert.rejects(run(name, args), Error, name);
  }
  assert.deepEqual(w.done, []);
});

/** A made-up UI Automation worker: one window of `app` with one button, `u1`. `onPing` plays a slow start. */
function uiaWorld(app: string, title = "made up") {
  const w = { done: [] as string[], scopes: [] as unknown[], onPing: undefined as (() => void) | undefined };
  const window = { handle: 7, app, title, pid: 1 };
  const node = { ref: "u1", depth: 1, type: "Button", name: "Approve", enabled: true, patterns: ["Invoke"] };
  const uia: UiaClient = {
    call: async <T>(op: string, args: Record<string, unknown> = {}) => {
      if (op === "ping") return (w.onPing?.(), {} as T);
      w.done.push(op);
      w.scopes.push(args.scope);
      return { windows: [window], window, nodes: [node], node } as T;
    },
    kill: () => undefined,
    running: () => false,
  };
  const backend = { screenshot: async () => ({ png: Buffer.from("x"), scale: 1, width: 1, height: 1 }), foreground: async () => ({ app: "notepad", title: "made up" }), click: async () => undefined, move: async () => undefined, type: async () => undefined, key: async () => undefined, scroll: async () => undefined } as Backend;
  const computer = new ComputerControl(() => true, () => undefined, backend, { uia });
  const host = new KesherdComputer({ wire, computer, handedOver: () => true });
  const call = (op: string, args: Record<string, unknown> = {}) => host.run("uia.call", { op, args, timeoutMs: 1000 }, new AbortController().signal);
  return { w, computer, call, node };
}

const NAMED: Array<[string, Record<string, unknown>]> = [
  ["act", { scope: "c1", ref: "u1", action: "invoke" }],
  ["setValue", { scope: "c1", ref: "u1", value: "a" }],
  ["focus", { window: 7 }],
  ["move", { window: 7, monitor: 1 }],
];

test("a control or a window the app has not read itself is never acted on", async () => {
  const { w, call } = uiaWorld("notepad");
  for (const [op, args] of NAMED) await assert.rejects(call(op, args), /again/, op);
  assert.deepEqual(w.done, []);
  await call("tree", { scope: "c1" });
  await call("windows");
  for (const [op, args] of NAMED) await call(op, args);
  assert.deepEqual(w.done, ["tree", "windows", "act", "setValue", "focus", "move"]);
  assert.equal(w.scopes[0], "kesherd:c1", "kesherd's refs are its own");
  await assert.rejects(call("act", { scope: "c2", ref: "u1", action: "invoke" }), /again/);
});

test("KesherAI's own buttons and system settings are never pressed by ref", async () => {
  for (const app of ["KesherAI", "regedit"]) {
    const { w, call } = uiaWorld(app);
    await call("tree", { scope: "c1" });
    await call("windows");
    await assert.rejects(call("act", { scope: "c1", ref: "u1", action: "invoke" }), app);
    await assert.rejects(call("setValue", { scope: "c1", ref: "u1", value: "a" }), app);
    assert.deepEqual(w.done, ["tree", "windows"]);
  }
});

test("a sign-in or UAC window's controls are not passed on", async () => {
  const { call } = uiaWorld("consent", "User Account Control");
  await assert.rejects(call("tree", { scope: "c1" }), /sign-in window/);
  await assert.rejects(call("wait", { scope: "c1" }), /sign-in window/);
});

test("a Stop while the worker starts stops the action", async () => {
  const { w, computer, call } = uiaWorld("notepad");
  await call("tree", { scope: "c1" });
  w.onPing = () => computer.stop();
  await assert.rejects(call("act", { scope: "c1", ref: "u1", action: "invoke" }), /pressed Stop/);
  assert.deepEqual(w.done, ["tree"]);
});

test("a self-work worker never serves the computer", () => {
  const { computer } = world();
  assert.equal(startKesherdComputer({ wire, computer, handedOver: () => true, worker: true }), undefined);
});

test("KesherAI and system settings are never started or brought to the front; a password's value is not passed on", async () => {
  const { w, run } = world();
  for (const app of ["KesherAI", "regedit"]) await assert.rejects(run("screen.activate", { app }), /cannot be brought/, app);
  assert.deepEqual(w.done, []);
  const u = uiaWorld("notepad");
  Object.assign(u.node, { password: true, value: "made up" });
  assert.equal(((await u.call("tree", { scope: "c1" })) as { nodes: Array<{ value?: string }> }).nodes[0]!.value, undefined);
});
