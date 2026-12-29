//! The hub link's envelopes (K23): packages/shared/src/hub-crypto.ts and the envelope check of hub-protocol.ts.
//! Each device has an ECDH P-256 key pair; a message is sealed with AES-256-GCM under HKDF-SHA-256 of the shared
//! secret (salt: the message id), with `v|id|from|to|kind` authenticated. `aws-lc-rs` does all the arithmetic. The
//! body goes in and comes out as JSON text: its full check (`parseSealedBody`) stays in the app, here only its `type`
//! must fit the kind. No error text holds a key or a body. Library only: the hub connection itself stays in the app.

use aws_lc_rs::{aead, agreement, digest, hkdf, rand};

use crate::gzip::{gunzip, gzip};
use crate::json::Value;

/// `HUB_PROTOCOL`.
pub const PROTOCOL: u32 = 1;
/// `HUB_LIMITS.ctChars`.
const CT_CHARS: usize = 16 * 1024;
/// `HUB_LIMITS.agentBatchEvents`.
const BATCH_EVENTS: f64 = 20.0;
/// `SEAL_COMPRESS_MIN_BYTES`.
const COMPRESS_MIN: usize = 512;
/// `SEAL_PLAIN_MAX_BYTES`.
const PLAIN_MAX: usize = 256 * 1024;
const BAD_KEY: &str = "Not a P-256 key.";
const NOT_OPENED: &str = "The message could not be opened (changed, or not for this device).";
const NOT_FITTING: &str = "The message does not fit its kind.";

/// `SEALED_KINDS`.
const KINDS: [&str; 30] = [
    "task", "progress", "result", "cancel", "approval_request", "approval_answer", "cloud", "cloud_started", "agent_event", "inbox_task", "approvals", "command",
    "command_result", "ask_note", "board", "time_left", "relays", "providers", "quotas", "claude_work", "connector_query", "connector_answer", "taskchat",
    "taskchat_answer", "taskchat_partial", "research_part", "research_outbox", "research_lease", "companion_cmd", "companion_result",
];

/// `BODY_FOR_KIND`: the `type` of the body a kind carries.
fn body_type(kind: &str) -> &str {
    if kind == "cloud" {
        "task"
    } else {
        kind
    }
}

/// `ttlFor`: seconds, at least 60 and at most what the kind allows.
pub fn ttl_for(kind: &str, asked: Option<f64>) -> u32 {
    let max: u32 = match kind {
        "approval_request" | "approval_answer" | "approvals" | "board" | "command" | "command_result" | "ask_note" | "relays" | "providers" | "quotas" | "claude_work" | "taskchat" | "taskchat_answer" => 30 * 60,
        "connector_query" | "connector_answer" | "taskchat_partial" => 60,
        "companion_cmd" | "companion_result" => 300,
        _ => 7 * 24 * 3600,
    };
    asked.filter(|n| n.is_finite()).map_or(f64::from(24 * 3600), f64::floor).min(f64::from(max)).max(60.0) as u32
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// `toB64url`.
pub fn to_b64url(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        (0..=chunk.len()).for_each(|i| out.push(char::from(ALPHABET[(n >> (18 - 6 * i)) as usize & 63])));
    }
    out
}

/// `fromB64url`, without padding only for what is not base64: `None` then.
pub fn from_b64url(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    if text.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let (mut held, mut bits) = (0u32, 0);
    for b in text.bytes() {
        let b = match b {
            b'+' => b'-',
            b'/' => b'_',
            other => other,
        };
        held = (held << 6 | ALPHABET.iter().position(|a| *a == b)? as u32) & 0xffff;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    Some(out)
}

/// `keyFingerprint`: the six digits both screens show at pairing.
pub fn fingerprint(public_key: &str) -> Option<String> {
    let hash = digest::digest(&digest::SHA256, &from_b64url(public_key)?);
    let n = u32::from_be_bytes(hash.as_ref()[..4].try_into().ok()?) % 1_000_000;
    let s = format!("{n:06}");
    Some(format!("{} {}", &s[..3], &s[3..]))
}

/// A device's private key with its public key.
pub struct DeviceKey {
    private: agreement::PrivateKey,
    /// The raw point as base64url.
    pub public: String,
}

// No derive: the private key is never printed.
impl std::fmt::Debug for DeviceKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "DeviceKey {{ public: {} }}", self.public)
    }
}

