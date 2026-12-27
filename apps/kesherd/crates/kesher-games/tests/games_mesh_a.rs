//! K147: `model_uv`, `model_unwrap`, `model_lod` and `model_clean` write the GLB and say the words the TypeScript does,
//! byte for byte, on made-up models (tools/identity/fixtures/mesh-a.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_games::mesh_a::run;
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

#[test]
fn the_files_and_answers_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-mesh-a-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-mesh-a").into_iter().enumerate() {
        if text(&case, "fn") == "file" {
            std::fs::write(root.join(format!("{}.glb", text(&case, "name"))), unbase64(text(&case, "glb"))).unwrap();
            continue;
        }
        let input = case.get("input").expect("input");
        let said = run(text(&case, "tool"), Some(&root), input);
        let made = std::fs::read(root.join("out.glb")).ok();
        let _ = std::fs::remove_file(root.join("out.glb"));
        let file = match (&made, case.get("glb").and_then(Value::as_str)) {
            (Some(got), Some(want)) => differ(got, &unbase64(want)),
            (None, None) => None,
            (got, _) => Some(format!("rust made a file: {}", got.is_some())),
        };
        let words = (said != text(&case, "said")).then(|| format!("rust: {said}\n  ts:   {}", text(&case, "said")));
        if words.is_some() || file.is_some() {
            wrong.push(format!("case {n}: {} {}\n  {}\n  {}", text(&case, "tool"), input.write(), words.unwrap_or_default(), file.unwrap_or_default()));
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(10).cloned().collect::<Vec<_>>().join("\n"));
}
