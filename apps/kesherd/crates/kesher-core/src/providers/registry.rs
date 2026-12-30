//! The provider connections (K154), as packages/providers/src/registry.ts, presets.ts, model-switch.ts and the
//! OpenAI-compatible constructor have them: change them together. `tests/provider_registry.rs` compares with what the
//! TypeScript answers, with made-up keys. The providers themselves and the gate around local ones are not here.
//! `presets.json` is written by tools/identity/fixtures/provider-registry.ts.

use std::collections::{BTreeMap, HashMap};

use crate::json::Value;

/// The connections offered, as JSON.
pub const PRESETS: &str = include_str!("presets.json");

/// How long a model out of quota rests when the service gives no time.
pub const DEFAULT_COOLDOWN_MS: u64 = 5 * 60_000;
/// The longest rest.
pub const MAX_COOLDOWN_MS: u64 = 60 * 60_000;

/// The model or account is out of quota.
pub fn is_quota_error(status: u16, message: &str) -> bool {
    if status == 429 {
        return true;
    }
    let text = message.to_ascii_lowercase();
    // `rate.?limit`: at most one character between, not a line break.
    let rate = text.match_indices("rate").any(|(at, _)| {
        let rest = &text[at + 4..];
        rest.starts_with("limit") || rest.chars().next().is_some_and(|c| c != '\n' && rest[c.len_utf8()..].starts_with("limit"))
    });
    let words = ["usage limit", "quota", "credit balance", "exceeded your"].iter().any(|w| text.contains(w));
    (rate || words) && status != 401 && status != 403
}

/// The rest a `retry-after` header asks for.
pub fn cooldown_from(retry_after: Option<&str>) -> u64 {
    let seconds = retry_after.and_then(|s| s.trim().parse::<f64>().ok()).filter(|s| s.is_finite() && *s > 0.0);
    seconds.map_or(DEFAULT_COOLDOWN_MS, |s| (s * 1000.0).clamp(1000.0, MAX_COOLDOWN_MS as f64) as u64)
}

/// Moves a call to the next free model while the asked one rests.
#[derive(Default)]
pub struct ModelSwitchGuard {
    fallbacks: Vec<String>,
    until: HashMap<String, u64>,
}

impl ModelSwitchGuard {
    /// With the fallbacks, in order.
    pub fn new(fallbacks: Vec<String>) -> Self {
        ModelSwitchGuard { fallbacks, until: HashMap::new() }
    }

    /// The first model free now and not yet tried.
    pub fn pick<'a>(&'a self, asked: &'a str, tried: &[&str], now: u64) -> Option<&'a str> {
        std::iter::once(asked)
            .chain(self.fallbacks.iter().map(String::as_str).filter(|m| *m != asked))
            .find(|m| !tried.contains(m) && self.until.get(*m).copied().unwrap_or(0) <= now)
    }

    /// The model rests.
    pub fn block(&mut self, model: &str, cooldown_ms: u64, now: u64) {
        self.until.insert(model.to_string(), now + cooldown_ms);
    }

    /// Why another model answers: `limit` or `cooldown`.
    pub fn describe(asked: &str, picked: &str, limited: bool) -> Option<&'static str> {
        (picked != asked).then_some(if limited { "limit" } else { "cooldown" })
    }

    /// Everything is free again.
    pub fn reset(&mut self) {
        self.until.clear();
    }
}

