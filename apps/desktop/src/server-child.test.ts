import { test } from "node:test";
import assert from "node:assert/strict";
import { IpcBridge, portPair } from "./ipc-bridge.js";
import { startSeparateServer, type ForkFn, type ForkedProcess, type WindowHooks } from "./server-child.js";
import type { HostStatus } from "./server-protocol.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

/** Window hooks that record what the server process asked. */
function hooks(log: string[] = []): WindowHooks {
  return {
    init: async () => ({ webDir: "w", lipsyncScript: "l", pluginRoots: [], version: "1", packaged: false, repo: "o/r", sealing: false, virtualCamera: false, idleSec: 0, metrics: [], displays: [], noAutoUpdate: true }),
    unsealLegacy: (b) => b.map((x) => `open:${x}`),
    renderPdf: async () => new Uint8Array([1]),
    notify: () => true,
    focusApp: () => void log.push("focus"),
    restartApp: () => void log.push("restart"),
    screenShot: async () => ({ png: Buffer.from([1]), jpeg: Buffer.from([2]), tiny: Buffer.from([3]) }),
    displayCapture: async () => [],
    displayList: () => [],
    viewing: () => undefined,
    idleSec: () => 0,
    metrics: () => [],
    vcam: async () => undefined,
    install: async (req) => (log.push(`install:${req.file}:${req.auto}`), { exited: Promise.resolve(7) }),
    log: (line) => void log.push(line),
  };
}

/** A fake fork: each process is an in-memory bridge whose "server" side the test drives. */
function fakeFork(onServer: (server: IpcBridge, proc: { exit(code: number): void }) => void): { fork: ForkFn; count: () => number } {
  let n = 0;
  const fork: ForkFn = () => {
    n++;
    const [mine, theirs] = portPair();
    const server = new IpcBridge(theirs);
    const msg = new Set<(m: unknown) => void>();
    const exits = new Set<(c: number) => void>();
    mine.onMessage((m) => msg.forEach((f) => f(m)));
    const proc: ForkedProcess = {
      pid: 100 + n,
      postMessage: (m) => mine.post(m),
      on: (_e, fn) => msg.add(fn),
      off: (_e, fn) => msg.delete(fn),
      once: (_e, fn) => exits.add(fn),
      kill: () => (setTimeout(() => exits.forEach((f) => f(1)), 1), true),
    };
    const control = { exit: (code: number) => exits.forEach((f) => f(code)) };
    server.handle("shutdown", () => (setTimeout(() => control.exit(0), 1), true));
    queueMicrotask(() => onServer(server, control));
    return proc;
  };
  return { fork, count: () => n };
}

const FAST = { startTimeoutMs: 300, restartTimeoutMs: 300, heartbeatMs: 1_000, backoffFirstMs: 2, healthPollMs: 2 };

test("a healthy server process gives a link; init and old secrets are answered by the window hooks", async () => {
  let initSeen = false;
  let opened: unknown;
  const { fork } = fakeFork((server) => {
    void (async () => {
      initSeen = !!(await server.request("init"));
      opened = await server.request("unseal-legacy", { blobs: ["a", 3, "b"] });
      server.handle<undefined, HostStatus>("status", () => ({ port: 7420, notificationsDesktop: false, keepAwake: true, serving: false, working: true }));
      server.handle("roots", () => ["/out"]);
      server.handle("device-peer", (id) => (id === "pc" ? { url: "http://x", token: "t" } : null));
      server.emit("ready", { url: "http://127.0.0.1:7420" });
    })();
  });
  const r = await startSeparateServer({ fork, entry: "host.js", health: async () => true, hooks: hooks(), heapMb: 1024, timings: FAST });
  assert.ok("link" in r);
  assert.equal(initSeen, true);
  assert.deepEqual(opened, ["open:a", "open:b"]);
  const link = r.link;
  assert.equal(link.separate, true);
  assert.equal(link.port(), 7420);
  assert.equal((await link.refresh()).working, true);
  assert.equal(link.status().notificationsDesktop, false);
  assert.deepEqual(await link.roots(), ["/out"]);
  assert.deepEqual(await link.devicePeer("pc"), { url: "http://x", token: "t" });
  assert.equal(await link.devicePeer("other"), undefined);
  await link.close();
});

test("a server process that never gets healthy gives an error (main.ts then falls back to in-process)", async () => {
  const { fork } = fakeFork(() => undefined);
  const r = await startSeparateServer({ fork, entry: "host.js", health: async () => true, hooks: hooks(), heapMb: 1024, timings: { ...FAST, startTimeoutMs: 40 } });
  assert.ok("error" in r);
});

