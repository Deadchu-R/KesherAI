//! The server's guards (K103), as packages/core/src/request-origin.ts, `allowedOrigin` (auth.ts), the server's hooks
//! (server.ts) and `GuestQuota` / `GuestWatch` (guests.ts) have them. Change both sides together.
//!
//! Headers are given as Node gives them: lower-case names, one value each (a repeated header already joined or dropped).

use std::collections::{HashMap, HashSet};

/// The largest request body the app takes (Fastify's `bodyLimit`).
pub const BODY_LIMIT: usize = 25 * 1024 * 1024;

/// The Android app's page (`ANDROID_APP_ORIGIN`).
pub const ANDROID_APP_ORIGIN: &str = "https://app.kesherai.invalid";

/// Headers a tunnel or proxy adds: a request with one came from outside.
pub(crate) const FORWARDED: [&str; 9] = [
    "cf-connecting-ip",
    "cf-ray",
    "x-forwarded-for",
    "forwarded",
    "x-real-ip",
    "x-forwarded-proto",
    "tailscale-user-login",
    "tailscale-headers-info",
    "tailscale-funnel-request",
];

/// The request headers, by lower-case name.
#[derive(Clone, Copy)]
pub struct Headers<'a>(pub &'a [(String, String)]);

// Names only: the values carry keys.
impl std::fmt::Debug for Headers<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list().entries(self.0.iter().map(|(name, _)| name)).finish()
    }
}

impl<'a> Headers<'a> {
    /// The value of a header.
    pub fn get(&self, name: &str) -> Option<&'a str> {
        self.0.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
}

/// `isLoopback`.
pub fn is_loopback(ip: &str) -> bool {
    matches!(ip, "127.0.0.1" | "::1" | "::ffff:127.0.0.1")
}

