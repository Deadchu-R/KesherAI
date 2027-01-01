//! No run starts while a drive is away or short of room (`tasks/engine/space.rs`): the cases of
//! `fixtures/task-space.json`, which packages/core/src/kesherd-task-space.test.ts holds the app's runner to.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Agents, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::worktree::SystemGit;

struct Pc {
    repo: String,
    temp: PathBuf,
    free: u64,
    system: u64,
    game: bool,
}

impl Host for Pc {
    fn settings(&self) -> Value {
        Value::Obj(vec![("enabled".into(), Value::Bool(true)), ("repo".into(), Value::Str(self.repo.clone())), ("branch".into(), Value::text("kesher-inbox"))])
    }
    fn now(&self) -> f64 {
        1_798_300_000_000.0
    }
    fn notify(&self, _title: &str, _body: &str) {}
    fn game_running(&self) -> bool {
        self.game
    }
}

impl Agents for Pc {
    fn has_agy(&self) -> bool {
        true
    }
    fn temp_dir(&self) -> Option<PathBuf> {
        Some(self.temp.clone())
    }
    fn free_bytes(&self, folder: &Path) -> Option<u64> {
        Some(if folder == self.temp { self.system } else { self.free })
    }
}

fn method(engine: &TaskEngine, name: &'static str) -> Value {
    engine.call(Call::Method { name, args: Value::Obj(vec![("args".into(), Value::Arr(Vec::new()))]) }).unwrap_or_else(|no| panic!("{name}: {}", no.error))
}

#[test]
fn a_run_waits_for_room_with_the_apps_note() {
    let text = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/task-space.json")).unwrap();
    let fixture = Value::parse(&text).unwrap();
    let Some(Value::Arr(cases)) = fixture.get("cases") else { panic!("cases") };
    let queue = fixture.get("queue").unwrap();
    let id = match queue.get("tasks") {
        Some(Value::Arr(tasks)) => tasks[0].get("id").and_then(Value::as_str).unwrap().to_string(),
        _ => panic!("tasks"),
    };
    for (at, case) in cases.iter().enumerate() {
        let number = |key: &str| case.get(key).and_then(Value::as_f64).unwrap() as u64;
        let flag = |key: &str| matches!(case.get(key), Some(Value::Bool(true)));
        let name = case.get("name").and_then(Value::as_str).unwrap();
        let note = case.get("note").and_then(Value::as_str).unwrap();
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kesherd-task-space-{at}-{}-{nanos}", std::process::id()));
        let repo = dir.join("project");
        let (data, temp) = (dir.join("data"), dir.join("system"));
        for folder in [&data, &temp] {
            fs::create_dir_all(folder).unwrap();
        }
        if !flag("gone") {
            for folder in [".git", ".kesher/worktrees/one", ".kesher/worktrees/two"] {
                fs::create_dir_all(repo.join(folder)).unwrap();
            }
        }
        fs::write(data.join("task-inbox.json"), queue.write()).unwrap();
        let host = Pc { repo: repo.to_string_lossy().into_owned(), temp, free: number("free"), system: number("system"), game: flag("game") };
        let engine = TaskEngine::start(Arc::new(host), Arc::new(SystemGit::default()), &data, None).unwrap();

        let refused = engine.call(Call::Run { id: id.clone(), here: true }).expect_err(name);
        assert_eq!((refused.code, refused.error.as_str()), (507, note), "{name}");
        let task = engine.call(Call::Task { id: id.clone() }).unwrap();
        assert_eq!(task.get("status").and_then(Value::as_str), Some("waiting"), "{name}");

        let space = method(&engine, "spaceStatus");
        assert_eq!(space.get("freeBytes").and_then(Value::as_f64), Some(number("free") as f64), "{name}");
        // A drive that is away is refused before a note is written on the task.
        assert_eq!(matches!(space.get("waiting"), Some(Value::Bool(true))), !flag("gone"), "{name}");
        let _ = fs::remove_dir_all(dir);
    }
}
