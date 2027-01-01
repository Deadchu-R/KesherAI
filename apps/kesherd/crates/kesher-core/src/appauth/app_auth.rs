//! Whether a request is let into the app, and as whom (K102): the `onRequest` hook of `registerRemoteAuth`
//! (packages/core/src/auth.ts), with `DeviceKeys.find` (device-keys.ts), `ApiKeys.verify` (api-keys.ts) and
//! `watchScopeAllows` (watch-tokens.ts). Change both sides together.
//!
//! Only the decision: no key is made here and nothing is written. Keys are compared by their SHA-256, as kept; the
//! watches' list is sealed on disk, so the caller passes it opened.
//!
//! Stricter than the TypeScript, on purpose: a `token` given twice in the query is refused (the app answers 500), and a
//! device whose last use cannot be read is treated as idle on the internet link.

use super::guards::{client_address, is_local_request, is_loopback, read_path, refuses_other_site, word_or_dash, allowed_origin, Headers, Lockout};
use crate::hash::sha256;
use crate::protocol::form_decode;

/// A paired device's key (config.remote.devices).
#[derive(Debug, Clone, Default)]
pub struct Device {
    /// Its id.
    pub id: Option<String>,
    /// Its name.
    pub name: String,
    /// SHA-256 of the key, hex.
    pub hash: String,
    /// `mcp`, `project:<id>:read|edit`, or nothing: everything.
    pub scope: Option<String>,
    /// When it was last used, in milliseconds since 1970: `None` when never, `Some(None)` when it cannot be read.
    pub last_seen: Option<Option<u64>>,
}

/// A paired watch's key, not revoked and not expired.
#[derive(Debug, Clone, Default)]
pub struct Watch {
    /// Its name.
    pub name: String,
    /// SHA-256 of the key, hex.
    pub hash: String,
    /// When it stops working if it is not used again, in milliseconds since 1970; `None`: no such time.
    pub until: Option<u64>,
}

/// What the app knows when a request arrives.
#[derive(Clone, Default)]
pub struct AuthState {
    /// The shared remote token.
    pub token: Option<String>,
    /// Apps on this computer need an access key for the model APIs too.
    pub require_key_locally: bool,
    /// This computer's name.
    pub hostname: String,
    /// The paired devices.
    pub devices: Vec<Device>,
    /// Through the internet link, only device keys.
    pub devices_only: bool,
    /// Through the internet link, a device key unused this many days stops working (0 = never).
    pub idle_days: f64,
    /// The paired watches.
    pub watches: Vec<Watch>,
    /// SHA-256 (hex) of each access key of the model APIs.
    pub api_key_hashes: Vec<String>,
    /// The key in a plugin page's address, random for each start.
    pub plugin_files_key: String,
}

// No derive: the keys are never printed.
impl std::fmt::Debug for AuthState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AuthState {{ devices: {}, watches: {} }}", self.devices.len(), self.watches.len())
    }
}

/// One request, before any check.
#[derive(Clone, Copy)]
pub struct AuthRequest<'a> {
    /// The method, as sent.
    pub method: &'a str,
    /// The path and query, as sent.
    pub url: &'a str,
    /// The socket's address.
    pub ip: &'a str,
    /// The headers.
    pub headers: Headers<'a>,
    /// Milliseconds since 1970.
    pub now: u64,
}

/// Who a request that was let in came from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caller {
    /// Nobody in particular: this computer, an open address, a one-time code, an access key or the shared token.
    Plain,
    /// A paired device (its index in [`AuthState::devices`]).
    Device(usize),
    /// A paired watch (its index in [`AuthState::watches`]).
    Watch(usize),
}

/// The answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Let in.
    Allow(Caller),
    /// Refused, with this status and the app's words.
    Refuse(u16, String),
}

fn refuse(status: u16, message: &str) -> Decision {
    Decision::Refuse(status, message.to_string())
}

