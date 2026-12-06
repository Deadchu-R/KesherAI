import { test } from "node:test";
import assert from "node:assert/strict";
import { IpcBridge, portPair } from "./ipc-bridge.js";
import { ServerSupervisor, backoffMs, type ServerChild, type SupervisorOptions } from "./server-supervisor.js";

/** Small timings so the tests run in milliseconds. */
const FAST: Partial<SupervisorOptions> = { startTimeoutMs: 200, restartTimeoutMs: 200, heartbeatMs: 10, heartbeatTimeoutMs: 8, maxMisses: 3, backoffFirstMs: 5, backoffMaxMs: 20, stableMs: 10_000, healthPollMs: 2, slowBeatMs: 1_000 };

/** A fake server process: says ready (or not), answers pings (or not), can die. */
function fakeChild(o: { ready?: boolean; answersPing?: () => boolean; url?: string } = {}) {
  const [mine, theirs] = portPair();
  const bridge = new IpcBridge(mine);
  const server = new IpcBridge(theirs);
  let exitFn: ((code: number | null) => void) | undefined;
  let killed = false;
  server.handle("ping", () => (o.answersPing?.() ?? true ? "pong" : new Promise(() => undefined)));
  server.handle("shutdown", () => {
    setTimeout(() => exitFn?.(0), 1);
    return true;
  });
  if (o.ready !== false) setTimeout(() => server.emit("ready", { url: o.url ?? "http://127.0.0.1:7420" }), 2);
  const child: ServerChild & { die(code: number): void; killed(): boolean } = {
    pid: 1234,
    bridge,
    onExit: (fn) => {
      const prev = exitFn;
      exitFn = (c) => {
        prev?.(c);
        fn(c);
      };
    },
    kill: () => {
      killed = true;
      setTimeout(() => exitFn?.(null), 1);
    },
    die: (code) => exitFn?.(code),
    killed: () => killed,
  };
  return child;
}

test("backoff doubles from the first pause up to the longest", () => {
  const o = { backoffFirstMs: 1000, backoffMaxMs: 30_000 };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((n) => backoffMs(n, o)), [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
});

test("start: ready and healthy gives the address and a log line", async () => {
  const lines: string[] = [];
  const child = fakeChild();
  const sup = new ServerSupervisor({ spawn: () => child, health: async () => true, log: (l) => lines.push(l) }, {}, FAST);
  const r = await sup.start();
  assert.deepEqual(r, { ok: true, url: "http://127.0.0.1:7420" });
  assert.ok(lines.some((l) => l.startsWith("[perf] server: separate process ready")));
  await sup.stop(50);
});

test("start: never healthy within the time gives a reason and ends the process (the caller falls back)", async () => {
  const lines: string[] = [];
  const child = fakeChild();
  const sup = new ServerSupervisor({ spawn: () => child, health: async () => false, log: (l) => lines.push(l) }, {}, FAST);
  const r = await sup.start();
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /health/);
  assert.ok(child.killed());
  assert.ok(lines.some((l) => l.includes("did not become healthy")));
});

test("start: a process that says it failed, or exits, is not waited for", async () => {
  const [mine, theirs] = portPair();
  const server = new IpcBridge(theirs);
  let exit: ((c: number | null) => void) | undefined;
  const child: ServerChild = { bridge: new IpcBridge(mine), onExit: (fn) => (exit = fn), kill: () => exit?.(null) };
  setTimeout(() => server.emit("failed", { error: "address in use" }), 2);
  const sup = new ServerSupervisor({ spawn: () => child, health: async () => true, log: () => undefined }, {}, { ...FAST, startTimeoutMs: 5_000 });
  const t0 = Date.now();
  const r = await sup.start();
  assert.deepEqual(r, { ok: false, reason: "address in use" });
  assert.ok(Date.now() - t0 < 1_000);

  const dying = fakeChild({ ready: false });
  setTimeout(() => dying.die(3), 5);
  const sup2 = new ServerSupervisor({ spawn: () => dying, health: async () => true, log: () => undefined }, {}, { ...FAST, startTimeoutMs: 5_000 });
  assert.deepEqual(await sup2.start(), { ok: false, reason: "exited with code 3" });
});

