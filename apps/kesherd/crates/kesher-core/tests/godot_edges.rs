//! Scene reader parity with `godotSceneOf` in packages/core/src/routes/godot-scene.ts.

use kesher_core::json::Value;
use kesher_core::{Reply, Request, route};
use std::fmt::Write;
use std::fs;
use std::io::Read;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAIN: &str = r#"[gd_scene format=3]
; A full-line comment with what looks like a node header.
; [node name="Ignored" parent="."]
[ext_resource type="PackedScene" path="res://door.tscn" id="1_door"]

[node name="שורש" type="Node2D"]
metadata/nested = {
"array": [1, {"text": "a \"quote\""}],
"empty": {}
}
position = Vector2(12,
34)

[node name="דלת \"כחולה\"" parent="." instance=ExtResource("1_door")]
scale = Vector2(2, 3)

[node name="ילד" type="Node2D" parent="Missing/Parent"]
position = Vector2(-4, 5)

[node name="NoParent" type="Node2D"]
"#;

const DOOR: &str = r#"[gd_scene format=3]

[sub_resource type="BoxMesh" id="Box"]
size = Vector3(2, 3, 4)

[node name="Door" type="MeshInstance3D"]
mesh = SubResource("Box")

[node name="ידית" type="Node2D" parent="."]
position = Vector2(6, 7)
"#;

const CUT_VALUE: &str = r#"[gd_scene format=3]
[node name="Root" type="Node3D"]
[node name="Track" parent="." type="Node3D"]
transform = Transform3D(1, 0, 0, 0, 1, 0,"#;

const CUT_HEADER: &str = "[gd_scene forma";

const CUT_ROTATION: &str = r#"[gd_scene format=3]
[node name="Root" type="Node2D"]
rotation = 1e"#;

struct Project(PathBuf);

impl Project {
    fn new() -> Self {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(format!(".godot-edges-{}-{nanos}", std::process::id()));
        fs::create_dir(&path).unwrap();
        let project = Self(path);
        fs::write(project.0.join("project.godot"), "").unwrap();
        project
    }

    fn read_scene(&self, text: &str) -> (u16, Value) {
        fs::write(self.0.join("test.tscn"), text).unwrap();
        let mut project = String::new();
        for byte in self.0.to_str().unwrap().bytes() {
            write!(project, "%{byte:02X}").unwrap();
        }
        let credential = "a".repeat(32);
        let request = Request {
            method: "GET".into(),
            path: "/api/godot/scene".into(),
            query: format!("project={project}&scene=res%3A%2F%2Ftest.tscn"),
            headers: vec![("authorization".into(), format!("Bearer {credential}"))],
        };
        let Reply::Answer(0, answer) = route(&request, &credential) else {
            panic!("expected the Godot scene route to handle the request");
        };
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        answer(&[], &mut server);
        drop(server);
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        let (head, body) = response.split_once("\r\n\r\n").unwrap();
        let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, Value::parse(body).unwrap())
    }

    fn assert_nodes(&self, scene: &str, expected: &str) {
        let (status, response) = self.read_scene(scene);
        assert_eq!(status, 200, "{response:?}");
        assert_eq!(response.get("nodes"), Value::parse(expected).as_ref());
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        for name in ["project.godot", "test.tscn", "door.tscn"] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}

#[test]
fn crlf_comments_nested_values_and_instanced_nodes_match_typescript() {
    let project = Project::new();
    fs::write(project.0.join("door.tscn"), DOOR).unwrap();
    project.assert_nodes(
        &MAIN.replace('\n', "\r\n"),
        r#"[
          {"path":".","name":"שורש","type":"Node2D","position2d":[12,0]},
          {"path":"דלת \\\"כחולה\\\"","name":"דלת \\\"כחולה\\\"","instance":"1_door","scale2d":[2,3],"scene":"res://door.tscn","shape":{"kind":"box","size":[2,3,4]}},
          {"path":"דלת \\\"כחולה\\\"/ידית","name":"ידית","type":"Node2D","position2d":[6,7],"inner":true},
          {"path":"Missing/Parent/ילד","name":"ילד","type":"Node2D","position2d":[-4,5]},
          {"path":".","name":"NoParent","type":"Node2D"}
        ]"#,
    );
}

#[test]
fn truncation_mid_transform_keeps_the_nodes() {
    Project::new().assert_nodes(
        CUT_VALUE,
        r#"[
          {"path":".","name":"Root","type":"Node3D"},
          {"path":"Track","name":"Track","type":"Node3D"}
        ]"#,
    );
}

#[test]
fn truncation_mid_header_falls_back_to_typescript() {
    // TypeScript throws "This is not a Godot 4 scene (.tscn, format 3)."
    let (status, response) = Project::new().read_scene(CUT_HEADER);
    assert_eq!(status, 503);
    assert_eq!(response.get("error").and_then(Value::as_str), Some("left to the app"));
}

#[test]
fn truncation_mid_rotation_falls_back_to_typescript() {
    // TypeScript serializes this node with rotation2d: null. The Rust route
    // declines the incomplete number so the app reads the scene itself.
    let (status, response) = Project::new().read_scene(CUT_ROTATION);
    assert_eq!(status, 503);
    assert_eq!(response.get("error").and_then(Value::as_str), Some("left to the app"));
}
