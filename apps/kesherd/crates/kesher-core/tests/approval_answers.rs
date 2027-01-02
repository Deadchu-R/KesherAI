//! approval_answers.rs, control_edit.rs and approval_store.rs against the TypeScript
//! (tools/identity/fixtures/approval-answers.ts). The card route's saved rules are replayed in `session_host/tests.rs`.

mod golden;

use std::collections::HashMap;
use std::fs;
use std::sync::{Arc, Mutex};

use kesher_core::approval_answers::*;
use kesher_core::approval_grants::{with_always, SavedRules};
use kesher_core::approval_store::StoredRules;
use kesher_core::control_edit::apply_edit;
use kesher_core::json::Value;
use kesher_core::settings_store::SettingsStore;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list(v: &Value, key: &str) -> Vec<Value> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

fn part(name: &str) -> Vec<(String, Value)> {
    let cases: Vec<_> = golden::cases("approval-answers").into_iter().filter(|(_, c)| text(c, "part") == name).collect();
    assert!(!cases.is_empty(), "{name}");
    cases
}

fn parse(text: &str) -> Value {
    Value::parse(text).expect("JSON")
}

#[test]
fn an_edit_as_the_app_takes_it() {
    for (line, case) in part("edit") {
        let out = case.get("out").unwrap();
        match apply_edit(text(&case, "tool"), case.get("input").unwrap(), case.get("raw")) {
            Ok(edited) => {
                assert_eq!(edited.input.write(), out.get("input").unwrap().write(), "{line}");
                assert_eq!((edited.field, edited.summary.as_str()), (text(out, "field"), text(out, "summary")), "{line}");
            }
            Err(why) => assert_eq!(why, text(out, "error"), "{line}"),
        }
    }
}

/// One chat's card, as the recording's session stub holds it.
#[derive(Default)]
struct Card {
    ask: Option<Value>,
    settled: Option<String>,
    answered: Option<String>,
    /// The card is in the chat's events but nothing waits for it (as after a restart).
    gone: bool,
}

impl AskedChats for Card {
    fn ask(&mut self, _chat: &str, _request: &str) -> Option<Value> {
        self.ask.clone()
    }
    fn outcome(&mut self, _chat: &str, _request: &str) -> Option<String> {
        self.settled.clone()
    }
    fn waiting(&mut self, _chat: &str, _request: &str) -> bool {
        !self.gone && self.ask.is_some() && self.settled.is_none()
    }
    fn approve(&mut self, chat: &str, request: &str, decision: &str) -> bool {
        let waits = self.waiting(chat, request);
        if waits {
            self.answered = Some(decision.to_string());
        }
        waits
    }
}

struct Worker {
    says: Value,
    sent: Option<Value>,
    from_phone: Option<bool>,
}

impl SelfWork for Worker {
    fn approve(&mut self, request: &str, decision: &str, from_phone: bool) -> Option<(u16, Option<Value>)> {
        self.from_phone = Some(from_phone);
        self.sent = Some(Value::Obj(vec![("requestId".into(), Value::text(request)), ("decision".into(), Value::text(decision))]));
        let status = self.says.get("status")?.as_f64()? as u16;
        Some((status, self.says.get("body").cloned()))
    }
}

#[test]
fn an_inbox_answer_as_the_app_gives_it() {
    for (line, case) in part("inbox") {
        let mut chat = Card { ask: case.get("ask").cloned(), settled: case.get("settled").and_then(Value::as_str).map(str::to_string), ..Card::default() };
        let mut worker = case.get("worker").map(|says| Worker { says: says.clone(), sent: None, from_phone: None });
        let from = From { local: case.get("remote").is_none(), block_high_risk: case.get("setting") != Some(&Value::Bool(false)) };
        let (status, body) = inbox_answer(&mut chat, worker.as_mut().map(|w| w as &mut dyn SelfWork), case.get("body").unwrap(), from);
        assert_eq!(f64::from(status), case.get("status").and_then(Value::as_f64).unwrap(), "{line}");
        assert_eq!(body.write(), text(&case, "response"), "{line}");
        assert_eq!(chat.answered.as_deref(), case.get("answered").and_then(Value::as_str), "{line}");
        let sent = worker.and_then(|w| w.sent).unwrap_or(Value::Null);
        assert_eq!(Some(&sent), case.get("sent"), "{line}");
    }
}

