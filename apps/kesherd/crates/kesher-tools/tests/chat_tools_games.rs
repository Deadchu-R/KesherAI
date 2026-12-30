//! chat_tools_games.rs against chat-tools-games.ts (packages/core/src/chat-tools-games.identity.test.ts): the same
//! made-up cases give the same files and the same checkpoints. The store is a fake.

use kesher_base::json::Value;
use kesher_tools::chat_tools_games::{before_run, engine_writes, CaptureMeta, Captured, CheckpointOptions, CheckpointStore, EngineWrites, ProjectDirs, Turn};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/chat_tools_games.jsonl");

fn dirs(v: &Value) -> ProjectDirs {
    let d = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    ProjectDirs { unity: d("unity"), unreal: d("unreal"), godot: d("godot") }
}

struct Fake {
    mode: String,
    captures: Vec<Value>,
}

impl CheckpointStore for Fake {
    fn capture(&mut self, meta: &CaptureMeta, files: &[String]) -> Option<Captured> {
        let files = Value::Arr(files.iter().map(|f| Value::text(f.clone())).collect());
        self.captures.push(Value::Obj(vec![("meta".into(), meta.to_value()), ("files".into(), files)]));
        match self.mode.as_str() {
            "throws" | "none" => None,
            mode => Some(Captured { created: mode == "created", checkpoint_id: "cp1".into() }),
        }
    }
}

fn checkpoints(input: &Value) -> Value {
    let tools = match input.get("tools") {
        Some(Value::Arr(t)) => t.clone(),
        _ => vec![],
    };
    let run = input.get("run").unwrap();
    let run_name = run.get("name").and_then(Value::as_str).unwrap();
    let risk = tools.iter().find(|t| t.get("name").and_then(Value::as_str) == Some(run_name)).and_then(|t| t.get("risk")).and_then(Value::as_str).unwrap();
    let turn = input.get("turn").and_then(|t| Some(Turn { id: t.get("id")?.as_str()?.into(), label: t.get("label")?.as_str()?.into() }));
    let mut store = Fake { mode: input.get("store").and_then(Value::as_str).unwrap().into(), captures: vec![] };
    let mut created = Vec::new();
    {
        let mut o = CheckpointOptions { store: &mut store, chat_id: input.get("chat").and_then(Value::as_str).unwrap(), dirs: dirs(input.get("dirs").unwrap()), turn, now_ms: 1_700_000_000_000 };
        before_run(risk, run_name, run.get("input").unwrap(), &mut o, &mut |id| created.push(Value::text(id)));
    }
    Value::Obj(vec![
        ("captures".into(), Value::Arr(store.captures)),
        ("created".into(), Value::Arr(created)),
        ("ran".into(), Value::Arr(vec![Value::text(run_name)])),
    ])
}

#[test]
fn rust_gives_what_typescript_gave() {
    let mut count = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a JSON line");
        let input = case.get("in").unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "engineWrites" => {
                let found = engine_writes(input.get("name").and_then(Value::as_str).unwrap(), input.get("input").unwrap(), &dirs(input.get("dirs").unwrap()));
                EngineWrites::to_value(&found)
            }
            "withCheckpoints" => checkpoints(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
        count += 1;
    }
    assert!(count > 60, "{count} cases");
}
