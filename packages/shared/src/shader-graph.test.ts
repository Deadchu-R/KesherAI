import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isGraphFile, jsonObjects, parseGodotVisualShader, parseGraphFile, parseShaderGraph, summarizeChange } from "./index.js";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("jsonObjects: splits an object stream, ignores braces inside strings and junk between objects", () => {
  const objs = jsonObjects('{"a":"}{"}\n\nnoise {"b":{"c":1}} {not json}');
  assert.deepEqual(objs, [{ a: "}{" }, { b: { c: 1 } }]);
});

test("parseShaderGraph: the multi-JSON stream gives nodes, pins with values, links and the group", () => {
  const doc = parseShaderGraph(fx("multi.shadergraph"), "Assets/Shaders/Water.shadergraph");
  assert.ok(doc);
  assert.equal(doc.name, "Water");
  const g = doc.graphs[0]!;
  assert.deepEqual(g.nodes.map((n) => n.title), ["Tint", "Multiply", "BaseColor"]);
  const [prop, mul, out] = g.nodes;
  assert.equal(prop!.comment, 'Color "setup" {braces}');
  assert.equal(prop!.x, -400);
  assert.equal(mul!.pins.find((p) => p.name === "1")?.default, "2,2,2,2");
  assert.deepEqual(prop!.pins[0]!.links, ["n2:0"]);
  assert.deepEqual(mul!.pins.find((p) => p.name === "0" && p.dir === "in")!.links, ["n1:0"]);
  assert.deepEqual(mul!.pins.find((p) => p.name === "2")!.links, ["n3:0"]);
  assert.equal(out!.pins[0]!.dir, "in");
});

test("parseShaderGraph: the older m_SerializableNodes form", () => {
  const doc = parseShaderGraph(fx("legacy.shadergraph"));
  assert.ok(doc);
  const g = doc.graphs[0]!;
  assert.deepEqual(g.nodes.map((n) => [n.id, n.title]), [["aaaa", "UV"], ["bbbb", "PBR Master"]]);
  assert.equal(g.nodes[0]!.class, "UV");
  assert.equal(g.nodes[0]!.pins[0]!.type, "Vector4");
  assert.deepEqual(g.nodes[0]!.pins[0]!.links, ["bbbb:0"]);
  assert.equal(g.nodes[1]!.x, 300);
});

test("parseShaderGraph: text that is not a shader graph gives undefined", () => {
  assert.equal(parseShaderGraph("hello"), undefined);
  assert.equal(parseShaderGraph('{"m_Nodes": []}'), undefined);
  assert.equal(parseShaderGraph("[gd_resource]"), undefined);
});

test("diff between two versions of a shader graph: the new node, the changed value", () => {
  const a = parseShaderGraph(fx("multi.shadergraph"))!;
  const b = parseShaderGraph(fx("multi-v2.shadergraph"))!;
  const c = summarizeChange(a, b, "Shader Graph", "unity");
  assert.deepEqual(c.added.map((n) => n.title), ["Time"]);
  assert.deepEqual(c.changed.map((n) => n.id), ["n2"]);
  assert.equal(c.removed.length, 0);
  assert.equal(c.nodes, 4);
});

test("parseGodotVisualShader: a graph per shader function, connections as links, node details in the comment", () => {
  const doc = parseGodotVisualShader(fx("visual.tres"), "res://water.tres");
  assert.ok(doc);
  assert.deepEqual(doc.graphs.map((g) => g.name), ["fragment", "vertex"]);
  const f = doc.graphs[0]!;
  assert.deepEqual(f.nodes.map((n) => n.title), ["Output", "Input: time", "Float Func", "Color Constant"]);
  assert.equal(f.nodes[1]!.comment, 'input_name = "time"');
  assert.equal(f.nodes[3]!.comment, "constant = Color(0.9, 0.2, 0.1, 1)");
  const out = f.nodes[0]!;
  assert.equal(out.pins.length, 2);
  assert.deepEqual(f.nodes[2]!.pins.find((p) => p.dir === "out")!.links, ["0:1"]);
  assert.equal(f.nodes[2]!.x, 150);
  assert.equal(f.nodes[1]!.pins[0]!.dir, "out");
});

test("parseGodotVisualShader: another resource is not a visual shader", () => {
  assert.equal(parseGodotVisualShader('[gd_resource type="Theme" format=3]\n\n[resource]\n'), undefined);
});

test("parseGraphFile and isGraphFile pick the reader by the file name", () => {
  assert.ok(parseGraphFile("a/b.shadergraph", fx("multi.shadergraph")));
  assert.ok(parseGraphFile("a/b.TRES", fx("visual.tres")));
  assert.equal(parseGraphFile("a/b.cs", fx("visual.tres")), undefined);
  assert.equal(isGraphFile("x.shadergraph"), true);
  assert.equal(isGraphFile("x.tscn"), false);
});
