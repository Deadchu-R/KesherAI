//! Notifications of the KesherAI phone app (packages/core/src/phone-push.ts): the message made of a note, the check of a
//! UnifiedPush address, the Web Push encryption (RFC 8291) and the delivery (live stream first, else the push address).
//! The host keeps the streams, the devices and does the POST. Library only: the app still sends every note.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use aws_lc_rs::{aead, agreement, hkdf, rand};
use kesher_base::js::{head, len};

use crate::engines::js::truthy;
use crate::hub::from_b64url;
use crate::json::Value;
use crate::net::{address, url::Url};
use crate::watch_card::watch_card_of;

/// How long a live phone has to confirm a message (`ACK_MS`).
pub const ACK_MS: u64 = 8000;
/// How often the open streams get a ping ([`PhonePush::ping`]).
pub const PING_MS: u64 = 20_000;
/// The longest one POST to a push server may take.
pub const POST_TIMEOUT_MS: u64 = 15_000;
/// The largest message before encryption (`MAX_PLAIN`).
const MAX_PLAIN: usize = 3900;
/// The headers of a phone's live stream.
pub const STREAM_HEADERS: [(&str, &str); 4] =
    [("content-type", "text/event-stream"), ("cache-control", "no-store"), ("connection", "keep-alive"), ("x-accel-buffering", "no")];

const BAD_KEYS: &str = "The phone's push keys are not valid.";
const NOT_WEB: &str = "The push address is not a web address.";
const NOT_HTTPS: &str = "The push address must be https, without a user name, up to 1000 characters.";
const NOT_FOUND: &str = "The push server's name could not be found.";
const PRIVATE: &str = "The push server is on a private network; KesherAI only sends to public push servers.";

/// `privateAddress`: this computer, the home network, another private range, multicast or reserved. Every written form
/// of an address counts, a mapped IPv4 address included.
pub fn private_address(ip: &str) -> bool {
    let lower = ip.to_ascii_lowercase();
    if address::private_address(&lower) {
        return true;
    }
    let bare = lower.split_once('%').map_or(lower.as_str(), |(a, _)| a);
    match bare.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.octets()[0] >= 224,
        Ok(IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => private_address(&v4.to_string()),
            None => v6.segments()[0] >= 0xff00 || address::private_address(&v6.to_string()),
        },
        Err(_) => ["fc", "fd", "fe8", "fe9", "fea", "feb", "ff"].iter().any(|p| lower.starts_with(p)),
    }
}

/// The message for an address [`Url::parse`] does not read, as `new URL` would tell the cases apart.
fn unread(endpoint: &str) -> &'static str {
    let Some((scheme, rest)) = endpoint.trim_matches(|c: char| c <= ' ').split_once(':') else { return NOT_WEB };
    let scheme = scheme.to_ascii_lowercase();
    if !scheme.starts_with(|c: char| c.is_ascii_alphabetic()) || !scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b)) {
        return NOT_WEB;
    }
    let authority = rest.trim_start_matches('/').split(['/', '?', '#']).next().unwrap_or_default();
    match scheme.as_str() {
        "https" | "http" if authority.contains('@') => NOT_HTTPS,
        "https" | "http" => NOT_WEB,
        _ => NOT_HTTPS,
    }
}

/// `checkEndpoint`: what is wrong with a UnifiedPush address, or nothing. `resolve` looks a name up.
pub fn check_endpoint(endpoint: &str, resolve: &dyn Fn(&str) -> Option<Vec<String>>) -> Option<&'static str> {
    let Some(url) = Url::parse(endpoint) else { return Some(unread(endpoint)) };
    if url.protocol != "https:" || len(endpoint) > 1000 {
        return Some(NOT_HTTPS);
    }
    let host = url.host.trim_start_matches('[').trim_end_matches(']');
    let ips = if host.parse::<IpAddr>().is_ok() { vec![host.to_string()] } else { resolve(host).unwrap_or_default() };
    if ips.is_empty() {
        return Some(NOT_FOUND);
    }
    ips.iter().any(|ip| private_address(ip)).then_some(PRIVATE)
}

/// `channelOfCategory`.
fn channel_of_category(id: &str) -> &'static str {
    match id {
        "approvals" | "tasks" | "reminders" => "waiting",
        "research" => "research",
        _ => "done",
    }
}

