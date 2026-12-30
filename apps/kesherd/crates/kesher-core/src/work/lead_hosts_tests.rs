//! The hosts of UA-16..24 with a fake app, a fake engine and made-up data in temporary folders.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::app_calls::fake::FakeApp;
use super::lead::LeadRunner;
use super::lead_calls::{safe_for_model, LEAD_CALLS};
use super::lead_desk::DeskRunner;
use super::morning::MorningRunner;
use super::outside::AgentsRunner;
use super::resume::ResumeRunner;
use crate::json::Value;
use crate::tasks::engine_api::{Call, Engine, Refusal};

const NOW: f64 = 1_800_000_000_000.0;

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesherd-work-lead-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

fn app_with(copy: &str) -> (FakeApp, Arc<FakeApp>) {
    let app = FakeApp::default();
    app.0.lock().unwrap().copy = Some(json(copy));
    (app.clone(), Arc::new(app))
}

fn told(app: &FakeApp, name: &str) -> Vec<Value> {
    app.told().into_iter().filter(|t| t.0 == name).map(|t| t.1).collect()
}

/// A token of the shape the key check knows, made at run time so that no file holds one.
fn made_up_key() -> String {
    format!("ghp_{}", "a1B2c3D4e5".repeat(4))
}

#[test]
fn the_call_names_are_new_and_distinct() {
    let linked = crate::tasks::app_link::CALLS;
    // The routines' calls are in the link's table with the same rule; the lead's are not yet.
    assert!(super::app_calls::UA_CALLS.iter().all(|(name, rule)| linked.iter().any(|(n, r)| n == name && std::mem::discriminant(r) == std::mem::discriminant(rule))));
    let mut names: Vec<&str> = LEAD_CALLS.iter().chain(linked).map(|c| c.0).collect();
    let all = names.len();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), all);
}

