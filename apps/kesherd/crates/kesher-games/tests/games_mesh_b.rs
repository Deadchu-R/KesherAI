//! K148: the mesh tools write the GLB the TypeScript writes, byte for byte, on made-up models
//! (tools/identity/fixtures/mesh-b.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::collections::HashMap;

use kesher_games::mesh::skin::{clean_bones, Bone};
use kesher_games::mesh_b::*;
use kesher_core::json::Value;

fn unbase64(s: &str) -> Vec<u8> {
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0);
    for c in s.bytes().take_while(|&c| c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

/// Where two files first differ, for the message.
fn differ(got: &[u8], want: &[u8]) -> Option<String> {
    let at = got.iter().zip(want).position(|(a, b)| a != b).or_else(|| (got.len() != want.len()).then(|| got.len().min(want.len())))?;
    let around = |b: &[u8]| String::from_utf8_lossy(&b[at.saturating_sub(60)..(at + 60).min(b.len())]).into_owned();
    Some(format!("differ at {at} of {}/{}:\n  rust: {}\n  ts:   {}", got.len(), want.len(), around(got), around(want)))
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

/// A new file and what was answered with it.
type Made = Result<(Vec<u8>, Vec<(&'static str, Value)>), String>;

/// The new file and the rest of the answer must be the TypeScript's.
fn same(out: &Value, got: Made) -> Option<String> {
    match got {
        Err(e) => (out.get("error").and_then(Value::as_str) != Some(&e)).then(|| format!("rust error {e:?}, ts {}", out.write().chars().take(300).collect::<String>())),
        Ok((bytes, rest)) => {
            let Some(want) = out.get("glb").and_then(Value::as_str) else { return Some(format!("rust made a file, ts {}", out.write())) };
            differ(&bytes, &unbase64(want)).or_else(|| {
                rest.into_iter().find(|(k, v)| out.get(k) != Some(v)).map(|(k, v)| format!("{k}: rust {}, ts {:?}", v.write(), out.get(k).map(Value::write)))
            })
        }
    }
}

fn count(n: usize) -> Value {
    Value::number(n as f64)
}

fn words(items: &[String]) -> Value {
    Value::Arr(items.iter().cloned().map(Value::Str).collect())
}

fn numbers(v: Option<&Value>) -> Option<Vec<f64>> {
    match v {
        Some(Value::Arr(v)) => Some(v.iter().filter_map(Value::as_f64).collect()),
        _ => None,
    }
}

fn bones(v: Option<&Value>) -> Vec<Bone> {
    let Some(Value::Arr(items)) = v else { panic!("bones") };
    clean_bones(items)
}

#[test]
fn the_files_are_those_of_the_typescript() {
    let mut files = HashMap::new();
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-mesh-b").into_iter().enumerate() {
        let function = text(&case, "fn");
        if function == "file" {
            files.insert(text(&case, "name").to_string(), unbase64(text(&case, "glb")));
            continue;
        }
        let out = case.get("out").expect("out");
        if function == "ops" {
            let Some(Value::Arr(ops)) = case.get("ops") else { panic!("ops") };
            let r = apply_bone_ops(Vec::new(), ops);
            let got = Value::Obj(vec![
                ("bones".into(), Value::Arr(r.bones.iter().map(Bone::to_value).collect())),
                ("applied".into(), count(r.applied)),
                ("skipped".into(), words(&r.skipped)),
            ]);
            if got.write() != out.write() {
                wrong.push(format!("ops\n  rust: {}\n  ts:   {}", got.write(), out.write()));
            }
            continue;
        }
        let file = &files[text(&case, "file")];
        let found = match function {
            "skin" => same(out, skin_glb(file, &bones(case.get("bones")), None).map(|r| {
                (r.bytes, vec![("name", Value::Str(r.name)), ("vertices", count(r.vertices)), ("bonesUsed", count(r.bones_used)), ("fallback", count(r.fallback))])
            })),
            _ => {
                let args = case.get("args").expect("args");
                let number = |k: &str| args.get(k).and_then(Value::as_f64);
                match function {
                    "subdivide" => same(out, subdivide_glb(file, number("levels").unwrap_or(1.0) as u32, args.get("mesh").and_then(Value::as_str)).map(|r| {
                        (r.bytes, vec![("meshes", count(r.meshes)), ("primitives", count(r.primitives)), ("trisBefore", Value::number(r.tris_before)), ("trisAfter", Value::number(r.tris_after)), ("dropped", words(&r.dropped))])
                    })),
                    "solidify" => same(out, solidify_glb(file, number("thickness").expect("thickness"), args.get("outward") == Some(&Value::Bool(true)), None).map(|r| {
                        (r.bytes, vec![("meshes", count(r.meshes)), ("trisBefore", count(r.tris_before)), ("trisAfter", count(r.tris_after)), ("borders", count(r.borders)), ("notes", words(&r.notes))])
                    })),
                    "collision" => {
                        let o = CollisionOptions { shape: text(args, "shape"), engine: text(args, "engine"), max_corners: number("maxCorners").unwrap_or(0.0), mesh: None };
                        same(out, collision_glb(file, &o).map(|r| {
                            let added = r.added.iter().map(|(n, s)| Value::Obj(vec![("node".into(), Value::Str(n.clone())), ("shape".into(), Value::text(*s))])).collect();
                            (r.bytes, vec![("added", Value::Arr(added)), ("notes", words(&r.notes))])
                        }))
                    }
                    "origin" => {
                        let place = Where { near: numbers(args.get("near")), point: numbers(args.get("point")) };
                        same(out, origin_glb(file, text(args, "mode"), None, &place).map(|r| (r.bytes, vec![("moved", count(r.moved)), ("skipped", words(&r.skipped))])))
                    }
                    other => panic!("unknown function {other}"),
                }
            }
        };
        if let Some(found) = found {
            wrong.push(format!("case {n}: {function} {} {}: {found}", text(&case, "file"), case.get("args").map(Value::write).unwrap_or_default()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn the_tools_keep_to_the_chats_folder_and_never_overwrite() {
    let root = std::env::temp_dir().join(format!("kesher-mesh-b-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let cube = golden::cases("games-mesh-b").into_iter().find(|(_, c)| c.get("name").and_then(Value::as_str) == Some("cube")).map(|(_, c)| unbase64(text(&c, "glb")));
    std::fs::write(root.join("cube.glb"), cube.expect("the cube")).unwrap();
    let say = |tool: &str, input: &str| run(tool, Some(&root), &Value::parse(input).unwrap());
    let refused = "Could not write the new file there (it must be a new .glb inside this chat's folder).";
    assert_eq!(say("model_solidify", r#"{"glb":"cube.glb","thickness":0.1,"out":"cube.glb"}"#), refused);
    assert_eq!(say("model_solidify", r#"{"glb":"cube.glb","thickness":0.1,"out":"../cube.glb"}"#), refused);
    assert_eq!(say("model_origin", r#"{"glb":"../x.glb","mode":"top"}"#), "Could not find ../x.glb in this chat's folder.");
    assert_eq!(say("model_subdivide", r#"{"glb":"cube.txt"}"#), "model_subdivide needs a .glb file in this chat's folder.");
    assert_eq!(say("model_solidify", r#"{"glb":"cube.glb","thickness":0.1}"#), "1 mesh given a thickness of 0.1 (12 → 24 triangles, closed mesh: hollow). Saved as cube.solid.glb.");
    assert_eq!(say("model_solidify", r#"{"glb":"cube.glb","thickness":0.1}"#), refused);
    let rig = Value::parse(r#"{"name":"R","ops":[{"op":"add","id":"a","head":[0,0,0],"tail":[0,1,0],"radius":2}],"skin":{"glb":"cube.glb"}}"#).unwrap();
    let said = run_bones(&root.join("rigs"), Some(&root), &rig).unwrap();
    assert!(said.starts_with("1 of 1 operations applied.\nRig R: 1 bones (1 at the top level): a.\nSkinned \"Box\": 8 vertices, 1 of 1 bones pull on it. Written as cube.skinned.glb ("), "{said}");
    std::fs::remove_dir_all(&root).unwrap();
}