/// Whether a connection's id may be used.
pub fn valid_id(id: &str) -> bool {
    id.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The host of an address, lower case and without brackets; `None` when it has no scheme.
pub fn host_of(url: &str) -> Option<String> {
    let (_, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#', '\\']).next().unwrap_or_default();
    let host = authority.rsplit('@').next().unwrap_or_default();
    let host = match host.strip_prefix('[') {
        Some(six) => six.split(']').next().unwrap_or_default(),
        None => host.split(':').next().unwrap_or_default(),
    };
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

/// An address on this computer or the user's own networks. `tailnet` is the user's own, or empty.
pub fn is_own_network_url(url: &str, tailnet: &str) -> bool {
    let Some(host) = host_of(url) else { return false };
    // A name or IPv4 host is read as the transport reads it; one it would not accept is not own.
    let host = match host.contains(':') {
        true => host,
        false => match crate::net::url::host_name(&host) {
            Some(read) => read,
            None => return false,
        },
    };
    let in_tailnet = !tailnet.is_empty() && (host == tailnet || host.ends_with(&format!(".{tailnet}")));
    let local = [".local", ".lan", ".home", ".internal"].iter().any(|s| host.ends_with(s));
    if host == "localhost" || host == "::1" || local || in_tailnet || (!host.contains('.') && !host.contains(':')) {
        return true;
    }
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())) {
        let n = |i: usize| parts[i].parse::<u32>().unwrap_or(999);
        let (a, b) = (n(0), n(1));
        return a == 127 || a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168) || (a == 100 && (64..=127).contains(&b)) || (a == 169 && b == 254);
    }
    let b = host.as_bytes();
    let unique_local = b.len() > 4 && b[0] == b'f' && matches!(b[1], b'c' | b'd') && b[2].is_ascii_hexdigit() && b[3].is_ascii_hexdigit() && b[4] == b':';
    unique_local || host.starts_with("fe80:")
}

fn host_is(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// The headers of an OpenAI-compatible connection, by lower-case name as they are set. A key wins over any
/// `Authorization` in the connection's own headers.
pub fn openai_headers(base_url: &str, own: &[(String, String)], key: Option<&str>) -> BTreeMap<String, String> {
    let host = host_of(base_url).unwrap_or_default();
    let mut headers = BTreeMap::from([("content-type".to_string(), "application/json".to_string())]);
    let mut set = |k: &str, v: &str| headers.insert(k.to_string(), v.to_string());
    if host_is(&host, "opencode.ai") {
        set("user-agent", "KesherAI/1.0");
    }
    if host_is(&host, "openrouter.ai") {
        set("http-referer", "https://github.com/Deadchu-R/KesherAI");
        set("x-title", "KesherAI");
    }
    for (k, v) in own {
        set(k, v);
    }
    if let Some(key) = key.map(|k| k.trim_matches(crate::agent_rules::js_space)).filter(|k| !k.is_empty()) {
        headers.retain(|name, _| !name.eq_ignore_ascii_case("authorization"));
        headers.insert("authorization".to_string(), format!("Bearer {key}"));
    }
    headers
}

/// A connection's last known models.
struct Listed {
    at: u64,
    models: Vec<Value>,
}

/// What to do about one connection while listing.
#[derive(Debug, PartialEq)]
pub enum Listing {
    /// It said it is going away.
    Away(String),
    /// Show these now; ask again behind the scenes when `refresh`.
    Cached { models: Vec<Value>, refresh: bool },
    /// Ask it, and wait at most this long.
    Ask { wait_ms: u64 },
}

/// What the lists of models remember.
#[derive(Default)]
pub struct ModelLists {
    last: HashMap<String, Listed>,
    away: HashMap<String, String>,
}

impl ModelLists {
    /// What to do for a connection at `location`, the caller's deadline being `timeout_ms`.
    pub fn plan(&self, id: &str, location: &str, timeout_ms: u64, now: u64) -> Listing {
        if let Some(why) = self.away.get(id) {
            return Listing::Away(why.clone());
        }
        let server = location == "server";
        match self.last.get(id).filter(|c| server && now.saturating_sub(c.at) < 10 * 60_000) {
            Some(c) => Listing::Cached { models: c.models.clone(), refresh: now.saturating_sub(c.at) > 60_000 },
            None => Listing::Ask { wait_ms: if server { timeout_ms.max(15_000) } else { timeout_ms } },
        }
    }

    /// It answered.
    pub fn remember(&mut self, id: &str, models: Vec<Value>, now: u64) {
        self.last.insert(id.to_string(), Listed { at: now, models });
    }

    /// The models it had, to keep showing when it does not answer.
    pub fn last(&self, id: &str) -> Vec<Value> {
        self.last.get(id).map_or_else(Vec::new, |c| c.models.clone())
    }

    /// Marks a connection as away, or back.
    pub fn set_away(&mut self, id: &str, why: Option<&str>) {
        match why.filter(|w| !w.is_empty()) {
            Some(why) => self.away.insert(id.to_string(), why.to_string()),
            None => self.away.remove(id),
        };
    }

    /// A removed connection is forgotten.
    pub fn forget(&mut self, id: &str) {
        self.last.remove(id);
    }
}
