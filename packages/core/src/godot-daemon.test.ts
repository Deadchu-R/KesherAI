import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GodotDaemon, GODOT_DAEMON_IDLE_MS, GODOT_DAEMON_RAM_LIMIT } from "./godot-daemon.ts";

/**
 * Fake godot bridge (Node script) that speaks newline-delimited JSON-RPC
 * over stdio. Echoes back `{ jsonrpc: "2.0", id, result: { method, params } }`
 * for every request. Written as a .mjs so it runs on Windows without bash.
 */
function makeFakeBridge(dir: string): string {
 const script = join(dir, "fake-bridge.mjs");
 writeFileSync(
 script,
 [
 "import { createInterface } from 'node:readline';",
 "const rl = createInterface({ input: process.stdin, terminal: false });",
 "rl.on('line', async (line) => {",
 " if (!line.trim()) return;",
 " let msg;",
 " try { msg = JSON.parse(line); } catch { return; }",
 " if (msg.method === 'sleep') await new Promise((r) => setTimeout(r, 200));",
 " const res = { jsonrpc: '2.0', id: msg.id, result: { method: msg.method, params: msg.params ?? null } };",
 " process.stdout.write(JSON.stringify(res) + '\\n');",
 "});",
 "rl.on('close', () => process.exit(0));",
 "",
 ].join("\n"),
 );
 return script;
}

function makeBadBridge(dir: string): string {
 const script = join(dir, "bad-bridge.mjs");
 writeFileSync(
 script,
 [
 "import { createInterface } from 'node:readline';",
 "const rl = createInterface({ input: process.stdin, terminal: false });",
 "let first = true;",
 "rl.on('line', (line) => {",
 " if (!line.trim()) return;",
 " if (first) {",
 " first = false;",
 " process.stdout.write('not-json-at-all\\n');",
 " }",
 " let msg;",
 " try { msg = JSON.parse(line); } catch { return; }",
 " const res = { jsonrpc: '2.0', id: msg.id, result: 'ok' };",
 " process.stdout.write(JSON.stringify(res) + '\\n');",
 "});",
 "rl.on('close', () => process.exit(0));",
 "",
 ].join("\n"),
 );
 return script;
}

function makeExitBridge(dir: string): string {
 const script = join(dir, "exit-bridge.mjs");
 writeFileSync(script, "setTimeout(() => process.exit(42), 50);\n");
 return script;
}

describe("GodotDaemon (GE-18)", () => {
 let dir: string;
 let daemon: GodotDaemon;

 beforeEach(() => {
 dir = mkdtempSync(join(tmpdir(), "godot-daemon-test-"));
 });

 afterEach(async () => {
 if (daemon) await daemon.stop();
 rmSync(dir, { recursive: true, force: true });
 });

 it("exports the spec constants", () => {
 assert.equal(GODOT_DAEMON_IDLE_MS, 5 * 60 * 1000);
 assert.equal(GODOT_DAEMON_RAM_LIMIT, 75 * 1024 * 1024);
 });

 it("starts lazily on first request and stops after idle", async () => {
 const bridge = makeFakeBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 80,
 });
 assert.equal(daemon.isRunning(), false);
 const res = await daemon.request("ping");
 assert.deepEqual(res, { method: "ping", params: null });
 assert.equal(daemon.isRunning(), true);
 await new Promise<void>((resolve) => daemon.once("stopped", resolve));
 assert.equal(daemon.isRunning(), false);
 });

 it("resets idle timer on each request", async () => {
 const bridge = makeFakeBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 120,
 });
 await daemon.request("a");
 await new Promise((r) => setTimeout(r, 70));
 await daemon.request("b");
 await new Promise((r) => setTimeout(r, 70));
 assert.equal(daemon.isRunning(), true, "still alive after two spaced calls");
 await new Promise<void>((resolve) => daemon.once("stopped", resolve));
 });

 it("fails fast when heavy generation gate is on", async () => {
 const bridge = makeFakeBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 0,
 });
 daemon.setHeavyGate(true);
 assert.equal(daemon.isHeavyGate(), true);
 await assert.rejects(
 () => daemon.request("scene.get_tree"),
 /heavy generation/i,
 );
 assert.equal(daemon.isRunning(), false);
 });

 it("stops itself when heavy gate is enabled mid-flight", async () => {
 const bridge = makeFakeBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 0,
 });
 await daemon.request("warmup");
 assert.equal(daemon.isRunning(), true);
 daemon.setHeavyGate(true);
 await new Promise((r) => setTimeout(r, 20));
 assert.equal(daemon.isRunning(), false);
 });

 it("parses framed JSON-RPC responses and returns results", async () => {
 const bridge = makeFakeBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 0,
 });
 const ok = await daemon.request("node.get", { path: "/root" });
 assert.deepEqual(ok, { method: "node.get", params: { path: "/root" } });
 });

 it("emits error on malformed stdout lines without breaking the stream", async () => {
 const bridge = makeBadBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 0,
 });
 const errors: Error[] = [];
 daemon.on("error", (e: Error) => errors.push(e));
 const res = await daemon.request("x");
 assert.equal(res, "ok");
 assert.ok(errors.some((e) => /parse error/.test(e.message)));
 });

 it("rejects pending requests when the child exits unexpectedly", async () => {
 const bridge = makeExitBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 0,
 });
 await assert.rejects(
 () => daemon.request("will_fail", undefined, 1_000),
 /exited/,
 );
 assert.equal(daemon.isRunning(), false);
 });

 it("touch() resets idle without sending traffic", async () => {
 const bridge = makeFakeBridge(dir);
 daemon = new GodotDaemon({
 godotBin: process.execPath,
 extraArgs: [bridge],
 idleMs: 90,
 });
 await daemon.request("init");
 await new Promise((r) => setTimeout(r, 60));
 daemon.touch();
 await new Promise((r) => setTimeout(r, 60));
 assert.equal(daemon.isRunning(), true);
 await new Promise<void>((resolve) => daemon.once("stopped", resolve));
 });
});