fn set(object: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = object {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

/// `phoneMessage`: what the phone shows for a note (a JSON value shaped like `Note`), cut to fit a push message. `now`
/// is what the watch card's time limit counts from.
pub fn phone_message(n: &Value, now: f64) -> Value {
    let text = |key: &str| n.get(key).and_then(Value::as_str);
    let is = |key: &str| n.get(key).is_some_and(truthy);
    let tagged = |tag: &str| matches!(n.get("tags"), Some(Value::Arr(tags)) if tags.iter().any(|t| t.as_str() == Some(tag)));
    let (title, path) = (text("title").unwrap_or(""), text("path"));
    let chat = path
        .and_then(|p| p.strip_prefix("#/c/"))
        .map(|rest| &rest[..rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(rest.len())])
        .filter(|c| !c.is_empty());
    let id = match text("ref").or(chat) {
        Some(id) => id.to_string(),
        None if path == Some("#/models") => "downloads".to_string(),
        None => format!("n-{}", head(title, 40)),
    };
    let kind = text("kind");
    let ch = if is("test") || tagged("raised_hand") || n.get("priority").and_then(Value::as_f64).unwrap_or(3.0) >= 4.0 {
        "waiting"
    } else if kind == Some("research") {
        "research"
    } else if kind == Some("code") {
        "code"
    } else if let Some(category) = text("category").filter(|c| !c.is_empty()) {
        channel_of_category(category)
    } else if tagged("inbox_tray") || path == Some("#/models") {
        "downloads"
    } else {
        "done"
    };
    let mut m = Value::Obj(Vec::new());
    set(&mut m, "t", Value::text("show"));
    set(&mut m, "id", Value::Str(id));
    set(&mut m, "ch", Value::text(ch));
    set(&mut m, "title", Value::text(head(title, 120)));
    set(&mut m, "body", Value::text(head(text("body").unwrap_or(""), 600)));
    set(&mut m, "path", Value::text(path.filter(|p| p.starts_with("#/")).unwrap_or("#/inbox")));
    let actions = n.get("actions").filter(|a| matches!(a, Value::Arr(items) if !items.is_empty()));
    if let Some(actions) = actions {
        set(&mut m, "actions", actions.clone());
    }
    if let Some(question) = text("question").filter(|q| !q.is_empty()) {
        set(&mut m, "q", Value::text(head(question, 120)));
    }
    if let Some(risk) = n.get("risk").filter(|r| truthy(r)) {
        set(&mut m, "risk", risk.clone());
    }
    if let Some(ttl) = n.get("ttl").filter(|t| truthy(t) && actions.is_some()) {
        set(&mut m, "ttl", ttl.clone());
    }
    let probe_like = |p: &&str| (1..=64).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if let Some(probe) = text("probe").filter(probe_like) {
        set(&mut m, "probe", Value::text(probe));
    }
    if let Some(progress) = n.get("progress").filter(|p| truthy(p)) {
        let whole = |key: &str| Value::number((progress.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN) + 0.5).floor().max(0.0));
        set(&mut m, "pg", Value::Obj(vec![("v".into(), whole("v")), ("max".into(), whole("max"))]));
    }
    if let Some(card) = watch_card_of(&m, now) {
        set(&mut m, "wear", card);
    }
    while m.write().len() > MAX_PLAIN {
        let body = m.get("body").and_then(Value::as_str).unwrap_or("");
        if body.is_empty() {
            break;
        }
        let shorter = head(body, len(body) / 2).to_string();
        set(&mut m, "body", Value::Str(shorter));
    }
    m
}

struct Length(usize);

impl hkdf::KeyType for Length {
    fn len(&self) -> usize {
        self.0
    }
}

/// `hkdfSync("sha256", …)`.
fn derive(secret: &[u8], salt: &[u8], info: &[u8], out: &mut [u8]) -> Result<(), &'static str> {
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, salt).extract(secret);
    let info = [info];
    prk.expand(&info, Length(out.len())).and_then(|okm| okm.fill(out)).map_err(|_| BAD_KEYS)
}

/// `webPushEncrypt`: one message for a phone (RFC 8291, aes128gcm, one record). `fixed` (the server's private key and
/// the salt) is for tests only; without it both are new each time.
///
/// # Errors
/// The phone's keys are not an uncompressed P-256 point and 16 bytes.
pub fn web_push_encrypt(plain: &[u8], p256dh: &str, auth: &str, fixed: Option<(&[u8], [u8; 16])>) -> Result<Vec<u8>, String> {
    let phone = from_b64url(p256dh).filter(|k| k.len() == 65 && k[0] == 4).ok_or(BAD_KEYS)?;
    let secret = from_b64url(auth).filter(|a| a.len() == 16).ok_or(BAD_KEYS)?;
    let private = match fixed {
        Some((bytes, _)) => agreement::PrivateKey::from_private_key(&agreement::ECDH_P256, bytes).map_err(|_| BAD_KEYS),
        None => agreement::PrivateKey::generate(&agreement::ECDH_P256).map_err(|_| BAD_KEYS),
    }?;
    let salt = match fixed {
        Some((_, salt)) => salt,
        None => {
            let mut salt = [0; 16];
            rand::fill(&mut salt).map_err(|_| "no random bytes")?;
            salt
        }
    };
    let server = private.compute_public_key().map_err(|_| BAD_KEYS)?;
    let other = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, phone.as_slice());
    let mut input = [0; 32];
    agreement::agree(&private, other, BAD_KEYS, |shared| {
        let info = [b"WebPush: info\0".as_slice(), &phone, server.as_ref()].concat();
        derive(shared, &secret, &info, &mut input)
    })?;
    let (mut cek, mut nonce) = ([0; 16], [0; 12]);
    derive(&input, &salt, b"Content-Encoding: aes128gcm\0", &mut cek)?;
    derive(&input, &salt, b"Content-Encoding: nonce\0", &mut nonce)?;
    let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &cek).map_err(|_| BAD_KEYS)?);
    let mut body = [plain, &[2]].concat();
    key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::empty(), &mut body).map_err(|_| BAD_KEYS)?;
    let point = server.as_ref();
    let id_length = [u8::try_from(point.len()).map_err(|_| BAD_KEYS)?];
    Ok([&salt[..], &4096u32.to_be_bytes(), &id_length, point, &body].concat())
}