/// Compares in a time that depends only on the lengths.
pub(super) fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The `token` values of the query.
fn query_tokens(url: &str) -> Vec<String> {
    let query = url.split_once('?').map_or("", |(_, q)| q);
    let query = query.split('#').next().unwrap_or("");
    // What cannot be decoded stays as it came; it matches no key.
    let decode = |s: &str| form_decode(s).unwrap_or_else(|| s.to_string());
    query.split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').unwrap_or((p, ""))).filter(|(k, _)| decode(k) == "token").map(|(_, v)| decode(v)).collect()
}

/// `authorization?.replace(/^Bearer\s+/i, "")`.
fn without_bearer(value: &str) -> &str {
    match value.get(..6) {
        Some(word) if word.eq_ignore_ascii_case("bearer") => {
            let rest = value[6..].trim_start();
            if rest.len() < value.len() - 6 {
                rest
            } else {
                value
            }
        }
        _ => value,
    }
}

/// The keys a request presents: the header's, the query's (read only without a header) and the plugin files path's.
/// `None` for a `token` given twice.
pub(super) fn presented<'a>(url: &str, headers: Headers<'a>, path: &'a str) -> Option<(Option<&'a str>, Option<String>, Option<&'a str>)> {
    let header = headers.get("authorization").map(without_bearer).or_else(|| headers.get("x-api-key"));
    let in_path = path.strip_prefix("/api/plugin-files/").and_then(|rest| rest.split_once('/')).map(|(key, _)| key).filter(|k| !k.is_empty());
    let mut values = if header.is_none() { query_tokens(url) } else { Vec::new() };
    (values.len() <= 1).then(|| (header, values.pop(), in_path))
}

/// `^<prefix>[\w-]{32}$` for one of the prefixes.
fn one_time(path: &str, prefixes: &[&str], fits: impl Fn(&str) -> bool) -> bool {
    prefixes.iter().any(|p| path.strip_prefix(p).is_some_and(&fits))
}

fn code(text: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&text.len()) && text.chars().all(word_or_dash)
}

fn hex_or(text: &str, len: usize, dash: bool) -> bool {
    text.len() == len && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || (dash && b == b'-'))
}

/// `\/\.\.?(\/|$)`: a `.` or `..` segment.
fn dot_segment(path: &str) -> bool {
    path.split('/').skip(1).any(|s| s == "." || s == "..")
}

/// `watchScopeAllows`: the watch's approvals and their answers, nothing else.
pub fn watch_scope_allows(method: &str, path: &str) -> bool {
    match method {
        "GET" => path == "/api/watch/approvals",
        "POST" => path.strip_prefix("/api/watch/approvals/").is_some_and(|rest| {
            let parts: Vec<&str> = rest.split('/').collect();
            matches!(parts[..], [chat, ask, answer] if code(chat, 1, 80) && code(ask, 8, 64) && (answer == "approve" || answer == "deny"))
        }),
        _ => false,
    }
}

