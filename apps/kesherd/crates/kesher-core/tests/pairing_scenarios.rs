//! DH2.2: phones and watches pair, or are refused, as the TypeScript recorded them (tools/identity/fixtures/pairing.ts
//! writes `pairing.jsonl`; made-up data only). Its script is played again: what is new in every run (ids, codes, keys)
//! gets the same names in the order it first appears, and each answer is compared as written.

mod golden;
mod same;

use kesher_core::appauth::app_auth::AuthRequest;
use kesher_core::appauth::device_keys::DeviceKeys;
use kesher_core::appauth::guards::Headers;
use kesher_core::appauth::pairing::{Pairing, PairingHost};
use kesher_core::appauth::watch_approvals::{Pending, WatchApprovals};
use kesher_core::appauth::watch_tokens::{WatchTokens, PAIR_CODE_MS, WATCH_IDLE_DAYS};
use kesher_core::json::Value;
use same::{object, s, text};

const T0: u64 = 1_798_459_200_000;
const PC: &str = "127.0.0.1";

#[derive(Default)]
struct Host {
    device_saves: usize,
    watch_list: String,
}

impl PairingHost for Host {
    fn computer(&self) -> String {
        "example".into()
    }
    fn save_devices(&mut self, _: &DeviceKeys) {
        self.device_saves += 1;
    }
    fn save_watches(&mut self, list: &str) {
        self.watch_list = list.into();
    }
}

/// The recording has no chat that waits.
impl WatchApprovals for Host {
    fn pending(&self) -> Vec<Pending> {
        Vec::new()
    }
    fn is_control(&self, _: &str) -> bool {
        false
    }
    fn live_step(&self, _: &str, _: &str) -> Option<Value> {
        None
    }
    fn blocks_high_risk(&self) -> bool {
        false
    }
    fn answer(&mut self, _: &str, _: &str, _: bool) -> bool {
        false
    }
}

/// The names given to what is new in each run.
#[derive(Default)]
struct Names(Vec<(String, String)>);

impl Names {
    fn name(&mut self, kind: &str, value: &str) -> String {
        if let Some((name, _)) = self.0.iter().find(|(n, v)| v == value && n.starts_with(kind)) {
            return name.clone();
        }
        let next = self.0.iter().filter(|(n, _)| n.strip_prefix(kind).is_some_and(|r| r.bytes().all(|b| b.is_ascii_digit()))).count() + 1;
        self.0.push((format!("{kind}{next}"), value.into()));
        format!("{kind}{next}")
    }

    /// Puts the real values back where the recording has their names.
    fn fill(&self, text: &str) -> String {
        let mut names: Vec<&(String, String)> = self.0.iter().collect();
        names.sort_by_key(|(n, _)| std::cmp::Reverse(n.len()));
        names.iter().fold(text.to_string(), |t, (n, v)| t.replace(n, v))
    }

    fn clean(&mut self, v: &Value, key: &str) -> Value {
        match v {
            Value::Arr(items) => Value::Arr(items.iter().map(|i| self.clean(i, "")).collect()),
            Value::Obj(members) => Value::Obj(members.iter().map(|(k, x)| (k.clone(), self.clean(x, k))).collect()),
            Value::Num(_) if ["at", "expiresAt", "createdAt", "lastUsed"].contains(&key) => s(&format!("T0+{}", v.as_f64().unwrap() as i64 - T0 as i64)),
            Value::Str(text) => match key {
                "id" => s(&self.name("ID", text)),
                "code" if text.bytes().all(|b| b.is_ascii_digit()) => s(&self.name(&format!("CODE{}_", text.len()), text)),
                "token" if text.starts_with("kd_") || text.starts_with("kw_") => s(&self.name(&format!("{}KEY", &text[..3]), text)),
                "qr" => self.clean(&Value::parse(text).expect("the QR's JSON"), ""),
                _ => v.clone(),
            },
            _ => v.clone(),
        }
    }
}

struct Run {
    pairing: Pairing,
    host: Host,
    names: Names,
}

impl Run {
    fn new() -> Run {
        let mut pairing = Pairing::default();
        (pairing.enabled, pairing.auth.token, pairing.port) = (true, Some("made-up-shared-token-0001".into()), 7423);
        Run { pairing, host: Host::default(), names: Names::default() }
    }

    fn send(&mut self, now: u64, method: &str, url: &str, from: &str, headers: &[(String, String)], body: Option<&Value>) -> (u16, Value) {
        let host = if from == PC { "localhost:7423" } else { "pc:7423" };
        let mut all = vec![("host".to_string(), host.to_string())];
        all.extend(headers.iter().cloned());
        let req = AuthRequest { method, url, ip: from, headers: Headers(&all), now };
        self.pairing.handle(req, body, &mut self.host).expect("a pairing route")
    }

    /// What the generator does between two steps.
    fn before(&mut self, why: &str, now: u64) {
        match why {
            "a revoked key" => {
                let id = self.pairing.devices.list[0].get("id").and_then(Value::as_str).expect("an id").to_string();
                assert!(self.pairing.devices.revoke(&id, now).is_some());
            }
            "remote access off" | "no code with remote access off" => self.pairing.enabled = false,
            "revoke all" => {
                for i in 1..=11 {
                    let at = T0 + i * 1000;
                    let (code, _) = self.pairing.watches.start_pairing(at);
                    assert!(self.pairing.watches.redeem(&code, &format!("watch {i}"), at).is_some());
                }
            }
            _ => {}
        }
    }

