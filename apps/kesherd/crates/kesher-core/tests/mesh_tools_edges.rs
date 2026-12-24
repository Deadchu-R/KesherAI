//! Edge cases recorded from the TypeScript model tools and model-editor modules.

use kesher_core::games::{mesh::glb, mesh_a, mesh_b};
use kesher_core::json::Value;
use std::fs;
use std::path::{Path, PathBuf};

struct Workspace(PathBuf);

impl Workspace {
    fn new(tool: &str) -> Self {
        let path = std::env::temp_dir().join(format!("kesher-mesh-edges-{}-{tool}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn check(
    root: &Path,
    tool: &str,
    input: &str,
    expected: &str,
    output: Option<&str>,
) {
    let input = Value::parse(input).unwrap();
    let file = input.get("skin").unwrap_or(&input).get("glb").unwrap().as_str().unwrap();
    let source = root.join(file);
    if !source.exists() {
        fs::write(source, fixture(file)).unwrap();
    }
    let actual = match tool {
        "model_uv" | "model_unwrap" | "model_clean" | "model_lod" => mesh_a::run(tool, Some(root), &input),
        "model_bones" => mesh_b::run_bones(root, Some(root), &input).unwrap(),
        _ => mesh_b::run(tool, Some(root), &input),
    };
    assert_eq!(actual, expected, "{tool} {input:?}");
    let path = root.join("out.glb");
    match output {
        Some(expected) => {
            let expected = decode(expected);
            let actual = fs::read(&path).unwrap();
            let first_difference = actual.iter().zip(&expected).position(|(a, b)| a != b);
            assert_eq!(
                (actual.len(), first_difference),
                (expected.len(), None),
                "{tool} {input:?}"
            );
            fs::remove_file(path).unwrap();
        }
        None => assert!(!path.exists(), "{tool} {input:?} wrote a file"),
    }
}

// The large inputs reuse the same three vertices so the triangle limits are cheap to reach.
fn repeated_triangle(plain: &[u8], triangles: usize) -> Vec<u8> {
    let mut writer = glb::Writer::new(glb::read_glb(plain).unwrap());
    let indices: Vec<_> = [0u32, 1, 2]
        .into_iter()
        .cycle()
        .take(triangles * 3)
        .flat_map(u32::to_le_bytes)
        .collect();
    let index = writer.push(&indices, Some(34963), 5125, triangles * 3, "SCALAR", Vec::new());
    let mesh = &mut glb::list_mut(&mut writer.json, "meshes")[0];
    glb::set(mesh, "name", Value::text("BoxMesh"));
    glb::set(&mut glb::list_mut(mesh, "primitives")[0], "indices", glb::int(index));
    writer.finish()
}

fn fixture(name: &str) -> Vec<u8> {
    match name {
        "plain.glb" => decode(PLAIN),
        "mixed.glb" => decode(MIXED),
        "projected.glb" => decode(UV_PLANAR_SELECTED),
        "skinned.glb" => decode(SKINNED),
        "skin-limit.glb" => decode(SKIN_LIMIT),
        "sub-limit.glb" => repeated_triangle(&decode(PLAIN), 3126),
        "tri-limit.glb" => repeated_triangle(&decode(PLAIN), 300_001),
        _ => panic!("unknown fixture {name}"),
    }
}

fn decode(encoded: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    let (mut word, mut bits) = (0u32, 0);
    for ch in encoded.bytes().take_while(|&ch| ch != b'=') {
        let digit = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("invalid fixture encoding"),
        };
        word = (word << 6) | u32::from(digit);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((word >> bits) as u8);
        }
    }
    bytes
}

#[test]
fn uv_edge_cases() {
    let workspace = Workspace::new("uv");
    check(
        &workspace.0,
        "model_uv",
        r#"{"glb":"mixed.glb","out":"out.glb","mode":"planar","axis":"z","mesh":"RiggedMesh"}"#,
        "Projected planar UVs on 1 mesh part (1 triangles). Saved as out.glb.",
        Some(UV_PLANAR_SELECTED),
    );
    check(
        &workspace.0,
        "model_uv",
        r#"{"glb":"mixed.glb","out":"out.glb","mode":["planar"],"axis":"z","mesh":"RiggedMesh"}"#,
        "Projected planar UVs on 1 mesh part (1 triangles). Saved as out.glb.",
        Some(UV_PLANAR_SELECTED),
    );
    check(
        &workspace.0,
        "model_uv",
        r#"{"glb":"skinned.glb","out":"out.glb","mode":"box","mesh":"Rigged"}"#,
        "Projected box UVs on 1 mesh part (1 triangles). Saved as out.glb.",
        Some(UV_BOX_SKINNED),
    );
    check(
        &workspace.0,
        "model_uv",
        r#"{"glb":"projected.glb","out":"out.glb","mode":["pack"],"mesh":"Rigged"}"#,
        "Projected pack UVs on 1 mesh part (1 triangles). Saved as out.glb. Packed 1 UV island into the square (48% covered).",
        Some(UV_PACK_ARRAY),
    );
}

#[test]
fn unwrap_edge_cases() {
    let workspace = Workspace::new("unwrap");
    check(
        &workspace.0,
        "model_unwrap",
        r#"{"glb":"mixed.glb","out":"out.glb","op":"smooth"}"#,
        "Unwrapped 2 mesh parts into 2 islands; stretch 1.00 (worst 1.00) (1 = none). Saved as out.glb.",
        Some(UNWRAP_BOTH),
    );
    check(
        &workspace.0,
        "model_unwrap",
        r#"{"glb":"mixed.glb","out":"out.glb","op":"unwrap","mesh":"Rigged","iterations":1000}"#,
        "Unwrapped 1 mesh part into 1 island; stretch 1.00 (worst 1.00) (1 = none). Saved as out.glb.",
        Some(UNWRAP_SELECTED),
    );
    check(
        &workspace.0,
        "model_unwrap",
        r#"{"glb":"skinned.glb","out":"out.glb","op":"mark","mesh":"Rigged"}"#,
        "Nothing to change (RiggedMesh: no seams to save).",
        None,
    );
}

#[test]
fn clean_edge_cases() {
    let workspace = Workspace::new("clean");
    check(
        &workspace.0,
        "model_clean",
        r#"{"glb":"skinned.glb","out":"out.glb","op":"recalc"}"#,
        "Cleaned 1 mesh part: turned 0 triangles to face the same way. Saved as out.glb. Notes: RiggedMesh: skinned or morphing meshes are not changed.",
        Some(CLEAN_SKINNED),
    );
    check(
        &workspace.0,
        "model_clean",
        r#"{"glb":"plain.glb","out":"out.glb","op":"fill","maxEdges":2}"#,
        "Cleaned 1 mesh part: closed 1 hole with 1 triangle. Saved as out.glb.",
        Some(CLEAN_FILL),
    );
    check(
        &workspace.0,
        "model_clean",
        r#"{"glb":"plain.glb","out":"out.glb","op":["flip"]}"#,
        "Cleaned 1 mesh part: flipped 1 triangles. Saved as out.glb.",
        Some(CLEAN_FLIP),
    );
}

#[test]
fn lod_edge_cases() {
    let workspace = Workspace::new("lod");
    check(
        &workspace.0,
        "model_lod",
        r#"{"glb":"mixed.glb","out":"out.glb","ratios":[null,0.4]}"#,
        "A ratio must be above 0 and below 1 (for example 0.5 for half of the triangles).",
        None,
    );
    check(
        &workspace.0,
        "model_lod",
        r#"{"glb":"mixed.glb","out":"out.glb","ratios":[],"ratio":"0.5","mesh":"RiggedMesh"}"#,
        "1 mesh (1 triangles): reduced 50%: 1 triangles. Saved as out.glb.",
        Some(LOD_SELECTED),
    );
    check(
        &workspace.0,
        "model_lod",
        r#"{"glb":"tri-limit.glb","out":"out.glb","ratio":0.5}"#,
        "Nothing to change (BoxMesh: too many triangles (the most is 300000)).",
        None,
    );
}

#[test]
fn subdivide_edge_cases() {
    let workspace = Workspace::new("subdivide");
    check(
        &workspace.0,
        "model_subdivide",
        r#"{"glb":"sub-limit.glb","out":"out.glb","levels":99}"#,
        "That would make 200064 triangles; the most is 200000. Try fewer levels or a smaller mesh.",
        None,
    );
    check(
        &workspace.0,
        "model_subdivide",
        r#"{"glb":"skinned.glb","out":"out.glb","levels":-2}"#,
        "Smoothed 1 mesh part by 1 level: 1 -> 4 triangles. Saved as out.glb. Not carried over / not changed: RiggedMesh: skinned or morphing meshes are not changed.",
        Some(SUBDIVIDE_SKINNED),
    );
}

#[test]
fn solidify_edge_cases() {
    let workspace = Workspace::new("solidify");
    check(
        &workspace.0,
        "model_solidify",
        r#"{"glb":"skinned.glb","out":"out.glb","thickness":"0.125","mesh":"Rigged"}"#,
        "Nothing to change (RiggedMesh: skinned or animated meshes are not changed).",
        None,
    );
    check(
        &workspace.0,
        "model_solidify",
        r#"{"glb":"tri-limit.glb","out":"out.glb","thickness":0.125}"#,
        "Nothing to change (BoxMesh: too many triangles (the most is 300000)).",
        None,
    );
    check(
        &workspace.0,
        "model_solidify",
        r#"{"glb":"mixed.glb","out":"out.glb","thickness":0.125,"mesh":"Rigged"}"#,
        "1 mesh given a thickness of 0.125 (1 → 8 triangles, 3 open edges closed with walls). Saved as out.glb.",
        Some(SOLIDIFY_SELECTED),
    );
}

#[test]
fn origin_edge_cases() {
    let workspace = Workspace::new("origin");
    check(
        &workspace.0,
        "model_origin",
        r#"{"glb":"mixed.glb","out":"out.glb","mode":"face","near":[0,1]}"#,
        "mode face needs near: [x, y, z], a point in the mesh's own units; the nearest triangle becomes the origin.",
        None,
    );
    check(
        &workspace.0,
        "model_origin",
        r#"{"glb":"mixed.glb","out":"out.glb","mode":"point","point":["0",0,0]}"#,
        "Nothing to change (Plain: the origin is already there; Rigged: the origin is already there).",
        None,
    );
    check(
        &workspace.0,
        "model_origin",
        r#"{"glb":"skinned.glb","out":"out.glb","mode":"face","near":[0,0,0]}"#,
        "Moved the origin (face) of 1 mesh; the shapes stayed in place. Saved as out.glb. Left alone: Rigged: skinned or morphing.",
        Some(ORIGIN_SKINNED),
    );
    check(
        &workspace.0,
        "model_origin",
        r#"{"glb":"skinned.glb","out":"out.glb","mode":["face"],"near":[0,0,0]}"#,
        "Moved the origin (face) of 1 mesh; the shapes stayed in place. Saved as out.glb. Left alone: Rigged: skinned or morphing.",
        Some(ORIGIN_SKINNED),
    );
}

#[test]
fn collision_edge_cases() {
    let workspace = Workspace::new("collision");
    check(
        &workspace.0,
        "model_collision",
        r#"{"glb":"mixed.glb","out":"out.glb","shape":"convex"}"#,
        "shape must be one of auto, box, sphere, capsule, hull.",
        None,
    );
    check(
        &workspace.0,
        "model_collision",
        r#"{"glb":"mixed.glb","out":"out.glb","engine":"unknown"}"#,
        "engine must be one of generic, unreal, unity, godot.",
        None,
    );
    check(
        &workspace.0,
        "model_collision",
        r#"{"glb":"skinned.glb","out":"out.glb","shape":"box","engine":"unity","mesh":"RiggedMesh"}"#,
        "Nothing to add (Rigged: skinned or animated meshes get no collision).",
        None,
    );
    check(
        &workspace.0,
        "model_collision",
        r#"{"glb":"skinned.glb","out":"out.glb","shape":"box","engine":"unity"}"#,
        "Added 1 collision shape: Plain_Collider_00 (box). Saved as out.glb. Left alone: Rigged: skinned or animated meshes get no collision.",
        Some(COLLISION_SKINNED),
    );
}

#[test]
fn bones_edge_cases() {
    let workspace = Workspace::new("bones");
    check(
        &workspace.0,
        "model_bones",
        r#"{"name":"edge","reset":true,"ops":[{"op":"add","id":"root","head":[0,0,0],"tail":[0,1,0]}],"skin":{"glb":"skinned.glb","out":"out.glb","mesh":"Rigged"}}"#,
        "1 of 1 operations applied.\nRig edge: 1 bones (1 at the top level): root.\n\"Rigged\" is already skinned.",
        None,
    );
    check(
        &workspace.0,
        "model_bones",
        r#"{"name":"edge","reset":true,"ops":[{"op":"add","id":"root","head":[0,0,0],"tail":[0,1,0]}],"skin":{"glb":"skin-limit.glb","out":"out.glb"}}"#,
        "1 of 1 operations applied.\nRig edge: 1 bones (1 at the top level): root.\nThat mesh has 400001 vertices; the most is 400000.",
        None,
    );
    check(
        &workspace.0,
        "model_bones",
        r#"{"name":"edge","reset":true,"ops":[{"op":"add","id":"root","head":[0,0,0],"tail":[0,1,0]}],"skin":{"glb":"mixed.glb","out":"out.glb","mesh":"RiggedMesh"}}"#,
        "1 of 1 operations applied.\nRig edge: 1 bones (1 at the top level): root.\nSkinned \"Rigged\": 3 vertices, 1 of 1 bones pull on it, 3 vertices outside every bone's reach went to the nearest bone (make the radius larger or add a bone there). Written as out.glb (1232 bytes).",
        Some(SKINNED),
    );
}

// Full GLBs encoded as base64. Plain has one non-indexed triangle without normals.
// Mixed adds a second named mesh sharing the position accessor. Skinned binds that
// second mesh to one bone and is also the expected output of the successful bones case.
const UV_PACK_ARRAY: &str = concat!(
    "Z2xURgIAAAC8BAAAHAQAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmli",
    "dXRlcyI6eyJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6NH0sImluZGljZXMiOjN9XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZl",
    "clZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4",
    "IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIs",
    "Im1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50",
    "IjozLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyNSwiY291bnQiOjMsInR5cGUi",
    "OiJTQ0FMQVIifSx7ImJ1ZmZlclZpZXciOjQsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMiJ9",
    "XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6MzYsInRhcmdldCI6MzQ5",
    "NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjozNiwiYnl0ZUxlbmd0aCI6MzYsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVy",
    "IjowLCJieXRlT2Zmc2V0Ijo3MiwiYnl0ZUxlbmd0aCI6MjQsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zm",
    "c2V0Ijo5NiwiYnl0ZUxlbmd0aCI6MTIsInRhcmdldCI6MzQ5NjN9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoxMDgsImJ5",
    "dGVMZW5ndGgiOjI0LCJ0YXJnZXQiOjM0OTYyfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjEzMn1dfSAgIIQAAABCSU4A",
    "AAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAA",
    "AAAAAAAAAD8AAIA/AAAAPwAAAAAAAAAAAAAAAAEAAAACAAAACtcjPAAAAD+kcH0/AAAAPwrXIzwK1yM8",
);

const PLAIN: &str = concat!(
    "Z2xURgIAAADAAQAAgAEAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzBdfV0s",
    "InNjZW5lIjowLCJub2RlcyI6W3sibmFtZSI6IlBsYWluIiwibWVzaCI6MH1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1l",
    "c2giLCJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfV0sImFjY2Vzc29ycyI6W3siYnVmZmVy",
    "VmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5cGUiOiJWRUMzIiwibWluIjpbMCwwLDBdLCJtYXgi",
    "OlsxLDEsMV19XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6MzYsInRh",
    "cmdldCI6MzQ5NjJ9XSwiYnVmZmVycyI6W3siYnl0ZUxlbmd0aCI6MzZ9XX0kAAAAQklOAAAAAAAAAAAAAAAAAAAAAEAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAA==",
);

const MIXED: &str = concat!(
    "Z2xURgIAAAA4AgAA+AEAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmli",
    "dXRlcyI6eyJQT1NJVElPTiI6MH19XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUx",
    "MjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfV0sImJ1ZmZlclZpZXdzIjpb",
    "eyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjAsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYyfV0sImJ1ZmZlcnMiOlt7",
    "ImJ5dGVMZW5ndGgiOjM2fV19ICAkAAAAQklOAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAIA/AAAAAA==",
);

const SKINNED: &str = concat!(
    "Z2xURgIAAADQBAAACAQAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMSwy",
    "XX1dLCJzY2VuZSI6MCwibm9kZXMiOlt7Im5hbWUiOiJQbGFpbiIsIm1lc2giOjB9LHsibmFtZSI6IlJpZ2dlZCIsIm1lc2gi",
    "OjEsImV4dHJhcyI6eyJrZXNoZXJTa2luIjp0cnVlfSwic2tpbiI6MH0seyJuYW1lIjoicm9vdCIsInRyYW5zbGF0aW9uIjpb",
    "MCwwLDBdLCJleHRyYXMiOnsia2VzaGVyQm9uZSI6dHJ1ZX19XSwibWVzaGVzIjpbeyJuYW1lIjoiUGxhaW5NZXNoIiwicHJp",
    "bWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MH19XX0seyJuYW1lIjoiUmlnZ2VkTWVzaCIsInByaW1pdGl2",
    "ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiUE9TSVRJT04iOjAsIkpPSU5UU18wIjoxLCJXRUlHSFRTXzAiOjJ9fV19XSwiYWNjZXNz",
    "b3JzIjpbeyJidWZmZXJWaWV3IjowLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MywidHlwZSI6IlZFQzMiLCJtaW4i",
    "OlswLDAsMF0sIm1heCI6WzEsMSwxXX0seyJidWZmZXJWaWV3IjoxLCJjb21wb25lbnRUeXBlIjo1MTIzLCJjb3VudCI6Mywi",
    "dHlwZSI6IlZFQzQifSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVD",
    "NCJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjEsInR5cGUiOiJNQVQ0In1dLCJidWZm",
    "ZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjozNiwidGFyZ2V0IjozNDk2Mn0seyJi",
    "dWZmZXIiOjAsImJ5dGVPZmZzZXQiOjM2LCJieXRlTGVuZ3RoIjoyNCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5",
    "dGVPZmZzZXQiOjYwLCJieXRlTGVuZ3RoIjo0OCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjEw",
    "OCwiYnl0ZUxlbmd0aCI6NjR9XSwiYnVmZmVycyI6W3siYnl0ZUxlbmd0aCI6MTcyfV0sInNraW5zIjpbeyJuYW1lIjoia2Vz",
    "aGVyIiwiam9pbnRzIjpbMl0sImludmVyc2VCaW5kTWF0cmljZXMiOjN9XX2sAAAAQklOAAAAAAAAAAAAAAAAAAAAAEAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAA",
    "AACAPwAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAgD8AAAAA",
    "AAAAAAAAgD8=",
);

const SKIN_LIMIT: &str = concat!(
    "Z2xURgIAAADIAQAAiAEAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzBdfV0s",
    "InNjZW5lIjowLCJub2RlcyI6W3sibmFtZSI6IlBsYWluIiwibWVzaCI6MH1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1l",
    "c2giLCJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfV0sImFjY2Vzc29ycyI6W3siYnVmZmVy",
    "VmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjQwMDAwMSwidHlwZSI6IlZFQzMiLCJtaW4iOlswLDAsMF0s",
    "Im1heCI6WzEsMSwxXX1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjoz",
    "NiwidGFyZ2V0IjozNDk2Mn1dLCJidWZmZXJzIjpbeyJieXRlTGVuZ3RoIjozNn1dfSAgICQAAABCSU4AAAAAAAAAAAAAAAAA",
    "AAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAA",
);

const UV_PLANAR_SELECTED: &str = concat!(
    "Z2xURgIAAAAoBAAAoAMAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmli",
    "dXRlcyI6eyJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6Mn0sImluZGljZXMiOjN9XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZl",
    "clZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4",
    "IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIs",
    "Im1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50",
    "IjozLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyNSwiY291bnQiOjMsInR5cGUi",
    "OiJTQ0FMQVIifV0sImJ1ZmZlclZpZXdzIjpbeyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjAsImJ5dGVMZW5ndGgiOjM2LCJ0",
    "YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzYsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYy",
    "fSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6NzIsImJ5dGVMZW5ndGgiOjI0LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6",
    "MCwiYnl0ZU9mZnNldCI6OTYsImJ5dGVMZW5ndGgiOjEyLCJ0YXJnZXQiOjM0OTYzfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5n",
    "dGgiOjEwOH1dfSAgbAAAAEJJTgAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAAAAAAABA",
    "AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAPwAAgD8AAAA/AAAAAAAAAAAAAAAAAQAAAAIAAAA=",
);

const UV_BOX_SKINNED: &str = concat!(
    "Z2xURgIAAAAACAAAqAYAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMSwy",
    "XX1dLCJzY2VuZSI6MCwibm9kZXMiOlt7Im5hbWUiOiJQbGFpbiIsIm1lc2giOjB9LHsibmFtZSI6IlJpZ2dlZCIsIm1lc2gi",
    "OjEsImV4dHJhcyI6eyJrZXNoZXJTa2luIjp0cnVlfSwic2tpbiI6MH0seyJuYW1lIjoicm9vdCIsInRyYW5zbGF0aW9uIjpb",
    "MCwwLDBdLCJleHRyYXMiOnsia2VzaGVyQm9uZSI6dHJ1ZX19XSwibWVzaGVzIjpbeyJuYW1lIjoiUGxhaW5NZXNoIiwicHJp",
    "bWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MH19XX0seyJuYW1lIjoiUmlnZ2VkTWVzaCIsInByaW1pdGl2",
    "ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiUE9TSVRJT04iOjQsIlRFWENPT1JEXzAiOjUsIkpPSU5UU18wIjo2LCJXRUlHSFRTXzAi",
    "Ojd9LCJpbmRpY2VzIjo4fV19XSwiYWNjZXNzb3JzIjpbeyJidWZmZXJWaWV3IjowLCJjb21wb25lbnRUeXBlIjo1MTI2LCJj",
    "b3VudCI6MywidHlwZSI6IlZFQzMiLCJtaW4iOlswLDAsMF0sIm1heCI6WzEsMSwxXX0seyJidWZmZXJWaWV3IjoxLCJjb21w",
    "b25lbnRUeXBlIjo1MTIzLCJjb3VudCI6MywidHlwZSI6IlZFQzQifSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUi",
    "OjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDNCJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyNiwiY291",
    "bnQiOjEsInR5cGUiOiJNQVQ0In0seyJidWZmZXJWaWV3Ijo0LCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MywidHlw",
    "ZSI6IlZFQzMiLCJtaW4iOlswLDAsMF0sIm1heCI6WzEsMSwxXX0seyJidWZmZXJWaWV3Ijo1LCJjb21wb25lbnRUeXBlIjo1",
    "MTI2LCJjb3VudCI6MywidHlwZSI6IlZFQzIifSx7ImJ1ZmZlclZpZXciOjYsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50",
    "IjozLCJ0eXBlIjoiVkVDNCJ9LHsiYnVmZmVyVmlldyI6NywiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5cGUi",
    "OiJWRUM0In0seyJidWZmZXJWaWV3Ijo4LCJjb21wb25lbnRUeXBlIjo1MTI1LCJjb3VudCI6MywidHlwZSI6IlNDQUxBUiJ9",
    "XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6MzYsInRhcmdldCI6MzQ5",
    "NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjozNiwiYnl0ZUxlbmd0aCI6MjQsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVy",
    "IjowLCJieXRlT2Zmc2V0Ijo2MCwiYnl0ZUxlbmd0aCI6NDgsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zm",
    "c2V0IjoxMDgsImJ5dGVMZW5ndGgiOjY0fSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MTcyLCJieXRlTGVuZ3RoIjozNiwi",
    "dGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjIwOCwiYnl0ZUxlbmd0aCI6MjQsInRhcmdldCI6MzQ5",
    "NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoyMzIsImJ5dGVMZW5ndGgiOjI0LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZl",
    "ciI6MCwiYnl0ZU9mZnNldCI6MjU2LCJieXRlTGVuZ3RoIjo0OCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVP",
    "ZmZzZXQiOjMwNCwiYnl0ZUxlbmd0aCI6MTIsInRhcmdldCI6MzQ5NjN9XSwiYnVmZmVycyI6W3siYnl0ZUxlbmd0aCI6MzE2",
    "fV0sInNraW5zIjpbeyJuYW1lIjoia2VzaGVyIiwiam9pbnRzIjpbMl0sImludmVyc2VCaW5kTWF0cmljZXMiOjN9XX08AQAA",
    "QklOAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgD8AAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAgD8AAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAACAPwAAAAB7FK4+",
    "pHB9P8P1KD+kcH0/exSuPgAAQD8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAA",
    "AAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAQAAAAIAAAA=",
);

const UNWRAP_BOTH: &str = concat!(
    "Z2xURgIAAAAYBgAASAUAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjoxLCJURVhDT09SRF8wIjoyfSwiaW5kaWNlcyI6M31dfSx7Im5hbWUiOiJSaWdnZWRN",
    "ZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6NCwiVEVYQ09PUkRfMCI6NX0sImluZGljZXMi",
    "OjZ9XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBl",
    "IjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUx",
    "MjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjIs",
    "ImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50",
    "VHlwZSI6NTEyNSwiY291bnQiOjMsInR5cGUiOiJTQ0FMQVIifSx7ImJ1ZmZlclZpZXciOjQsImNvbXBvbmVudFR5cGUiOjUx",
    "MjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjUs",
    "ImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6NiwiY29tcG9uZW50",
    "VHlwZSI6NTEyNSwiY291bnQiOjMsInR5cGUiOiJTQ0FMQVIifV0sImJ1ZmZlclZpZXdzIjpbeyJidWZmZXIiOjAsImJ5dGVP",
    "ZmZzZXQiOjAsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzYsImJ5",
    "dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6NzIsImJ5dGVMZW5ndGgiOjI0",
    "LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6OTYsImJ5dGVMZW5ndGgiOjEyLCJ0YXJnZXQiOjM0",
    "OTYzfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MTA4LCJieXRlTGVuZ3RoIjozNiwidGFyZ2V0IjozNDk2Mn0seyJidWZm",
    "ZXIiOjAsImJ5dGVPZmZzZXQiOjE0NCwiYnl0ZUxlbmd0aCI6MjQsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRl",
    "T2Zmc2V0IjoxNjgsImJ5dGVMZW5ndGgiOjEyLCJ0YXJnZXQiOjM0OTYzfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjE4",
    "MH1dfbQAAABCSU4AAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAA",
    "AAAAAAAAgD8AAAAAjC8OPnkD3z6kcH0/vSI2PgrXIzwK1yM8AAAAAAEAAAACAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAA",
    "AAAAAAAAgD8AAAAAjC8OPnkD3z6kcH0/vSI2PgrXIzwK1yM8AAAAAAEAAAACAAAA",
);

const UNWRAP_SELECTED: &str = concat!(
    "Z2xURgIAAAAoBAAAoAMAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmli",
    "dXRlcyI6eyJQT1NJVElPTiI6MSwiVEVYQ09PUkRfMCI6Mn0sImluZGljZXMiOjN9XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZl",
    "clZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4",
    "IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIs",
    "Im1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50",
    "IjozLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyNSwiY291bnQiOjMsInR5cGUi",
    "OiJTQ0FMQVIifV0sImJ1ZmZlclZpZXdzIjpbeyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjAsImJ5dGVMZW5ndGgiOjM2LCJ0",
    "YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzYsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYy",
    "fSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6NzIsImJ5dGVMZW5ndGgiOjI0LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6",
    "MCwiYnl0ZU9mZnNldCI6OTYsImJ5dGVMZW5ndGgiOjEyLCJ0YXJnZXQiOjM0OTYzfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5n",
    "dGgiOjEwOH1dfSAgbAAAAEJJTgAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAAAAAAABA",
    "AAAAAAAAAAAAAAAAAACAPwAAAACMLw4+eQPfPqRwfT+9IjY+CtcjPArXIzwAAAAAAQAAAAIAAAA=",
);

const CLEAN_SKINNED: &str = concat!(
    "Z2xURgIAAAAgBgAAKAUAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMSwy",
    "XX1dLCJzY2VuZSI6MCwibm9kZXMiOlt7Im5hbWUiOiJQbGFpbiIsIm1lc2giOjB9LHsibmFtZSI6IlJpZ2dlZCIsIm1lc2gi",
    "OjEsImV4dHJhcyI6eyJrZXNoZXJTa2luIjp0cnVlfSwic2tpbiI6MH0seyJuYW1lIjoicm9vdCIsInRyYW5zbGF0aW9uIjpb",
    "MCwwLDBdLCJleHRyYXMiOnsia2VzaGVyQm9uZSI6dHJ1ZX19XSwibWVzaGVzIjpbeyJuYW1lIjoiUGxhaW5NZXNoIiwicHJp",
    "bWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6NH0sImluZGljZXMiOjV9XX0seyJuYW1lIjoiUmlnZ2VkTWVz",
    "aCIsInByaW1pdGl2ZXMiOlt7ImF0dHJpYnV0ZXMiOnsiUE9TSVRJT04iOjAsIkpPSU5UU18wIjoxLCJXRUlHSFRTXzAiOjJ9",
    "fV19XSwiYWNjZXNzb3JzIjpbeyJidWZmZXJWaWV3IjowLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MywidHlwZSI6",
    "IlZFQzMiLCJtaW4iOlswLDAsMF0sIm1heCI6WzEsMSwxXX0seyJidWZmZXJWaWV3IjoxLCJjb21wb25lbnRUeXBlIjo1MTIz",
    "LCJjb3VudCI6MywidHlwZSI6IlZFQzQifSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijoz",
    "LCJ0eXBlIjoiVkVDNCJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjEsInR5cGUiOiJN",
    "QVQ0In0seyJidWZmZXJWaWV3Ijo0LCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MywidHlwZSI6IlZFQzMiLCJtaW4i",
    "OlswLDAsMF0sIm1heCI6WzIsMSwwXX0seyJidWZmZXJWaWV3Ijo1LCJjb21wb25lbnRUeXBlIjo1MTI1LCJjb3VudCI6Mywi",
    "dHlwZSI6IlNDQUxBUiJ9XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6",
    "MzYsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjozNiwiYnl0ZUxlbmd0aCI6MjQsInRhcmdldCI6",
    "MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0Ijo2MCwiYnl0ZUxlbmd0aCI6NDgsInRhcmdldCI6MzQ5NjJ9LHsiYnVm",
    "ZmVyIjowLCJieXRlT2Zmc2V0IjoxMDgsImJ5dGVMZW5ndGgiOjY0fSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MTcyLCJi",
    "eXRlTGVuZ3RoIjozNiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjIwOCwiYnl0ZUxlbmd0aCI6",
    "MTIsInRhcmdldCI6MzQ5NjN9XSwiYnVmZmVycyI6W3siYnl0ZUxlbmd0aCI6MjIwfV0sInNraW5zIjpbeyJuYW1lIjoia2Vz",
    "aGVyIiwiam9pbnRzIjpbMl0sImludmVyc2VCaW5kTWF0cmljZXMiOjN9XX3cAAAAQklOAAAAAAAAAAAAAAAAAAAAAEAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAA",
    "AACAPwAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAgD8AAAAA",
    "AAAAAAAAgD8AAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAQAAAAIAAAA=",
);

const CLEAN_FILL: &str = concat!(
    "Z2xURgIAAABAAwAAoAIAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzBdfV0s",
    "InNjZW5lIjowLCJub2RlcyI6W3sibmFtZSI6IlBsYWluIiwibWVzaCI6MH1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1l",
    "c2giLCJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjoxfSwiaW5kaWNlcyI6Mn1dfV0sImFjY2Vzc29y",
    "cyI6W3siYnVmZmVyVmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5cGUiOiJWRUMzIiwibWluIjpb",
    "MCwwLDBdLCJtYXgiOlsxLDEsMV19LHsiYnVmZmVyVmlldyI6MSwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjYsInR5",
    "cGUiOiJWRUMzIiwibWluIjpbMCwwLDBdLCJtYXgiOlsyLDEsMF19LHsiYnVmZmVyVmlldyI6MiwiY29tcG9uZW50VHlwZSI6",
    "NTEyNSwiY291bnQiOjYsInR5cGUiOiJTQ0FMQVIifV0sImJ1ZmZlclZpZXdzIjpbeyJidWZmZXIiOjAsImJ5dGVPZmZzZXQi",
    "OjAsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzYsImJ5dGVMZW5n",
    "dGgiOjcyLCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MTA4LCJieXRlTGVuZ3RoIjoyNCwidGFy",
    "Z2V0IjozNDk2M31dLCJidWZmZXJzIjpbeyJieXRlTGVuZ3RoIjoxMzJ9XX2EAAAAQklOAAAAAAAAAAAAAAAAAAAAAEAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAAAAAAEAAAAAA",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAgAAAAMAAAAEAAAABQAAAA==",
);

const CLEAN_FLIP: &str = concat!(
    "Z2xURgIAAAAQAwAAoAIAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzBdfV0s",
    "InNjZW5lIjowLCJub2RlcyI6W3sibmFtZSI6IlBsYWluIiwibWVzaCI6MH1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1l",
    "c2giLCJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjoxfSwiaW5kaWNlcyI6Mn1dfV0sImFjY2Vzc29y",
    "cyI6W3siYnVmZmVyVmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5cGUiOiJWRUMzIiwibWluIjpb",
    "MCwwLDBdLCJtYXgiOlsxLDEsMV19LHsiYnVmZmVyVmlldyI6MSwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5",
    "cGUiOiJWRUMzIiwibWluIjpbMCwwLDBdLCJtYXgiOlsyLDEsMF19LHsiYnVmZmVyVmlldyI6MiwiY29tcG9uZW50VHlwZSI6",
    "NTEyNSwiY291bnQiOjMsInR5cGUiOiJTQ0FMQVIifV0sImJ1ZmZlclZpZXdzIjpbeyJidWZmZXIiOjAsImJ5dGVPZmZzZXQi",
    "OjAsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzYsImJ5dGVMZW5n",
    "dGgiOjM2LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6NzIsImJ5dGVMZW5ndGgiOjEyLCJ0YXJn",
    "ZXQiOjM0OTYzfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjg0fV19ICBUAAAAQklOAAAAAAAAAAAAAAAAAAAAAEAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAACAAAAAQAAAA==",
);

const LOD_SELECTED: &str = concat!(
    "Z2xURgIAAACEAwAAFAMAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmli",
    "dXRlcyI6eyJQT1NJVElPTiI6MX0sImluZGljZXMiOjJ9XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBv",
    "bmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1",
    "ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwi",
    "bWF4IjpbMiwxLDBdfSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjUsImNvdW50IjozLCJ0eXBlIjoiU0NB",
    "TEFSIn1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjozNiwidGFyZ2V0",
    "IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjM2LCJieXRlTGVuZ3RoIjozNiwidGFyZ2V0IjozNDk2Mn0seyJi",
    "dWZmZXIiOjAsImJ5dGVPZmZzZXQiOjcyLCJieXRlTGVuZ3RoIjoxMiwidGFyZ2V0IjozNDk2M31dLCJidWZmZXJzIjpbeyJi",
    "eXRlTGVuZ3RoIjo4NH1dfVQAAABCSU4AAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAA",
    "AAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAEAAAACAAAA",
);

const SUBDIVIDE_SKINNED: &str = concat!(
    "Z2xURgIAAAA4BwAAsAUAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMSwy",
    "XX1dLCJzY2VuZSI6MCwibm9kZXMiOlt7Im5hbWUiOiJQbGFpbiIsIm1lc2giOjB9LHsibmFtZSI6IlJpZ2dlZCIsIm1lc2gi",
    "OjEsImV4dHJhcyI6eyJrZXNoZXJTa2luIjp0cnVlfSwic2tpbiI6MH0seyJuYW1lIjoicm9vdCIsInRyYW5zbGF0aW9uIjpb",
    "MCwwLDBdLCJleHRyYXMiOnsia2VzaGVyQm9uZSI6dHJ1ZX19XSwibWVzaGVzIjpbeyJuYW1lIjoiUGxhaW5NZXNoIiwicHJp",
    "bWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6NCwiTk9STUFMIjo1fSwiaW5kaWNlcyI6Nn1dfSx7Im5hbWUi",
    "OiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MCwiSk9JTlRTXzAiOjEsIldF",
    "SUdIVFNfMCI6Mn19XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50",
    "IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVu",
    "dFR5cGUiOjUxMjMsImNvdW50IjozLCJ0eXBlIjoiVkVDNCJ9LHsiYnVmZmVyVmlldyI6MiwiY29tcG9uZW50VHlwZSI6NTEy",
    "NiwiY291bnQiOjMsInR5cGUiOiJWRUM0In0seyJidWZmZXJWaWV3IjozLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6",
    "MSwidHlwZSI6Ik1BVDQifSx7ImJ1ZmZlclZpZXciOjQsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo2LCJ0eXBlIjoi",
    "VkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMiwxLDBdfSx7ImJ1ZmZlclZpZXciOjUsImNvbXBvbmVudFR5cGUiOjUxMjYs",
    "ImNvdW50Ijo2LCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6NiwiY29tcG9uZW50VHlwZSI6NTEyNSwiY291bnQiOjEy",
    "LCJ0eXBlIjoiU0NBTEFSIn1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3Ro",
    "IjozNiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjM2LCJieXRlTGVuZ3RoIjoyNCwidGFyZ2V0",
    "IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjYwLCJieXRlTGVuZ3RoIjo0OCwidGFyZ2V0IjozNDk2Mn0seyJi",
    "dWZmZXIiOjAsImJ5dGVPZmZzZXQiOjEwOCwiYnl0ZUxlbmd0aCI6NjR9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoxNzIs",
    "ImJ5dGVMZW5ndGgiOjcyLCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MjQ0LCJieXRlTGVuZ3Ro",
    "Ijo3MiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjMxNiwiYnl0ZUxlbmd0aCI6NDgsInRhcmdl",
    "dCI6MzQ5NjN9XSwiYnVmZmVycyI6W3siYnl0ZUxlbmd0aCI6MzY0fV0sInNraW5zIjpbeyJuYW1lIjoia2VzaGVyIiwiam9p",
    "bnRzIjpbMl0sImludmVyc2VCaW5kTWF0cmljZXMiOjN9XX0gbAEAAEJJTgAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAA",
    "AACAPwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAAAAAAIA/AAAAAAAAAAAAAIA/",
    "AAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAAAACAPwAAAAAAAAAAAACAPwAAAD8AAAAAAAAAAAAAAD8AAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/",
    "AAAAAAMAAAAFAAAAAQAAAAQAAAADAAAAAgAAAAUAAAAEAAAAAwAAAAQAAAAFAAAA",
);

const SOLIDIFY_SELECTED: &str = concat!(
    "Z2xURgIAAACYBAAAIAMAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMV19",
    "XSwic2NlbmUiOjAsIm5vZGVzIjpbeyJuYW1lIjoiUGxhaW4iLCJtZXNoIjowfSx7Im5hbWUiOiJSaWdnZWQiLCJtZXNoIjox",
    "LCJ0cmFuc2xhdGlvbiI6WzEsMCwwXX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJh",
    "dHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowfX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmli",
    "dXRlcyI6eyJQT1NJVElPTiI6MX0sImluZGljZXMiOjJ9XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBv",
    "bmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1",
    "ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjoxOCwidHlwZSI6IlZFQzMiLCJtaW4iOlswLDAsLTAu",
    "MTI1XSwibWF4IjpbMiwxLDBdfSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjUsImNvdW50IjoyNCwidHlw",
    "ZSI6IlNDQUxBUiJ9XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6MzYs",
    "InRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjozNiwiYnl0ZUxlbmd0aCI6MjE2LCJ0YXJnZXQiOjM0",
    "OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MjUyLCJieXRlTGVuZ3RoIjo5NiwidGFyZ2V0IjozNDk2M31dLCJidWZm",
    "ZXJzIjpbeyJieXRlTGVuZ3RoIjozNDh9XX0gIFwBAABCSU4AAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAA",
    "AAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAC+AAAAQAAAAAAAAAC+AAAAAAAAgD8AAAC+",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC+AAAAQAAAAAAAAAC+AAAAQAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAQAAAAAAAAAC+",
    "AAAAAAAAgD8AAAC+AAAAAAAAgD8AAAAAAAAAAAAAgD8AAAAAAAAAAAAAgD8AAAC+AAAAAAAAAAAAAAC+AAAAAAAAAAAAAAAA",
    "AAAAAAEAAAACAAAAAwAAAAUAAAAEAAAABgAAAAcAAAAIAAAABgAAAAgAAAAJAAAACgAAAAsAAAAMAAAACgAAAAwAAAANAAAA",
    "DgAAAA8AAAAQAAAADgAAABAAAAARAAAA",
);

const ORIGIN_SKINNED: &str = concat!(
    "Z2xURgIAAAAMBgAAIAUAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMSwy",
    "XX1dLCJzY2VuZSI6MCwibm9kZXMiOlt7Im5hbWUiOiJQbGFpbiIsIm1lc2giOjAsInRyYW5zbGF0aW9uIjpbMC42NjY2NjY2",
    "NjY2NjY2NjY2LDAuMzMzMzMzMzMzMzMzMzMzMywwXX0seyJuYW1lIjoiUmlnZ2VkIiwibWVzaCI6MSwiZXh0cmFzIjp7Imtl",
    "c2hlclNraW4iOnRydWV9LCJza2luIjowfSx7Im5hbWUiOiJyb290IiwidHJhbnNsYXRpb24iOlswLDAsMF0sImV4dHJhcyI6",
    "eyJrZXNoZXJCb25lIjp0cnVlfX1dLCJtZXNoZXMiOlt7Im5hbWUiOiJQbGFpbk1lc2giLCJwcmltaXRpdmVzIjpbeyJhdHRy",
    "aWJ1dGVzIjp7IlBPU0lUSU9OIjo0fX1dfSx7Im5hbWUiOiJSaWdnZWRNZXNoIiwicHJpbWl0aXZlcyI6W3siYXR0cmlidXRl",
    "cyI6eyJQT1NJVElPTiI6MCwiSk9JTlRTXzAiOjEsIldFSUdIVFNfMCI6Mn19XX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZp",
    "ZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAsMCwwXSwibWF4Ijpb",
    "MSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50IjozLCJ0eXBlIjoiVkVDNCJ9LHsi",
    "YnVmZmVyVmlldyI6MiwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5cGUiOiJWRUM0In0seyJidWZmZXJWaWV3",
    "IjozLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MSwidHlwZSI6Ik1BVDQifSx7ImJ1ZmZlclZpZXciOjQsImNvbXBv",
    "bmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVDMyIsIm1pbiI6Wy0wLjY2NjY2NjY4NjUzNDg4MTYsLTAuMzMz",
    "MzMzMzQzMjY3NDQwOCwwXSwibWF4IjpbMS4zMzMzMzMzNzMwNjk3NjMyLDAuNjY2NjY2Njg2NTM0ODgxNiwwXX1dLCJidWZm",
    "ZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjozNiwidGFyZ2V0IjozNDk2Mn0seyJi",
    "dWZmZXIiOjAsImJ5dGVPZmZzZXQiOjM2LCJieXRlTGVuZ3RoIjoyNCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5",
    "dGVPZmZzZXQiOjYwLCJieXRlTGVuZ3RoIjo0OCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjEw",
    "OCwiYnl0ZUxlbmd0aCI6NjR9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoxNzIsImJ5dGVMZW5ndGgiOjM2LCJ0YXJnZXQi",
    "OjM0OTYyfV0sImJ1ZmZlcnMiOlt7ImJ5dGVMZW5ndGgiOjIwOH1dLCJza2lucyI6W3sibmFtZSI6Imtlc2hlciIsImpvaW50",
    "cyI6WzJdLCJpbnZlcnNlQmluZE1hdHJpY2VzIjozfV19ICAg0AAAAEJJTgAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAA",
    "AACAPwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAAAAAAIA/AAAAAAAAAAAAAIA/",
    "q6oqv6uqqr4AAAAAq6qqP6uqqr4AAAAAq6oqv6uqKj8AAAAA",
);

const COLLISION_SKINNED: &str = concat!(
    "Z2xURgIAAADgBwAAKAYAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmVzIjpbeyJub2RlcyI6WzAsMSwy",
    "LDNdfV0sInNjZW5lIjowLCJub2RlcyI6W3sibmFtZSI6IlBsYWluIiwibWVzaCI6MH0seyJuYW1lIjoiUmlnZ2VkIiwibWVz",
    "aCI6MSwiZXh0cmFzIjp7Imtlc2hlclNraW4iOnRydWV9LCJza2luIjowfSx7Im5hbWUiOiJyb290IiwidHJhbnNsYXRpb24i",
    "OlswLDAsMF0sImV4dHJhcyI6eyJrZXNoZXJCb25lIjp0cnVlfX0seyJuYW1lIjoiUGxhaW5fQ29sbGlkZXJfMDAiLCJtZXNo",
    "IjoyLCJleHRyYXMiOnsia2VzaGVyQ29sbGlzaW9uIjp7InNoYXBlIjoiYm94IiwiZW5naW5lIjoidW5pdHkiLCJjZW50ZXIi",
    "OlsxLDAuNSwwXSwiaGFsZiI6WzEsMC41LDBdfX19XSwibWVzaGVzIjpbeyJuYW1lIjoiUGxhaW5NZXNoIiwicHJpbWl0aXZl",
    "cyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MH19XX0seyJuYW1lIjoiUmlnZ2VkTWVzaCIsInByaW1pdGl2ZXMiOlt7",
    "ImF0dHJpYnV0ZXMiOnsiUE9TSVRJT04iOjAsIkpPSU5UU18wIjoxLCJXRUlHSFRTXzAiOjJ9fV19LHsibmFtZSI6IlBsYWlu",
    "X0NvbGxpZGVyXzAwIiwicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6NH0sImluZGljZXMiOjV9XX1d",
    "LCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50IjozLCJ0eXBlIjoiVkVD",
    "MyIsIm1pbiI6WzAsMCwwXSwibWF4IjpbMSwxLDFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjMsImNv",
    "dW50IjozLCJ0eXBlIjoiVkVDNCJ9LHsiYnVmZmVyVmlldyI6MiwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjMsInR5",
    "cGUiOiJWRUM0In0seyJidWZmZXJWaWV3IjozLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6MSwidHlwZSI6Ik1BVDQi",
    "fSx7ImJ1ZmZlclZpZXciOjQsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo4LCJ0eXBlIjoiVkVDMyIsIm1pbiI6WzAs",
    "MCwtMC4wMDk5OTk5OTk3NzY0ODI1ODJdLCJtYXgiOlsyLDEsMC4wMDk5OTk5OTk3NzY0ODI1ODJdfSx7ImJ1ZmZlclZpZXci",
    "OjUsImNvbXBvbmVudFR5cGUiOjUxMjUsImNvdW50IjozNiwidHlwZSI6IlNDQUxBUiJ9XSwiYnVmZmVyVmlld3MiOlt7ImJ1",
    "ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6MzYsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRl",
    "T2Zmc2V0IjozNiwiYnl0ZUxlbmd0aCI6MjQsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0Ijo2MCwi",
    "Ynl0ZUxlbmd0aCI6NDgsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoxMDgsImJ5dGVMZW5ndGgi",
    "OjY0fSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MTcyLCJieXRlTGVuZ3RoIjo5NiwidGFyZ2V0IjozNDk2Mn0seyJidWZm",
    "ZXIiOjAsImJ5dGVPZmZzZXQiOjI2OCwiYnl0ZUxlbmd0aCI6MTQ0LCJ0YXJnZXQiOjM0OTYzfV0sImJ1ZmZlcnMiOlt7ImJ5",
    "dGVMZW5ndGgiOjQxMn1dLCJza2lucyI6W3sibmFtZSI6Imtlc2hlciIsImpvaW50cyI6WzJdLCJpbnZlcnNlQmluZE1hdHJp",
    "Y2VzIjozfV19ICAgnAEAAEJJTgAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAAAAAAAAAAAAAAAIA/AAAAAAAAAAAAAAAA",
    "AAAAAAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAQAAAAAAK1yO8AAAAAAAAAAAK1yM8",
    "AAAAAAAAAAAK1yO8AAAAAAAAgD8K1yO8AAAAAAAAgD8K1yM8AAAAQAAAgD8K1yM8AAAAQAAAAAAK1yM8AAAAQAAAgD8K1yO8",
    "AAAAAAEAAAACAAAAAQAAAAMAAAACAAAAAwAAAAAAAAACAAAAAwAAAAEAAAAEAAAAAQAAAAUAAAAEAAAABQAAAAMAAAAEAAAA",
    "AAAAAAUAAAAGAAAABQAAAAEAAAAGAAAAAQAAAAAAAAAGAAAAAAAAAAMAAAAHAAAAAwAAAAUAAAAHAAAABQAAAAAAAAAHAAAA",
);
