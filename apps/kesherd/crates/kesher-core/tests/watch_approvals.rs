//! DH2.2: what a paired watch is shown and may answer, and who is refused, as the TypeScript recorded it
//! (tools/identity/fixtures/watch-approvals.ts writes `watch-approvals.jsonl`; made-up data only).

use kesher_core::appauth::app_auth::{AuthRequest, AuthState};
use kesher_core::appauth::device_keys::DeviceKeys;
use kesher_core::appauth::guards::Headers;
use kesher_core::appauth::pairing::{Pairing, PairingHost};
use kesher_core::appauth::watch_approvals::{Pending, WatchApprovals};
use kesher_core::appauth::watch_tokens::WatchTokens;
use kesher_core::hash::sha256;
use kesher_core::json::Value;

const T0: u64 = 1_798_459_200_000;
const TOKEN: &str = "made-up-shared-token";
const KEYS: [(&str, &str); 5] = [
    ("watch", "kw_made-up-watch-key-0000000000000000000000000"),
    ("wrong", "kw_made-up-wrong-key-0000000000000000000000000"),
    ("guest", "kd_made-up-guest-key"),
    ("connector", "kd_made-up-connector-key"),
    ("phone", "kd_made-up-phone-key"),
];

fn key(name: &str) -> &'static str {
    KEYS.iter().find(|(n, _)| *n == name).expect("a known key").1
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    match v.get(k) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

struct Chats {
    line: Value,
    block: bool,
    answered: Vec<(String, String, bool)>,
}

impl Chats {
    fn waiting(&self, request_id: &str) -> Option<&Value> {
        items(&self.line, "waiting").iter().find(|w| w.get("event").is_some_and(|e| text(e, "requestId") == request_id))
    }
}

impl WatchApprovals for Chats {
    fn pending(&self) -> Vec<Pending> {
        items(&self.line, "waiting")
            .iter()
            .map(|w| {
                let event = w.get("event").expect("the step");
                Pending {
                    conversation_id: text(w, "conversationId").into(),
                    title: text(w, "title").into(),
                    request_id: text(event, "requestId").into(),
                    tool: text(event, "name").into(),
                    reason: text(event, "reason").into(),
                    why: items(w, "why").iter().filter_map(Value::as_str).map(Into::into).collect(),
                    at: text(&self.line, "at").into(),
                }
            })
            .collect()
    }
    fn is_control(&self, request_id: &str) -> bool {
        self.waiting(request_id).is_some_and(|w| w.get("control") == Some(&Value::Bool(true)))
    }
    fn live_step(&self, _: &str, request_id: &str) -> Option<Value> {
        self.waiting(request_id).and_then(|w| w.get("event")).cloned()
    }
    fn blocks_high_risk(&self) -> bool {
        self.block
    }
    fn answer(&mut self, conversation_id: &str, request_id: &str, allow: bool) -> bool {
        self.answered.push((conversation_id.into(), request_id.into(), allow));
        request_id != "request-gone"
    }
}

impl PairingHost for Chats {
    fn computer(&self) -> String {
        "example".into()
    }
    fn save_devices(&mut self, _: &DeviceKeys) {}
    fn save_watches(&mut self, _: &str) {}
}

fn pairing() -> Pairing {
    let device = |name: &str, scope: Option<&str>| {
        let mut record = vec![("id".to_string(), Value::text(name)), ("name".to_string(), Value::text(name)), ("hash".to_string(), Value::text(sha256(key(name).as_bytes())))];
        if let Some(scope) = scope {
            record.push(("scope".into(), Value::text(scope)));
        }
        Value::Obj(record)
    };
    let watch = format!(r#"[{{"id":"w1","name":"Watch","hash":"{}","createdAt":{T0},"lastUsed":{T0}}}]"#, sha256(key("watch").as_bytes()));
    let mut pairing = Pairing::default();
    (pairing.enabled, pairing.port, pairing.watches) = (true, 7423, WatchTokens::opened(Some(&watch)));
    pairing.auth = AuthState { token: Some(TOKEN.into()), ..AuthState::default() };
    pairing.devices.list = vec![device("guest", Some("project:example:edit")), device("connector", Some("mcp")), device("phone", None)];
    pairing
}

#[test]
fn a_watch_sees_and_answers_as_recorded_and_others_are_refused() {
    let file = include_str!("fixtures/watch-approvals.jsonl");
    let mut played = 0;
    for line in file.lines() {
        let line = Value::parse(line).expect("a line");
        let mut pairing = pairing();
        let mut chats = Chats { block: line.get("blockHighRisk") == Some(&Value::Bool(true)), line: line.clone(), answered: Vec::new() };
        for step in items(&line, "steps") {
            if step.get("remove").is_some() {
                assert!(pairing.watches.revoke("w1"));
                continue;
            }
            let why = text(step, "why");
            let mut headers = vec![("host".to_string(), "pc:7423".to_string())];
            if step.get("key").is_some() {
                headers.push(("authorization".to_string(), format!("Bearer {}", key(text(step, "key")))));
            }
            let before = chats.answered.len();
            let request = AuthRequest { method: text(step, "method"), url: text(step, "url"), ip: text(step, "from"), headers: Headers(&headers), now: T0 };
            let (status, reply) = pairing.handle(request, None, &mut chats).expect(why);
            assert_eq!(Some(f64::from(status)), step.get("status").and_then(Value::as_f64), "{why}: {}", reply.write());
            assert_eq!(reply.write(), step.get("reply").expect("a reply").write(), "{why}");
            let answered = chats.answered.get(before).map(|(chat, ask, allow)| {
                let decision = if *allow { "allow" } else { "deny" };
                format!(r#"{{"conversationId":"{chat}","requestId":"{ask}","decision":"{decision}"}}"#)
            });
            assert_eq!(answered, step.get("answered").map(Value::write), "{why}");
            // Nothing is answered by a request that was refused.
            if status == 401 || status == 403 || status == 429 || status == 404 {
                assert_eq!(chats.answered.len(), before, "{why}");
            }
            played += 1;
        }
    }
    assert_eq!(played, 60);
}
