//! K139: Unity's file-reading tools answer as the TypeScript does on a made-up project
//! (tools/identity/fixtures/unity-read.ts writes the fixture).

mod golden;

use kesher_core::games::unity_read::*;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let cases = golden::cases("games-unity-read");
    let dir = std::env::temp_dir().join(format!("kesher-unity-read-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for (_, case) in cases.iter().filter(|(_, c)| text(c, "fn") == "files") {
        let Some(Value::Arr(files)) = case.get("files") else { panic!("no files") };
        for file in files {
            let Value::Arr(pair) = file else { panic!("not a pair") };
            let path = dir.join(pair[0].as_str().unwrap());
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, pair[1].as_str().unwrap()).unwrap();
        }
    }
    let mut wrong = Vec::new();
    for (n, (_, case)) in cases.iter().enumerate() {
        let (got, want) = match text(case, "fn") {
            "vfx" => (describe_vfx("Fire.vfx", text(case, "yaml")), text(case, "out")),
            "tool" => {
                let input = case.get("input").unwrap();
                let said = match text(case, "tool") {
                    "unity_list_scripts" => list_scripts(&dir, input),
                    "unity_read_script" => read_script(&dir, input, 8000),
                    "unity_vfx_read" => vfx_read(&dir, input),
                    other => panic!("unknown tool {other}"),
                };
                (said.unwrap_or_else(|e| e), text(case, "said"))
            }
            _ => continue,
        };
        if got != want {
            wrong.push(format!("case {n}: rust {got:.600}\n  ts {want:.600}"));
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
