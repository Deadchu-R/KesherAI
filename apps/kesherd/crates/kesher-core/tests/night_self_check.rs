//! UA5.6: the night self-check does what the TypeScript does (tools/identity/fixtures/night-self-check.ts writes the
//! fixture; made-up data only). The fixture's clock is UTC.

mod golden;
mod same;

use std::sync::{Arc, Mutex};

use kesher_core::json::Value;
use kesher_core::local_time::Zone;
use kesher_core::night_self_check as n;
use same::{list, object, s, text};

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

struct World {
    /// The members set so far, later ops over earlier ones.
    now: Vec<(String, Value)>,
    first: Value,
    log: Arc<Mutex<Vec<Value>>>,
}

impl World {
    fn get(&self, key: &str) -> Option<&Value> {
        self.now.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
    fn has(&self, key: &str, word: &str) -> bool {
        matches!(self.get(key), Some(Value::Arr(items)) if items.iter().any(|i| i.as_str() == Some(word)))
    }
    fn call(&self, name: &str, args: &[&str]) -> Result<(), String> {
        let entry = std::iter::once(s(name)).chain(args.iter().map(|a| s(a))).collect();
        self.log.lock().unwrap().push(Value::Arr(entry));
        if self.has("fail", name) {
            return Err(format!("{name} refused {}", "!".repeat(150)));
        }
        Ok(())
    }
}

struct Fake(Arc<Mutex<World>>);

impl Fake {
    fn world(&self) -> std::sync::MutexGuard<'_, World> {
        self.0.lock().unwrap()
    }
}

impl n::Host for Fake {
    fn now_ms(&self) -> f64 {
        self.world().get("now").and_then(Value::as_f64).expect("now")
    }
    fn enabled(&self) -> bool {
        self.world().get("enabled") != Some(&Value::Bool(false))
    }
    fn tasks(&mut self) -> Result<Vec<Value>, String> {
        let world = self.world();
        if let Some(error) = world.get("tasksFail").and_then(Value::as_str) {
            return Err(error.to_string());
        }
        Ok(match world.get("tasks") {
            Some(Value::Arr(tasks)) => tasks.clone(),
            _ => Vec::new(),
        })
    }
    fn work_list(&mut self) -> Option<String> {
        self.world().get("workList").and_then(Value::as_str).map(str::to_string)
    }
    fn claude_idle(&mut self) -> Result<bool, String> {
        match self.world().get("idle") {
            Some(Value::Str(_)) => Err("x".to_string()),
            idle => Ok(idle == Some(&Value::Bool(true))),
        }
    }
    fn start_on_claude(&mut self, id: &str, why: &str) -> Result<(), String> {
        self.world().call("startOnClaude", &[id, why])
    }
    fn move_to(&mut self, id: &str, to: &str, why: &str) -> Result<(), String> {
        self.world().call("moveTo", &[id, to, why])
    }
    fn provider_open(&mut self, _: &str, to: &str) -> bool {
        self.world().has("open", to)
    }
    fn rerun(&mut self, id: &str) -> Result<(), String> {
        self.world().call("rerun", &[id])
    }
    fn restore(&mut self, task: &Value) -> Option<Result<(), String>> {
        let world = self.world();
        (world.first.get("restore") == Some(&Value::Bool(true))).then(|| world.call("restore", &[text(task, "id")]))
    }
    fn release_busy(&mut self) -> Option<Result<Vec<String>, String>> {
        let world = self.world();
        world.first.get("release")?;
        Some(match world.get("release") {
            Some(Value::Arr(lines)) => Ok(lines.iter().map(|l| l.as_str().unwrap().to_string()).collect()),
            _ => Err("x".to_string()),
        })
    }
    fn sensitive(&mut self, task: &Value) -> bool {
        self.world().has("sensitive", text(task, "id"))
    }
    fn research(&mut self, task: &Value) -> Option<bool> {
        let world = self.world();
        world.first.get("research")?;
        Some(world.has("research", text(task, "id")))
    }
}

fn run(input: &Value, number: usize) -> Value {
    let dir = std::env::temp_dir().join(format!("kesher-night-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join(format!("night-{number}.json"));
    let _ = std::fs::remove_file(&file);
    if let Some(saved) = input.get("saved").and_then(Value::as_str) {
        std::fs::write(&file, saved).unwrap();
    }
    let has_file = input.get("hasFile") == Some(&Value::Bool(true));
    let ops = list(input, "ops");
    let log = Arc::new(Mutex::new(Vec::new()));
    let world = Arc::new(Mutex::new(World { now: Vec::new(), first: ops[0].clone(), log: log.clone() }));
    let mut night = n::NightSelfCheck::new(Fake(world.clone()), Utc, has_file.then(|| file.clone()));
    let mut out = Vec::new();
    for op in ops {
        let Value::Obj(members) = op else { panic!("an op") };
        {
            let mut world = world.lock().unwrap();
            for (key, value) in members {
                world.now.retain(|(k, _)| k != key);
                world.now.push((key.clone(), value.clone()));
            }
        }
        out.push(match text(op, "op") {
            "tick" => Value::Arr(night.tick().expect("a check")),
            _ => Value::Str(night.report().expect("a report")),
        });
    }
    let saved = if has_file { Value::Str(std::fs::read_to_string(&file).expect("saved")) } else { Value::Null };
    let _ = std::fs::remove_file(&file);
    let log = log.lock().unwrap().clone();
    object(vec![("out", Value::Arr(out)), ("log", Value::Arr(log)), ("list", Value::number(night.list().len() as f64)), ("saved", saved)])
}

#[test]
fn the_night_self_check_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("night-self-check") {
        let got = run(case.get("in").expect("in"), checked);
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 60, "{checked}");
}

#[test]
fn an_actions_file_that_cannot_be_read_is_not_written_over() {
    // A folder in the file's place reads as an error that is not "not there".
    let file = std::env::temp_dir().join(format!("kesher-night-unread-{}", std::process::id()));
    std::fs::create_dir_all(&file).unwrap();
    let world = Arc::new(Mutex::new(World { now: Vec::new(), first: object(Vec::new()), log: Arc::default() }));
    let mut night = n::NightSelfCheck::new(Fake(world), Utc, Some(file.clone()));
    assert!(night.load().is_err());
    assert!(file.is_dir());
    std::fs::remove_dir(&file).unwrap();
}