test("a server process that keeps crashing is given up and main.ts is told (it then runs the server in-process)", async () => {
  const procs: Array<{ exit(code: number): void }> = [];
  const { fork, count } = fakeFork((server, proc) => {
    procs.push(proc);
    server.emit("ready", { url: "http://127.0.0.1:7420" });
  });
  let gaveUp = "";
  const r = await startSeparateServer({ fork, entry: "host.js", health: async () => true, hooks: hooks(), heapMb: 1024, gaveUp: (why) => (gaveUp = why), timings: { ...FAST, crashLimit: 2 } });
  assert.ok("link" in r);
  procs[0]!.exit(1);
  for (let i = 0; i < 300 && procs.length < 2; i++) await tick();
  for (let i = 0; i < 50; i++) await tick();
  procs[1]!.exit(1);
  for (let i = 0; i < 300 && !gaveUp; i++) await tick();
  assert.match(gaveUp, /ended 2 times/);
  assert.equal(count(), 2);
  await r.link.close();
});

test("an update install answers with its installer's end", async () => {
  const log: string[] = [];
  let exitedCode: unknown;
  const { fork } = fakeFork((server) => {
    server.on<{ token: number; code: number }>("installer-exited", (p) => (exitedCode = p));
    server.emit("ready", { url: "http://127.0.0.1:7420" });
    setTimeout(() => void server.request("update-install", { file: "setup.exe", auto: false, notes: [], token: 4 }).then((v) => log.push(JSON.stringify(v))), 5);
  });
  const r = await startSeparateServer({ fork, entry: "host.js", health: async () => true, hooks: hooks(log), heapMb: 1024, timings: FAST });
  for (let i = 0; i < 50 && !exitedCode; i++) await tick();
  assert.ok(log.includes("install:setup.exe:false"));
  assert.ok(log.includes(JSON.stringify({ waitExit: true })));
  assert.deepEqual(exitedCode, { token: 4, code: 7 });
  if ("link" in r) await r.link.close();
});

test("browser pane: actions, CDP and a painted capture go through; a restarted process gets the pane and tabs again", async () => {
  const servers: IpcBridge[] = [];
  const controls: Array<{ exit(code: number): void }> = [];
  const attached: string[] = [];
  const { fork, count } = fakeFork((server, proc) => {
    servers.push(server);
    server.on("pane-attach", (p) => attached.push(`pane:${JSON.stringify(p)}`));
    server.on<{ tab: number }>("cdp-attached", (p) => attached.push(`tab:${p.tab}:${servers.length}`));
    controls.push(proc);
    server.emit("ready", { url: "http://127.0.0.1:7420" });
  });
  const r = await startSeparateServer({ fork, entry: "host.js", health: async () => true, hooks: hooks(), heapMb: 1024, timings: FAST });
  assert.ok("link" in r);
  const pane = r.link.browser;
  pane.attachPane(async (action, a) => ({ action, a }));
  const events = new Set<(m: string, p: Record<string, unknown>) => void>();
  const order: string[] = [];
  pane.attachCdpTab(5, { send: async (m) => ({ sent: m }), onEvent: (fn) => (events.add(fn), () => events.delete(fn)) }, async (fn) => {
    order.push("paint on");
    try {
      return await fn();
    } finally {
      order.push("paint off");
    }
  });
  await tick();
  const s = servers[0]!;
  assert.deepEqual(await s.request("pane", { action: "pane-state", a: { x: 1 } }), { action: "pane-state", a: { x: 1 } });
  assert.deepEqual(await s.request("cdp-send", { tab: 5, method: "Page.reload" }), { sent: "Page.reload" });
  await assert.rejects(s.request("cdp-send", { tab: 9, method: "x" }), /closed/);
  // A capture: painted first, the server captures, then says it is done.
  await s.request("cdp-paint", { tab: 5, token: "t1" });
  order.push("captured");
  s.emit("cdp-paint-end", { token: "t1" });
  await tick();
  assert.deepEqual(order, ["paint on", "captured", "paint off"]);
  // CDP events and the "driving" state flow across.
  const got: string[] = [];
  s.on<{ method: string }>("cdp-event", (e) => got.push(e.method));
  events.forEach((fn) => fn("Page.loadEventFired", {}));
  let told = 0;
  pane.onDriving = () => told++;
  s.emit("driving", { value: { device: "phone", tabId: 5, since: 1 } });
  await tick();
  assert.deepEqual(got, ["Page.loadEventFired"]);
  assert.equal(told, 1);
  assert.equal(pane.driving()?.device, "phone");
  // The server process dies: the new one is told about the pane and the tab again.
  const before = count();
  controls[0]!.exit(1);
  for (let i = 0; i < 200 && !(count() > before && attached.includes("tab:5:2")); i++) await tick();
  assert.ok(attached.includes("pane:{\"on\":true}"));
  assert.ok(attached.includes("tab:5:2"));
  await r.link.close();
});
