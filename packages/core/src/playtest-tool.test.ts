/**
 * Tests for playtest-tool.ts with a made-up run: a stuck stretch and a shader error.
 */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "@kesher/agent";
import { playtestTools } from "./playtest-tool.js";

const ctx = {} as ToolContext;
const stuck = [0, 1000, 2000, 3000, 4000, 5000, 6001].map((t) => ({ t_ms: t, position: { x: 1, y: 0, z: 1 }, velocity: { x: 0.01, y: 0, z: 0.01 }, fps: 60 }));
const logs = [{ kind: "error", category: "LogShaderCompilers", text: "Shader compile failed: Lit" }];

describe("playtest tools", () => {
  it("makes receipts for a stuck stretch and a shader error, and lists them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-pt-"));
    const [make, list] = playtestTools(dir);
    const made = await make!.run({ project: "demo", scene: "Level1", samples: stuck, logs }, ctx);
    assert.ok(!made.isError, made.output);
    assert.match(made.output, /2 receipt\(s\) saved/);
    assert.match(made.output, /Player stuck/);
    assert.match(made.output, /Shader error/);
    const listed = await list!.run({ project: "demo" }, ctx);
    assert.match(listed.output, /STUCK/);
    assert.match(listed.output, /SHADER_ERROR/);
    const today = new Date().toISOString().slice(0, 10);
    assert.match((await list!.run({ project: "demo", date: today }, ctx)).output, /STUCK/);
    assert.match((await list!.run({ project: "demo", date: "2000-01-01" }, ctx)).output, /No receipts/);
  });

  it("refuses an unsafe project name and an empty run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-pt-"));
    const [make] = playtestTools(dir);
    assert.equal((await make!.run({ project: "../x", samples: stuck, logs }, ctx)).isError, true);
    assert.equal((await make!.run({ project: "demo", samples: [], logs: [] }, ctx)).isError, true);
  });
});
