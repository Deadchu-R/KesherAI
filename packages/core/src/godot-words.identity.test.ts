/**
 * The identity check of the godot_words port (R212): the TypeScript writes the golden fixture, and `cargo test`
 * holds the Rust words to it. Run with `KESHER_GOLDEN_WRITE=1` to rewrite the fixture.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { godotTools } from "./godot-tools.js";
import type { GodotBridge } from "./godot-bridge.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const fixture = join(root, "apps/kesherd/crates/kesher-core/tests/fixtures", "godot_words.jsonl");

/** The cases the Rust test recomputes: status connected (Hebrew project), status idle, connect, capture. */
async function cases(): Promise<Array<Record<string, unknown>>> {
  const connected = {
    status: () => ({ connected: true, editor: { project: "שלום", engine: "4.3", csharp: true, projectFile: "/p/project.godot" } }),
    findGodot: async () => [
      { path: "/g/Godot_v4.3-stable_win64.exe", csharp: false, version: "4.3" },
      { path: "/g/Godot_v4.3-stable_mono_win64.exe", csharp: true, version: "4.3" },
    ],
  } as unknown as GodotBridge;
  const idle = {
    status: () => ({ connected: false, editor: undefined }),
    findGodot: async () => [],
  } as unknown as GodotBridge;
  const connect = {
    connectProject: async () => undefined,
    findGodot: async () => [],
  } as unknown as GodotBridge;
  const tools = (bridge: GodotBridge) => godotTools(bridge, async () => "a");
  const status = tools(connected).find((t) => t.spec.name === "godot_status")!;
  const idleStatus = tools(idle).find((t) => t.spec.name === "godot_status")!;
  const connectTool = tools(connect).find((t) => t.spec.name === "godot_connect")!;
  const capture = tools(idle).find((t) => t.spec.name === "godot_capture")!;
  const out = async (tool: (typeof tools)[number], input: Record<string, unknown>) => {
    const r = await tool.run(input, {} as never);
    return { output: r.output, isError: r.isError === true };
  };
  return [
    { fn: "status", in: { connected: true }, out: await out(status, {}) },
    { fn: "status", in: { connected: false }, out: await out(idleStatus, {}) },
    { fn: "connect", in: { project: "/p", csharp: false }, out: await out(connectTool, { project: "/p", csharp: false }) },
    { fn: "capture", in: { project: "/p", scene: "res://שלום.tscn" }, out: await out(capture, { project: "/p", scene: "res://שלום.tscn" }) },
    { fn: "capture", in: { project: "", scene: "" }, out: await out(capture, { project: "", scene: "" }) },
  ];
}

test("godot_words golden fixture matches the TypeScript", async () => {
  const text = `${(await cases()).map((c) => JSON.stringify(c)).join("\n")}\n`;
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    await mkdir(dirname(fixture), { recursive: true });
    await writeFile(fixture, text);
  } else {
    assert.equal((await readFile(fixture, "utf8")).replaceAll("\r\n", "\n"), text, "run with KESHER_GOLDEN_WRITE=1, then cargo test");
  }
});
