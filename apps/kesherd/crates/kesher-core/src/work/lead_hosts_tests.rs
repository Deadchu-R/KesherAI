//! The hosts of UA-16..24 with a fake app, a fake engine and made-up data in temporary folders.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use super::app_calls::fake::FakeApp;
use super::lead::{LeadNotes, LeadRunner, SharedLead};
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
    // The routines', the lead session's and the resume card's calls are in the link's table with the same rule; the
    // lead chat's and the outside runs' stay out of it.
    let lead = LEAD_CALLS.iter().filter(|(name, _)| ["lead.lastSeen", "lead.wake", "resume.area"].contains(name));
    assert!(super::app_calls::UA_CALLS.iter().chain(lead).all(|(name, rule)| linked.iter().any(|(n, r)| n == name && std::mem::discriminant(r) == std::mem::discriminant(rule))));
    let stays: Vec<&(&str, _)> = LEAD_CALLS.iter().filter(|(name, _)| !linked.iter().any(|(n, _)| n == name)).collect();
    assert!(stays.iter().all(|(name, _)| name.starts_with("lead.") || name.starts_with("agents.")), "the app's own");
    let mut names: Vec<&str> = stays.iter().map(|c| c.0).chain(linked.iter().map(|c| c.0)).collect();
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
fn the_resume_card_asks_the_apps_areas_and_keeps_an_item_the_app_does_not_answer_for() {
    let data: &Path = &folder("card");
    let (app, port) = app_with("{}");
    // Every area answers with this; only the one it names keeps the item.
    app.answer("resume.area", r##"[{"id":"self-work:run","source":"self-work","kind":"self-work","title":"made-up goal","at":"2027-01-01T00:00:00.000Z","auto":false,"ref":"run","link":"#/self-work"}]"##);
    let mut card = ResumeRunner::new(data, port);
    assert_eq!(card.save("restart", NOW).unwrap(), 1);
    app.0.lock().unwrap().answers.clear();
    let listed = card.list(NOW).unwrap();
    let Some(Value::Arr(items)) = listed.get("items") else { panic!("no items") };
    assert_eq!(items.len(), 1);
    assert!(card.act("self-work:run", "eat", true, NOW).is_err());
    assert!(card.act("self-work:run", "continue", true, NOW).is_err(), "no answer: the item stays");
    assert_eq!(card.act("self-work:none", "drop", true, NOW), Ok(false));
    app.answer("resume.area", "true");
    assert_eq!(card.act("self-work:run", "continue", false, NOW), Ok(true));
    let asked = app.0.lock().unwrap().asked.last().unwrap().1.write();
    assert!(asked.starts_with(r#"{"op":"continue","name":"self-work","#) && asked.ends_with(r#""local":false}"#), "{asked}");
    app.0.lock().unwrap().closed = true;
    assert!(card.save("shutdown", NOW).is_err() && card.list(NOW).is_err(), "no app: nothing is judged");
}

#[test]
fn a_closing_app_gets_its_note_and_nothing_runs_for_it_afterwards() {
    let data = folder("closing");
    let (app, port) = app_with(&format!(r#"{{"startedAt":{NOW},"settings":{{"leadAutoResume":true}}}}"#));
    app.answer("lead.wake", "true");
    let lead = SharedLead::new(&data, port, NOW);
    lead.closing("update", Some(NOW + 1_000.0), NOW + 2_000.0);
    assert!(std::fs::read_to_string(data.join("lead-session.json")).unwrap().contains(r#""reason":"update""#));
    lead.tick(NOW + 60_000.0);
    assert!(data.join("lead-session.json").exists() && app.asked().is_empty(), "the closing app is left alone");
    // The next app, which did not hear the lead: after the grace it is started again, once.
    app.0.lock().unwrap().copy = Some(json(&format!(r#"{{"startedAt":{},"settings":{{"leadAutoResume":true}}}}"#, NOW + 100_000.0)));
    lead.tick(NOW + 120_000.0);
    assert!(data.join("lead-session.json").exists());
    lead.tick(NOW + 100_000.0 + 11.0 * 60_000.0);
    assert!(app.asked().contains(&"lead.wake".to_string()) && !data.join("lead-session.json").exists());
}

#[test]
fn a_life_sign_from_later_than_now_counts_as_now() {
    let data = folder("later");
    let (_, port) = app_with(&format!(r#"{{"startedAt":{NOW}}}"#));
    SharedLead::new(&data, port, NOW).closing("restart", Some(NOW * 2.0), NOW);
    let note = json(&std::fs::read_to_string(data.join("lead-session.json")).unwrap());
    assert_eq!(note.get("lastSeen").and_then(Value::as_f64), Some(NOW));
}
