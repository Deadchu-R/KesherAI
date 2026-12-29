//! The sign-ins kesherd holds (SIGN-01): in memory, handed over by the app, never written or printed. They stay when the
//! app closes. [`Holder::stop`] wipes them, and an answer that was on its way then is not kept.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::json::Value;

/// mcp.ts `SavedAuth`.
#[derive(Clone, PartialEq, Default)]
pub struct SignIn {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// Ms since 1970.
    pub expires_at: Option<f64>,
    pub token_endpoint: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    /// `post` or `basic`.
    pub auth_method: Option<String>,
    pub resource: String,
    pub issuer: Option<String>,
    pub account: Option<String>,
    pub scope: Option<String>,
    /// When the sign-in was made (ms).
    pub at: Option<f64>,
}

/// Never a token or a secret.
impl std::fmt::Debug for SignIn {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SignIn")
    }
}

const TEXTS: [&str; 4] = ["accessToken", "tokenEndpoint", "clientId", "resource"];

impl SignIn {
    /// As `mcp-auth.json` holds one; `None` without the members every sign-in has.
    pub fn from_value(value: &Value) -> Option<SignIn> {
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
        let number = |key: &str| value.get(key).and_then(Value::as_f64);
        let [access_token, token_endpoint, client_id, resource] = TEXTS.map(&text);
        Some(SignIn {
            access_token: access_token?,
            token_endpoint: token_endpoint?,
            client_id: client_id?,
            resource: resource?,
            refresh_token: text("refreshToken"),
            client_secret: text("clientSecret"),
            auth_method: text("authMethod"),
            issuer: text("issuer"),
            account: text("account"),
            scope: text("scope"),
            expires_at: number("expiresAt"),
            at: number("at"),
        })
    }

    /// The members in mcp.ts's order.
    pub fn to_value(&self) -> Value {
        let mut members: Vec<(String, Value)> = Vec::new();
        let mut put = |key: &str, value: Option<Value>| members.extend(value.map(|v| (key.to_string(), v)));
        let text = |t: &Option<String>| t.as_ref().map(Value::text);
        put("accessToken", Some(Value::text(&self.access_token)));
        put("refreshToken", text(&self.refresh_token));
        put("expiresAt", self.expires_at.map(Value::number));
        put("tokenEndpoint", Some(Value::text(&self.token_endpoint)));
        put("clientId", Some(Value::text(&self.client_id)));
        put("clientSecret", text(&self.client_secret));
        put("authMethod", text(&self.auth_method));
        put("resource", Some(Value::text(&self.resource)));
        put("issuer", text(&self.issuer));
        put("account", text(&self.account));
        put("scope", text(&self.scope));
        put("at", self.at.map(Value::number));
        Value::Obj(members)
    }

    /// mcp-token-store.ts `diskIsNewer`: `other` is another rotation of this sign-in that lasts longer.
    pub(super) fn older_than(&self, other: &SignIn) -> bool {
        other.refresh_token.is_some() && other.refresh_token != self.refresh_token && other.expires_at.unwrap_or(0.0) > self.expires_at.unwrap_or(0.0)
    }
}

struct Entry {
    /// `None`: the service no longer takes it; the app is still to drop it from its file.
    sign_in: Option<SignIn>,
    /// Counts the changes of this entry, across all of them.
    version: u64,
    /// Changed here and not yet sealed by the app.
    pending: bool,
    /// The refresh token the service refused, so that the app's older copy of it is not taken back.
    refused: Option<String>,
    /// When the sign-in was made: what says which one a change belongs to.
    at: Option<f64>,
}

#[derive(Default)]
struct Inner {
    entries: BTreeMap<String, Entry>,
    last: u64,
    /// Counts the Stops.
    stops: u64,
}

impl Inner {
    fn next(&mut self) -> u64 {
        self.last += 1;
        self.last
    }
}

/// A change the app is still to seal: `None` for a sign-in to forget.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub id: String,
    pub version: u64,
    /// The [`SignIn::at`] of the sign-in the change is of.
    pub at: Option<f64>,
    pub sign_in: Option<SignIn>,
}

