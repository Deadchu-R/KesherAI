//! GE4.5: the modding tools do what the TypeScript does (tools/identity/fixtures/game-mods.ts writes the fixture; no
//! program is started).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_games::game_mods::*;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list<'a>(all: impl IntoIterator<Item = &'a str>) -> Value {
    Value::Arr(all.into_iter().map(Value::text).collect())
}

fn put(base: &Path, files: &Value) {
    for file in items(files) {
        let path = text(&items(file)[0]).split('/').fold(base.to_path_buf(), |p, part| p.join(part));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text(&items(file)[1])).unwrap();
    }
}

fn pairs(files: &[(String, String)]) -> Value {
    Value::Arr(files.iter().map(|(p, t)| list([p.as_str(), t.as_str()])).collect())
}

fn tree(dir: &Path, rel: &str, out: &mut Vec<(String, String)>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = format!("{rel}{}", e.file_name().to_string_lossy());
        if e.path().is_dir() {
            tree(&e.path(), &format!("{name}/"), out);
        } else {
            out.push((name, fs::read_to_string(e.path()).unwrap()));
        }
    }
}

/// The first id is "uuid-1" and so on: the order they are asked in is the order they first show.
struct Fake<'a> {
    step: &'a Value,
    root: PathBuf,
    ids: u32,
    started: Vec<Value>,
}

impl ModHost for Fake<'_> {
    fn uuid(&mut self) -> String {
        self.ids += 1;
        format!("uuid-{}", self.ids)
    }
    fn run(&mut self, start: &Start<'_>) -> Ran {
        let env = start.env.iter().map(|(k, v)| list([*k, *v])).collect();
        self.started.push(obj(vec![
            ("file", Value::text(start.program)),
            ("args", list(start.args.iter().copied())),
            ("cwd", start.cwd.map_or(Value::Null, Value::text)),
            ("env", Value::Arr(env)),
            ("timeoutMs", Value::number(start.timeout_ms as f64)),
        ]));
        let answer = of(self.step, "run");
        if start.args.first() == Some(&"clone") {
            put(Path::new(start.args.last().unwrap()), of(answer, "files"));
        }
        Ran { code: of(answer, "code").as_f64().unwrap() as i32, out: text(of(answer, "out")).to_string() }
    }
    fn java_home(&self) -> Option<String> {
        self.step.get("javaHome").map(|v| text(v).to_string())
    }
    fn windows(&self) -> bool {
        self.step.get("platform").is_some_and(|p| text(p) == "win32")
    }
}

/// The temporary folder written as "<root>", with `/`.
fn hidden(v: Value, root: &str) -> Value {
    match v {
        Value::Str(s) => Value::Str(s.replace(root, "<root>").replace('\\', "/")),
        Value::Arr(a) => Value::Arr(a.into_iter().map(|v| hidden(v, root)).collect()),
        Value::Obj(m) => Value::Obj(m.into_iter().map(|(k, v)| (k, hidden(v, root))).collect()),
        other => other,
    }
}

fn step(s: &Value, root: &Path) -> Value {
    let root_text = root.to_str().unwrap();
    if let Some(files) = s.get("before") {
        put(root, files);
    }
    let Value::Obj(members) = of(s, "input") else { panic!("no input") };
    let real = |v: &Value| v.as_str().map_or_else(|| v.clone(), |t| Value::Str(t.replace("<root>", root_text)));
    let input = Value::Obj(members.iter().map(|(k, v)| (k.clone(), real(v))).collect());
    let engines = root.join("engines");
    let mut host = Fake { step: s, root: root.to_path_buf(), ids: 0, started: Vec::new() };
    let new = text(of(s, "tool")) == "mod_new";
    let (card, said) = if new {
        (new_preview(&input), mod_new(&input, &mut host))
    } else {
        (build_command(&input), mod_build(&input, engines.to_str().unwrap(), &mut host))
    };
    let error = said.is_err();
    let out = said.unwrap_or_else(|e| e);
    let mut files = Value::Null;
    if new && !error {
        let made = out.trim_start_matches("Made ").split(" (").next().unwrap().split(" from the official").next().unwrap();
        assert!(Path::new(made).starts_with(&host.root) || made.starts_with(root_text), "{made}");
        let mut all = Vec::new();
        tree(Path::new(made), "", &mut all);
        // The ids are numbered again in the order of the files, as the fixture numbers them.
        let mut seen: Vec<String> = Vec::new();
        for (_, contents) in &mut all {
            let mut renumbered = String::new();
            let mut rest = contents.as_str();
            while let Some(at) = rest.find("uuid-") {
                let id: String = rest[at..].chars().take(6).collect();
                if !seen.contains(&id) {
                    seen.push(id.clone());
                }
                let n = seen.iter().position(|s| *s == id).unwrap() + 1;
                renumbered.push_str(&rest[..at]);
                renumbered.push_str(&format!("uuid-{n}"));
                rest = &rest[at + 6..];
            }
            renumbered.push_str(rest);
            *contents = renumbered;
        }
        files = pairs(&all);
    }
    let kind = if new { None } else { mod_kind_of(input.get("folder").and_then(Value::as_str).unwrap()) };
    let got = obj(vec![
        ("card", Value::Str(card)),
        ("out", Value::Str(out)),
        ("error", Value::Bool(error)),
        ("started", Value::Arr(host.started)),
        ("files", files),
        ("kind", kind.map_or(Value::Null, Value::text)),
    ]);
    hidden(got, root_text)
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-game-mods-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let mut checked = 0;
    for (line, case) in golden::cases("game-mods") {
        let input = of(&case, "in");
        let got = match text(of(&case, "fn")) {
            "id" => Value::Str(mod_id(text(input))),
            // The ids are numbered as the fixture numbers them: by where they first show.
            "bedrock" => {
                let mut ids = ["uuid-1", "uuid-2", "uuid-3", "uuid-4"].iter();
                pairs(&bedrock_files(text(input), &mut || ids.next().unwrap().to_string()))
            }
            "roblox" => pairs(&roblox_files(text(input))),
            "gradle" => Value::Str(rename_gradle(text(&items(input)[0]), text(&items(input)[1]), text(&items(input)[2]))),
            "note" => Value::text(MOD_NOTE),
            "step" => step(input, &root),
            "specs" => Value::Arr(
                [("write", NEW_SPEC), ("exec", BUILD_SPEC)].map(|(risk, spec)| obj(vec![("risk", Value::text(risk)), ("spec", Value::parse(spec).unwrap())])).to_vec(),
            ),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), of(&case, "out").write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&root);
    assert!(checked > 40, "{checked}");
}
