//! The Unity YAML and Godot .tscn readers against made-up files; the expected values are what
//! `readUnityInspector` / `readGodotInspector` in packages/core/src/game-inspector.ts return for the same text.

use kesher_core::game_inspect::{json, read_godot_inspector, read_unity_inspector, InspectorComponent, InspectorObject};
use kesher_core::json::Value as Json;

fn fields(c: &InspectorComponent) -> Vec<(&str, &str, bool)> {
    c.fields.iter().map(|f| (f.name.as_str(), f.value.as_str(), f.editable)).collect()
}

const UNITY: &str = r#"%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1 &100
GameObject:
  m_ObjectHideFlags: 0
  m_Component:
  - component: {fileID: 101}
  - component: {fileID: 102}
  - component: {fileID: 103}
  m_Name: Player
  m_IsActive: 1
--- !u!4 &101
Transform:
  m_GameObject: {fileID: 100}
  m_LocalPosition: {x: 1, y: 2.5, z: -3}
  m_Father: {fileID: 0}
  m_Children:
  - {fileID: 201}
--- !u!54 &102
Rigidbody:
  m_GameObject: {fileID: 100}
  m_Mass: 2
  m_UseGravity: 1
  m_Constraints: 0
--- !u!114 &103
MonoBehaviour:
  m_GameObject: {fileID: 100}
  m_Script: {fileID: 11500000, guid: 0123456789abcdef0123456789abcdef, type: 3}
  speed: 5.5
  tags:
  - a
  - b
  target: {fileID: 200}
  empty:
    k: v
--- !u!1 &200
GameObject:
  m_Component:
  - component: {fileID: 201}
  m_IsActive: 1
--- !u!4 &201
Transform:
  m_GameObject: {fileID: 200}
  m_Father: {fileID: 101}
--- !u!1 &700 stripped
GameObject:
  m_Name: Ghost
--- !u!1001 &300
PrefabInstance:
  m_Modification:
    m_Modifications:
    - target: {fileID: 400, guid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, type: 3}
      propertyPath: m_Name
      value: Tree
      objectReference: {fileID: 0}
    - target: {fileID: 401, guid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, type: 3}
      propertyPath: m_LocalPosition.x
      value: 4
      objectReference: {fileID: 0}
  m_SourcePrefab: {fileID: 100100000, guid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, type: 3}
--- !u!21 &500
Material:
  m_Name: Red
  m_Shader: {fileID: 46, guid: 0000000000000000f000000000000000, type: 0}
  m_Color: {r: 1, g: 0, b: 0, a: 1}
"#;

#[test]
fn unity_objects_components_and_values() {
    let o: Vec<InspectorObject> = read_unity_inspector(UNITY).unwrap();
    let ids: Vec<&str> = o.iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, ["100", "200", "300", "500"]);

    let player = &o[0];
    assert_eq!(player.name, "Player");
    assert_eq!(player.parent, None);
    let kinds: Vec<&str> = player.components.iter().map(|c| c.kind.as_str()).collect();
    assert_eq!(kinds, ["GameObject", "Transform", "Rigidbody", "MonoBehaviour"]);
    let targets: Vec<&str> = player.components.iter().map(|c| c.target.as_str()).collect();
    assert_eq!(targets, ["100", "101", "102", "103"]);
    assert_eq!(fields(&player.components[0]), [("m_IsActive", "1", true)]);
    assert_eq!(fields(&player.components[1]), [("m_LocalPosition", "{x: 1, y: 2.5, z: -3}", true)]);
    assert_eq!(fields(&player.components[2]), [("m_Mass", "2", true), ("m_UseGravity", "1", true), ("m_Constraints", "0", true)]);
    let script = &player.components[3];
    assert_eq!(script.script.as_deref(), Some("0123456789abcdef0123456789abcdef"));
    assert_eq!(
        fields(script),
        [("speed", "5.5", true), ("tags", "[2]", false), ("target", "{fileID: 200}", false), ("empty", "{…}", false)]
    );

    let child = &o[1];
    assert_eq!(child.name, "Object 200");
    assert_eq!(child.parent.as_deref(), Some("100"));
    assert_eq!(child.components.len(), 2);
    assert!(child.components[1].fields.is_empty());

    let prefab = &o[2];
    assert_eq!(prefab.name, "Tree");
    assert!(prefab.components.is_empty());
    let info = prefab.prefab.as_ref().unwrap();
    assert_eq!(info.source.as_deref(), Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"));
    let ov: Vec<(&str, &str, &str)> = info.overrides.iter().map(|x| (x.target.as_str(), x.name.as_str(), x.value.as_str())).collect();
    assert_eq!(ov, [("400", "m_Name", "Tree"), ("401", "m_LocalPosition.x", "4")]);

    let mat = &o[3];
    assert_eq!(mat.name, "Red");
    assert_eq!(mat.components[0].kind, "Material");
    assert_eq!(
        fields(&mat.components[0]),
        [
            ("m_Name", "Red", true),
            ("m_Shader", "{fileID: 46, guid: 0000000000000000f000000000000000, type: 0}", false),
            ("m_Color", "{r: 1, g: 0, b: 0, a: 1}", true),
        ]
    );
}