impl DeviceKey {
    /// `importPrivateJwk`; `x` and `y` must be the key's own.
    ///
    /// # Errors
    /// Anything that is not a P-256 private JWK.
    pub fn from_jwk(text: &str) -> Result<Self, String> {
        let jwk = Value::parse(text).ok_or(BAD_KEY)?;
        let field = |name: &str| jwk.get(name).and_then(Value::as_str);
        if field("kty") != Some("EC") || field("crv") != Some("P-256") {
            return Err(BAD_KEY.into());
        }
        let bytes = |name: &str| field(name).and_then(from_b64url).filter(|b| b.len() == 32).ok_or(BAD_KEY);
        let private = agreement::PrivateKey::from_private_key(&agreement::ECDH_P256, &bytes("d")?).map_err(|_| BAD_KEY)?;
        let public = private.compute_public_key().map_err(|_| BAD_KEY)?;
        if public.as_ref() != [&[4u8][..], &bytes("x")?, &bytes("y")?].concat() {
            return Err(BAD_KEY.into());
        }
        Ok(DeviceKey { public: to_b64url(public.as_ref()), private })
    }

    /// The AES key for one message between this device and another.
    fn message_key(&self, other_public: &str, id: &str) -> Result<aead::LessSafeKey, String> {
        let other = from_b64url(other_public).filter(|raw| raw.len() == 65 && raw[0] == 4).ok_or(BAD_KEY)?;
        let other = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, other);
        agreement::agree(&self.private, &other, BAD_KEY, |shared| {
            let secret = hkdf::Salt::new(hkdf::HKDF_SHA256, id.as_bytes()).extract(shared);
            let info: [&[u8]; 1] = [b"kesher-hub v1"];
            let okm = secret.expand(&info, &aead::AES_256_GCM).map_err(|_| BAD_KEY)?;
            Ok(aead::LessSafeKey::new(aead::UnboundKey::from(okm)))
        })
        .map_err(str::to_string)
    }
}

/// The plain facts and the sealed bytes of one message.
#[derive(Debug, Clone, PartialEq)]
pub struct Envelope {
    /// Message id.
    pub id: String,
    /// The sender's device id.
    pub from: String,
    /// The recipient's device id.
    pub to: String,
    /// One of the sealed kinds.
    pub kind: String,
    /// Seconds it may wait at the hub.
    pub ttl: u32,
    /// The 12 byte nonce, base64url.
    pub iv: String,
    /// The sealed body, base64url.
    pub ct: String,
}

/// `isHubId`.
fn hub_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn b64_text(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl Envelope {
    /// `parseEnvelope`'s checks: an `agent_event` without its `run` and `n` is refused as there. Those facts, and an
    /// `approvals` envelope's, are not kept: they are the hub's, not the recipient's.
    pub fn parse(value: &Value) -> Option<Envelope> {
        let text = |name: &str| value.get(name).and_then(Value::as_str);
        let envelope = Envelope {
            id: text("id").filter(|s| hub_id(s))?.into(),
            from: text("from").filter(|s| hub_id(s))?.into(),
            to: text("to").filter(|s| hub_id(s))?.into(),
            kind: text("kind").filter(|k| KINDS.contains(k))?.into(),
            ttl: 0,
            iv: text("iv").filter(|s| s.len() == 16 && b64_text(s))?.into(),
            ct: text("ct").filter(|s| s.len() <= CT_CHARS && b64_text(s))?.into(),
        };
        if value.get("v").and_then(Value::as_f64) != Some(f64::from(PROTOCOL)) {
            return None;
        }
        let events = || value.get("n").and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && (0.0..=BATCH_EVENTS).contains(n));
        if envelope.kind == "agent_event" && (text("run").filter(|s| hub_id(s)).is_none() || events().is_none()) {
            return None;
        }
        let ttl = ttl_for(&envelope.kind, value.get("ttl").and_then(Value::as_f64));
        Some(Envelope { ttl, ..envelope })
    }

    /// The JSON the app would send, fields in its order. Every text in it passed [`Envelope::parse`]'s alphabet.
    pub fn write(&self) -> String {
        let Envelope { id, from, to, kind, ttl, iv, ct } = self;
        format!(r#"{{"v":{PROTOCOL},"id":"{id}","from":"{from}","to":"{to}","kind":"{kind}","ttl":{ttl},"iv":"{iv}","ct":"{ct}"}}"#)
    }

    fn aad(&self) -> aead::Aad<Vec<u8>> {
        aead::Aad::from(format!("{PROTOCOL}|{}|{}|{}|{}", self.id, self.from, self.to, self.kind).into_bytes())
    }
}

/// Whether the body's `type` is the one the kind carries.
fn fits(kind: &str, body: &str) -> bool {
    Value::parse(body).as_ref().and_then(|v| v.get("type")).and_then(Value::as_str) == Some(body_type(kind))
}

/// Where a message goes. `id` empty: a new random one.
#[derive(Debug, Clone, Default)]
pub struct SealTo<'a> {
    /// Message id.
    pub id: &'a str,
    /// The sender.
    pub from: &'a str,
    /// The recipient.
    pub to: &'a str,
    /// The kind.
    pub kind: &'a str,
    /// Asked seconds.
    pub ttl: Option<f64>,
    /// Ask for gzip; some kinds have it anyway, the Companion's never.
    pub compress: Option<bool>,
}

