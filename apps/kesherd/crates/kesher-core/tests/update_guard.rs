//! update_guard.rs against the real guard (packages/core/src/update-guard.ts, written by update-guard.identity.test.ts):
//! the same answers, texts and installer paths. The host is a fake: no disk, no clock, no program.

mod golden;

use kesher_core::json::Value;
use kesher_core::update_guard::*;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn health(v: &Value) -> HealthResults {
    HealthResults { server: flag(v, "server"), health: flag(v, "health"), web: flag(v, "web"), models: flag(v, "models"), hub: v.get("hub").map(|h| *h == Value::Bool(true)) }
}

/// The in-memory stand-in for the disk, the clock and the installer.
struct Fake {
    state: Option<String>,
    mark: Option<String>,
    version: String,
    hub: bool,
    now: f64,
    probes: Vec<Option<HealthResults>>,
    probed: usize,
    previous: Option<(String, String, bool)>,
    reinstall_error: Option<String>,
    notes: Vec<Notice>,
    ran: Vec<String>,
    rollbacks: Vec<Value>,
}

impl GuardHost for Fake {
    fn read_state(&mut self) -> Option<String> {
        self.state.clone()
    }
    fn write_state(&mut self, text: &str) {
        self.state = Some(text.to_string());
    }
    fn read_mark(&mut self) -> Option<String> {
        self.mark.clone()
    }
    fn remove_mark(&mut self) {
        self.mark = None;
    }
    fn file_exists(&mut self, path: &str) -> bool {
        self.previous.as_ref().is_some_and(|(_, file, exists)| file == path && *exists)
    }
    fn now(&mut self) -> f64 {
        self.now
    }
    fn sleep(&mut self, ms: f64) {
        self.now += ms;
    }
    fn version(&mut self) -> String {
        self.version.clone()
    }
    fn probe(&mut self, _need_hub: bool) -> Result<HealthResults, String> {
        let i = self.probed.min(self.probes.len() - 1);
        self.probed += 1;
        self.probes[i].clone().ok_or_else(|| "probe failed".to_string())
    }
    fn hub_up(&mut self) -> bool {
        self.hub
    }
    fn previous(&mut self) -> Option<Previous> {
        self.previous.as_ref().map(|(version, file, _)| Previous { version: version.clone(), file: file.clone() })
    }
    fn reinstall(&mut self, file: &str) -> Result<(), String> {
        self.ran.push(file.to_string());
        self.reinstall_error.clone().map_or(Ok(()), Err)
    }
    fn notify(&mut self, notice: &Notice) -> Result<(), String> {
        self.notes.push(notice.clone());
        Ok(())
    }
    fn on_rollback(&mut self, record: &RollbackRecord) {
        self.rollbacks.push(record.to_value());
    }
    fn bi(&mut self, he: &str, en: &str) -> String {
        format!("{he} / {en}")
    }
}

