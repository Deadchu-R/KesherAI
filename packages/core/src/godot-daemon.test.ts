import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonArgs, GodotDaemon, HEADLESS_BRIDGE_GD, splitLines, writeHeadlessBridge, type DaemonProcess } from "./godot-daemon.js";

/** A fake Godot: answers every request line with {echo: method}, unless told to stay quiet. */
function fakeGodot(opts: { quiet?: boolean } = {}) {
  const spawned: { cmd: string; args: string[]; proc: DaemonProcess & { killed: boolean; written: string[] } }[] = [];
  const spawn = (cmd: string, args: string[]) => {
    const out = new EventEmitter();
    const ev = new EventEmitter();
    const proc = {
      killed: false,
      written: [] as string[],
      pid: 4242,
      stdout: { on: (e: "data", f: (c: Buffer | string) => void) => out.on(e, f) },
      stdin: {
        write: (s: string) => {
          proc.written.push(s);
          const m = JSON.parse(s);
          if (m.id !== undefined && !opts.quiet) {
            // Godot prints its banner and answers in pieces; the reply is split across two chunks.
            const reply = JSON.stringify(m.method === "fail" ? { jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "bad" } } : { jsonrpc: "2.0", id: m.id, result: { echo: m.method } });
            queueMicrotask(() => {
              out.emit("data", "Godot Engine v4.4 - https://godotengine.org\n" + reply.slice(0, 10));
              out.emit("data", reply.slice(10) + "\r\n");
            });
          }
          return true;
        },
        end: () => undefined,
      },
      on: (e: "exit" | "error", f: () => void) => ev.on(e, f),
      kill: () => {
        proc.killed = true;
        ev.emit("exit", null);
      },
      fail: () => ev.emit("error", new Error("ENOENT")),
    };
    spawned.push({ cmd, args, proc });
    return proc;
  };
  return { spawn, spawned };
}

test("daemonArgs: headless, dummy renderer, the bridge script", () => {
  assert.deepEqual(daemonArgs("P"), ["--headless", "--rendering-driver", "dummy", "--path", "P", "-s", "res://addons/kesher_bridge/headless_bridge.gd"]);
});

test("splitLines keeps the unfinished tail", () => {
  assert.deepEqual(splitLines('a\r\n\nb\nc'), { lines: ["a", "b"], rest: "c" });
});

test("starts on the first call, answers JSON-RPC, reuses the process", async () => {
  const f = fakeGodot();
  const d = new GodotDaemon({ godotPath: "godot", projectDir: "P", spawn: f.spawn });
  assert.equal(d.state, "stopped");
  assert.deepEqual(await d.call("ping"), { echo: "ping" });
  assert.deepEqual(await d.call("validate_scene", { scene: "res://a.tscn" }), { echo: "validate_scene" });
  assert.equal(f.spawned.length, 1);
  assert.equal(d.state, "running");
  assert.equal(d.pid, 4242);
  await assert.rejects(d.call("fail"), /bad/);
  d.stop();
});

test("sleeps after the idle time and wakes on the next call", async () => {
  const f = fakeGodot();
  const d = new GodotDaemon({ godotPath: "godot", projectDir: "P", spawn: f.spawn, idleMs: 20 });
  await d.call("ping");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(d.state, "stopped");
  assert.equal(f.spawned[0].proc.killed, true);
  assert.ok(f.spawned[0].proc.written.some((s) => s.includes('"shutdown"')));
  await d.call("ping");
  assert.equal(f.spawned.length, 2);
  d.stop();
});

test("pause stops Godot and refuses calls in both languages; resume allows them again", async () => {
  const f = fakeGodot({ quiet: true });
  const d = new GodotDaemon({ godotPath: "godot", projectDir: "P", spawn: f.spawn });
  const open = d.call("ping");
  d.pause();
  await assert.rejects(open, /stopped/);
  assert.equal(d.state, "paused");
  await assert.rejects(d.call("ping"), /heavy generation.*יצירה כבדה/);
  d.resume();
  assert.equal(d.state, "stopped");
});

test("a Godot that cannot start fails the call instead of crashing", async () => {
  const f = fakeGodot({ quiet: true });
  const d = new GodotDaemon({ godotPath: "nope", projectDir: "P", spawn: f.spawn });
  const open = d.call("ping");
  (f.spawned[0].proc as unknown as { fail(): void }).fail();
  await assert.rejects(open, /could not be started/);
  assert.equal(d.state, "stopped");
});

test("a call with no answer times out", async () => {
  const f = fakeGodot({ quiet: true });
  const d = new GodotDaemon({ godotPath: "godot", projectDir: "P", spawn: f.spawn, callTimeoutMs: 20 });
  await assert.rejects(d.call("ping"), /in time/);
  d.stop();
});

test("writeHeadlessBridge writes the script into the addon folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-godot-daemon-"));
  try {
    const file = writeHeadlessBridge(dir);
    assert.equal(readFileSync(file, "utf8"), HEADLESS_BRIDGE_GD);
    assert.match(HEADLESS_BRIDGE_GD, /^extends SceneTree/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
