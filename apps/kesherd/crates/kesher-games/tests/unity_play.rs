//! GE2.2: the Play Mode check gives what the TypeScript gives (tools/identity/fixtures/unity-play.ts writes the
//! fixture; made-up data only).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::path::Path;

use kesher_core::json::Value;
use kesher_games::unity_cli::Processes;
use kesher_games::unity_play::*;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

struct Fake<'a> {
    run: &'a Value,
    asked: Vec<Value>,
}

impl<'a> Fake<'a> {
    fn project(&self, name: &str) -> &'a Value {
        items(of(self.run, "projects")).iter().find(|p| of(p, "name").as_str() == Some(name)).expect("a project")
    }
    fn say(&mut self, what: &str, name: &str) {
        self.asked.push(Value::Str(format!("{what} {name}")));
    }
}

impl PlayHost for Fake<'_> {
    fn read(&mut self, file: &Path) -> Option<String> {
        assert!(file.ends_with(Path::new("Temp").join("KesherPlay.json")));
        let name = file.parent()?.parent()?.file_name()?.to_str()?;
        self.say("read", name);
        of(self.project(name), "text").as_str().map(str::to_string)
    }
    fn lockfile(&mut self, project: &str) -> bool {
        let name = project.rsplit('/').next().unwrap();
        self.say("lock", name);
        of(self.project(name), "lock") == &Value::Bool(true)
    }
    fn processes(&mut self) -> Option<Processes> {
        self.asked.push(Value::text("processes"));
        let found = of(self.run, "processes");
        (found != &Value::Null).then(|| Processes {
            projects: items(of(found, "projects")).iter().map(|p| p.as_str().unwrap().to_string()).collect(),
            unnamed: of(found, "unnamed") == &Value::Bool(true),
        })
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("unity-play") {
        let input = of(&case, "in");
        let got = match of(&case, "fn").as_str().unwrap() {
            "parse" => parse_play_file(input.as_str().unwrap()).map_or(Value::Null, Value::Bool),
            "play" => {
                let projects: Vec<String> = items(of(input, "projects")).iter().map(|p| format!("/example/{}", of(p, "name").as_str().unwrap())).collect();
                let projects: Vec<&str> = projects.iter().map(String::as_str).collect();
                let mut host = Fake { run: input, asked: Vec::new() };
                let out = unity_in_play(&projects, &mut host);
                Value::Obj(vec![("asked".to_string(), Value::Arr(host.asked)), ("out".to_string(), Value::Bool(out))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), of(&case, "out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 20, "{checked}");
}
