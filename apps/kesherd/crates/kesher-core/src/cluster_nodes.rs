//! Discovered computers as planner nodes, and their link readings: `core/cluster-nodes.ts`, with the probe it runs
//! (`shared/cluster-probe.ts`). Library only: nothing calls it. It opens no port and sends nothing itself: the caller
//! gives the request and the clock.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::json::Value;

const PEER_FREE_SHARE: f64 = 0.85;
/// How long a link reading stays valid.
pub const LINK_TTL_MS: f64 = 60_000.0;
/// The probe's pings and each one's time limit.
pub const PROBE_PINGS: usize = 4;
pub const PROBE_TIMEOUT_MS: u32 = 500;
const SPLIT_MAX_RTT_MS: f64 = 5.0;
const STEADY_FACTOR: f64 = 3.0;

/// One round trip to a peer in milliseconds; an error when it does not answer within the limit it is given.
pub type Ping = Box<dyn Fn(u32) -> Result<f64, String> + Send + Sync>;

/// One GET of a peer's health address: whether the answer is a 2xx one.
pub trait Fetch {
    fn get(&self, url: &str, authorization: &str, timeout_ms: u32) -> Result<bool, String>;
}

/// `httpPing`: one GET of the peer's health address, timed by `now` (milliseconds).
pub fn http_ping(url: &str, token: &str, fetch: impl Fetch + Send + Sync + 'static, now: impl Fn() -> f64 + Send + Sync + 'static) -> Ping {
    let target = format!("{}/api/health", url.trim_end_matches('/'));
    let authorization = format!("Bearer {token}");
    Box::new(move |timeout_ms| {
        let start = now();
        if !fetch.get(&target, &authorization, timeout_ms)? {
            return Err("not ok".to_string());
        }
        Ok(now() - start)
    })
}

/// A probe's answer (`LinkReading`); `link` is `down`, `wired` or `wifi`.
#[derive(Debug, Clone, PartialEq)]
pub struct LinkReading {
    pub link: &'static str,
    pub rtt_ms: Option<f64>,
    pub answered: usize,
}

impl LinkReading {
    /// The object the TypeScript returns.
    pub fn to_value(&self) -> Value {
        let mut members = vec![("link".to_string(), Value::text(self.link))];
        if let Some(rtt) = self.rtt_ms {
            members.push(("rttMs".to_string(), Value::number(rtt)));
        }
        members.push(("answered".to_string(), Value::number(self.answered as f64)));
        Value::Obj(members)
    }
}

/// `classifyLink`: the round trips that came back, of `sent` pings.
pub fn classify_link(samples: &[f64], sent: usize) -> LinkReading {
    let mut ok: Vec<f64> = samples.iter().copied().filter(|n| n.is_finite() && *n >= 0.0).collect();
    if ok.is_empty() {
        return LinkReading { link: "down", rtt_ms: None, answered: 0 };
    }
    ok.sort_by(f64::total_cmp);
    let median = ok[(ok.len() - 1) / 2];
    let slowest = ok[ok.len() - 1];
    let wired = ok.len() >= sent && median <= SPLIT_MAX_RTT_MS && slowest <= SPLIT_MAX_RTT_MS * STEADY_FACTOR;
    LinkReading { link: if wired { "wired" } else { "wifi" }, rtt_ms: Some((median * 10.0 + 0.5).floor() / 10.0), answered: ok.len() }
}

/// `probeLink`: the pings one after another; a failed one counts as lost.
pub fn probe_link(ping: &Ping) -> LinkReading {
    let samples: Vec<f64> = (0..PROBE_PINGS).filter_map(|_| ping(PROBE_TIMEOUT_MS).ok()).collect();
    classify_link(&samples, PROBE_PINGS)
}

/// A computer as the planner knows it (`ClusterNode`).
#[derive(Debug, Clone, PartialEq)]
pub struct ClusterNode {
    pub id: String,
    pub name: Option<String>,
    pub online: bool,
    pub free_vram_gb: f64,
    pub free_ram_gb: f64,
    pub light: bool,
    pub busy: bool,
    pub link: String,
    pub rtt_ms: Option<f64>,
}

