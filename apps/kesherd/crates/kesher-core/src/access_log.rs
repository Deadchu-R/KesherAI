//! SH3.3 (part): who used KesherAI from outside and who was refused (packages/core/src/access-log.ts). A library:
//! nothing calls it, and reading and writing its file stay with the app. Only the start of a path is kept, never a
//! query, a header or a key.

use std::collections::HashMap;

/// The most entries kept.
const MAX_REQUESTS: usize = 1000;
const MAX_REFUSED: usize = 200;
const MAX_VISITORS: usize = 100;
const BURST_MS: i64 = 10 * 60_000;
const HOUR_MS: i64 = 3_600_000;

/// One request as it ended.
#[derive(Debug, Default)]
pub struct Note<'a> {
    pub address: &'a str,
    pub method: &'a str,
    pub path: &'a str,
    pub status: u16,
    pub tunnel: bool,
    pub agent: Option<&'a str>,
    pub device: Option<&'a str>,
    /// The kind of key sent (never its value).
    pub kind: Option<&'a str>,
    pub ms: Option<f64>,
}

/// One entry of the request or refusal list.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub at: String,
    pub address: String,
    pub method: String,
    pub path: String,
    pub status: u16,
    pub via: &'static str,
    pub device: Option<String>,
    /// Refusals only.
    pub kind: Option<String>,
    /// Requests only.
    pub ms: Option<f64>,
}

/// An address that was let in.
#[derive(Debug, Clone, PartialEq)]
pub struct Visitor {
    pub address: String,
    pub first: String,
    pub last: String,
    pub count: u64,
    pub via: &'static str,
    pub agent: Option<String>,
    last_ms: i64,
}

/// A phone note to send.
#[derive(Debug, PartialEq, Eq)]
pub struct Alert {
    pub title: &'static str,
    pub body: String,
}

/// The lists, newest first.
#[derive(Debug, Default)]
pub struct AccessLog {
    pub requests: Vec<Entry>,
    pub refused: Vec<Entry>,
    visitors: Vec<Visitor>,
    refused_times: Vec<i64>,
    bursts: HashMap<String, Vec<i64>>,
}

/// `^/(api|v1|mcp|comfy-ui)(/[\w.-]{0,40}){0,3}`: the part of a path that is kept.
/// A code or a link's token in it is masked.
pub fn kept_path(path: &str) -> Option<String> {
    let mut end = ["/api", "/v1", "/mcp", "/comfy-ui"].iter().find(|start| path.starts_with(**start))?.len();
    for _ in 0..3 {
        let Some(rest) = path[end..].strip_prefix('/') else { break };
        let word = rest.bytes().take(40).take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')).count();
        end += 1 + word;
    }
    Some(masked(&path[..end]))
}

/// The segment that is itself a key (after `quick-*`, `join`, `live`, `focus`, `plugin-files` or
/// `remote-desktop/decide` under `/api`) becomes `*`.
fn masked(kept: &str) -> String {
    // The next word after any slashes, and where it starts.
    let word = |from: usize| {
        let start = from + kept[from..].bytes().take_while(|&b| b == b'/').count();
        let end = start + kept[start..].bytes().take_while(|&b| b != b'/').count();
        (start > from).then_some((start, end))
    };
    let secret = || {
        let (start, end) = word(kept.starts_with("/api").then_some(4)?)?;
        let name = &kept[start..end];
        let quick = name.strip_prefix("quick-").is_some_and(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_lowercase()));
        let end = match name {
            "join" | "live" | "focus" | "plugin-files" => end,
            "remote-desktop" => word(end).filter(|&(s, e)| &kept[s..e] == "decide")?.1,
            _ if quick => end,
            _ => return None,
        };
        word(end).filter(|&(s, e)| e > s)
    };
    match secret() {
        Some((start, end)) => format!("{}*{}", &kept[..start], &kept[end..]),
        None => kept.to_string(),
    }
}

