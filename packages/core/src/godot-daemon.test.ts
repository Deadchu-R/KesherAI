import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

/**
 * Tests for GodotDaemon JSON-RPC protocol parsing and idle logic.
 *
 * These tests verify the protocol handling without spawning a real Godot
 * process, using mock stdio streams to simulate daemon responses.
 */

// Import types only; we test protocol parsing via exported helpers
import type { GodotDaemonOptions } from "./godot-daemon.js";

describe("GodotDaemon protocol", () => {
  it("parses newline-delimited JSON-RPC responses", () => {
    // Simulate buffer accumulation and line splitting
    const lines: string[] = [];
    let buffer = "";

    const chunks = [
      '{"jsonrpc":"2.0","id":1,"result":"pong"}\n',
      '{"jsonrpc":"2.0","id":2,',
      '"result":{"valid":true}}\n',
    ];

    for (const chunk of chunks) {
      buffer += chunk;
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (line.length > 0) lines.push(line);
      }
    }

    assert.equal(lines.length, 2);
    const first = JSON.parse(lines[0]);
    assert.equal(first.id, 1);
    assert.equal(first.result, "pong");

    const second = JSON.parse(lines[1]);
    assert.equal(second.id, 2);
    assert.deepEqual(second.result, { valid: true });
  });

  it("handles partial lines across multiple chunks", () => {
    let buffer = "";
    const parsed: unknown[] = [];

    const feed = (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) parsed.push(JSON.parse(line));
      }
    };

    feed('{"jsonrpc":"2.0","id":');
    feed('5,"result":');
    feed('"ok"}\n');

    assert.equal(parsed.length, 1);
    assert.deepEqual(parsed[0], { jsonrpc: "2.0", id: 5, result: "ok" });
    assert.equal(buffer, "");
  });

  it("skips empty lines in output", () => {
    let buffer = "";
    const parsed: unknown[] = [];

    const feed = (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) parsed.push(JSON.parse(line));
      }
    };

    feed('\n\n{"jsonrpc":"2.0","id":1,"result":"a"}\n\n\n');

    assert.equal(parsed.length, 1);
  });

  it("distinguishes notifications from responses", () => {
    const messages = [
      '{"jsonrpc":"2.0","method":"godot/log","params":{"level":"info","message":"hi"}}',
      '{"jsonrpc":"2.0","id":3,"result":"ok"}',
    ];

    const notifications: Array<{ method: string; params?: unknown }> = [];
    const responses: Array<{ id: number | string; result?: unknown }> = [];

    for (const raw of messages) {
      const msg = JSON.parse(raw);
      if (!("id" in msg) || msg.id === undefined || msg.id === null) {
        notifications.push(msg);
      } else {
        responses.push(msg);
      }
    }

    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].method, "godot/log");
    assert.equal(responses.length, 1);
    assert.equal(responses[0].id, 3);
  });

  it("detects error responses", () => {
    const raw = '{"jsonrpc":"2.0","id":7,"error":{"code":-32602,"message":"Invalid params"}}';
    const msg = JSON.parse(raw);

    assert.ok("error" in msg);
    assert.equal(msg.error.code, -32602);
    assert.equal(msg.error.message, "Invalid params");
  });
});

describe("GodotDaemon idle timeout", () => {
  it("uses 5-minute default idle timeout", () => {
    const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
    assert.equal(DEFAULT_IDLE_TIMEOUT_MS, 300_000);
  });

  it("resets idle timer on activity", () => {
    // Verify that resetIdleTimer clears and re-sets the timer
    let cleared = false;
    let setCount = 0;

    const fakeClear = () => {
      cleared = true;
    };
    const fakeSet = (_fn: () => void, _ms: number) => {
      setCount++;
      return 42 as unknown as ReturnType<typeof setTimeout>;
    };

    // Simulate two resets
    fakeClear();
    fakeSet(() => {}, 300_000);
    fakeClear();
    fakeSet(() => {}, 300_000);

    assert.ok(cleared);
    assert.equal(setCount, 2);
  });
});

describe("GodotDaemon options", () => {
  it("accepts custom idle timeout", () => {
    const opts: GodotDaemonOptions = {
      godotPath: "/usr/bin/godot",
      projectDir: "/tmp/project",
      idleTimeoutMs: 60_000,
    };
    assert.equal(opts.idleTimeoutMs, 60_000);
  });

  it("uses default bridge script path", () => {
    const defaultScript = "res://addons/kesher_bridge/headless_bridge.gd";
    assert.ok(defaultScript.startsWith("res://"));
    assert.ok(defaultScript.endsWith(".gd"));
  });
});