/// `N` bytes from the system's secure random source.
///
/// # Errors
/// The system gives none.
pub fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    rand::fill(&mut bytes).map_err(|_| "no randomness")?;
    Ok(bytes)
}

/// `sealMessage`: `body` is the body's JSON text.
///
/// # Errors
/// A body that does not fit the kind, ids the protocol refuses, a key that is not one, a result too big to relay.
pub fn seal(head: &SealTo, body: &str, own: &DeviceKey, recipient_public: &str) -> Result<Envelope, String> {
    seal_with(head, body, own, recipient_public, random()?)
}

/// The nonce must never repeat for a key: only [`seal`] and the tests of exact bytes call this.
fn seal_with(head: &SealTo, body: &str, own: &DeviceKey, recipient_public: &str, iv: [u8; 12]) -> Result<Envelope, String> {
    let id = if head.id.is_empty() { to_b64url(&random::<16>()?) } else { head.id.to_string() };
    if !KINDS.contains(&head.kind) || !fits(head.kind, body) {
        return Err(NOT_FITTING.into());
    }
    if ![id.as_str(), head.from, head.to].iter().all(|s| hub_id(s)) {
        return Err("bad id".into());
    }
    let mut envelope = Envelope { id, from: head.from.into(), to: head.to.into(), kind: head.kind.into(), ttl: ttl_for(head.kind, head.ttl), iv: to_b64url(&iv), ct: String::new() };
    let compress = head.compress.unwrap_or(["board", "inbox_task", "result", "research_outbox", "research_lease"].contains(&head.kind)) && !head.kind.starts_with("companion_");
    let mut bytes = Some(body.as_bytes())
        .filter(|plain| compress && plain.len() >= COMPRESS_MIN)
        .map(gzip)
        .filter(|packed| packed.len() < body.len())
        .unwrap_or_else(|| body.as_bytes().to_vec());
    let key = own.message_key(recipient_public, &envelope.id)?;
    key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(iv), envelope.aad(), &mut bytes).map_err(|_| "could not seal")?;
    envelope.ct = to_b64url(&bytes);
    Ok(envelope)
}