    /// The step as this run makes it.
    fn step(&mut self, step: &Value) -> Value {
        let (why, method, url) = (text(step, "why"), text(step, "method"), text(step, "url"));
        let now = T0 + step.get("t").and_then(Value::as_f64).expect("t") as u64;
        let from = step.get("from").and_then(Value::as_str);
        self.before(why, now);
        let filled = |names: &Names, v: &Value| Value::parse(&names.fill(&v.write())).expect("filled JSON");
        let mut body = step.get("body").map(|b| filled(&self.names, b));
        let guess = from.is_none();
        if guess {
            // The open code with its last digit changed.
            let open = &self.names.0.iter().rfind(|(n, _)| n.starts_with("CODE8_")).expect("a code").1;
            let last = (open.as_bytes()[7] - b'0' + 1) % 10;
            body = Some(object(vec![("code", s(&format!("{}{last}", &open[..7])))]));
        }
        let headers: Vec<(String, String)> = match step.get("headers").map(|h| filled(&self.names, h)) {
            Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a header").into())).collect(),
            _ => Vec::new(),
        };
        let real_url = self.names.fill(url);
        let (status, reply) = self.send(now, method, &real_url, from.unwrap_or("192.168.1.20"), &headers, body.as_ref());
        let reply = if guess { reply } else { self.names.clean(&reply, "") };
        let made = step_members(step).into_iter().map(|(k, v)| match k.as_str() {
            "status" => (k, Value::number(f64::from(status))),
            "reply" => (k, reply.clone()),
            _ => (k, v),
        });
        Value::Obj(made.collect())
    }
}

fn step_members(step: &Value) -> Vec<(String, Value)> {
    let Value::Obj(members) = step else { panic!("a step") };
    members.clone()
}

#[test]
fn phones_and_watches_pair_or_are_refused_as_recorded() {
    assert_eq!(PAIR_CODE_MS, 300_000);
    assert_eq!(WATCH_IDLE_DAYS, 30);
    let parts = golden::cases("pairing");
    assert_eq!(parts.len(), 2);
    let mut steps = 0;
    for (_, part) in &parts {
        let mut run = Run::new();
        let Some(Value::Arr(list)) = part.get("steps") else { panic!("steps") };
        for step in list {
            assert_eq!(run.step(step).write(), step.write(), "{}", text(step, "why"));
            steps += 1;
        }
        match text(part, "part") {
            "phones" => {
                let names: Vec<Value> = run.pairing.devices.list.iter().map(|d| d.get("name").expect("a name").clone()).collect();
                assert_eq!(Value::Arr(names).write(), part.get("devices").expect("devices").write());
                assert_eq!(Some(run.pairing.devices.blocked.len() as f64), part.get("blockedAfter").and_then(Value::as_f64));
                assert!(run.host.device_saves > 0);
            }
            _ => {
                assert_eq!(Some(0.0), part.get("afterRevokeAll").and_then(Value::as_f64));
                assert_eq!(run.host.watch_list, "[]");
                kept_of_eleven(part);
            }
        }
    }
    assert!(steps > 70, "{steps}");
}

#[test]
fn the_hooks_settings_hold_for_paired_devices() {
    let mut run = Run::new();
    (run.pairing.auth.devices_only, run.pairing.auth.idle_days) = (true, 30.0);
    let key = run.pairing.devices.issue("Phone", None, None, T0);
    let tunnel = [("cf-connecting-ip".to_string(), "203.0.113.7".to_string())];
    let bearer = |key: &str| vec![tunnel[0].clone(), ("authorization".to_string(), format!("Bearer {key}"))];
    let shared = run.send(T0, "GET", "/api/watch/devices", PC, &bearer("made-up-shared-token-0001"), None);
    assert_eq!(shared.0, 403, "{}", shared.1.write());
    assert_eq!(run.send(T0, "GET", "/api/watch/devices", PC, &bearer(&key), None).0, 200);
    let late = T0 + 31 * 86_400_000;
    assert_eq!(run.send(late, "GET", "/api/watch/devices", PC, &bearer(&key), None).0, 403);
}

/// At most ten watches: the one used longest ago makes room.
fn kept_of_eleven(part: &Value) {
    let mut watches = WatchTokens::default();
    for i in 1..=11 {
        let at = T0 + i * 1000;
        let (code, _) = watches.start_pairing(at);
        assert!(watches.redeem(&code, &format!("watch {i}"), at).is_some());
    }
    let kept: Vec<Value> = watches.views().iter().map(|w| w.get("name").expect("a name").clone()).collect();
    assert_eq!(Value::Arr(kept).write(), part.get("keptOfEleven").expect("kept").write());
    let again = WatchTokens::opened(Some(&watches.to_json()));
    assert_eq!(again.to_json(), watches.to_json());
    assert_eq!(WatchTokens::opened(Some("not a list")).to_json(), "[]");
}
