//! `update_guard` gives the same result as `packages/core/src/update-guard.ts` for every case of
//! `fixtures/update_guard.jsonl` (written by `update-guard.identity.test.ts`). The guard runs on a fake: its files are
//! in memory, so a test touches no disk, network or program.

mod golden;

use std::collections::BTreeMap;

use kesher_core::json::Value;
use kesher_core::update_guard::{
    health_failure, is_bad_version, release_hold_reason, silent_install_failure, start_decision, GuardConfig, HealthResults, Installer, UpdateGuard, UpdateGuardEnv, HEALTH_EVERY_MS,
    HEALTH_WINDOW_MS,
};

const FILE: &str = "d/guard.json";
const MARK: &str = "d/install-started.json";
const INSTALLER: &str = "d/installer.exe";

fn obj(pairs: Vec<(&str, Value)>) -> Value {
    Value::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    }
}

fn flag(v: Option<&Value>) -> Option<bool> {
    match v {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn results(v: &Value) -> HealthResults {
    let on = |k: &str| flag(v.get(k)) == Some(true);
    HealthResults { server: on("server"), health: on("health"), web: on("web"), models: on("models"), hub: flag(v.get("hub")) }
}

fn opt(s: Option<&str>) -> Value {
    s.map_or(Value::Null, Value::text)
}

struct Fake {
    files: BTreeMap<String, String>,
    version: String,
    hub_up: bool,
    probes: Vec<Option<HealthResults>>,
    probe_at: usize,
    probed: Vec<Value>,
    previous: Option<String>,
    reinstall_error: Option<String>,
    t: f64,
    notes: Vec<Value>,
    rollbacks: Vec<Value>,
    reinstalled: Vec<Value>,
    sleeps: Vec<Value>,
}

impl UpdateGuardEnv for Fake {
    fn read(&mut self, path: &str) -> Option<String> {
        self.files.get(path).cloned()
    }
    fn write(&mut self, path: &str, text: &str) {
        self.files.insert(path.to_string(), text.to_string());
    }
    fn remove(&mut self, path: &str) {
        self.files.remove(path);
    }
    fn exists(&mut self, path: &str) -> bool {
        self.files.contains_key(path)
    }
    fn version(&mut self) -> String {
        self.version.clone()
    }
    fn probe(&mut self, need_hub: bool) -> Option<HealthResults> {
        self.probed.push(Value::Bool(need_hub));
        let i = self.probe_at.min(self.probes.len() - 1);
        self.probe_at += 1;
        self.probes[i]
    }
    fn hub_up(&mut self) -> bool {
        self.hub_up
    }
    fn previous(&mut self) -> Option<Installer> {
        self.previous.clone().map(|version| Installer { version, file: INSTALLER.to_string() })
    }
    fn reinstall(&mut self, file: &str) -> Result<(), String> {
        self.reinstalled.push(Value::text(if file == INSTALLER { "installer.exe" } else { file }));
        self.reinstall_error.clone().map_or(Ok(()), Err)
    }
    fn notify(&mut self, title: &str, body: &str, path: &str) {
        self.notes.push(Value::Arr(vec![Value::text(title), Value::text(body), Value::text(path)]));
    }
    fn on_rollback(&mut self, record: &Value) {
        self.rollbacks.push(record.clone());
    }
    fn now(&mut self) -> f64 {
        self.t
    }
    fn sleep(&mut self, ms: f64) {
        self.sleeps.push(Value::number(ms));
        self.t += ms;
    }
}

fn scenario(sc: &Value) -> Value {
    let mut files = BTreeMap::new();
    if let Some(s) = sc.get("state").and_then(Value::as_str) {
        files.insert(FILE.to_string(), s.to_string());
    }
    if let Some(s) = sc.get("mark").and_then(Value::as_str) {
        files.insert(MARK.to_string(), s.to_string());
    }
    if flag(sc.get("installer")) == Some(true) {
        files.insert(INSTALLER.to_string(), "x".to_string());
    }
    let probes = match sc.get("probes") {
        Some(Value::Arr(a)) => a.iter().map(|p| if matches!(p, Value::Null) { None } else { Some(results(p)) }).collect(),
        _ => vec![Some(results(&Value::Null))],
    };
    let env = Fake {
        files,
        version: sc.get("version").and_then(Value::as_str).unwrap_or("").to_string(),
        hub_up: flag(sc.get("hubUp")) == Some(true),
        probes,
        probe_at: 0,
        probed: Vec::new(),
        previous: sc.get("previous").and_then(Value::as_str).map(str::to_string),
        reinstall_error: sc.get("reinstallError").and_then(Value::as_str).map(str::to_string),
        t: sc.get("t0").and_then(Value::as_f64).unwrap_or(1000.0),
        notes: Vec::new(),
        rollbacks: Vec::new(),
        reinstalled: Vec::new(),
        sleeps: Vec::new(),
    };
    let mut cfg = GuardConfig::new(FILE);
    cfg.window_ms = sc.get("windowMs").and_then(Value::as_f64).unwrap_or(HEALTH_WINDOW_MS);
    cfg.every_ms = sc.get("everyMs").and_then(Value::as_f64).unwrap_or(HEALTH_EVERY_MS);
    let mut g = UpdateGuard::new(env, cfg);
    let mut steps = Vec::new();
    if let Some(Value::Arr(list)) = sc.get("steps") {
        for s in list {
            match s.get("do").and_then(Value::as_str).unwrap_or("") {
                "setVersion" => g.env.version = s.get("v").and_then(Value::as_str).unwrap_or("").to_string(),
                "beforeInstall" => g.before_install(s.get("to").and_then(Value::as_str)),
                "installFailedNow" => g.install_failed_now(),
                "onStart" => steps.push(Value::text(g.on_start().as_str())),
                other => panic!("unknown step {other}"),
            }
        }
    }
    let is_bad = ["0.6.2", "0.6.9", "", "גרסה-2"].iter().map(|v| Value::Bool(g.is_bad(Some(v)))).collect();
    let hold = opt(g.release_hold_now().as_deref());
    let view = g.view();
    let env = g.env;
    obj(vec![
        ("steps", Value::Arr(steps)),
        ("state", opt(env.files.get(FILE).map(String::as_str))),
        ("markExists", Value::Bool(env.files.contains_key(MARK))),
        ("notes", Value::Arr(env.notes)),
        ("rollbacks", Value::Arr(env.rollbacks)),
        ("reinstalled", Value::Arr(env.reinstalled)),
        ("probes", Value::Arr(env.probed)),
        ("sleeps", Value::Arr(env.sleeps)),
        ("view", view),
        ("hold", hold),
        ("isBad", Value::Arr(is_bad)),
    ])
}

fn run(case: &Value) -> Value {
    let input = case.get("in").expect("in");
    let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    match case.get("fn").and_then(Value::as_str).expect("fn") {
        "constants" => obj(vec![("HEALTH_WINDOW_MS", Value::number(HEALTH_WINDOW_MS)), ("HEALTH_EVERY_MS", Value::number(HEALTH_EVERY_MS))]),
        "healthFailure" => opt(health_failure(&results(input.get("r").expect("r")), flag(input.get("hubWasUp")) == Some(true))),
        "silentInstallFailure" => Value::Bool(silent_install_failure(text("to"), text("running"))),
        "startDecision" => Value::text(start_decision(input.get("st").expect("st"), text("running")).as_str()),
        "isBadVersion" => Value::Bool(is_bad_version(&strings(input.get("bad")), input.get("version").and_then(Value::as_str))),
        "releaseHoldReason" => opt(release_hold_reason(&strings(input.get("bad")), text("running")).as_deref()),
        "guard" => scenario(input),
        other => panic!("unknown fn {other}"),
    }
}

#[test]
fn every_case_gives_the_typescript_result() {
    let cases = golden::cases("update_guard");
    assert!(cases.len() > 60);
    for (line, case) in cases {
        let got = run(&case);
        let want = case.get("out").expect("out").write();
        assert_eq!(got.write(), want, "{line}");
    }
}