/// `localHost`: whether the Host header names this computer (guards against DNS rebinding).
pub fn local_host(host: Option<&str>, hostname: &str) -> bool {
    let Some(host) = host else { return true };
    // `:\d+$`
    let without_port = match host.rsplit_once(':') {
        Some((name, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    };
    let name = without_port.strip_prefix('[').unwrap_or(without_port);
    let name = name.strip_suffix(']').unwrap_or(name).to_lowercase();
    let own = hostname.to_lowercase();
    // A computer whose name is not known adds no name of its own.
    matches!(name.as_str(), "localhost" | "127.0.0.1" | "::1") || name.ends_with(".localhost") || (!own.is_empty() && (name == own || name == format!("{own}.local")))
}

/// `isLocalRequest`: from this computer, not through a tunnel, under this computer's own name.
pub fn is_local_request(ip: &str, headers: Headers, hostname: &str) -> bool {
    is_loopback(ip) && !FORWARDED.iter().any(|h| headers.get(h).is_some()) && local_host(headers.get("host"), hostname)
}

/// `clientAddress`: the visitor's address for counting wrong tokens; only a tunnel on this computer may say who it is.
pub fn client_address<'a>(ip: &'a str, headers: Headers<'a>) -> &'a str {
    if !is_loopback(ip) {
        return ip;
    }
    if let Some(cf) = headers.get("cf-connecting-ip") {
        return cf;
    }
    if headers.get("tailscale-funnel-request").is_some() {
        let first = headers.get("x-forwarded-for").and_then(|x| x.split(',').next()).map(str::trim);
        if let Some(first) = first {
            if (2..=45).contains(&first.len()) && first.bytes().all(|b| b.is_ascii_hexdigit() || b == b'.' || b == b':') {
                return first;
            }
        }
    }
    ip
}

/// `\w` and `-`.
pub(super) fn word_or_dash(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// `^((https?|wss?):\/\/)?(127\.0\.0\.1|localhost|\[::1\]|::1)(:\d+)?$`, any case.
fn loopback_origin(origin: &str) -> bool {
    let lower = origin.to_ascii_lowercase();
    let rest = ["http://", "https://", "ws://", "wss://"].iter().find_map(|s| lower.strip_prefix(s)).unwrap_or(&lower);
    ["127.0.0.1", "localhost", "[::1]", "::1"].iter().any(|host| {
        rest.strip_prefix(host).is_some_and(|port| port.is_empty() || port.strip_prefix(':').is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())))
    })
}

/// `allowedOrigin`: whether a browser page from `origin` may call the app's API.
pub fn allowed_origin(origin: &str, host: Option<&str>, path: &str, from_this_computer: bool) -> bool {
    if let Some(host) = host.filter(|h| !h.is_empty()) {
        if origin.strip_prefix("http://") == Some(host) || origin.strip_prefix("https://") == Some(host) {
            return true;
        }
    }
    if origin == "capacitor://localhost" || (!from_this_computer && origin == ANDROID_APP_ORIGIN) {
        return true;
    }
    let extension = origin.strip_prefix("chrome-extension://").or_else(|| origin.strip_prefix("moz-extension://"));
    if extension.is_some_and(|id| !id.is_empty() && id.chars().all(word_or_dash)) && path == "/api/browser/connect" {
        return true;
    }
    path == "/api/unreal/ws" && loopback_origin(origin)
}

/// The URL's path as the router reads it: `decodeURIComponent`, then runs of `/` as one. `None` for a bad address.
pub fn read_path(url: &str) -> Option<String> {
    let raw = url.split('?').next().unwrap_or("").as_bytes();
    let mut bytes = Vec::with_capacity(raw.len());
    let mut at = 0;
    while at < raw.len() {
        if raw[at] == b'%' {
            let hex = raw.get(at + 1..at + 3).filter(|h| h.iter().all(u8::is_ascii_hexdigit))?;
            bytes.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            at += 3;
        } else {
            bytes.push(raw[at]);
            at += 1;
        }
    }
    let mut path = String::new();
    for c in String::from_utf8(bytes).ok()?.chars() {
        if !(c == '/' && path.ends_with('/')) {
            path.push(c);
        }
    }
    Some(path)
}

/// Whether another website's page is refused here (the API, ComfyUI's editor and the MCP server). `path` is
/// [`read_path`]'s.
pub fn refuses_other_site(method: &str, path: &str, ip: &str, headers: Headers, hostname: &str) -> bool {
    if !((path.starts_with("/api") && !path.starts_with("/api/plugin-files/")) || path.starts_with("/comfy-ui") || path == "/mcp") {
        return false;
    }
    let sign_in = ["google", "copilot", "onedrive", "mcp"].iter().any(|p| path == format!("/api/{p}/callback"));
    if sign_in && method == "GET" && headers.get("sec-fetch-mode") == Some("navigate") {
        return false;
    }
    let local = is_local_request(ip, headers, hostname);
    let origin = headers.get("origin");
    let allowed = origin.is_some_and(|o| allowed_origin(o, headers.get("host"), path, local));
    origin == Some("null") || (origin.is_some() && !allowed) || (headers.get("sec-fetch-site") == Some("cross-site") && !allowed)
}

/// The server's CORS answer: whether this origin gets the headers that let its page read the answer.
pub fn cors_allows(url: &str, ip: &str, headers: Headers, hostname: &str) -> bool {
    let path = url.split('?').next().unwrap_or("");
    let origin = headers.get("origin").unwrap_or("");
    path.starts_with("/v1") || (!origin.is_empty() && allowed_origin(origin, headers.get("host"), path, is_local_request(ip, headers, hostname)))
}

/// A guest key's scope, `project:<id>:read|edit`: the project and whether the guest may write.
pub fn guest_of(scope: &str) -> Option<(&str, bool)> {
    let (id, role) = scope.strip_prefix("project:")?.rsplit_once(':')?;
    let id_ok = (1..=80).contains(&id.len()) && id.chars().all(word_or_dash);
    match role {
        "read" if id_ok => Some((id, false)),
        "edit" if id_ok => Some((id, true)),
        _ => None,
    }
}

/// `GuestQuota`: each guest's answers a day. `day` is the UTC date, `YYYY-MM-DD`.
#[derive(Debug, Default)]
pub struct GuestQuota {
    used: HashMap<String, (String, u32)>,
}

impl GuestQuota {
    fn used_on(&self, id: &str, day: &str) -> u32 {
        self.used.get(id).filter(|(d, _)| d == day).map_or(0, |(_, n)| *n)
    }

    /// Takes one answer: what is left after it, or `None` when none was left.
    pub fn take(&mut self, id: &str, limit: u32, day: &str) -> Option<u32> {
        let n = self.used_on(id, day);
        if n >= limit {
            return None;
        }
        self.used.insert(id.to_string(), (day.to_string(), n + 1));
        Some(limit - n - 1)
    }

    /// What is left today.
    pub fn left(&self, id: &str, limit: u32, day: &str) -> u32 {
        limit.saturating_sub(self.used_on(id, day))
    }
}

/// `GuestWatch`: what the owner hears about a guest (`outside`, `new-address`, `busy`, `night`), each at most once in
/// ten minutes.
#[derive(Debug, Default)]
pub struct GuestWatch {
    addresses: HashMap<String, HashSet<String>>,
    recent: HashMap<String, Vec<u64>>,
    said: HashMap<(String, &'static str), u64>,
}

/// One guest request, for [`GuestWatch::see`].
#[derive(Debug, Clone, Copy)]
pub struct GuestRequest<'a> {
    /// The guest's device id.
    pub guest: &'a str,
    /// Where it came from.
    pub address: &'a str,
    /// The answer's status.
    pub status: u16,
    /// Milliseconds since 1970.
    pub now: u64,
    /// The hour here (0 to 23).
    pub hour: u32,
    /// The owner's "quiet hours" alert is on.
    pub night: bool,
    /// Counts toward "busy".
    pub counted: bool,
}

impl GuestWatch {
    /// One request by a guest: what to tell the owner.
    pub fn see(&mut self, r: GuestRequest) -> Vec<&'static str> {
        let mut out = Vec::new();
        if r.status == 403 {
            out.push("outside");
        }
        match self.addresses.get_mut(r.guest) {
            None => {
                self.addresses.insert(r.guest.to_string(), HashSet::from([r.address.to_string()]));
            }
            Some(known) if !known.contains(r.address) => {
                if known.len() < 20 {
                    known.insert(r.address.to_string());
                }
                out.push("new-address");
            }
            Some(_) => {}
        }
        let times = self.recent.entry(r.guest.to_string()).or_default();
        times.retain(|t| r.now.saturating_sub(*t) < 60_000);
        if r.counted {
            times.push(r.now);
        }
        if times.len() > 120 {
            out.push("busy");
        }
        if r.night && (r.hour >= 23 || r.hour < 7) {
            out.push("night");
        }
        out.retain(|kind| {
            let key = (r.guest.to_string(), *kind);
            if self.said.get(&key).is_some_and(|at| r.now.saturating_sub(*at) < 600_000) {
                return false;
            }
            self.said.insert(key, r.now);
            true
        });
        out
    }
}

/// Wrong tokens from one address before it is locked out.
const MAX_FAILURES: u32 = 20;
/// How long the failures are counted.
const WINDOW_MS: u64 = 10 * 60_000;

/// The wrong-token lockout of auth.ts: after 20 wrong tokens from an address in ten minutes, more are refused unread.
#[derive(Debug, Default)]
pub struct Lockout {
    failures: HashMap<String, (u32, u64)>,
}

impl Lockout {
    /// Whether this address is locked out now.
    pub fn locked(&self, address: &str, now: u64) -> bool {
        self.failures.get(address).is_some_and(|(count, since)| now.saturating_sub(*since) < WINDOW_MS && *count >= MAX_FAILURES)
    }

    /// Counts one wrong token.
    pub fn fail(&mut self, address: &str, now: u64) {
        // An old count is the same as none.
        self.failures.retain(|_, (_, since)| now.saturating_sub(*since) < WINDOW_MS);
        let entry = self.failures.entry(address.to_string()).or_insert((0, now));
        entry.0 = entry.0.saturating_add(1);
    }
}