impl AccessLog {
    /// Records one request at `now_ms` (`at` is the same moment as text) and returns the notes to send.
    pub fn note(&mut self, r: &Note, now_ms: i64, at: &str) -> Vec<Alert> {
        let via = if r.tunnel { "tunnel" } else { "network" };
        let device = r.device.filter(|d| !d.is_empty()).map(str::to_string);
        let entry = Entry {
            at: at.to_string(),
            address: r.address.to_string(),
            method: r.method.to_string(),
            path: kept_path(r.path).unwrap_or_else(|| "/".to_string()),
            status: r.status,
            via,
            device: device.clone(),
            kind: None,
            ms: r.ms,
        };
        self.requests.insert(0, entry.clone());
        self.requests.truncate(MAX_REQUESTS);
        let agent: String = r.agent.unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || "_ ./;()-".contains(*c)).take(80).collect();
        let agent = (!agent.is_empty()).then_some(agent);
        if r.status < 400 {
            match self.visitors.iter_mut().find(|v| v.address == r.address) {
                Some(v) => {
                    v.last = at.to_string();
                    v.last_ms = now_ms;
                    v.count += 1;
                    v.via = via;
                    v.agent = agent.or(v.agent.take());
                }
                None => self.visitors.push(Visitor { address: r.address.to_string(), first: at.to_string(), last: at.to_string(), count: 1, via, agent, last_ms: now_ms }),
            }
            if self.visitors.len() > MAX_VISITORS {
                if let Some(oldest) = (0..self.visitors.len()).min_by(|&a, &b| self.visitors[a].last.cmp(&self.visitors[b].last)) {
                    self.visitors.remove(oldest);
                }
            }
            return Vec::new();
        }
        let path = kept_path(r.path).unwrap_or_else(|| if r.path.starts_with('/') { "/" } else { "" }.to_string());
        let kind = r.kind.filter(|k| !k.is_empty()).map(str::to_string);
        self.refused.insert(0, Entry { path, kind, ms: None, ..entry });
        self.refused.truncate(MAX_REFUSED);
        // The user's own paired device opening a computer-only page is not someone trying to get in.
        if device.is_some() && r.status == 403 {
            return Vec::new();
        }
        let mut alerts = Vec::new();
        let times = self.bursts.entry(r.address.to_string()).or_default();
        times.retain(|t| now_ms - t < BURST_MS);
        times.push(now_ms);
        let burst = times.len();
        self.refused_times.retain(|t| now_ms - t < HOUR_MS);
        self.refused_times.push(now_ms);
        if self.refused_times.len() == 40 {
            alerts.push(Alert {
                title: "Many refused tries on KesherAI",
                body: "40 requests were refused in the last hour, from several addresses. Your key is long and cannot be guessed, but if this goes on, turn on \"only paired devices through the internet link\" or make a new token (Settings → Phone).".to_string(),
            });
        }
        if burst == 5 {
            // An address one of the user's devices used in the last hour is most likely that device with an old code.
            let known = self.visitors.iter().any(|v| v.address == r.address && now_ms - v.last_ms < HOUR_MS);
            let address = r.address;
            alerts.push(if known {
                Alert {
                    title: "A device was refused a few times",
                    body: format!("{address} was refused 5 times in 10 minutes. It is the address one of your devices used in the last hour, so most likely that device reconnecting with an old code (for example after an app update). If it keeps happening, pair that device again (Settings → Phone)."),
                }
            } else {
                let how = if r.tunnel { "through the internet link" } else { "on your network" };
                Alert {
                    title: "Someone tried to get into KesherAI",
                    body: format!("{address} was refused 5 times in 10 minutes ({how}). If it was not you, turn off remote access or make a new token (Settings → Phone)."),
                }
            });
        }
        alerts
    }

    /// The addresses let in, the latest first.
    pub fn visitors(&self) -> Vec<&Visitor> {
        let mut list: Vec<&Visitor> = self.visitors.iter().collect();
        list.sort_by(|a, b| b.last.cmp(&a.last));
        list
    }

    /// Empties the lists (the counting behind the notes goes on, as in the app).
    pub fn clear(&mut self) {
        self.requests.clear();
        self.refused.clear();
        self.visitors.clear();
    }
}