#[test]
fn a_self_work_answer_says_where_it_came_from() {
    let body = parse(r#"{"requestId":"ask-00000001","kind":"self-work","decision":"allow"}"#);
    for local in [true, false] {
        let mut worker = Worker { says: parse(r#"{"status":200}"#), sent: None, from_phone: None };
        inbox_answer(&mut Card::default(), Some(&mut worker), &body, From { local, block_high_risk: true });
        assert_eq!(worker.from_phone, Some(!local));
    }
}

#[test]
fn the_waiting_cards_as_the_app_lists_them() {
    for (line, case) in part("list") {
        let chats = list(&case, "chats");
        let waiting: HashMap<&str, Vec<String>> = chats.iter().map(|c| (text(c, "id"), list(c, "pending").iter().filter_map(Value::as_str).map(str::to_string).collect())).collect();
        let events: HashMap<&str, Vec<Value>> = chats.iter().map(|c| (text(c, "id"), list(c, "events"))).collect();
        let open: Vec<Open<'_>> = chats.iter().map(|c| Open { id: text(c, "id"), title: text(c, "title"), pending: &waiting[text(c, "id")], events: &events[text(c, "id")] }).collect();
        let pending = pending_approvals(&open);
        assert_eq!(Value::Arr(pending.clone()).write(), case.get("pending").unwrap().write(), "{line}");
        let all = approval_list(pending, case.get("working").and_then(Value::as_str), list(&case, "worker"));
        assert_eq!(Value::Arr(all).write(), text(&case, "response"), "{line}");
    }
}

#[derive(Default)]
struct Kept(Mutex<Vec<Value>>, bool);

impl SavedRules for Kept {
    fn list(&self) -> Vec<Value> {
        self.0.lock().unwrap().clone()
    }
    fn change(&self, change: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        if self.1 {
            return Err("no".to_string());
        }
        let mut rules = self.0.lock().unwrap();
        *rules = change(&rules);
        Ok(())
    }
}

#[test]
fn a_hubs_answer_as_the_app_takes_it() {
    for (line, case) in part("hub") {
        let mut chat = Card { ask: case.get("ask").cloned(), ..Card::default() };
        let kept = Kept(Mutex::new(list(&case, "old")), false);
        let now = case.get("now").and_then(Value::as_f64).unwrap() as u64;
        let ok = answer_from_hub(&mut chat, &kept, "chat-1", "ask-00000001", text(&case, "decision") == "allow", case.get("minutes").and_then(Value::as_f64), now);
        assert_eq!(Some(Value::Bool(ok.unwrap())), case.get("ok").cloned(), "{line}");
        assert_eq!(chat.answered.as_deref(), case.get("answered").and_then(Value::as_str), "{line}");
        assert_eq!(Value::Arr(kept.list()).write(), case.get("rules").unwrap().write(), "{line}");
    }
}

#[test]
fn a_hubs_answer_keeps_nothing_without_a_waiting_card_or_a_save() {
    let ask = parse(r#"{"type":"approval_request","requestId":"ask-00000001","name":"write_file","reason":"write"}"#);
    let kept = Kept::default();
    let mut chat = Card { ask: Some(ask.clone()), settled: Some("deny".into()), ..Card::default() };
    assert_eq!(answer_from_hub(&mut chat, &kept, "c", "ask-00000001", true, Some(30.0), 0), Ok(false));
    assert!(kept.list().is_empty() && chat.answered.is_none());
    let mut chat = Card { ask: Some(ask.clone()), gone: true, ..Card::default() };
    assert_eq!(answer_from_hub(&mut chat, &kept, "c", "ask-00000001", true, Some(30.0), 0), Ok(false));
    assert!(kept.list().is_empty() && chat.answered.is_none());
    let mut chat = Card { ask: Some(ask), ..Card::default() };
    assert!(answer_from_hub(&mut chat, &Kept(Mutex::default(), true), "c", "ask-00000001", true, Some(30.0), 0).is_err());
    assert!(chat.answered.is_none(), "the card still waits");
}

#[test]
fn rules_are_saved_in_the_settings_file_and_the_rest_stays() {
    let folder = std::env::temp_dir().join(format!("kesher-rules-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    let file = folder.join("config.json");
    let rules = StoredRules::new(Arc::new(SettingsStore::new(&folder, None)));
    assert!(rules.list().is_empty());
    let rule = parse(r#"{"tool":"write_file","scope":"conversation","conversationId":"c","createdAt":"2026-01-01T00:00:00.000Z","until":"2999-01-01T00:00:00.000Z","target":"folder:src","command":"x"}"#);
    rules.change(&|old| with_always(old, &rule, 0)).unwrap();
    assert_eq!(Value::Arr(rules.list()).write(), Value::Arr(vec![rule.clone()]).write(), "every member is kept");
    let saved = fs::read_to_string(&file).unwrap();
    // A rule the schema refuses is not written.
    let bad = parse(r#"{"tool":"write_file","scope":"all"}"#);
    assert!(rules.change(&|old| with_always(old, &bad, 0)).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), saved);
    let _ = fs::remove_dir_all(&folder);
}
