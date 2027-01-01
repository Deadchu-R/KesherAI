//! Pairing a phone and a watch (DH2.2): the routes of packages/core/src/routes/pair.ts and watch-pairing.ts behind the
//! app's auth hook, held to the recording `tests/fixtures/pairing.jsonl`. Library only: nothing serves them yet.
//!
//! Not here: answering an approval from a watch (`POST /api/watch/approvals/:conv/:request/:action`).
//!
//! Stricter than the TypeScript, on purpose: a watch key refused for its scope does not count as used, and a request
//! past its three minutes cannot be allowed even when the phone never asked again.
//! Change both sides together.

use super::app_auth::{decide, same, AuthRequest, AuthState, Caller, Decision};
use super::device_keys::DeviceKeys;
use super::guards::{client_address, is_local_request, read_path, Lockout};
use super::watch_tokens::WatchTokens;
use crate::chat_search::is_letter;
use crate::js_coerce;
use crate::json::Value;
use crate::protocol::form_decode;
use crate::websocket::base64;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use kesher_base::js;

/// How long a phone's request waits for the user.
const REQUEST_MS: u64 = 3 * 60_000;
/// At most this many requests wait at once.
const MAX_PENDING: usize = 3;
/// A device's or a watch's use is saved at most this often.
const SAVE_EVERY_MS: u64 = 60_000;

/// What pairing needs from the app around it.
pub trait PairingHost {
    /// This computer's name.
    fn computer(&self) -> String;
    /// Writes config.remote.devices and config.remote.blocked.
    fn save_devices(&mut self, keys: &DeviceKeys);
    /// Seals and writes the watches' list.
    fn save_watches(&mut self, list: &str);
    /// The waiting approvals as a watch sees them (short titles and risk, never a step's text).
    fn watch_approvals(&self) -> Vec<Value>;
}

fn random(out: &mut [u8]) {
    // Without the system's secure source no key or code may be made.
    SystemRandom::new().fill(out).expect("the system's random source");
}

/// A whole number under `limit`, every one as likely.
pub(crate) fn random_below(limit: u32) -> u32 {
    let fair = u32::MAX - u32::MAX % limit;
    loop {
        let mut bytes = [0u8; 4];
        random(&mut bytes);
        let n = u32::from_be_bytes(bytes);
        if n < fair {
            return n % limit;
        }
    }
}

/// `<prefix>` and 32 random bytes in base64url.
pub(super) fn random_key(prefix: &str) -> String {
    let mut bytes = [0u8; 32];
    random(&mut bytes);
    let text: String = base64(&bytes).chars().filter(|c| *c != '=').map(|c| match c {
        '+' => '-',
        '/' => '_',
        other => other,
    }).collect();
    format!("{prefix}{text}")
}

/// `randomUUID`.
pub(crate) fn random_uuid() -> String {
    let mut b = [0u8; 16];
    random(&mut b);
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

/// A device's name as kept: letters, digits and a few marks, at most 40; `empty` when nothing is left.
pub(super) fn clean_name(name: &str, empty: &str) -> String {
    let kept: String = name.chars().filter(|&c| is_letter(c) || " ._()-".contains(c)).collect();
    let kept = js::head(&kept, 40);
    if kept.is_empty() { empty.into() } else { kept.into() }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Pending,
    Allowed,
    Denied,
}

#[derive(Clone)]
struct Waiting {
    id: String,
    code: String,
    device: String,
    from: String,
    at: u64,
    state: State,
    delivered: bool,
}

/// The config's remote access, the paired devices and watches, and the requests waiting for the user.
#[derive(Default)]
pub struct Pairing {
    /// Remote access is on.
    pub enabled: bool,
    /// The auth hook's settings: the shared token, device keys only, the idle days, the access keys. The host's name,
    /// the devices and the watches are filled in for each request.
    pub auth: AuthState,
    /// The server's port.
    pub port: u16,
    /// The paired devices.
    pub devices: DeviceKeys,
    /// The paired watches.
    pub watches: WatchTokens,
    waiting: Vec<Waiting>,
    lockout: Lockout,
    devices_saved: u64,
    watches_saved: u64,
}

// Counts only: a waiting request's id fetches its key.
impl std::fmt::Debug for Pairing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Pairing {{ enabled: {}, devices: {}, waiting: {} }}", self.enabled, self.devices.list.len(), self.waiting.len())
    }
}

type Answer = (u16, Value);

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, message: &str) -> Answer {
    (status, object(vec![("error", Value::text(message))]))
}

fn ok() -> Answer {
    (200, object(vec![("ok", Value::Bool(true))]))
}

fn only_here() -> Answer {
    error(403, "Only available on this computer")
}

fn remote_off() -> Answer {
    error(409, "Remote access is off on this computer.")
}

