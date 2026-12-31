//! update_guard.rs against the TypeScript (`packages/core/src/update-guard.identity.test.ts` writes the fixture): the
//! pure functions case by case, and the guard on scripted runs with a fake host (no disk, network or program).

use std::collections::BTreeMap;

use kesher_core::json::Value;
use kesher_core::update_guard::*;

const FIXTURE: &str = include_str!("fixtures/update_guard.jsonl");

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64)
}

fn flag(v: Option<&Value>) -> bool {
    v == Some(&Value::Bool(true))
}

fn list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(items)) => items.iter().filter_map(|i| i.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    }
}

fn results(v: &Value) -> HealthResults {
    HealthResults {
        server: flag(v.get("server")),
        health: flag(v.get("health")),
        web: flag(v.get("web")),
        models: flag(v.get("models")),
        hub: match v.get("hub") {
            Some(Value::Bool(b)) => Some(*b),
            _ => None,
        },
    }
}

fn opt_text(v: Option<&str>) -> Value {
    v.map_or(Value::Null, Value::text)
}

/// The disk and the people the guard talks to, all in memory. Files are kept by their name in the data folder.
struct Fake {
    files: BTreeMap<String, String>,
    version: String,
    now: f64,
    hub_up: bool,
    probes: Vec<Option<HealthResults>>,
    probe_at: usize,
    previous: Option<(String, String)>,
    reinstall_error: Option<String>,
    notes: Vec<Value>,
    ran: Vec<Value>,
    rollbacks: Vec<Value>,
    sleeps: Vec<Value>,
    probe_calls: Vec<Value>,
}

fn name(path: &str) -> String {
    path.strip_prefix("data/").unwrap_or_else(|| panic!("a path outside the data folder: {path}")).to_string()
}

impl GuardHost for Fake {
    fn read(&self, path: &str) -> Option<String> {
        self.files.get(&name(path)).cloned()
    }
    fn write(&mut self, path: &str, text: &str) -> Result<(), String> {
        self.files.insert(name(path), text.to_string());
        Ok(())
    }
    fn remove(&mut self, path: &str) {
        self.files.remove(&name(path));
    }
    fn exists(&self, path: &str) -> bool {
        self.files.contains_key(&name(path))
    }
    fn version(&mut self) -> String {
        self.version.clone()
    }
    fn probe(&mut self, need_hub: bool) -> Result<HealthResults, String> {
        self.probe_calls.push(Value::Bool(need_hub));
        let at = self.probe_at.min(self.probes.len() - 1);
        self.probe_at += 1;
        self.probes[at].ok_or_else(|| "probe failed".to_string())
    }
    fn hub_up(&mut self) -> bool {
        self.hub_up
    }
    fn previous(&mut self) -> Option<(String, String)> {
        self.previous.clone()
    }
    fn reinstall(&mut self, file: &str) -> Result<(), String> {
        self.ran.push(Value::text(name(file)));
        self.reinstall_error.clone().map_or(Ok(()), Err)
    }
    fn notify(&mut self, n: Notice) -> Result<(), String> {
        self.notes.push(Value::Obj(vec![("title".into(), Value::text(n.title)), ("body".into(), Value::text(n.body)), ("path".into(), Value::text(n.path))]));
        Ok(())
    }
    fn on_rollback(&mut self, r: &RollbackRecord) {
        self.rollbacks.push(r.to_value());
    }
    fn now(&mut self) -> f64 {
        self.now
    }
    fn sleep(&mut self, ms: u64) {
        self.now += ms as f64;
        self.sleeps.push(Value::number(ms as f64));
    }
}