impl ClusterNode {
    /// The object the TypeScript makes; `light` and `busy` are there only when true.
    pub fn to_value(&self) -> Value {
        let mut members = vec![("id".to_string(), Value::text(self.id.as_str()))];
        let mut add = |key: &str, value: Value| members.push((key.to_string(), value));
        if let Some(name) = &self.name {
            add("name", Value::text(name.as_str()));
        }
        add("online", Value::Bool(self.online));
        add("freeVramGb", Value::number(self.free_vram_gb));
        add("freeRamGb", Value::number(self.free_ram_gb));
        if self.light {
            add("light", Value::Bool(true));
        }
        if self.busy {
            add("busy", Value::Bool(true));
        }
        add("link", Value::text(self.link.as_str()));
        if let Some(rtt) = self.rtt_ms {
            add("rttMs", Value::number(rtt));
        }
        Value::Obj(members)
    }
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `nodeFromView`: a device view (as JSON) as a node whose link is not measured yet.
pub fn node_from_view(view: &Value) -> ClusterNode {
    let profile = view.get("profile").filter(|p| truthy(Some(p)));
    let number = |key: &str| profile.and_then(|p| p.get(key)).and_then(Value::as_f64).unwrap_or(0.0);
    let gb = |mb: f64| ((mb.max(0.0) / 1024.0) * PEER_FREE_SHARE * 10.0 + 0.5).floor() / 10.0;
    let text = |key: &str| view.get(key).and_then(Value::as_str).map(str::to_string);
    ClusterNode {
        id: text("id").unwrap_or_default(),
        name: text("name"),
        online: truthy(view.get("online")) && !truthy(view.get("asleepSince")),
        free_vram_gb: if number("vramMb") != 0.0 { gb(number("vramMb")) } else { 0.0 },
        free_ram_gb: if profile.is_some() { gb(number("ramMb")) } else { 0.0 },
        light: truthy(profile.and_then(|p| p.get("battery"))),
        busy: truthy(profile.and_then(|p| p.get("game"))),
        link: "wifi".to_string(),
        rtt_ms: None,
    }
}

/// `applyLinkReading`: a peer that is down goes offline, others get their link and round trip.
pub fn apply_link_reading(mut node: ClusterNode, reading: &LinkReading) -> ClusterNode {
    let down = reading.link == "down";
    node.online = !down;
    node.link = if down { "wifi" } else { reading.link }.to_string();
    node.rtt_ms = if down { None } else { reading.rtt_ms };
    node
}

#[derive(Default)]
struct Peer {
    /// Probes finished, so a caller that waited for a running one takes its answer.
    done: AtomicU64,
    reading: Mutex<Option<(f64, LinkReading)>>,
}

/// `LinkProbes`: each peer's last reading, probed again only when stale, one probe at a time per peer.
pub struct LinkProbes {
    now: Box<dyn Fn() -> f64 + Send + Sync>,
    ttl_ms: f64,
    peers: Mutex<HashMap<String, Arc<Peer>>>,
}

impl LinkProbes {
    pub fn new(now: impl Fn() -> f64 + Send + Sync + 'static, ttl_ms: f64) -> Self {
        LinkProbes { now: Box::new(now), ttl_ms, peers: Mutex::default() }
    }

    /// The cached reading, or a fresh one.
    pub fn read(&self, id: &str, ping: &Ping) -> LinkReading {
        let peer = Arc::clone(self.peers.lock().unwrap_or_else(PoisonError::into_inner).entry(id.to_string()).or_default());
        let before = peer.done.load(Ordering::SeqCst);
        let mut slot = peer.reading.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, reading)) = slot.as_ref() {
            if peer.done.load(Ordering::SeqCst) != before || (self.now)() - at < self.ttl_ms {
                return reading.clone();
            }
        }
        let reading = probe_link(ping);
        *slot = Some(((self.now)(), reading.clone()));
        peer.done.fetch_add(1, Ordering::SeqCst);
        reading
    }
}

/// `buildClusterNodes`: this computer first, then each peer with its measured link. Peers are probed side by side.
pub fn build_cluster_nodes(own: ClusterNode, views: &[Value], ping: impl Fn(&str) -> Option<Ping>, probes: &LinkProbes) -> Vec<ClusterNode> {
    let peers: Vec<(ClusterNode, Option<Ping>)> = views
        .iter()
        .filter(|v| !truthy(v.get("me")))
        .map(|v| {
            let node = node_from_view(v);
            let ping = if node.online { ping(v.get("id").and_then(Value::as_str).unwrap_or_default()) } else { None };
            (node, ping)
        })
        .collect();
    let mut nodes = vec![own];
    std::thread::scope(|scope| {
        let running: Vec<_> = peers
            .into_iter()
            .map(|(mut node, ping)| {
                scope.spawn(move || match ping {
                    Some(ping) => {
                        let reading = probes.read(&node.id, &ping);
                        apply_link_reading(node, &reading)
                    }
                    None => {
                        node.online = false;
                        node
                    }
                })
            })
            .collect();
        nodes.extend(running.into_iter().map(|t| t.join().unwrap_or_else(|e| std::panic::resume_unwind(e))));
    });
    nodes
}
