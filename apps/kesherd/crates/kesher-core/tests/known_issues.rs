use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::json::Value;
use kesher_core::known_issues::{
    applies, compare_versions, ini_value, known_issues, preflight, BUILD_RESEARCH_NOTE,
    BUILTIN_ISSUES,
};

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected array: {value:?}") };
    items
}

fn text(value: &Value) -> &str {
    value.as_str().expect("expected string")
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or_else(|| panic!("missing {name}"))
}

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn texts(value: &Value) -> Vec<&str> {
    array(value).iter().map(text).collect()
}

fn file_text(path: &Path) -> Value {
    match fs::read_to_string(path) {
        Ok(text) => Value::text(text),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Value::Null,
        Err(error) => panic!("could not read {}: {error}", path.display()),
    }
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove test project");
    }
}

fn known_case(dir: &Path, input: &Value) -> Value {
    let path = dir.join("cache.json");
    if let Some(raw) = field(input, "cache").as_str() {
        fs::write(&path, raw).unwrap();
    }
    let mut calls = 0;
    let now = field(input, "now").as_f64().unwrap();
    let result = known_issues(Some(&path), now, |url, timeout| {
        assert_eq!(url, "https://raw.githubusercontent.com/Deadchu-R/KesherAI/main/docs/known-issues.json");
        assert_eq!(timeout, 6000);
        calls += 1;
        Ok(match field(input, "response") {
            Value::Null => None,
            response => Some(response.clone()),
        })
    });
    let issues = match result {
        Ok(issues) => Value::Arr(issues),
        Err(error) if error.kind() == io::ErrorKind::InvalidData => Value::Null,
        Err(error) => panic!("{error}"),
    };
    object([
        ("issues", issues),
        ("calls", Value::number(f64::from(calls))),
        ("cache", file_text(&path)),
    ])
}

fn preflight_case(dir: &Path, input: &Value) -> Value {
    let Value::Obj(files) = field(input, "files") else { panic!("expected files") };
    fs::create_dir(dir.join("Config")).unwrap();
    for (file, contents) in files {
        fs::write(dir.join(file), text(contents)).unwrap();
    }
    let issues = array(field(input, "issues"));
    let run = || {
        let lines = preflight(
            dir,
            text(field(input, "engine")),
            text(field(input, "version")),
            text(field(input, "platform")),
            issues,
            &texts(field(input, "gpus")),
        ).unwrap();
        Value::Arr(lines.into_iter().map(Value::text).collect())
    };
    let first = run();
    let second = run();
    let contents = issues.iter().map(|issue| {
        let file = text(field(field(issue, "check"), "file"));
        object([
            ("file", Value::text(file)),
            ("text", file_text(&dir.join(file))),
            ("backup", file_text(&dir.join(format!("{file}.kesher-backup")))),
        ])
    }).collect();
    object([("first", first), ("second", second), ("contents", Value::Arr(contents))])
}

#[test]
fn matches_typescript_known_issues() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../.kesher-tmp");
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    fs::create_dir_all(&root).unwrap();
    let root = root.join(format!("rust-known-issues-{}-{stamp}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let scratch = Scratch(root);
    for (index, line) in include_str!("fixtures/known_issues.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("golden JSON");
        assert_eq!(case.write(), line);
        let input = field(&case, "input");
        let op = text(field(&case, "op"));
        let actual = match op {
            "builtin" => Value::Arr(BUILTIN_ISSUES.clone()),
            "note" => Value::text(BUILD_RESEARCH_NOTE),
            "compare" => {
                let args = texts(input);
                Value::number(compare_versions(args[0], args[1]))
            }
            "applies" => {
                let args = array(input);
                let gpus = args.get(4).map_or_else(Vec::new, texts);
                applies(&args[0], text(&args[1]), text(&args[2]), text(&args[3]), &gpus)
                    .map_or_else(
                        |error| {
                            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
                            Value::Null
                        },
                        Value::Bool,
                    )
            }
            "ini" => {
                let args = texts(input);
                ini_value(args[0], args[1], args[2]).map_or(Value::Null, Value::text)
            }
            "known" | "preflight" => {
                let dir = scratch.0.join(index.to_string());
                fs::create_dir(&dir).unwrap();
                if op == "known" { known_case(&dir, input) } else { preflight_case(&dir, input) }
            }
            _ => panic!("unknown golden operation {op}"),
        };
        assert_eq!(actual.write(), field(&case, "output").write(), "{op}, line {}", index + 1);
    }
}
