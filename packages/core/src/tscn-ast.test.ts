import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addExtResource, addNode, addSubResource, findNode, getAttr, getProp, idToUid, newUid, nodePath, parseTscn, printTscn,
  quote, readUidSidecar, removeNode, setProp, uidSidecar, uidSidecarPath, uidToId, unquote,
} from "./tscn-ast.js";

// A Godot 4.3-style scene: load_steps, resources, multi-line values, groups, a connection and an editable child.
const SCENE = `[gd_scene load_steps=4 format=3 uid="uid://cecaux1sm7mo0"]

[ext_resource type="Script" uid="uid://b2x7k0q1abcde" path="res://player.gd" id="1_q4m2r"]
[ext_resource type="PackedScene" uid="uid://dj3h5w8yz0p1q" path="res://crate.tscn" id="2_xk8vb"]

[sub_resource type="BoxMesh" id="BoxMesh_7h2fk"]
size = Vector3(2, 1, 2)

[node name="Level" type="Node3D"]
script = ExtResource("1_q4m2r")
metadata/_edit_lock_ = true

[node name="Floor" type="MeshInstance3D" parent="." groups=["solid", "ground]"]]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -0.5, 0)
mesh = SubResource("BoxMesh_7h2fk")

[node name="Crate" parent="." instance=ExtResource("2_xk8vb")]

[node name="Label" type="Label3D" parent="Crate"]
text = "Two
lines with \\"quotes\\" and [brackets]"
points = PackedVector2Array(0, 0,
1, 1)
data = {
"a": [1, 2],
"b": "x = y"
}

[connection signal="ready" from="." to="Crate" method="_on_ready"]

[editable path="Crate"]
`;

// A Godot 4.4+ resource: no load_steps, a [resource] section.
const TRES = `[gd_resource type="StandardMaterial3D" format=3 uid="uid://c4n1x0wq2y3z4"]

[ext_resource type="Texture2D" path="res://icon.svg" id="1_abcde"]

[resource]
albedo_texture = ExtResource("1_abcde")
albedo_color = Color(1, 0.5, 0.25, 1)
`;

test("Godot scenes and resources come back byte for byte", () => {
  for (const text of [SCENE, TRES, SCENE.replace(/\n/g, "\r\n"), TRES.trimEnd(), "; a comment\n" + TRES]) {
    assert.equal(printTscn(parseTscn(text)), text);
  }
});

test("sections, attributes and multi-line properties are read whole", () => {
  const doc = parseTscn(SCENE);
  assert.deepEqual(doc.sections.map((s) => s.tag), ["gd_scene", "ext_resource", "ext_resource", "sub_resource", "node", "node", "node", "node", "connection", "editable"]);
  const floor = findNode(doc, "Floor")!;
  assert.equal(getAttr(floor, "groups"), '["solid", "ground]"]');
  const label = findNode(doc, "Crate/Label")!;
  assert.equal(nodePath(label), "Crate/Label");
  assert.equal(unquote(getProp(label, "text")!), 'Two\nlines with "quotes" and [brackets]');
  assert.equal(getProp(label, "points"), "PackedVector2Array(0, 0,\n1, 1)");
  assert.equal(getProp(label, "data"), '{\n"a": [1, 2],\n"b": "x = y"\n}');
  assert.equal(quote('a"b\\'), '"a\\"b\\\\"');
});

test("changing a property touches only that line", () => {
  const doc = parseTscn(SCENE);
  setProp(findNode(doc, "Floor")!, "transform", "Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 3, 0, 0)");
  setProp(findNode(doc, ".")!, "metadata/_edit_lock_", undefined);
  const out = printTscn(doc);
  assert.equal(out, SCENE.replace("0, -0.5, 0)", "3, 0, 0)").replace("metadata/_edit_lock_ = true\n", ""));
});

const fixed = () => 0; // every random id letter is "a"

test("adding resources keeps Godot's order, ids and load_steps", () => {
  const doc = parseTscn(SCENE);
  assert.equal(addExtResource(doc, { type: "Script", path: "res://player.gd" }), "1_q4m2r", "same path: same id");
  const id = addExtResource(doc, { type: "Texture2D", path: "res://icon.svg", uid: "uid://abc" }, fixed);
  assert.equal(id, "3_aaaaa");
  const sub = addSubResource(doc, "SphereMesh", { radius: "0.5" }, fixed);
  assert.equal(sub, "SphereMesh_aaaaa");
  const out = printTscn(doc);
  assert.match(out, /^\[gd_scene load_steps=6 /);
  assert.ok(out.includes('id="2_xk8vb"]\n[ext_resource type="Texture2D" uid="uid://abc" path="res://icon.svg" id="3_aaaaa"]\n\n[sub_resource type="BoxMesh"'));
  assert.ok(out.includes('size = Vector3(2, 1, 2)\n\n[sub_resource type="SphereMesh" id="SphereMesh_aaaaa"]\nradius = 0.5\n\n[node name="Level"'));
  assert.deepEqual(parseTscn(out), parseTscn(printTscn(parseTscn(out))));
});

test("a Godot 4.4+ file without load_steps stays without it", () => {
  const doc = parseTscn(TRES);
  addExtResource(doc, { type: "Texture2D", path: "res://n.png" }, fixed);
  assert.equal(getAttr(doc.sections[0]!, "load_steps"), undefined);
});

test("adding and removing nodes", () => {
  const doc = parseTscn(SCENE);
  addNode(doc, { name: "Lamp", type: "OmniLight3D", parent: "Floor", props: { omni_range: "4.0" } });
  assert.throws(() => addNode(doc, { name: "Lamp", parent: "Floor" }));
  assert.throws(() => addNode(doc, { name: "X", parent: "Nope" }));
  let out = printTscn(doc);
  assert.ok(out.includes('}\n\n[node name="Lamp" type="OmniLight3D" parent="Floor"]\nomni_range = 4.0\n\n[connection'));

  assert.equal(removeNode(doc, "Crate"), 2);
  out = printTscn(doc);
  assert.ok(!out.includes("Crate\"]") && !out.includes("[connection") && !out.includes("[editable"));
  assert.ok(out.endsWith("omni_range = 4.0\n"), "the last section keeps Godot's ending");
  assert.throws(() => removeNode(doc, "."));

  const t = parseTscn("[gd_scene format=3]\n\n[node name=\"R\" type=\"Node\"]\n");
  addNode(t, { name: "C", parent: ".", type: "Node2D" });
  assert.equal(printTscn(t), '[gd_scene format=3]\n\n[node name="R" type="Node"]\n\n[node name="C" type="Node2D" parent="."]\n');
});

test("uid:// ids are Godot's base 36 and the .uid sidecars", () => {
  assert.equal(idToUid(0n), "uid://a");
  assert.equal(idToUid(26n), "uid://0");
  assert.equal(idToUid(36n), "uid://ba");
  assert.equal(uidToId("uid://ba"), 36n);
  assert.equal(uidToId("res://x"), -1n);
  for (const u of ["uid://b2x7k0q1abcde", idToUid(0x7fffffffffffffffn)]) assert.equal(idToUid(uidToId(u)), u);
  assert.equal(idToUid(0x7fffffffffffffffn).length, "uid://".length + 13);
  const u = newUid(() => 0.5);
  assert.equal(idToUid(uidToId(u)), u);
  assert.equal(uidSidecarPath("res://player.gd"), "res://player.gd.uid");
  assert.equal(readUidSidecar(uidSidecar(u)), u);
  assert.equal(readUidSidecar("junk"), undefined);
});
