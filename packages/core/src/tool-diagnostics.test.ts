import assert from "node:assert/strict";
import { test } from "node:test";
import { collectDiagnostics, parseToolVersion, type DiagnosticDetectors } from "./tool-diagnostics.js";

test("parseToolVersion: reads the version from the first line", () => {
  assert.equal(parseToolVersion("git version 2.47.1.windows.1\n"), "2.47.1.windows.1");
  assert.equal(parseToolVersion("ffmpeg version 7.1-full_build-www.gyan.dev Copyright (c) 2000-2024\nbuilt with gcc"), "7.1-full_build-www.gyan.dev");
  assert.equal(parseToolVersion("no version here\r\nversion 9"), "here", "only the first line counts");
  assert.equal(parseToolVersion("usage: tool"), undefined);
  assert.equal(parseToolVersion(""), undefined);
});

test("collectDiagnostics: one row per engine and tool, a failed or slow lookup is its own row", async () => {
  const d: DiagnosticDetectors = {
    unreal: async () => ["5.5", "5.4", "5.5"],
    unity: async () => [],
    godot: async () => { throw new Error("no access"); },
    ffmpeg: () => new Promise(() => undefined),
    git: async () => [""],
  };
  const rows = await collectDiagnostics(d, 50);
  assert.deepEqual(rows.map((r) => r.id), ["unreal", "unity", "godot", "ffmpeg", "git"]);
  assert.deepEqual(rows[0], { id: "unreal", kind: "engine", name: "Unreal Engine", found: true, versions: ["5.5", "5.4"] });
  assert.equal(rows[1]!.found, false);
  assert.equal(rows[2]!.error, "no access");
  assert.equal(rows[3]!.error, "the lookup timed out");
  assert.equal(rows[3]!.kind, "tool");
  assert.deepEqual([rows[4]!.found, rows[4]!.versions], [true, []], "here without a version");
});