/// Whether the request came through one of the public links.
fn public_link(req: &AuthRequest) -> bool {
    req.headers.get("cf-connecting-ip").is_some() || req.headers.get("tailscale-funnel-request").is_some()
}

/// `String(body[key] ?? ...)`.
fn given(body: Option<&Value>, key: &str) -> Option<String> {
    body.and_then(|b| b.get(key)).filter(|v| **v != Value::Null).map(js_coerce::string)
}

fn query_value(url: &str, name: &str) -> Option<String> {
    let query = url.split_once('?')?.1.split('#').next()?;
    let decode = |s: &str| form_decode(s).unwrap_or_else(|| s.to_string());
    let values: Vec<String> = query.split('&').map(|p| p.split_once('=').unwrap_or((p, ""))).filter(|(k, _)| decode(k) == name).map(|(_, v)| decode(v)).collect();
    (!values.is_empty()).then(|| values.join(","))
}

impl Pairing {
    /// The auth hook over the kept devices and watches: a refusal's status and body, or who was let in.
    pub fn authorize(&mut self, req: AuthRequest, host: &mut dyn PairingHost) -> Result<Caller, Answer> {
        if self.watches.sweep(req.now) {
            host.save_watches(&self.watches.to_json());
        }
        let state = AuthState { hostname: host.computer(), devices: self.devices.for_auth(), watches: self.watches.for_auth(), ..self.auth.clone() };
        match decide(req, &state, &mut self.lockout) {
            Decision::Refuse(status, message) => Err(error(status, &message)),
            Decision::Allow(caller) => {
                match caller {
                    Caller::Device(i) => {
                        self.devices.seen(i, client_address(req.ip, req.headers), req.now);
                        if req.now.saturating_sub(self.devices_saved) > SAVE_EVERY_MS {
                            self.devices_saved = req.now;
                            host.save_devices(&self.devices);
                        }
                    }
                    Caller::Watch(i) => {
                        self.watches.used(i, req.now);
                        if req.now.saturating_sub(self.watches_saved) > SAVE_EVERY_MS {
                            self.watches_saved = req.now;
                            host.save_watches(&self.watches.to_json());
                        }
                    }
                    Caller::Plain => {}
                }
                Ok(caller)
            }
        }
    }

    /// One request: the hook, then the pairing routes. `None` when the hook let it in and it is not one of them.
    pub fn handle(&mut self, req: AuthRequest, body: Option<&Value>, host: &mut dyn PairingHost) -> Option<Answer> {
        if let Err(refusal) = self.authorize(req, host) {
            return Some(refusal);
        }
        let path = read_path(req.url)?;
        let parts: Vec<&str> = path.strip_prefix("/api/")?.split('/').collect();
        let local = is_local_request(req.ip, req.headers, &host.computer());
        Some(match (req.method, parts.as_slice()) {
            ("GET", ["hello"]) => (200, object(vec![("product", Value::text("KesherAI")), ("name", Value::text(host.computer())), ("pairing", Value::Bool(self.enabled))])),
            ("POST", ["pair"]) => self.ask(&req, body, host),
            ("GET", ["pair", id]) if !id.is_empty() => self.how(id, &req, host),
            ("GET", ["pair"]) | ("POST", ["pair", _]) if !local => only_here(),
            ("GET", ["pair"]) => self.list(req.now),
            ("POST", ["pair", id]) => self.answer(id, req.now, body, host),
            ("POST" | "DELETE", ["watch", "pair"]) if !local => only_here(),
            ("POST", ["watch", "pair"]) => self.open_code(req.now, host),
            ("DELETE", ["watch", "pair"]) => {
                self.watches.cancel_pairing();
                ok()
            }
            ("POST", ["watch", "redeem"]) => self.redeem(&req, body, host),
            ("GET", ["watch", "devices"]) => {
                if self.watches.sweep(req.now) {
                    host.save_watches(&self.watches.to_json());
                }
                (200, object(vec![("watches", Value::Arr(self.watches.views()))]))
            }
            ("DELETE", ["watch", "devices", id]) if !id.is_empty() => {
                if !self.watches.revoke(id) {
                    return Some(error(404, "No such watch"));
                }
                host.save_watches(&self.watches.to_json());
                ok()
            }
            ("DELETE", ["watch", "devices"]) => {
                self.watches.revoke_all();
                host.save_watches(&self.watches.to_json());
                ok()
            }
            ("GET", ["watch", "approvals"]) => (200, object(vec![("approvals", Value::Arr(host.watch_approvals()))])),
            _ => return None,
        })
    }

    fn sweep(&mut self, now: u64) {
        self.waiting.retain(|r| now.saturating_sub(r.at) <= REQUEST_MS && !r.delivered);
    }