#[test]
fn unity_rejects_other_text() {
    let msg = "This is not a Unity file saved as text (Edit → Project Settings → Editor → Asset Serialization: Force Text).";
    assert_eq!(read_unity_inspector("{\"a\": 1}").unwrap_err(), msg);
    assert_eq!(read_unity_inspector("%YAML 1.1\n").unwrap_err(), msg);
}

const GODOT: &str = r##"[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://player.gd" id="1_abc"]
[ext_resource type="PackedScene" path="res://tree.tscn" id="2_def"]

[sub_resource type="BoxShape3D" id="BoxShape3D_1"]
size = Vector3(1, 2, 3)

[node name="Main" type="Node3D"]
visible = true
script = ExtResource("1_abc")

[node name="Body" type="RigidBody3D" parent="."]
mass = 2.5
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0)
label = "hi \"there\""
shapes = [1,
2]

[node name="Tree" parent="Body" instance=ExtResource("2_def")]
position = Vector2(3, 4)
"##;

#[test]
fn godot_nodes_and_values() {
    let o = read_godot_inspector(GODOT).unwrap();
    let ids: Vec<&str> = o.iter().map(|x| x.id.as_str()).collect();
    assert_eq!(ids, ["sub:BoxShape3D_1", ".", "Body", "Body/Tree"]);

    assert_eq!(o[0].name, "BoxShape3D BoxShape3D_1");
    assert_eq!(o[0].components[0].kind, "BoxShape3D");
    assert_eq!(fields(&o[0].components[0]), [("size", "Vector3(1, 2, 3)", true)]);

    assert_eq!(o[1].name, "Main");
    assert_eq!(o[1].parent, None);
    assert_eq!(o[1].components[0].kind, "Node3D");
    assert_eq!(o[1].components[0].script_path.as_deref(), Some("res://player.gd"));
    assert_eq!(fields(&o[1].components[0]), [("visible", "true", true)]);

    assert_eq!(o[2].parent.as_deref(), Some("."));
    assert_eq!(o[2].components[0].kind, "RigidBody3D");
    assert_eq!(
        fields(&o[2].components[0]),
        [
            ("mass", "2.5", true),
            ("transform", "Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0)", true),
            ("label", r#""hi \"there\"""#, true),
            ("shapes", "[1,", false),
        ]
    );

    assert_eq!(o[3].name, "Tree");
    assert_eq!(o[3].parent.as_deref(), Some("Body"));
    assert_eq!(o[3].components[0].kind, "Instance");
    let p = o[3].prefab.as_ref().unwrap();
    assert_eq!(p.source.as_deref(), Some("res://tree.tscn"));
    assert!(p.overrides.is_empty());
    assert_eq!(fields(&o[3].components[0]), [("position", "Vector2(3, 4)", true)]);
}

#[test]
fn godot_resource_and_errors() {
    let o = read_godot_inspector("[gd_resource type=\"Environment\" format=3]\n\n[resource]\nbackground_mode = 2\n").unwrap();
    assert_eq!(o.len(), 1);
    assert_eq!((o[0].id.as_str(), o[0].name.as_str(), o[0].components[0].kind.as_str()), ("resource", "Resource", "Resource"));
    assert_eq!(fields(&o[0].components[0]), [("background_mode", "2", true)]);
    assert_eq!(read_godot_inspector("hello").unwrap_err(), "This is not a Godot scene or resource (.tscn, .tres).");
}

/// The app's own answers (tools/identity/fixtures/game-inspector.ts): the same bytes, or an error where it has one.
#[test]
fn the_same_answers_as_the_app() {
    let cases = include_str!("fixtures/game-inspector.jsonl");
    for (n, line) in cases.lines().enumerate() {
        let case = Json::parse(line).unwrap();
        let text = |key: &str| case.get(key).and_then(Json::as_str);
        let read = if text("engine") == Some("unity") { read_unity_inspector } else { read_godot_inspector };
        let got = read(text("text").unwrap()).ok().map(|objects| json(objects).write());
        assert_eq!(got.as_deref(), text("out"), "case {n}: {:?}", text("text"));
    }
}

#[test]
fn what_the_app_reads_otherwise_is_left_to_it() {
    let unity = "%YAML 1.1\n--- !u!21 &1\n  a: 1\r  b: 2\n";
    assert!(read_unity_inspector(unity).is_err());
    assert!(read_godot_inspector("[gd_scene]\n[node]\u{2028}a = 1\n").is_err());
    // A value cut at 300 units inside a surrogate pair.
    assert!(read_godot_inspector(&format!("[gd_scene]\n[node]\na = {}𝄞𝄞\n", "x".repeat(299))).is_err());
}

#[test]
fn hostile_files_end_quickly_and_stay_small() {
    let start = std::time::Instant::now();
    let head = "%YAML 1.1\n--- !u!";
    // One big component listed many times, by one object and by many.
    let big = format!("--- !u!114 &2\n{}", "  a: 1\n".repeat(20_000));
    let listed = "  - component: {fileID: 2}\n".repeat(20_000);
    assert!(read_unity_inspector(&format!("{head}1 &1\n{listed}{big}")).is_err());
    let many: String = (10..20_000).map(|i| format!("--- !u!1 &{i}\n  - component: {{fileID: 2}}\n")).collect();
    assert!(read_unity_inspector(&format!("%YAML 1.1\n{many}{big}")).is_err());
    // Many documents, and one id many times.
    let docs: String = (0..200_000).map(|i| format!("--- !u!21 &{i}\n")).collect();
    assert_eq!(read_unity_inspector(&format!("%YAML 1.1\n{docs}")).map(|o| o.len()), Ok(200_000));
    // Targets that never become overrides: unclosed, sharing one brace, and before long blank runs.
    for body in ["- target: {\n".repeat(300_000), format!("{}}}{}", "- target: {".repeat(100_000), " ".repeat(2_000_000))] {
        assert!(read_unity_inspector(&format!("{head}1001 &1\n{body}")).is_ok());
    }
    // A long script path named by many nodes.
    let path = "p".repeat(100_000);
    let nodes = "[node name=\"n\" parent=\".\"]\nscript = ExtResource(\"1\")\n".repeat(20_000);
    assert!(read_godot_inspector(&format!("[gd_scene]\n[ext_resource path=\"{path}\" id=\"1\"]\n{nodes}")).is_err());
    assert!(start.elapsed() < std::time::Duration::from_secs(60), "{:?}", start.elapsed());
}
