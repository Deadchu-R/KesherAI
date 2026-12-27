//! K138: the Unity tools that write send the C#, give the answers and leave the files the TypeScript does
//! (tools/identity/fixtures/unity-edit.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::path::Path;

use kesher_games::unity_edit::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn bytes(v: Option<&Value>) -> Vec<u8> {
    items(v).iter().filter_map(Value::as_f64).map(|n| n as u8).collect()
}

fn base64(data: &[u8]) -> String {
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in data.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            out.push(if i <= c.len() { ABC[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

fn files(root: &Path, at: &str, out: &mut Vec<Value>) {
    let mut names: Vec<String> = std::fs::read_dir(root.join(at)).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    names.sort_by_key(|n| n.encode_utf16().collect::<Vec<_>>());
    for name in names {
        let rel = if at.is_empty() { name } else { format!("{at}/{name}") };
        if root.join(&rel).is_dir() {
            files(root, &rel, out);
        } else {
            let data = base64(&std::fs::read(root.join(&rel)).unwrap());
            out.push(Value::Arr(vec![Value::Str(rel), Value::Str(data)]));
        }
    }
}

#[test]
fn the_csharp_the_answers_and_the_files_are_those_of_the_typescript() {
    let base = std::env::temp_dir().join(format!("kesher-unity-edit-{}", std::process::id()));
    let source = base.join("src");
    std::fs::create_dir_all(&source).unwrap();
    let cases = golden::cases("games-unity-edit");
    let setup = &cases[0].1;
    let (png, id) = (bytes(setup.get("png")), setup.get("id").and_then(Value::as_str).unwrap().to_string());
    std::fs::write(source.join("Wall (old).png"), &png).unwrap();
    std::fs::write(source.join("no.png"), "words").unwrap();
    let source = source.to_str().unwrap().to_string();
    let mut wrong = Vec::new();
    for (n, (_, case)) in cases.iter().enumerate().skip(1) {
        let text = |k: &str| case.get(k).and_then(Value::as_str);
        match text("fn").unwrap() {
            "hierarchy" => assert_eq!(Some(hierarchy_cs(3.0, text("filter").unwrap(), text("root").unwrap(), 200.0).as_str()), text("out")),
            "before" => assert_eq!(Some(before_cs(&parse_changes(case.get("changes")).unwrap()).as_str()), text("out")),
            _ => {
                let project = base.join(format!("p{n}"));
                std::fs::create_dir_all(project.join("Assets/Art")).unwrap();
                std::fs::write(project.join("Assets/Art/old.png"), &png).unwrap();
                std::fs::write(project.join("Assets/notes.txt"), "x").unwrap();
                let tool = text("tool").unwrap();
                let input = Value::parse(&case.get("input").unwrap().write().replace("@SRC@", &source)).unwrap();
                let answer = text("answer");
                let mut cs = Vec::new();
                let said = run(
                    &mut Deps {
                        project: (case.get("chosen") == Some(&Value::Bool(true))).then_some(project.as_path()),
                        eval: &mut |code: &str| {
                            cs.push(Value::Str(code.to_string()));
                            answer.unwrap_or(if code.starts_with("return System.Type") { "installed" } else { "done" }).to_string()
                        },
                        asset: &|asked| (asked == id).then(|| png.clone()),
                        changed: &mut |_| {},
                    },
                    tool,
                    &input,
                )
                .replace(&source, "@SRC@");
                let asks = match tool {
                    "unity_modify_scene" => modify_ask_reason(&input),
                    "unity_create_pbr_material" => pbr_ask_reason(&input),
                    "unity_probuilder" => (input.get("action").and_then(Value::as_str) != Some("describe")).then(|| "Changes ProBuilder meshes in the open Unity scene.".to_string()),
                    _ => None,
                };
                let mut left = Vec::new();
                files(&project, "", &mut left);
                let what = format!("case {n}: {tool} {}", input.write().chars().take(200).collect::<String>());
                if Some(said.as_str()) != text("said") {
                    wrong.push(format!("{what}\n  rust: {said}\n  ts:   {:?}", text("said")));
                }
                if asks.as_deref() != text("asks") {
                    wrong.push(format!("{what}\n  asks rust: {asks:?} ts: {:?}", text("asks")));
                }
                if cs != items(case.get("cs")) {
                    let at = cs.iter().zip(items(case.get("cs"))).find(|(a, b)| a != b);
                    wrong.push(format!("{what}\n  C# differs: {:?}", at.map(|(a, b)| (a.write(), b.write()))));
                }
                if left != items(case.get("files")) {
                    wrong.push(format!("{what}\n  files rust: {}\n  ts: {:?}", Value::Arr(left).write(), case.get("files").map(Value::write)));
                }
            }
        }
    }
    std::fs::remove_dir_all(&base).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