fn scenario(input: &Value) -> Value {
    let previous = input.get("previous").map(|p| (text(p, "version"), text(p, "file"), flag(p, "exists")));
    let probes = match input.get("probes") {
        Some(Value::Arr(items)) => items.iter().map(|p| if p.as_str() == Some("throw") { None } else { Some(health(p)) }).collect(),
        _ => vec![Some(HealthResults { server: true, health: true, web: true, models: true, hub: None })],
    };
    let fake = Fake {
        state: input.get("stateText").and_then(Value::as_str).map(str::to_string).or_else(|| input.get("state").map(Value::write)),
        mark: input.get("markText").and_then(Value::as_str).map(str::to_string).or_else(|| input.get("mark").map(Value::write)),
        version: text(input, "version"),
        hub: flag(input, "hubUp"),
        now: 1000.0,
        probes,
        probed: 0,
        previous,
        reinstall_error: input.get("reinstallError").and_then(Value::as_str).map(str::to_string),
        notes: vec![],
        ran: vec![],
        rollbacks: vec![],
    };
    let mut guard = UpdateGuard::new(fake);
    if let Some(ms) = input.get("windowMs").and_then(Value::as_f64) {
        guard.window_ms = ms;
    }
    if let Some(ms) = input.get("everyMs").and_then(Value::as_f64) {
        guard.every_ms = ms;
    }
    let mut steps = vec![];
    let Some(Value::Arr(ops)) = input.get("ops") else { panic!("ops") };
    for op in ops {
        match text(op, "op").as_str() {
            "version" => guard.host_mut().version = text(op, "v"),
            "hubUp" => guard.host_mut().hub = flag(op, "up"),
            "beforeInstall" => guard.before_install(op.get("to").and_then(Value::as_str)),
            "installFailedNow" => guard.install_failed_now(),
            "start" => steps.push(Value::text(guard.on_start().as_str())),
            other => panic!("op {other}"),
        }
    }
    let host = guard.host();
    let saved = host.state.as_deref().and_then(Value::parse).map(|_| GuardState::from_text(host.state.as_deref()).to_value());
    let mut out = vec![("steps".to_string(), Value::Arr(steps))];
    out.extend(saved.map(|s| ("saved".to_string(), s)));
    out.push(("view".into(), guard.view().to_value()));
    out.push(("hold".into(), guard.release_hold_now().map_or(Value::Null, Value::text)));
    let notes = host.notes.iter().map(|n| Value::Obj(vec![("title".into(), Value::text(&n.title)), ("body".into(), Value::text(&n.body)), ("path".into(), Value::text(&n.path))]));
    out.push(("notes".into(), Value::Arr(notes.collect())));
    out.push(("ran".into(), Value::Arr(host.ran.iter().map(Value::text).collect())));
    out.push(("rollbacks".into(), Value::Arr(host.rollbacks.clone())));
    out.push(("markLeft".into(), Value::Bool(host.mark.is_some())));
    out.push(("probes".into(), Value::number(host.probed as f64)));
    out.push(("clock".into(), Value::number(host.now)));
    Value::Obj(out)
}

fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(items)) => items.iter().filter_map(|i| i.as_str().map(str::to_string)).collect(),
        _ => vec![],
    }
}

fn state_of(v: &Value) -> GuardState {
    GuardState::from_text(Some(&v.write()))
}

#[test]
fn same_as_typescript() {
    let mut scenarios = 0;
    for (_, case) in golden::cases("update_guard") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match name {
            "healthFailure" => health_failure(&health(input.get("r").unwrap()), flag(input, "hubWasUp")).map_or(Value::Null, Value::text),
            "startDecision" => Value::text(start_decision(&state_of(input.get("state").unwrap()), &text(input, "running")).as_str()),
            "isBad" => Value::Bool(is_bad_version(&strings(input.get("bad")), input.get("version").and_then(Value::as_str))),
            "releaseHold" => release_hold_reason(&strings(input.get("bad")), &text(input, "running")).map_or(Value::Null, Value::text),
            "silentInstallFailure" => Value::Bool(silent_install_failure(&text(input, "to"), &text(input, "running"))),
            "scenario" => {
                scenarios += 1;
                scenario(input)
            }
            other => panic!("unknown case {other}"),
        };
        let label = format!("{name} {}", case.get("name").and_then(Value::as_str).unwrap_or(""));
        assert_eq!(got.write(), out.write(), "{label}: {}", input.write());
    }
    assert!(scenarios > 20, "the scenarios were read");
}

#[test]
fn the_state_file_is_written_like_json_stringify_with_one_space() {
    let state = GuardState { bad: vec!["0.6.2".into()], last_ok: Some(("0.6.1".into(), 9.0)), ..GuardState::default() };
    assert_eq!(pretty(&state.to_value()), "{\n \"bad\": [\n  \"0.6.2\"\n ],\n \"lastOk\": {\n  \"version\": \"0.6.1\",\n  \"at\": 9\n }\n}");
    assert_eq!(pretty(&GuardState::default().to_value()), "{\n \"bad\": []\n}");
}