/// `openEnvelope`, up to the body's full check: the body's JSON text.
///
/// # Errors
/// A changed envelope, one for another device, a body that unpacks too big or does not fit its kind.
pub fn open(envelope: &Envelope, own: &DeviceKey, sender_public: &str) -> Result<String, String> {
    let key = own.message_key(sender_public, &envelope.id)?;
    let nonce = from_b64url(&envelope.iv).and_then(|iv| aead::Nonce::try_assume_unique_for_key(&iv).ok()).ok_or(NOT_OPENED)?;
    let mut bytes = from_b64url(&envelope.ct).ok_or(NOT_OPENED)?;
    let plain = key.open_in_place(nonce, envelope.aad(), &mut bytes).map_err(|_| NOT_OPENED)?;
    let text = if plain.starts_with(&[0x1f, 0x8b]) {
        String::from_utf8_lossy(&gunzip(plain, PLAIN_MAX).ok_or(NOT_FITTING)?).into_owned()
    } else {
        String::from_utf8_lossy(plain).into_owned()
    };
    if !fits(&envelope.kind, &text) {
        return Err(NOT_FITTING.into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sealed by the TypeScript (and one by this file): packages/shared/src/hub-crypto-kesherd.test.ts opens them too.
    const VECTORS: &str = include_str!("../tests/fixtures/hub-vectors.json");

    fn vectors() -> (Value, DeviceKey, DeviceKey) {
        let v = Value::parse(VECTORS).unwrap();
        let key = |name: &str| DeviceKey::from_jwk(&v.get(name).unwrap().write()).unwrap();
        let (a, b) = (key("a"), key("b"));
        (v, a, b)
    }

    fn list<'a>(v: &'a Value, name: &str) -> &'a [Value] {
        match v.get(name) {
            Some(Value::Arr(items)) => items,
            _ => panic!("no {name}"),
        }
    }

    #[test]
    fn what_typescript_sealed_opens_and_plain_bodies_seal_to_the_same_bytes() {
        let (v, a, b) = vectors();
        assert_eq!(v.get("fingerprint").and_then(Value::as_str), fingerprint(&a.public).as_deref());
        for case in list(&v, "cases") {
            let envelope = Envelope::parse(case.get("envelope").unwrap()).unwrap();
            let body = case.get("body").and_then(Value::as_str).unwrap();
            assert_eq!(open(&envelope, &b, &a.public).as_deref(), Ok(body), "{}", envelope.id);
            assert_eq!(envelope.write(), case.get("envelope").unwrap().write());
            if case.get("exact") == Some(&Value::Bool(true)) {
                let head = SealTo { id: &envelope.id, from: &envelope.from, to: &envelope.to, kind: &envelope.kind, ttl: Some(f64::from(envelope.ttl)), compress: None };
                let iv = from_b64url(&envelope.iv).unwrap().try_into().unwrap();
                assert_eq!(seal_with(&head, body, &a, &b.public, iv).unwrap(), envelope);
            }
        }
    }

    #[test]
    fn the_kinds_and_the_envelope_checks_are_those_of_typescript() {
        let v = Value::parse(include_str!("../tests/fixtures/hub-envelope-cases.json")).unwrap();
        let kinds: Vec<&str> = list(&v, "kinds").iter().map(|k| k.get("kind").and_then(Value::as_str).unwrap()).collect();
        assert_eq!(kinds, KINDS);
        for k in list(&v, "kinds") {
            let text = |name: &str| k.get(name).and_then(Value::as_str).unwrap();
            assert_eq!(body_type(text("kind")), text("body"));
            assert_eq!(Some(f64::from(ttl_for(text("kind"), Some(1e9)))), k.get("maxTtl").and_then(Value::as_f64), "{}", text("kind"));
        }
        let Some(Value::Obj(base)) = v.get("base") else { panic!("no base") };
        for case in list(&v, "cases") {
            let name = case.get("name").and_then(Value::as_str).unwrap();
            let Some(Value::Obj(set)) = case.get("set") else { panic!("{name}: no set") };
            let mut members: Vec<_> = base.iter().filter(|(k, _)| !set.iter().any(|(s, _)| s == k)).cloned().collect();
            members.extend(set.iter().cloned());
            if let Some(length) = case.get("ctLength").and_then(Value::as_f64) {
                members.retain(|(k, _)| k != "ct");
                members.push(("ct".into(), Value::Str("A".repeat(length as usize))));
            }
            let parsed = Envelope::parse(&Value::Obj(members)).map(|e| f64::from(e.ttl));
            assert_eq!(parsed, case.get("ttl").and_then(Value::as_f64), "{name}");
        }
    }

    #[test]
    fn a_changed_envelope_or_another_device_is_refused() {
        let (v, a, b) = vectors();
        let body = r#"{"type":"cancel","taskId":"t"}"#;
        let sealed = seal(&SealTo { from: "pc", to: "phone", kind: "cancel", ..SealTo::default() }, body, &a, &b.public).unwrap();
        assert_eq!(open(&sealed, &b, &a.public).as_deref(), Ok(body));
        assert_eq!((sealed.id.len(), sealed.ttl), (22, 86400));
        for changed in [Envelope { to: "other".into(), ..sealed.clone() }, Envelope { kind: "task".into(), ..sealed.clone() }, Envelope { id: "x".into(), ..sealed.clone() }] {
            assert_eq!(open(&changed, &b, &a.public), Err(NOT_OPENED.to_string()));
        }
        assert_eq!(open(&sealed, &a, &a.public), Err(NOT_OPENED.to_string()));
        let head = SealTo { from: "pc", to: "phone", kind: "task", ..SealTo::default() };
        assert_eq!(seal(&head, body, &a, &b.public), Err(NOT_FITTING.to_string()));
        assert!(seal(&SealTo { kind: "cancel", ..head }, body, &a, "AAAA").is_err());
        let wrong = v.get("a").unwrap().write().replace("\"x\":\"", "\"x\":\"A");
        assert_eq!(DeviceKey::from_jwk(&wrong).unwrap_err(), BAD_KEY);
    }

    #[test]
    fn a_big_body_is_packed_and_the_parts_match_the_typescript() {
        let (_, a, b) = vectors();
        let body = format!(r#"{{"type":"result","text":"{}"}}"#, "word ".repeat(400));
        let sealed = seal(&SealTo { from: "pc", to: "phone", kind: "result", ..SealTo::default() }, &body, &a, &b.public).unwrap();
        assert!(sealed.ct.len() < body.len() / 2);
        assert_eq!(open(&sealed, &b, &a.public), Ok(body));
        assert_eq!((ttl_for("connector_query", Some(500.0)), ttl_for("task", Some(1.0)), ttl_for("task", None), ttl_for("board", None)), (60, 60, 86400, 1800));
        assert_eq!((to_b64url(&[251, 239, 190, 1]), from_b64url("----AQ==")), ("----AQ".to_string(), Some(vec![251, 239, 190, 1])));
        assert!(Envelope::parse(&Value::parse(r#"{"v":2,"id":"i","from":"a","to":"b","kind":"task","iv":"AAAAAAAAAAAAAAAA","ct":"AA"}"#).unwrap()).is_none());
    }
}
