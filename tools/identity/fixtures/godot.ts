/** Golden fixtures of the Godot code for tests/games_godot.rs (K145): made-up output, projects and a fake editor. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { formatGodotRun, parseGodotErrors, projectGodotText } from "../../../packages/core/src/godot-fast.js";
import { checkGodotProject, describeGodotCheck, extResourcePaths, projectPaths } from "../../../packages/core/src/godot-project-check.js";
import { enablePlugin } from "../../../packages/core/src/godot-bridge.js";
import { pruneClassDb } from "../../../packages/core/src/godot-classdb.js";
import { classInfoText, godotTools } from "../../../packages/core/src/godot-tools.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const output = [
  "res://a.gd:12 - Parse Error: bad thing", "res://b.gd:3 - Error: oops", "SCRIPT ERROR: Parse Error: Unexpected", "   at: GDScript::reload (res://c.gd:7)", "SCRIPT ERROR: Invalid call", "          at: f (res://d.gd:9)", "ERROR: Something broke", "   at: (core/x.cpp:3)",
  "ERROR: Compile Error: nope", "FAILED: expected 1 but got 2 at res://t.gd:4", "[GUT] failed:  x at res://u.gd:5 more", "[ERROR] (res://v.gd:6) wrong", "[FAIL] (somewhere) wrong too", "GdUnit4AssertError: not equal at res://w.gd:8", "res://a.gd:12 - Parse Error: bad thing", "fine", "WARNING: x",
].join("\r\n");
add("errors", { text: output }, parseGodotErrors(output));
for (const run of [
  { ok: false, code: 0, timedOut: true, errors: [], output: "x".repeat(1600) }, { ok: false, code: 0, timedOut: false, errors: parseGodotErrors(output), output }, { ok: true, code: 0, timedOut: false, errors: [], output: "done" }, { ok: false, code: 3, timedOut: false, errors: [], output: "" },
]) add("format", { code: run.code, timedOut: run.timedOut, out: run.output }, formatGodotRun({ ...run, errors: parseGodotErrors(run.output), ok: run.code === 0 && !run.timedOut && parseGodotErrors(run.output).length === 0, output: run.output.slice(-6000) }));
for (const name of ['My "Game"\n', "", "  x".repeat(40)]) add("project", { name }, projectGodotText(name));
const tscn = '[gd_scene]\n[ext_resource type="Script" path="res://a.gd" id="1"]\n[ext_resource path="res://img/b.png" type="Texture2D"]\n[ext_resource path="res://a.gd"]\n  [ext_resource path="res://no.gd"]\n[ext_resourceX path="res://no.gd"]\n[node path="res://no"]\n';
add("ext", { text: tscn }, extResourcePaths(tscn));
const godot = 'run/main_scene="res://main.tscn"\n\n[autoload]\n\nGame="*res://game.gd"\nB.c-d="res://gone.gd"\nbad key="res://x.gd"\n[other]\nC="res://no.gd"\n';
add("paths", { text: godot }, projectPaths(godot));
const files: Record<string, string> = { "project.godot": godot, "game.gd": "", "s/a.tscn": tscn, "a.gd": "", "addons/x/y.tscn": tscn, ".godot/z.tres": tscn, "r.tres": '[ext_resource path="res://../up"]\n' };
const root = mkdtempSync(join(tmpdir(), "kesher-godot-"));
for (const [path, text] of Object.entries(files)) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const check = await checkGodotProject(root);
add("check", { files }, [check, describeGodotCheck(check)]);
rmSync(root, { recursive: true, force: true });
for (const text of ["", "[application]\n", "[editor_plugins]\n\nenabled=PackedStringArray()\n", '[editor_plugins]\r\n\r\nenabled=PackedStringArray("a")\r\n[x]\r\n', "[editor_plugins]\n\n\nother=1\n", "[editor_plugins]"]) add("plugin", { text }, enablePlugin(text, '"p"'));
const raw = {
  Node: { instantiable: true, inherits: "Object", properties: [{ name: "a", type: "int", extra: 1 }], methods: [{ name: "_x" }, { name: "f", args: [{ name: "n", type: "int" }], returns: "bool" }, { name: "g" }], signals: ["ready"] },
  Object: { instantiable: false }, Orphan: {}, Leaf: { instantiable: true, inherits: "Missing" },
};
const pruned = pruneClassDb(raw, "4.3");
add("prune", { raw }, { ...pruned, generatedAt: "T" });
for (const info of [{ class: "Node2D", inherits: ["Node", "Object"], properties: [{ name: "p", type: "Vector2" }], methods: [{ name: "m", args: [{ name: "a", type: "int" }], returns: "Nil" }, { name: "n", args: [], returns: "int" }], signals: ["s"] }, { class: "X", inherits: [], properties: [], methods: [], signals: [] }]) add("info", { info }, classInfoText(info));

const calls: unknown[] = [];
let fail: string | undefined;
let answer: unknown = {};
const bridge = { request: async (cmd: string, args: Record<string, unknown> = {}) => { calls.push([cmd, args]); if (fail) throw new Error(fail); return answer; } };
const tools = godotTools(bridge as never, async () => "id");
const tool = async (name: string, input: Record<string, unknown>, reply: unknown = {}, error?: string) => {
  calls.length = 0;
  answer = reply;
  fail = error;
  const r = await tools.find((t) => t.spec.name === name)!.run(input, {} as never).then((x) => ({ ok: !x.isError, text: x.output }), (e: Error) => ({ ok: false, text: e.message }));
  add("tool", { name, input, reply, error: error ?? null }, { ...r, calls: JSON.parse(JSON.stringify(calls)) });
};
await tool("godot_tree", {}, { a: [1] });
await tool("godot_tree", { depth: 2 }, "x".repeat(9100));
await tool("godot_get", { path: "A/B" }, {});
await tool("godot_class_info", { class: " Node2D ", filter: "f".repeat(70), inherited: true }, { class: "Node2D" });
await tool("godot_class_info", { class: "1x" });
await tool("godot_class_info", { class: "A" }, {}, "Unknown command class_info");
await tool("godot_class_info", { class: "A" }, {}, "boom");
await tool("godot_edit", { ops: [{ op: "add", parent: "", type: "Node" }, { op: "zap" }, { op: "remove", path: "x" }] }, { done: true });
await tool("godot_edit", { ops: [{ op: "set", path: "a" }] }, {}, "no node");
await tool("godot_edit", {});
await tool("godot_scene", { action: "new", scene: "res://a.tscn" }, { ok: 1 });
await tool("godot_scene", { action: "open", scene: "res://a.tscn" });
await tool("godot_scene", { action: "save" });
await tool("godot_file", { action: "list" }, { files: ["a", "b"] });
await tool("godot_file", { action: "read", file: "res://a" }, { text: "hi" });
await tool("godot_file", { action: "write", file: "res://a", text: "t" });
await tool("godot_run", { current: true, scene: "" });
await tool("godot_stop", {}, { was: true });
await tool("godot_log", {}, { text: "" });

const nodes = [{ name: "A", type: "Node2D", properties: { position: "Vector2(1, 2)", "2": 1 }, children: [{ name: "b-1", type: "Sprite2D" }] }];
for (const [list, parent] of [[nodes, ""], [nodes, "Root"], [[{ name: "a/b", type: "Node" }], ""], [[{ name: "A", type: "Node", children: [{ name: "B", type: "x-y" }] }], ""]] as const) {
  answer = { class: "known" };
  fail = undefined;
  const r = await tools.find((t) => t.spec.name === "godot_node_synthesize")!.run({ nodes: list, parent }, {} as never);
  add("synthesize", { nodes: list, parent }, r.output);
}
writeGolden("games-godot", cases);