#[test]
fn the_lead_is_started_again_after_a_restart_only_with_the_owners_switch() {
    for (on, woken) in [(true, true), (false, false)] {
        let data = folder(if on { "resume-on" } else { "resume-off" });
        std::fs::write(data.join("lead-session.json"), format!("{{\"at\":{NOW},\"reason\":\"update\",\"lastSeen\":{NOW}}}")).unwrap();
        let (app, port) = app_with(&format!(r#"{{"lang":"en","settings":{{"leadAutoResume":{on}}}}}"#));
        app.answer("lead.wake", "true");
        let mut lead = LeadRunner::new(&data, port, NOW);
        app.0.lock().unwrap().closed = true;
        lead.tick_session(NOW + 3_600_000.0).unwrap();
        assert!(data.join("lead-session.json").exists(), "no app: the note is kept");
        app.0.lock().unwrap().closed = false;
        lead.tick_session(NOW + 3_600_000.0).unwrap();
        assert_eq!(app.asked().contains(&"lead.wake".to_string()), woken);
        assert!(!data.join("lead-session.json").exists());
        assert_eq!(told(&app, "forClaude").len(), usize::from(woken));
        assert_eq!(told(&app, "notify").len(), 1);
    }
}

#[test]
fn the_night_watchdog_takes_the_apps_life_sign() {
    let data = folder("night");
    let (app, port) = app_with(r#"{"zone":0,"settings":{"leadAutoResume":true}}"#);
    // 1970-01-02 01:00 UTC: inside the night window.
    let night = 90_000_000.0;
    app.answer("lead.wake", "true");
    app.answer("lead.lastSeen", &format!("{}", night - 2.0 * 3_600_000.0));
    let mut lead = LeadRunner::new(&data, port, 0.0);
    let event = lead.tick_night(night).unwrap().unwrap();
    assert_eq!(event.get("ok"), Some(&Value::Bool(true)));
    assert!(app.asked().contains(&"lead.wake".to_string()));
    assert_eq!(lead.hold(night, None), "active");
    assert!(data.join("night-lead-watchdog.json").exists());
}

struct FakeEngine(Arc<Mutex<Vec<String>>>);

impl Engine for FakeEngine {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        let mut seen = self.0.lock().unwrap();
        match call {
            Call::Method { name: "list", .. } => {
                let old = r#"{"id":"r-1","title":"made-up old item","goal":"g","status":"waiting","addedAt":1700000000000,"secretField":"x"}"#;
                Ok(Value::Arr(vec![json(old)]))
            }
            Call::Method { name, .. } => {
                seen.push(name.to_string());
                Ok(Value::Null)
            }
            Call::Skip { id, .. } => {
                seen.push(format!("skip {id}"));
                Ok(Value::Null)
            }
            _ => Err(Refusal::new(501, "not here")),
        }
    }
}

#[test]
fn the_morning_pass_proposes_and_acts_only_on_approval() {
    let data = folder("morning");
    let (app, port) = app_with(r#"{"lang":"en","zone":0,"settings":{"enabled":true,"leadMorning":{"on":true,"time":"00:00"}}}"#);
    let done = Arc::new(Mutex::new(Vec::new()));
    let mut morning = MorningRunner::new(&data, Arc::new(FakeEngine(done.clone())), port);
    morning.tick(NOW).unwrap();
    let listed = morning.list(NOW).unwrap();
    let Some(Value::Arr(proposals)) = listed.get("proposals") else { panic!("no list") };
    assert!(!proposals.is_empty());
    assert!(done.lock().unwrap().is_empty(), "nothing acts by itself");
    assert_eq!(told(&app, "notify").len(), 1);
    assert!(!std::fs::read_to_string(data.join("lead-morning.json")).unwrap().contains("secretField"));
    let id = proposals[0].get("id").and_then(Value::as_str).unwrap().to_string();
    assert!(morning.decide(&id, "maybe", NOW).is_err());
    assert!(morning.decide(&id, "approve", NOW).unwrap());
    assert_eq!(*done.lock().unwrap(), ["skip r-1"]);
    assert!(!morning.decide(&id, "approve", NOW).unwrap());
}

#[test]
fn a_key_never_goes_toward_a_model() {
    assert!(!safe_for_model(&made_up_key()));
    let (app, port) = app_with(r#"{"lang":"en"}"#);
    let mut desk = DeskRunner::new(port);
    let ask = json(&format!(r#"{{"op":"say","text":"ask claude: the key is {}"}}"#, made_up_key()));
    let answer = desk.handle(&ask, NOW);
    assert_eq!(answer.get("kind").and_then(Value::as_str), Some("reply"));
    assert!(app.asked().is_empty() && app.told().is_empty());
}

#[test]
fn the_desk_asks_the_app_and_says_when_it_cannot() {
    let (app, port) = app_with(r#"{"lang":"en"}"#);
    let mut desk = DeskRunner::new(port);
    let answer = desk.handle(&json(r#"{"op":"log","chatId":"c1"}"#), NOW);
    assert_eq!(answer.get("kind").and_then(Value::as_str), Some("reply"));
    assert_eq!(app.asked(), ["lead.task"]);
}

#[test]
fn outside_runs_send_activity_only_with_the_opt_in() {
    for on in [true, false] {
        let data = folder(if on { "outside-on" } else { "outside-off" });
        let (app, port) = app_with(r#"{"lang":"en","settings":{}}"#);
        app.answer("agents.optIns", &format!(r#"{{"enabled":{on},"fileNames":false}}"#));
        let mut agents = AgentsRunner::new(&data, port);
        let run = agents.report(&json(r#"{"id":"h1","title":"made-up helper","status":"running"}"#), NOW).unwrap();
        assert_eq!(run.get("status").and_then(Value::as_str), Some("running"));
        assert!(agents.report(&json(r#"{"id":"../x"}"#), NOW).is_err());
        agents.pulse(NOW + 3_000.0);
        assert_eq!(!told(&app, "agents.activity").is_empty(), on);
        assert!(!told(&app, "agents.phone").is_empty());
        assert_eq!(agents.watch(false, NOW), 0, "no project folder: git is not run");
    }
}

#[test]
fn the_resume_card_keeps_an_item_the_app_does_not_answer_for() {
    let data: &Path = &folder("card");
    let (app, port) = app_with("{}");
    app.answer("resume.selfWork", r#"{"status":"running","goal":"made-up goal"}"#);
    let mut card = ResumeRunner::new(data, port, None);
    assert_eq!(card.save("restart", NOW).unwrap(), 1);
    app.0.lock().unwrap().answers.clear();
    let listed = card.list(NOW).unwrap();
    let Some(Value::Arr(items)) = listed.get("items") else { panic!("no items") };
    assert_eq!(items.len(), 1);
    assert!(card.act("self-work:run", "eat", true, NOW).is_err());
    assert!(card.act("self-work:run", "drop", true, NOW).unwrap());
    app.0.lock().unwrap().closed = true;
    assert!(card.list(NOW).is_err());
}
