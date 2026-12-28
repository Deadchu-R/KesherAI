//! DH5.3: the phone notifications do what the TypeScript does (tools/identity/fixtures/phone-push.ts writes the
//! fixture; made-up data and test keys only).

mod golden;
mod same;

use std::sync::atomic::{AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use kesher_core::hub::{from_b64url, to_b64url};
use kesher_core::json::Value;
use kesher_core::phone_push as p;
use same::{flag, list, num, object, s, strings, text};

#[derive(Default)]
struct Shared {
    devices: Mutex<Vec<p::Device>>,
    seen: Mutex<Vec<(String, Vec<Value>)>>,
    saved: Mutex<Vec<Value>>,
    /// 0: the POST fails.
    status: AtomicU16,
    acks: Mutex<Vec<String>>,
    streams: AtomicU64,
    push: OnceLock<Weak<p::PhonePush<Fake>>>,
}

impl Shared {
    fn see(&self, device: &str, entry: Value) {
        let mut seen = self.seen.lock().unwrap();
        seen.iter_mut().find(|(id, _)| id == device).expect("a device").1.push(entry);
    }
}

struct Fake(Arc<Shared>, f64);

impl p::Host for Fake {
    fn devices(&self) -> Vec<p::Device> {
        self.0.devices.lock().unwrap().clone()
    }
    fn drop_push(&self, device: &str) {
        let mut devices = self.0.devices.lock().unwrap();
        devices.iter_mut().filter(|d| d.id == device).for_each(|d| d.push = None);
        let left = devices.iter().filter(|d| d.push.is_some()).map(|d| s(&d.id)).collect();
        self.0.saved.lock().unwrap().push(Value::Arr(left));
    }
    fn post(&self, endpoint: &str, headers: &[(&str, &str)], body: &[u8]) -> Option<u16> {
        assert!(body.len() > 103);
        let headers = object(headers.iter().map(|(k, v)| (*k, s(v))).collect());
        let device = endpoint.rsplit('/').next().unwrap();
        self.0.see(device, object(vec![("post", s(endpoint)), ("headers", headers), ("redirect", s("manual"))]));
        Some(self.0.status.load(Ordering::SeqCst)).filter(|status| *status != 0)
    }
    fn now_ms(&self) -> f64 {
        self.1
    }
}

struct Line {
    shared: Arc<Shared>,
    device: String,
    number: u64,
}

impl p::Stream for Line {
    fn write(&self, text: &str) {
        self.shared.see(&self.device, object(vec![("stream", Value::number(self.number as f64)), ("text", s(text))]));
        if let Some(rest) = text.strip_prefix("data: ") {
            let seq = Value::parse(rest.trim_end()).and_then(|m| m.get("seq").and_then(Value::as_f64)).expect("seq") as u64;
            let push = self.shared.push.get().and_then(Weak::upgrade).expect("a push");
            for from in self.shared.acks.lock().unwrap().iter() {
                push.ack(seq, from);
            }
        }
    }
    fn end(&self) {
        self.shared.see(&self.device, object(vec![("stream", Value::number(self.number as f64)), ("end", Value::Bool(true))]));
    }
}

fn delivery(input: &Value) -> Value {
    let keys = input.get("keys").expect("keys");
    let shared = Arc::new(Shared::default());
    let mut opened: Vec<(String, u64)> = Vec::new();
    for entry in list(input, "devices") {
        let Value::Arr(pair) = entry else { panic!("a pair") };
        let id = pair[0].as_str().unwrap().to_string();
        let push = (pair[1] == Value::Bool(true)).then(|| p::Push {
            endpoint: format!("https://push.example.com/{id}"),
            p256dh: text(keys, "p256dh").to_string(),
            auth: text(keys, "auth").to_string(),
        });
        shared.seen.lock().unwrap().push((id.clone(), Vec::new()));
        shared.devices.lock().unwrap().push(p::Device { name: format!("Phone {id}"), id, push });
    }
    let push = Arc::new(p::PhonePush::new(Fake(shared.clone(), num(input, "now")), 30));
    let _ = shared.push.set(Arc::downgrade(&push));
    let mut out = Vec::new();
    for op in list(input, "ops") {
        if let Some(device) = op.get("attach").and_then(Value::as_str) {
            let number = shared.streams.fetch_add(1, Ordering::SeqCst) + 1;
            let line = Arc::new(Line { shared: shared.clone(), device: device.to_string(), number });
            opened.push((device.to_string(), push.attach(device, line)));
        } else if let Some(number) = op.get("closed").and_then(Value::as_f64) {
            let (device, handle) = &opened[number as usize - 1];
            push.closed(device, *handle);
        } else if let Some(device) = op.get("hello").and_then(Value::as_str) {
            push.hello(device, op.get("info").expect("info"));
        } else if flag(op, "ping") {
            push.ping();
        } else if flag(op, "close") {
            push.close();
        } else {
            shared.status.store(op.get("status").and_then(Value::as_f64).unwrap_or(0.0) as u16, Ordering::SeqCst);
            *shared.acks.lock().unwrap() = if op.get("acks").is_some() { strings(op, "acks") } else { Vec::new() };
            out.push(object(vec![("delivered", Value::Bool(push.deliver(op.get("deliver").expect("deliver"))))]));
        }
        let devices = shared.devices.lock().unwrap().clone();
        let status = devices.iter().map(|d| {
            let (live, has) = push.status(&d.id);
            object(vec![("live", Value::Bool(live)), ("push", Value::Bool(has))])
        }).collect();
        out.push(object(vec![("receivers", Value::Bool(push.has_receivers())), ("phones", Value::Arr(push.phones())), ("status", Value::Arr(status))]));
    }
    push.close();
    let seen = Value::Obj(shared.seen.lock().unwrap().iter().map(|(id, log)| (id.clone(), Value::Arr(log.clone()))).collect());
    let saved = Value::Arr(shared.saved.lock().unwrap().clone());
    object(vec![("out", Value::Arr(out)), ("seen", seen), ("saved", saved)])
}

#[test]
fn the_phone_notifications_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("phone-push") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "private" => Value::Bool(p::private_address(input.as_str().expect("an address"))),
            "endpoint" => {
                let names = input.get("names").expect("names");
                let resolve = |host: &str| names.get(host).map(|_| strings(names, host));
                p::check_endpoint(text(input, "endpoint"), &resolve).map_or(Value::Null, s)
            }
            "message" => p::phone_message(input.get("n").expect("n"), num(input, "now")),
            "encrypt" => {
                let server = from_b64url(text(input, "server")).unwrap();
                let salt = from_b64url(text(input, "salt")).unwrap().try_into().unwrap();
                let body = p::web_push_encrypt(text(input, "plain").as_bytes(), text(input, "p256dh"), text(input, "auth"), Some((&server, salt)));
                Value::Str(to_b64url(&body.expect("sealed")))
            }
            "push" => delivery(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 100, "{checked}");
}

#[test]
fn every_written_form_of_a_private_address_is_refused() {
    for ip in ["::ffff:7f00:1", "::FFFF:c0a8:101", "0:0:0:0:0:0:0:1", "0:0:0:0:0:ffff:0a00:0001", "fe80::1%eth0"] {
        assert!(p::private_address(ip), "{ip}");
    }
    let resolve = |_: &str| -> Option<Vec<String>> { panic!("an address is not looked up") };
    for endpoint in ["https://[::ffff:127.0.0.1]/a", "https://[::ffff:c0a8:101]/a", "https://2130706433/a", "https://0x7f.1/a"] {
        assert!(p::check_endpoint(endpoint, &resolve).is_some(), "{endpoint}");
    }
}

#[test]
fn keys_that_are_not_a_phones_are_refused() {
    for (key, auth) in [("", ""), ("AAAA", "AAAAAAAAAAAAAAAAAAAAAA")] {
        assert!(p::web_push_encrypt(b"x", key, auth, None).is_err());
    }
}
