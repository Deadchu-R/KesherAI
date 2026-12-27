//! K143: Unreal's source and level tools make the same calls to a fake editor, leave the same answers and write the
//! same new project as the TypeScript (tools/identity/fixtures/unreal-tools.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::RefCell;
use std::path::{Path, PathBuf};

use kesher_games::unreal_checks::{Phone, Tier};
use kesher_games::unreal_tools::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn word(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn numbers(v: &[f64]) -> Value {
    Value::Arr(v.iter().map(|&n| Value::number(n)).collect())
}

fn project(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-unreal-tools-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("Source/Game")).unwrap();
    std::fs::create_dir_all(dir.join("Content/Maps/__ExternalX")).unwrap();
    for (rel, body) in [
        ("Game.uproject", r#"{"EngineAssociation":"5.8"}"#.to_string()),
        ("Source/Game/Game.Build.cs", r#"PublicDependencyModuleNames.AddRange(new string[] { "Core" });"#.to_string()),
        ("Source/Game/a.txt", "no".to_string()),
        ("Source/Big.h", "x".repeat(9000)),
        ("Content/Maps/Arena.umap", String::new()),
        ("Content/Maps/__ExternalX/no.umap", String::new()),
        ("Content/B.UMAP", String::new()),
    ] {
        std::fs::write(dir.join(rel), body).unwrap();
    }
    dir
}

struct Fake {
    log: RefCell<Vec<Value>>,
    connected: bool,
    available: bool,
    read: Value,
    knows: String,
}

impl Fake {
    fn note(&self, parts: Vec<Value>) {
        self.log.borrow_mut().push(Value::Arr(parts));
    }
}

impl Bridge for Fake {
    fn connected(&self) -> bool {
        self.connected
    }
    fn available(&self) -> bool {
        self.available
    }
    fn stand_in(&mut self, command: &str, level: Option<&str>) -> Result<Value, String> {
        self.note(vec![word("standIn"), word(command), level.map_or(Value::Null, word)]);
        Ok(if command == "levels" { Value::parse(r#"{"levels":["/Game/A","/Game/B"]}"#).unwrap() } else { self.read.clone() })
    }
    fn kept(&mut self, level: &str) -> Option<Value> {
        self.note(vec![word("kept"), word(level)]);
        Some(self.read.clone())
    }
    fn project(&mut self) -> Option<String> {
        Some(self.knows.clone()).filter(|k| !k.is_empty())
    }
    fn apply_material(&mut self, level: &str, change: &Value) -> Result<Value, String> {
        self.note(vec![word("apply"), word(level), change.clone()]);
        Ok(Value::parse(r#"{"actor":"Floor","component":"Mesh","slot":"0","from":"","to":"/Game/M"}"#).unwrap())
    }
    fn request(&mut self, command: &str, payload: &Value) -> Result<Value, String> {
        self.note(vec![word("request"), word(command), payload.clone()]);
        Ok(Value::parse(r#"{"updated":2}"#).unwrap())
    }
    fn enqueue(&mut self, edit: Value) -> Result<(), String> {
        self.note(vec![word("enqueue"), edit]);
        Ok(())
    }
}

#[test]
fn the_calls_answers_and_files_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    let dirs = [project("chosen"), project("none")];
    let actors = golden::cases("games-unreal-tools").into_iter().filter(|(_, c)| text(c, "fn") == "actor").map(|(_, c)| c.get("actor").unwrap().clone()).collect::<Vec<_>>();
    for (n, (_, case)) in golden::cases("games-unreal-tools").into_iter().enumerate() {
        let out = || case.get("out").cloned().unwrap_or(Value::Null);
        let (got, want) = match text(&case, "fn") {
            "new" => {
                let files = new_project_files("AutoShooter", text(&case, "engine"), text(&case, "id"));
                (Value::Arr(files.into_iter().map(|(a, b)| Value::Arr(vec![Value::Str(a), Value::Str(b)])).collect()), out())
            }
            "rotator" => {
                let q: Vec<f64> = items(case.get("q")).iter().filter_map(Value::as_f64).collect();
                (numbers(&quat_to_rotator(&q)), out())
            }
            "actor" => (Value::Str(actor_line(case.get("actor").unwrap())), out()),
            "header" => {
                let (actors, materials) = level_from_header(case.get("header").unwrap());
                let got = Value::Obj(vec![("actors".into(), Value::Arr(actors)), ("materials".into(), Value::Arr(materials.into_iter().map(Value::Str).collect()))]);
                (got, out())
            }
            "source" => {
                let dir = (case.get("chosen") == Some(&Value::Bool(true))).then_some(dirs[0].as_path());
                let said = source_tool(dir, text(&case, "tool"), case.get("input").unwrap()).unwrap_or_else(|e| e);
                (Value::Str(said), case.get("said").unwrap().clone())
            }
            "preview" => {
                let dir = (case.get("chosen") == Some(&Value::Bool(true))).then_some(dirs[0].as_path());
                let home = Path::new("HOME");
                let said = preview(text(&case, "tool"), case.get("input").unwrap(), dir, home).unwrap_or_default();
                let said = dir.map_or(said.clone(), |d| said.replace(&*d.to_string_lossy(), "PROJECT"));
                // The default folder is joined with the system's separator, as `path.join` does; the fixture was written with `/`.
                let said = said.replace(&format!("HOME{}", std::path::MAIN_SEPARATOR), "HOME/");
                (Value::Str(said), case.get("said").unwrap().clone())
            }
            "level" => {
                let dir = project(&format!("level{n}"));
                let setup = case.get("setup").unwrap();
                let is = |k: &str, or: bool| setup.get(k).map_or(or, |v| v == &Value::Bool(true));
                let default = Value::Obj(vec![("path".into(), word("/Game/Maps/Arena")), ("actors".into(), Value::Arr(actors.clone()))]);
                let mut fake = Fake {
                    log: RefCell::new(Vec::new()),
                    connected: is("connected", false),
                    available: is("available", true),
                    read: setup.get("read").cloned().unwrap_or(default),
                    knows: setup.get("knows").and_then(Value::as_str).unwrap_or("C:/G/Game.uproject").to_string(),
                };
                let phones: Vec<Phone> = match setup.get("phones") {
                    Some(Value::Arr(a)) if !a.is_empty() => vec![Phone { name: "p".into(), tier: Tier::Low, hz: 60.0 }],
                    _ => Vec::new(),
                };
                let mut levels = Levels {
                    bridge: if is("bridge", true) { Some(&mut fake) } else { None },
                    project: is("chosen", true).then_some(dir.as_path()),
                    phones: &phones,
                    header: &|_| None,
                    now: "NOW",
                };
                let input = case.get("input").unwrap();
                let said = if is("card", false) { material_preview(&mut levels, input) } else { level_tool(&mut levels, text(&case, "tool"), input).unwrap_or_else(|e| e) };
                std::fs::remove_dir_all(&dir).unwrap();
                (Value::Arr(vec![Value::Str(said), Value::Arr(fake.log.into_inner())]), Value::Arr(vec![case.get("said").unwrap().clone(), case.get("log").unwrap().clone()]))
            }
            other => panic!("unknown function {other}"),
        };
        if got != want {
            wrong.push(format!("case {n} {}: rust {}\n  ts {}", text(&case, "fn"), got.write(), want.write()));
        }
    }
    for dir in dirs {
        std::fs::remove_dir_all(dir).unwrap();
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