/// The decision of the app's auth hook.
pub fn decide(req: AuthRequest, state: &AuthState, lockout: &mut Lockout) -> Decision {
    let Some(path) = read_path(req.url) else { return refuse(400, "Bad address") };
    let (method, headers, host) = (req.method, req.headers, state.hostname.as_str());
    let token = state.token.as_deref().filter(|t| !t.is_empty());
    let Some((header, from_query, in_path)) = presented(req.url, headers, &path) else { return refuse(400, "Bad address") };
    if let Some(key) = in_path {
        if method == "GET" && !state.plugin_files_key.is_empty() && same(key, &state.plugin_files_key) {
            return Decision::Allow(Caller::Plain);
        }
    }
    let given: Option<&str> = header.or(from_query.as_deref()).or(in_path);
    if refuses_other_site(method, &path, req.ip, headers, host) {
        return refuse(403, "Requests from other websites are not allowed.");
    }
    let api_path = path.starts_with("/v1/") || path == "/v1" || path == "/mcp";
    let local = is_local_request(req.ip, headers, host);
    let foreign = api_path && headers.get("origin").is_some_and(|o| !allowed_origin(o, headers.get("host"), &path, local));
    if local && !(api_path && state.require_key_locally) && !foreign {
        return Decision::Allow(Caller::Plain);
    }
    let open = Decision::Allow(Caller::Plain);
    if !path.starts_with("/api/") && path != "/api" && !api_path {
        return open;
    }
    if path == "/api/hello" {
        return open;
    }
    let quick = method == "POST" && one_time(&path, &["/api/quick-approve/", "/api/quick-run/", "/api/quick-cancel/", "/api/quick-answer/"], |c| code(c, 32, 32));
    let device = given
        .filter(|k| k.starts_with("kd_"))
        .map(|k| sha256(k.as_bytes()))
        .and_then(|h| state.devices.iter().position(|d| same(&d.hash, &h)));
    if quick {
        // The code is the key; a paired phone's own key only names it in the answers log.
        let named = device.filter(|i| state.devices[*i].scope.as_deref().is_none_or(str::is_empty));
        return Decision::Allow(named.map_or(Caller::Plain, Caller::Device));
    }
    if (method == "POST" && one_time(&path, &["/api/quick-install/"], |c| code(c, 32, 32)))
        || (method == "POST" && one_time(&path, &["/api/remote-desktop/decide/"], |c| hex_or(c, 32, false)))
    {
        return open;
    }
    let invite = one_time(&path, &["/api/join/"], |rest| code(rest.strip_suffix("/google").unwrap_or(rest), 32, 64));
    if invite && (method == "GET" || method == "POST") {
        return open;
    }
    if method == "POST" && path == "/api/watch/redeem" {
        return open;
    }
    let pairing = path == "/api/pair" || one_time(&path, &["/api/pair/"], |id| hex_or(id, 36, true));
    if pairing && ((method == "POST" && path == "/api/pair") || (method == "GET" && path != "/api/pair")) {
        return open;
    }
    if let Some(key) = given.filter(|k| k.starts_with("kw_")) {
        let hash = sha256(key.as_bytes());
        // Every entry is compared, so the time taken does not say which one matched.
        let found = state.watches.iter().enumerate().fold(None, |found, (i, w)| if same(&w.hash, &hash) { Some(i) } else { found });
        if let Some(i) = found {
            return if watch_scope_allows(method, &path) { Decision::Allow(Caller::Watch(i)) } else { refuse(403, "A watch key opens only the watch's approvals.") };
        }
    }
    if api_path {
        if let Some(key) = header.filter(|k| k.starts_with("kai-")) {
            let hash = sha256(key.as_bytes());
            if state.api_key_hashes.iter().any(|h| same(&h.to_ascii_lowercase(), &hash)) {
                return open;
            }
        }
    }
    let who = client_address(req.ip, headers);
    let via_tunnel = (is_loopback(req.ip) && headers.get("cf-connecting-ip").is_some()) || headers.get("tailscale-funnel-request").is_some();
    let shared = matches!((token, given), (Some(t), Some(g)) if !g.is_empty() && same(g, t));
    // A right key cannot be a guess, so the lockout does not hold it back.
    if device.is_none() && !shared && lockout.locked(who, req.now) {
        return refuse(429, "Too many wrong tokens. Try again in a few minutes.");
    }
    if let Some(i) = device {
        let d = &state.devices[i];
        let scope = d.scope.as_deref().unwrap_or("");
        if scope == "mcp" && path != "/mcp" {
            return refuse(403, "This key is only for KesherAI's MCP server (/mcp).");
        }
        if scope.starts_with("project:") && (!path.starts_with("/api/guest/") || dot_segment(&path)) {
            return refuse(403, "A guest key opens only the shared project.");
        }
        let idle = d.last_seen.is_some_and(|seen| seen.is_none_or(|at| req.now.saturating_sub(at) as f64 > state.idle_days * 86_400_000.0));
        if via_tunnel && state.idle_days > 0.0 && idle {
            let days = state.idle_days;
            return refuse(403, &format!("This device was not used for over {days} days, so it cannot come in through the internet link. Use it once on the home network, or pair it again."));
        }
        return Decision::Allow(Caller::Device(i));
    }
    if shared && via_tunnel && state.devices_only {
        return refuse(403, "Through the internet link, only paired devices with their own key can come in. Pair this device on the home network first.");
    }
    if !shared {
        lockout.fail(who, req.now);
        return refuse(401, "Remote access needs a valid token");
    }
    open
}