fn script(s: &Value) -> Value {
    let files = match s.get("files") {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect(),
        _ => BTreeMap::new(),
    };
    let probes = match s.get("probes") {
        Some(Value::Arr(items)) => items.iter().map(|p| if *p == Value::Null { None } else { Some(results(p)) }).collect(),
        _ => vec![Some(HealthResults { server: true, health: true, web: true, models: true, hub: None })],
    };
    let previous = s.get("previous").filter(|p| **p != Value::Null).map(|p| (text(p, "version").to_string(), format!("data/{}", text(p, "file"))));
    let lang = match s.get("lang").and_then(Value::as_str) {
        Some("he") => Some(UiLang::He),
        Some("en") => Some(UiLang::En),
        _ => None,
    };
    let host = Fake {
        files,
        version: text(s, "version").to_string(),
        now: num(s.get("now")).unwrap(),
        hub_up: flag(s.get("hubUp")),
        probes,
        probe_at: 0,
        previous,
        reinstall_error: s.get("reinstallError").and_then(Value::as_str).map(str::to_string),
        notes: Vec::new(),
        ran: Vec::new(),
        rollbacks: Vec::new(),
        sleeps: Vec::new(),
        probe_calls: Vec::new(),
    };
    let mut g = UpdateGuard::new(host, "data/guard.json", lang, num(s.get("windowMs")).map(|x| x as u64), num(s.get("everyMs")).map(|x| x as u64));
    let mut log = Vec::new();
    let Some(Value::Arr(steps)) = s.get("steps") else { panic!("steps") };
    for step in steps {
        let Value::Arr(step) = step else { panic!("a step") };
        let op = step[0].as_str().unwrap();
        let arg = step.get(1).and_then(Value::as_str);
        match op {
            "onStart" => log.push(Value::text(g.on_start().as_str())),
            "beforeInstall" => g.before_install(arg),
            "installFailedNow" => g.install_failed_now(),
            "setVersion" => g.host_mut().version = arg.unwrap().to_string(),
            "isBad" => log.push(Value::Bool(g.is_bad(arg))),
            "releaseHold" => log.push(opt_text(g.release_hold(arg.unwrap()).as_deref())),
            "releaseHoldNow" => log.push(opt_text(g.release_hold_now().as_deref())),
            "view" => log.push(g.view()),
            other => panic!("unknown step {other}"),
        }
    }
    let h = g.host();
    let file = |n: &str| h.files.get(n).map_or(Value::Null, Value::text);
    Value::Obj(vec![
        ("log".into(), Value::Arr(log)),
        ("notes".into(), Value::Arr(h.notes.clone())),
        ("ran".into(), Value::Arr(h.ran.clone())),
        ("rollbacks".into(), Value::Arr(h.rollbacks.clone())),
        ("sleeps".into(), Value::Arr(h.sleeps.clone())),
        ("probeCalls".into(), Value::Arr(h.probe_calls.clone())),
        ("guard".into(), file("guard.json")),
        ("mark".into(), file("install-started.json")),
        ("markGone".into(), Value::Bool(!h.files.contains_key("install-started.json"))),
    ])
}

#[test]
fn same_as_typescript() {
    let mut seen = std::collections::BTreeSet::new();
    for line in FIXTURE.lines() {
        let case = Value::parse(line).unwrap_or_else(|| panic!("not JSON: {line}"));
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let function = text(&case, "fn");
        seen.insert(function.to_string());
        let got = match function {
            "consts" => Value::Arr(vec![Value::number(HEALTH_WINDOW_MS as f64), Value::number(HEALTH_EVERY_MS as f64)]),
            "compareVersions" => {
                let d = compare_versions(text(input, "a"), text(input, "b"));
                Value::number(if d > 0.0 { 1.0 } else if d < 0.0 { -1.0 } else { 0.0 })
            }
            "silentInstallFailure" => Value::Bool(silent_install_failure(text(input, "to"), text(input, "running"))),
            "healthFailure" => opt_text(health_failure(&results(input.get("r").unwrap()), flag(input.get("hubWasUp")))),
            "startDecision" => Value::text(start_decision(input.get("st").unwrap(), text(input, "running")).as_str()),
            "isBadVersion" => Value::Bool(is_bad_version(&list(input.get("bad")), input.get("version").and_then(Value::as_str))),
            "releaseHoldReason" => opt_text(release_hold_reason(&list(input.get("bad")), text(input, "running")).as_deref()),
            "guard" => script(input),
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
    assert_eq!(seen.len(), 8, "every function has cases: {seen:?}");
}
