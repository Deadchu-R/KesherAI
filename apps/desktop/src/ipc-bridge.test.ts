import { test } from "node:test";
import assert from "node:assert/strict";
import { BridgeClosed, BridgeTimeout, IpcBridge, portPair } from "./ipc-bridge.js";

test("a sent payload over 64 KB is flagged (requests, answers and events); small ones are not", async () => {
  const [a, b] = portPair();
  const lines: string[] = [];
  const left = new IpcBridge(a, undefined, { onBig: (l) => lines.push(l) });
  const right = new IpcBridge(b, undefined, { onBig: (l) => lines.push(l) });
  right.handle("echo", (p) => p);
  await left.request("echo", { small: "x" });
  assert.equal(lines.length, 0);
  await left.request("echo", new Uint8Array(65 * 1024));
  left.emit("frame", "x".repeat(40 * 1024));
  assert.deepEqual(lines.map((l) => l.match(/"([^"]+)"/)?.[1]), ["echo", "echo (answer)", "frame"]);
});

test("a request gets the other side's answer, sync or async", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  const right = new IpcBridge(b);
  right.handle<number, number>("double", (n) => n * 2);
  right.handle<string, string>("later", async (s) => `${s}!`);
  assert.equal(await left.request<number>("double", 21), 42);
  assert.equal(await left.request<string>("later", "hi"), "hi!");
  assert.equal(left.waiting, 0);
});

test("a handler's error comes back as an error; an unknown type is refused", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  const right = new IpcBridge(b);
  right.handle("boom", () => {
    throw new Error("nope");
  });
  await assert.rejects(left.request("boom"), /nope/);
  await assert.rejects(left.request("missing"), /Nothing answers "missing"/);
});

test("no answer in time rejects with BridgeTimeout, and a late answer is dropped", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  const right = new IpcBridge(b);
  let release: () => void = () => undefined;
  right.handle("slow", () => new Promise<string>((r) => (release = () => r("late"))));
  const err = await left.request("slow", undefined, { timeoutMs: 20 }).catch((e: unknown) => e);
  assert.ok(err instanceof BridgeTimeout);
  assert.equal((err as BridgeTimeout).type, "slow");
  release();
  for (let i = 0; i < 200 && left.waiting !== 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(left.waiting, 0);
});

test("events reach every listener; a listener's error does not stop the others", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  const right = new IpcBridge(b);
  const got: unknown[] = [];
  right.on("tick", () => {
    throw new Error("bad listener");
  });
  const stop = right.on<{ n: number }>("tick", (p) => got.push(p.n));
  left.emit("tick", { n: 1 });
  await new Promise((r) => setTimeout(r, 1));
  stop();
  left.emit("tick", { n: 2 });
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(got, [1]);
});

test("closing fails waiting requests with BridgeClosed and refuses new ones", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  const right = new IpcBridge(b);
  right.handle("never", () => new Promise(() => undefined));
  const waiting = left.request("never", undefined, { timeoutMs: 0 });
  await new Promise((r) => setTimeout(r, 1));
  left.close();
  await assert.rejects(waiting, BridgeClosed);
  await assert.rejects(left.request("never"), BridgeClosed);
});

test("an answer that cannot be copied is sent back as an error, not left hanging", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  const right = new IpcBridge(b);
  right.handle("fn", () => () => 1);
  await assert.rejects(left.request("fn", undefined, { timeoutMs: 500 }), /could not be sent/);
});

test("messages that are not the bridge's are ignored", async () => {
  const [a, b] = portPair();
  const left = new IpcBridge(a);
  new IpcBridge(b);
  a.post({ hello: "world" });
  a.post("text");
  b.post({ k: "res", id: 999, ok: true, v: 1 });
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 1));
  assert.equal(left.waiting, 0);
});