/// One open live connection of a phone.
pub trait Stream: Send + Sync {
    /// Writes an event.
    fn write(&self, text: &str);
    /// Closes the connection.
    fn end(&self);
}

/// A phone's UnifiedPush address and Web Push keys.
#[derive(Debug, Clone)]
pub struct Push {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

/// One paired device.
#[derive(Debug, Clone)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub push: Option<Push>,
}

/// What the delivery asks of its host.
pub trait Host: Send + Sync {
    /// The paired devices now (a removed device gets nothing).
    fn devices(&self) -> Vec<Device>;
    /// Drops a push address that stopped working, and saves.
    fn drop_push(&self, device: &str);
    /// One POST: to public addresses only, no redirect followed, at most [`POST_TIMEOUT_MS`]. The status, or nothing
    /// when it failed.
    fn post(&self, endpoint: &str, headers: &[(&str, &str)], body: &[u8]) -> Option<u16>;
    /// The time now, ms since 1970.
    fn now_ms(&self) -> f64;
}

/// A stream with its number.
type Numbered = (u64, Arc<dyn Stream>);

#[derive(Default)]
struct State {
    /// By device id, oldest first.
    live: HashMap<String, Vec<Numbered>>,
    /// What each phone app last said about itself.
    said: HashMap<String, Vec<(String, Value)>>,
    seq: u64,
    stream: u64,
    /// By message number: the device it went to and whether it confirmed.
    waiting: HashMap<u64, (String, bool)>,
}

/// The phone apps that can be reached, and how.
pub struct PhonePush<H: Host> {
    host: H,
    ack: Duration,
    state: Mutex<State>,
    acked: Condvar,
}

