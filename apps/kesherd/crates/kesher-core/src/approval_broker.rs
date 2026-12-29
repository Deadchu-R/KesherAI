//! The signed one-time code of an approval answered from another device: `core/approval-broker.ts` `ApprovalBroker`.
//! Library only: nothing calls it. The file (`{v, key, spent}`, mode 0600) is the TypeScript's.
//!
//! Stricter than the TypeScript in one place: a file that is there and cannot be read is not written over (no broker),
//! where the TypeScript starts a new key over it.

use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::path::PathBuf;

use aws_lc_rs::hmac;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};

use crate::agent_rules::RiskLevel;
use crate::approval_grants::remote_may_approve;
use crate::hub::{from_b64url, to_b64url};
use crate::json::Value;
use crate::settings_store::write_safe;

/// Keeps these codes apart from every other use of the key.
const DOMAIN: &str = "kesher-approval-v1.";
/// The longest token read.
const TOKEN_MAX: usize = 2048;

/// What a token says.
#[derive(Debug, Clone, PartialEq)]
pub struct Claims {
    pub nonce: String,
    pub task: String,
    pub step: String,
    pub level: RiskLevel,
    pub blocked: bool,
    /// When it ends, ms since 1970.
    pub expires: u64,
}

/// Issues and spends the codes.
pub struct Broker {
    file: Option<PathBuf>,
    key: [u8; 32],
    spent: BTreeMap<String, u64>,
    ttl_ms: u64,
}

fn random<const N: usize>() -> Result<[u8; N], &'static str> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "no random source")?;
    Ok(bytes)
}

fn level(name: &str) -> Option<RiskLevel> {
    [RiskLevel::Low, RiskLevel::Medium, RiskLevel::High].into_iter().find(|l| l.name() == name)
}

impl Broker {
    /// Loads the key and the spent codes, or makes a new key. `file` none: kept in memory.
    pub fn open(file: Option<PathBuf>, ttl_ms: u64, now: u64) -> Result<Broker, String> {
        let raw = match file.as_ref().map(std::fs::read_to_string) {
            None => String::new(),
            Some(Ok(raw)) => raw,
            Some(Err(e)) if e.kind() == ErrorKind::NotFound => String::new(),
            Some(Err(e)) => return Err(format!("the approval key file: {e}")),
        };
        let data = Value::parse(&raw);
        let kept = data.as_ref().and_then(|d| d.get("key")).and_then(Value::as_str).and_then(from_b64url).and_then(|k| <[u8; 32]>::try_from(k).ok());
        let mut spent = BTreeMap::new();
        if let Some(Value::Obj(old)) = data.as_ref().and_then(|d| d.get("spent")) {
            spent.extend(old.iter().filter_map(|(n, e)| e.as_f64().filter(|e| *e >= now as f64).map(|e| (n.clone(), e as u64))));
        }
        let key = match kept {
            Some(key) => key,
            None => random::<32>()?,
        };
        let mut broker = Broker { file, key, spent, ttl_ms };
        // A key that could not be saved still signs this run's codes.
        if kept.is_none() {
            let _ = broker.persist(now);
        }
        Ok(broker)
    }

    fn persist(&mut self, now: u64) -> bool {
        self.spent.retain(|_, e| *e >= now);
        let Some(file) = &self.file else { return true };
        let spent = self.spent.iter().map(|(n, e)| (n.clone(), Value::number(*e as f64))).collect();
        let body = Value::Obj(vec![("v".into(), Value::number(1.0)), ("key".into(), Value::text(to_b64url(&self.key))), ("spent".into(), Value::Obj(spent))]);
        write_safe(file, body.write().as_bytes()).is_ok()
    }

    fn hmac_key(&self) -> hmac::Key {
        hmac::Key::new(hmac::HMAC_SHA256, &self.key)
    }

    /// A new code for one step of one task, and what it says.
    pub fn issue(&self, task: &str, step: &str, verdict: (RiskLevel, bool), now: u64) -> Result<(String, Claims), &'static str> {
        let claims = Claims { nonce: to_b64url(&random::<16>()?), task: task.into(), step: step.into(), level: verdict.0, blocked: verdict.1, expires: now.saturating_add(self.ttl_ms) };
        let members = [
            ("v", Value::number(1.0)),
            ("n", Value::text(&claims.nonce)),
            ("t", Value::text(task)),
            ("s", Value::text(step)),
            ("r", Value::text(claims.level.name())),
            ("b", Value::number(f64::from(u8::from(claims.blocked)))),
            ("e", Value::number(claims.expires as f64)),
        ];
        let body = Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        let payload = to_b64url(body.write().as_bytes());
        let signature = hmac::sign(&self.hmac_key(), format!("{DOMAIN}{payload}").as_bytes());
        Ok((format!("{payload}.{}", to_b64url(signature.as_ref())), claims))
    }

    /// The claims of a token this broker signed; else `malformed` or `bad-signature`.
    fn check(&self, token: &str) -> Result<Claims, &'static str> {
        if token.len() > TOKEN_MAX {
            return Err("malformed");
        }
        let plain = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        let Some((payload, signature)) = token.split_once('.').filter(|(p, s)| plain(p) && plain(s)) else { return Err("malformed") };
        let signature = from_b64url(signature).ok_or("bad-signature")?;
        hmac::verify(&self.hmac_key(), format!("{DOMAIN}{payload}").as_bytes(), &signature).map_err(|_| "bad-signature")?;
        let body = from_b64url(payload).and_then(|b| String::from_utf8(b).ok()).and_then(|b| Value::parse(&b));
        let read = |c: Value| {
            let text = |key: &str| c.get(key).and_then(Value::as_str).map(str::to_string);
            let number = |key: &str| c.get(key).and_then(Value::as_f64);
            let blocked = number("b").filter(|b| *b == 0.0 || *b == 1.0)? == 1.0;
            number("v").filter(|v| *v == 1.0)?;
            Some(Claims { nonce: text("n")?, task: text("t")?, step: text("s")?, level: level(&text("r")?)?, blocked, expires: number("e")? as u64 })
        };
        body.and_then(read).ok_or("malformed")
    }

    /// Spends a code: `ok`, `malformed`, `bad-signature`, `mismatch`, `expired`, `replayed`, `desktop-only` or
    /// `store-error`. It is spent once, accepted or not for where it came from.
    pub fn verify(&mut self, token: &str, decision: &str, remote: bool, expect: Option<(&str, &str)>, now: u64) -> &'static str {
        let claims = match self.check(token) {
            Ok(claims) => claims,
            Err(why) => return why,
        };
        if expect.is_some_and(|(task, step)| claims.task != task || claims.step != step) {
            return "mismatch";
        }
        if now > claims.expires {
            return "expired";
        }
        if self.spent.contains_key(&claims.nonce) {
            return "replayed";
        }
        self.spent.insert(claims.nonce.clone(), claims.expires);
        if !self.persist(now) {
            return "store-error";
        }
        // Anything but a deny counts as a yes.
        if remote && decision != "deny" && !remote_may_approve(claims.level, claims.blocked) {
            return "desktop-only";
        }
        "ok"
    }
}
