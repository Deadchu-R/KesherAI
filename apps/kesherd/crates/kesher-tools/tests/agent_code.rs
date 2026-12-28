//! agent/code_intel.rs and unreal_check.rs against what the TypeScript does (tools/identity/fixtures/agent-code.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_tools::code_intel::*;
use kesher_tools::unreal_check::{check_unreal_folder, unreal_cpp_problems};
use kesher_base::json::{Value, Wire};

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => panic!("not a list"),
    }
}

fn texts<S: AsRef<str>>(items: &[S]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_ref())).collect())
}

#[test]
fn same_as_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-code-{}", std::process::id()));
    for (line, case) in golden::cases("agent-code") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = || input.as_str().unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "symbols" => {
                let pair = Vec::<String>::from_value(input).unwrap();
                let found = symbols_with_lines(&pair[1], &pair[0], 40);
                let lines = found.iter().map(|s| Value::number(s.1 as f64)).collect();
                Value::Arr(vec![texts(&found.iter().map(|s| s.0.as_str()).collect::<Vec<_>>()), Value::Arr(lines)])
            }
            "files" => {
                for f in list(input) {
                    let pair = Vec::<String>::from_value(&f).unwrap();
                    let path = root.join(&pair[0]);
                    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                    std::fs::write(path, &pair[1]).unwrap();
                }
                continue;
            }
            "map" => {
                let pair = list(input);
                Value::text(code_map(&root, &root, pair[1].as_f64().unwrap() as usize, pair[0].as_str().unwrap()))
            }
            "symbol" => Value::text(find_symbol(&root, text())),
            "assets" => Value::text(find_assets(&root, text())),
            "unreal" => check_unreal_folder(&root).map_or(Value::Null, |p| texts(&p)),
            "problems" => {
                let Value::Obj(files) = input else { panic!("not an object") };
                let files: Vec<(String, String)> = files.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
                texts(&unreal_cpp_problems(&files, &["b.h".to_string()]))
            }
            "checker" => {
                let top = Vec::<String>::from_value(input).unwrap();
                let found = checker_for(std::path::Path::new("/nowhere"), &top.iter().map(String::as_str).collect::<Vec<_>>(), "linux").unwrap();
                found.map_or(Value::Null, |(name, command)| Value::Obj(vec![("name".into(), Value::text(name)), ("command".into(), Value::text(command))]))
            }
            "lines" => {
                let (lines, errors) = problems_from(text());
                Value::Arr(vec![texts(&lines), Value::number(errors as f64)])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn check_tool_passes_file_names_as_written() {
    let root = std::path::Path::new("/w");
    let command = |file: &str| checker_for(root, &[file], "win32").map(|c| c.unwrap().1);
    assert_eq!(command("marker & one.sln").unwrap(), "dotnet build \"marker & one.sln\" --nologo -clp:NoSummary -v q");
    assert!(command("%MARKER%.csproj").unwrap_err().contains("cannot pass as written"));
}