    fn ask(&mut self, req: &AuthRequest, body: Option<&Value>, host: &dyn PairingHost) -> Answer {
        self.sweep(req.now);
        if !self.enabled {
            return remote_off();
        }
        if public_link(req) {
            return error(403, "Pair on the same network, or scan the QR code.");
        }
        let from = client_address(req.ip, req.headers);
        let pending = || self.waiting.iter().filter(|r| r.state == State::Pending);
        if pending().count() >= MAX_PENDING || pending().any(|r| r.from == from) {
            return error(429, "A request is already waiting on the computer.");
        }
        let named = given(body, "device").or_else(|| query_value(req.url, "device")).unwrap_or_else(|| "Phone".into());
        let r = Waiting { id: random_uuid(), code: (1000 + random_below(9000)).to_string(), device: clean_name(&named, "Phone"), from: from.into(), at: req.now, state: State::Pending, delivered: false };
        let reply = object(vec![("id", Value::text(r.id.clone())), ("code", Value::text(r.code.clone())), ("computer", Value::text(host.computer()))]);
        self.waiting.push(r);
        (200, reply)
    }

    /// The phone asks how its request stands; only the address that asked may, and the key is given once.
    fn how(&mut self, id: &str, req: &AuthRequest, host: &mut dyn PairingHost) -> Answer {
        self.sweep(req.now);
        let from = client_address(req.ip, req.headers);
        let Some(r) = self.waiting.iter_mut().find(|r| same(&r.id, id) && r.from == from) else {
            return error(404, "No such request (it may have expired).");
        };
        let state = |word| ("state", Value::text(word));
        match r.state {
            State::Pending => (200, object(vec![state("pending")])),
            State::Denied => (200, object(vec![state("denied")])),
            State::Allowed => {
                r.delivered = true;
                let token = self.devices.issue(&r.device, None, None, req.now);
                host.save_devices(&self.devices);
                (200, object(vec![state("allowed"), ("token", Value::text(token)), ("port", Value::number(f64::from(self.port))), ("computer", Value::text(host.computer()))]))
            }
        }
    }

    fn list(&mut self, now: u64) -> Answer {
        self.sweep(now);
        let rows = self.waiting.iter().filter(|r| r.state == State::Pending).map(|r| {
            let mut row = vec![("id", Value::text(r.id.clone())), ("code", Value::text(r.code.clone())), ("device", Value::text(r.device.clone())), ("from", Value::text(r.from.clone())), ("at", Value::number(r.at as f64))];
            // A device whose link was revoked is marked, so the user sees it before allowing it back.
            if self.devices.is_blocked(&r.device, &r.from) {
                row.push(("blocked", Value::Bool(true)));
            }
            object(row)
        });
        (200, Value::Arr(rows.collect()))
    }

    /// The user's answer on this computer. Anything but `true` is a no.
    fn answer(&mut self, id: &str, now: u64, body: Option<&Value>, host: &mut dyn PairingHost) -> Answer {
        // A request past its time is gone before it can be allowed (the TypeScript sweeps only on the phone's calls).
        self.sweep(now);
        let Some(r) = self.waiting.iter_mut().find(|r| same(&r.id, id) && r.state == State::Pending) else {
            return error(404, "No such request");
        };
        let allow = body.and_then(|b| b.get("allow")) == Some(&Value::Bool(true));
        r.state = if allow { State::Allowed } else { State::Denied };
        if allow && self.devices.unblock(&r.device, &r.from) {
            host.save_devices(&self.devices);
        }
        ok()
    }

    fn open_code(&mut self, now: u64, host: &dyn PairingHost) -> Answer {
        if !self.enabled {
            return remote_off();
        }
        let (code, until) = self.watches.start_pairing(now);
        // What the QR code carries: no key, only the one-time code and where to send it.
        let qr = object(vec![("v", Value::number(1.0)), ("k", Value::text("kesher-watch")), ("code", Value::text(code.clone())), ("port", Value::number(f64::from(self.port))), ("computer", Value::text(host.computer()))]).write();
        (200, object(vec![("code", Value::text(code)), ("expiresAt", Value::number(until as f64)), ("qr", Value::text(qr))]))
    }

    fn redeem(&mut self, req: &AuthRequest, body: Option<&Value>, host: &mut dyn PairingHost) -> Answer {
        if !self.enabled {
            return remote_off();
        }
        if public_link(req) {
            return error(403, "Pair the watch on the same network.");
        }
        let code = given(body, "code").unwrap_or_default();
        let name = given(body, "device").unwrap_or_else(|| "Watch".into());
        let Some((id, token)) = self.watches.redeem(&code, &name, req.now) else {
            return error(401, "Wrong or expired pairing code.");
        };
        host.save_watches(&self.watches.to_json());
        (200, object(vec![("id", Value::text(id)), ("token", Value::text(token)), ("computer", Value::text(host.computer()))]))
    }
}