test("start: a process that said it is starting gets the longer wait to become ready", async () => {
  const [mine, theirs] = portPair();
  const server = new IpcBridge(theirs);
  let exit: ((c: number | null) => void) | undefined;
  const child: ServerChild = { bridge: new IpcBridge(mine), onExit: (fn) => (exit = fn), kill: () => exit?.(null) };
  server.handle("ping", () => "pong");
  setTimeout(() => server.emit("starting"), 1);
  // Ready after the first wait (30 ms) but within the alive wait (300 ms).
  setTimeout(() => server.emit("ready", { url: "http://127.0.0.1:7420" }), 80);
  const sup = new ServerSupervisor({ spawn: () => child, health: async () => true, log: () => undefined }, {}, { ...FAST, startTimeoutMs: 30, aliveTimeoutMs: 300 });
  assert.equal((await sup.start()).ok, true);
  await sup.stop(10);
});

test("a process that dies is restarted after a pause, and ready is told again", async () => {
  const children: ReturnType<typeof fakeChild>[] = [];
  let n = 0;
  const readies: string[] = [];
  const downs: string[] = [];
  const lines: string[] = [];
  const sup = new ServerSupervisor({ spawn: () => (children.push(fakeChild(n++ === 0 ? {} : { url: "http://127.0.0.1:7421" })), children.at(-1)!), health: async () => true, log: (l) => lines.push(l) }, { ready: (u) => readies.push(u), down: (r) => downs.push(r) }, FAST);
  await sup.start();
  children[0]!.die(1);
  for (let i = 0; i < 100 && readies.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(readies, ["http://127.0.0.1:7420", "http://127.0.0.1:7421"]);
  assert.deepEqual(downs, ["exited with code 1"]);
  assert.ok(lines.some((l) => l.includes("process ended (code 1)")));
  assert.ok(lines.some((l) => l.includes("restarted in")));
  await sup.stop(50);
});

test("heartbeat: a process that stops answering is ended and restarted", async () => {
  let answering = true;
  const first = fakeChild({ answersPing: () => answering });
  let n = 0;
  const lines: string[] = [];
  const readies: string[] = [];
  const sup = new ServerSupervisor({ spawn: () => (n++ === 0 ? first : fakeChild()), health: async () => true, log: (l) => lines.push(l) }, { ready: (u) => readies.push(u) }, FAST);
  await sup.start();
  answering = false;
  for (let i = 0; i < 200 && readies.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(first.killed(), "the stuck process was ended");
  assert.equal(readies.length, 2, "a new process is ready");
  assert.ok(lines.some((l) => l.includes("heartbeat missed (3/3)")));
  assert.ok(lines.some((l) => l.includes("not answering")));
  await sup.stop(50);
});

test("restart keeps trying with a growing pause until one is healthy", async () => {
  let n = 0;
  const made: ReturnType<typeof fakeChild>[] = [];
  const pauses: number[] = [];
  const sup = new ServerSupervisor(
    {
      spawn: () => {
        const c = fakeChild({ ready: n === 0 || n >= 3 });
        n++;
        made.push(c);
        return c;
      },
      health: async () => true,
      log: () => undefined,
      sleep: (ms) => {
        if (ms >= FAST.backoffFirstMs!) pauses.push(ms);
        return new Promise((r) => setTimeout(r, Math.min(ms, 5)));
      },
    },
    {},
    { ...FAST, restartTimeoutMs: 30 },
  );
  await sup.start();
  made[0]!.die(1);
  for (let i = 0; i < 400 && !(n >= 4 && sup.child === made[3]); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(sup.child, made[3]);
  // Pauses before each restart try (the health polls in between are shorter than the first pause).
  assert.deepEqual(pauses, [5, 10, 20]);
  await sup.stop(50);
});

test("stop asks the process to shut down and does not restart it", async () => {
  const child = fakeChild();
  let spawned = 0;
  const sup = new ServerSupervisor({ spawn: () => (spawned++, child), health: async () => true, log: () => undefined }, {}, FAST);
  await sup.start();
  await sup.stop(100);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(spawned, 1);
  assert.equal(sup.child, undefined);
  assert.equal(child.killed(), false, "it closed by itself");
});