/// What a refresh started from; its result is kept only when nothing else changed the entry since.
#[derive(Debug, Clone, PartialEq)]
pub struct Taken {
    pub sign_in: SignIn,
    version: u64,
    stops: u64,
}

/// The sign-ins, by server id.
#[derive(Default)]
pub struct Holder(Mutex<Inner>);

impl std::fmt::Debug for Holder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Holder({} sign-ins)", self.lock().entries.len())
    }
}

impl Holder {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The app hands over its copy. A change made here that the app has not sealed yet is not overwritten by an older
    /// copy: only by a sign-in made later, or a longer-lasting rotation.
    pub fn hand(&self, id: &str, sign_in: SignIn) {
        let mut inner = self.lock();
        if let Some(held) = inner.entries.get(id).filter(|e| e.pending) {
            let newer = match &held.sign_in {
                Some(mine) => sign_in.at > mine.at || mine.older_than(&sign_in),
                None => held.refused != sign_in.refresh_token,
            };
            if !newer {
                return;
            }
        }
        let version = inner.next();
        let at = sign_in.at;
        inner.entries.insert(id.to_string(), Entry { sign_in: Some(sign_in), version, pending: false, refused: None, at });
    }

    /// After a full hand-over: a sign-in the app no longer has is dropped, unless its change waits to be sealed.
    pub fn keep_only(&self, ids: &[&str]) {
        self.lock().entries.retain(|id, e| e.pending || ids.contains(&id.as_str()));
    }

    pub fn get(&self, id: &str) -> Option<SignIn> {
        self.lock().entries.get(id)?.sign_in.clone()
    }

    /// Signed out, removed or moved: forgotten here (the app did this, or is told by the caller).
    pub fn remove(&self, id: &str) {
        let mut inner = self.lock();
        inner.entries.remove(id);
    }

    /// Forgotten here, and the app is to forget it too.
    pub fn forget(&self, id: &str) {
        let mut inner = self.lock();
        let version = inner.next();
        if let Some(entry) = inner.entries.get_mut(id) {
            let refused = entry.sign_in.take().and_then(|s| s.refresh_token);
            *entry = Entry { sign_in: None, version, pending: true, refused, at: entry.at };
        }
    }

    /// Stop (the owner's button): every sign-in leaves memory, and a running refresh is not kept.
    pub fn stop(&self) {
        let mut inner = self.lock();
        inner.entries.clear();
        inner.stops += 1;
    }

    /// The sign-in as a refresh starts from it.
    pub fn take(&self, id: &str) -> Option<Taken> {
        let inner = self.lock();
        let entry = inner.entries.get(id)?;
        Some(Taken { sign_in: entry.sign_in.clone()?, version: entry.version, stops: inner.stops })
    }

    /// Keeps a refresh's result (`None`: the service refused the token), unless the sign-in was stopped, removed or
    /// handed over again meanwhile.
    pub fn keep(&self, id: &str, from: &Taken, result: Option<SignIn>) -> bool {
        let mut inner = self.lock();
        let version = inner.next();
        let stops = inner.stops;
        match inner.entries.get_mut(id) {
            Some(entry) if entry.version == from.version && stops == from.stops => {
                let refused = if result.is_none() { from.sign_in.refresh_token.clone() } else { None };
                *entry = Entry { sign_in: result, version, pending: true, refused, at: entry.at };
                true
            }
            _ => false,
        }
    }

    /// What the app is still to seal.
    pub fn changes(&self) -> Vec<Change> {
        let inner = self.lock();
        inner.entries.iter().filter(|(_, e)| e.pending).map(|(id, e)| Change { id: id.clone(), version: e.version, at: e.at, sign_in: e.sign_in.clone() }).collect()
    }

    /// The app sealed this version; a later change stays to be taken.
    pub fn sealed(&self, id: &str, version: u64) {
        let mut inner = self.lock();
        let Some(entry) = inner.entries.get_mut(id).filter(|e| e.version == version) else { return };
        entry.pending = false;
        if entry.sign_in.is_none() {
            inner.entries.remove(id);
        }
    }
}