impl<H: Host> PhonePush<H> {
    /// `ack_ms` is how long a live phone has to confirm ([`ACK_MS`]).
    pub fn new(host: H, ack_ms: u64) -> Self {
        PhonePush { host, ack: Duration::from_millis(ack_ms), state: Mutex::default(), acked: Condvar::new() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn streams(&self) -> Vec<Arc<dyn Stream>> {
        self.state().live.values().flatten().map(|(_, s)| s.clone()).collect()
    }

    /// `attach`: keeps a phone's stream, at most 3 per phone (the oldest goes). The number is for [`PhonePush::closed`].
    pub fn attach(&self, device: &str, stream: Arc<dyn Stream>) -> u64 {
        stream.write(": connected\n\n");
        let (number, oldest) = {
            let mut state = self.state();
            state.stream += 1;
            let number = state.stream;
            let set = state.live.entry(device.to_string()).or_default();
            let oldest = (set.len() >= 3).then(|| set.remove(0).1);
            set.push((number, stream));
            (number, oldest)
        };
        if let Some(oldest) = oldest {
            oldest.end();
        }
        number
    }

    /// A stream closed.
    pub fn closed(&self, device: &str, number: u64) {
        let mut state = self.state();
        if let Some(set) = state.live.get_mut(device) {
            set.retain(|(n, _)| *n != number);
            if set.is_empty() {
                state.live.remove(device);
            }
        }
    }

    /// Keeps the streams open; the host calls it every [`PING_MS`].
    pub fn ping(&self) {
        self.streams().iter().for_each(|s| s.write(": ping\n\n"));
    }

    /// `hello`: what the phone app said about itself (`plugin`, `permission`, `live`, `error`).
    pub fn hello(&self, device: &str, info: &Value) {
        let now = self.host.now_ms();
        let mut said = vec![("at".to_string(), Value::Str(crate::local_time::iso(now)))];
        for key in ["plugin", "permission", "live"] {
            if let Some(value) = info.get(key) {
                said.push((key.to_string(), value.clone()));
            }
        }
        if let Some(error) = info.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()) {
            said.push(("error".to_string(), Value::text(head(error, 200))));
        }
        self.state().said.insert(device.to_string(), said);
    }

    /// `phones`: every paired phone app that has reported.
    pub fn phones(&self) -> Vec<Value> {
        let devices = self.host.devices();
        let state = self.state();
        devices
            .into_iter()
            .filter_map(|d| {
                let said = state.said.get(&d.id)?;
                let mut members = vec![
                    ("id".to_string(), Value::text(d.id.as_str())),
                    ("name".to_string(), Value::Str(d.name)),
                    ("connected".to_string(), Value::Bool(state.live.contains_key(&d.id))),
                    ("push".to_string(), Value::Bool(d.push.is_some())),
                ];
                members.extend(said.iter().cloned());
                Some(Value::Obj(members))
            })
            .collect()
    }

    /// `hasReceivers`.
    pub fn has_receivers(&self) -> bool {
        let devices = self.host.devices();
        let state = self.state();
        devices.iter().any(|d| state.live.contains_key(&d.id) || d.push.is_some())
    }

    /// `status`: whether a device is connected, and whether it has a push address.
    pub fn status(&self, device: &str) -> (bool, bool) {
        let push = self.host.devices().iter().any(|d| d.id == device && d.push.is_some());
        (self.state().live.contains_key(device), push)
    }

    /// `deliver`: live if connected and confirmed, else through the push address. True when one phone got it.
    pub fn deliver(&self, m: &Value) -> bool {
        let plain = m.write();
        // Every live phone is written to first, in order; then the waits and the POSTs run side by side.
        let sent: Vec<(Device, Option<(u64, Instant)>)> = self
            .host
            .devices()
            .into_iter()
            .map(|d| {
                let (streams, seq) = {
                    let mut state = self.state();
                    let streams: Vec<Arc<dyn Stream>> = state.live.get(&d.id).map_or_else(Vec::new, |set| set.iter().map(|(_, s)| s.clone()).collect());
                    if streams.is_empty() {
                        return (d, None);
                    }
                    state.seq += 1;
                    let seq = state.seq;
                    state.waiting.insert(seq, (d.id.clone(), false));
                    (streams, seq)
                };
                let deadline = Instant::now() + self.ack;
                let mut numbered = m.clone();
                set(&mut numbered, "seq", Value::number(seq as f64));
                let event = format!("data: {}\n\n", numbered.write());
                streams.iter().for_each(|s| s.write(&event));
                (d, Some((seq, deadline)))
            })
            .collect();
        std::thread::scope(|scope| {
            let each: Vec<_> = sent.iter().map(|(d, live)| scope.spawn(|| live.is_some_and(|(seq, deadline)| self.confirmed(seq, deadline)) || self.pushed(d, m, plain.as_bytes()))).collect();
            // Every thread is joined by the scope, also the ones after the first that got through.
            each.into_iter().any(|t| t.join().unwrap_or(false))
        })
    }

    fn confirmed(&self, seq: u64, deadline: Instant) -> bool {
        let mut state = self.state();
        loop {
            let done = state.waiting.get(&seq).is_some_and(|(_, done)| *done);
            let left = deadline.saturating_duration_since(Instant::now());
            if done || left.is_zero() {
                state.waiting.remove(&seq);
                return done;
            }
            state = self.acked.wait_timeout(state, left).unwrap_or_else(PoisonError::into_inner).0;
        }
    }

    fn pushed(&self, device: &Device, m: &Value, plain: &[u8]) -> bool {
        let Some(push) = &device.push else { return false };
        let Ok(body) = web_push_encrypt(plain, &push.p256dh, &push.auth, None) else { return false };
        let is = |key: &str, value: &str| m.get(key).and_then(Value::as_str) == Some(value);
        let headers = [
            ("content-encoding", "aes128gcm"),
            ("content-type", "application/octet-stream"),
            ("ttl", if is("t", "show") { "86400" } else { "3600" }),
            ("urgency", if is("ch", "waiting") { "high" } else { "normal" }),
        ];
        let Some(status) = self.host.post(&push.endpoint, &headers, &body) else { return false };
        if status == 404 || status == 410 {
            self.host.drop_push(&device.id);
        }
        (200..300).contains(&status)
    }

    /// `ack`: only the device the message went to counts.
    pub fn ack(&self, seq: u64, device: &str) {
        if let Some(waiting) = self.state().waiting.get_mut(&seq).filter(|(d, _)| d == device) {
            waiting.1 = true;
            self.acked.notify_all();
        }
    }

    /// Ends every stream.
    pub fn close(&self) {
        let streams = self.streams();
        self.state().live.clear();
        streams.iter().for_each(|s| s.end());
    }
}
