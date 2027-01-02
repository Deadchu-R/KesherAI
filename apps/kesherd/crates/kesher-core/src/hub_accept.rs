//! Which hub messages may be acted on (RUST_DECISIONS.md, decision 4, gates 2 to 4): only one for this computer, from
//! the device of its relay channel, sealed with the key pinned for that device, not taken before and, where it carries
//! its time, not old. The rules of hub-client.ts, `ReplayGuard`, `taskChatStale` and `connectorQueryStale`, and stricter
//! stricter in places. Library only: no connection is made.

use std::collections::{HashSet, VecDeque};

use crate::hub::{self, DeviceKey, Envelope};
use crate::json::Value;

/// How many message ids are remembered; the oldest go first.
const SEEN: usize = 20_000;
/// The most devices pinned, and the most waiting to be.
const PEERS: usize = 20;
/// The most keys that wait under one device id.
const KEYS_WAITING: usize = 3;
/// How old a query or an ask may be (`CONNECTOR_LIMITS.maxSkewMs`, `taskChatStale`).
const SKEW_MS: f64 = 5.0 * 60_000.0;
/// How old a phone's timed command may be: the longest it waits at the hub (`HUB_LIMITS.approvalTtl`) and the skew.
const COMMAND_AGE_MS: f64 = 30.0 * 60_000.0 + SKEW_MS;

/// The ids of messages already taken. Unlike the TypeScript's, it is kept across restarts and no id expires by time.
#[derive(Debug, Default)]
pub struct Replay {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl Replay {
    /// Records an id: `true` the first time.
    pub fn first(&mut self, id: &str) -> bool {
        if !self.seen.insert(id.to_string()) {
            return false;
        }
        self.order.push_back(id.to_string());
        while self.order.len() > SEEN {
            if let Some(old) = self.order.pop_front() {
                self.seen.remove(&old);
            }
        }
        true
    }
}

/// A device and its public key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    /// The device id (`hub` for the hub itself).
    pub id: String,
    /// `phone`, `pc`…
    pub kind: String,
    /// The raw P-256 point, base64url.
    pub key: String,
}

impl Peer {
    fn read(v: &Value) -> Option<Peer> {
        let text = |k| v.get(k).and_then(Value::as_str).map(str::to_string);
        Some(Peer { id: text("id")?, kind: text("kind")?, key: text("key")? })
    }

    fn write(&self) -> Value {
        Value::Obj(vec![("id".into(), Value::text(self.id.clone())), ("kind".into(), Value::text(self.kind.clone())), ("key".into(), Value::text(self.key.clone()))])
    }
}

/// The keys approved on this computer. What the hub says never changes them: a new device or a changed key only waits.
/// What the hub says never takes a waiting one away either: only the owner's approval or dismissal does.
#[derive(Debug, Default)]
pub struct Pins {
    pinned: Vec<Peer>,
    waiting: Vec<Peer>,
}

impl Pins {
    /// Takes what the hub presents for a device; returns the pinned one only when it is the same.
    pub fn check(&mut self, presented: &Peer) -> Option<&Peer> {
        if let Some(i) = self.pinned.iter().position(|p| p == presented) {
            return Some(&self.pinned[i]);
        }
        let of_id = self.waiting.iter().filter(|p| p.id == presented.id).count();
        if self.waiting.len() < PEERS && of_id < KEYS_WAITING && !self.waiting.contains(presented) {
            self.waiting.push(presented.clone());
        }
        None
    }

    /// What waits for the owner's approval.
    pub fn waiting(&self) -> &[Peer] {
        &self.waiting
    }

    /// The owner's approval, on this computer, of exactly what was shown to them. Other keys waiting under the same id
    /// are dropped.
    pub fn approve(&mut self, shown: &Peer) -> bool {
        if !self.waiting.contains(shown) || (self.pinned.len() >= PEERS && !self.pinned.iter().any(|p| p.id == shown.id)) {
            return false;
        }
        self.waiting.retain(|p| p.id != shown.id);
        self.pinned.retain(|p| p.id != shown.id);
        self.pinned.push(shown.clone());
        true
    }

    /// The owner's no, on this computer, to one waiting key; it frees its place.
    pub fn dismiss(&mut self, shown: &Peer) -> bool {
        let before = self.waiting.len();
        self.waiting.retain(|p| p != shown);
        self.waiting.len() != before
    }

    /// Removes a device: nothing from it is taken, and there is no key to send it anything.
    pub fn remove(&mut self, id: &str) {
        self.pinned.retain(|p| p.id != id);
        self.waiting.retain(|p| p.id != id);
    }

    /// The key to seal a message to a device with; `None`: nothing is sent to it.
    pub fn key_for(&self, id: &str) -> Option<&str> {
        self.pinned.iter().find(|p| p.id == id).map(|p| p.key.as_str())
    }
}

/// How a message came.
#[derive(Debug, Clone, Copy)]
pub enum Came<'a> {
    /// On the hub's own socket.
    Hub,
    /// Over a backup relay, on the channel of this device (`None`: a channel of no device).
    Relay(Option<&'a str>),
}

/// Whether a message is for this computer and came the way its sender may use (`fromRelay`, and the hub-only kinds).
pub fn addressed(env: &Envelope, own_id: &str, came: Came) -> bool {
    let channel_fits = match came {
        Came::Hub => true,
        Came::Relay(peer) => peer == Some(env.from.as_str()),
    };
    let hub_only = ["research_part", "research_lease", "connector_query"].contains(&env.kind.as_str());
    env.to == own_id && env.from != own_id && channel_fits && (!hub_only || (env.from == "hub" && matches!(came, Came::Hub)))
}

/// Whether the body's time refuses it: a query or an ask with no time, or one too far from this computer's clock; a
/// command with a time that is too old or too far ahead (`commandStale`; one with no time, from a phone app that sends
/// none, passes). Other kinds are not checked for age.
pub fn stale(kind: &str, body: &str, now: u64) -> bool {
    if matches!(kind, "approval_answer" | "command" | "cancel") {
        return Value::parse(body).and_then(|v| v.get("at").map(Value::as_f64)).is_some_and(|at| {
            let at = at.unwrap_or(0.0);
            !(at > 0.0 && now as f64 - at <= COMMAND_AGE_MS && at - now as f64 <= SKEW_MS)
        });
    }
    if !matches!(kind, "connector_query" | "taskchat") {
        return false;
    }
    let at = Value::parse(body).and_then(|v| v.get("at").and_then(Value::as_f64));
    !at.is_some_and(|at| at > 0.0 && (now as f64 - at).abs() <= SKEW_MS)
}

/// Why a message is dropped. No variant holds a key or a body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dropped {
    /// Not for this computer, or not the way its sender may use.
    Address,
    /// From a device not pinned here, or with another key than the pinned one.
    Unpinned,
    /// It does not open with the pinned key.
    Sealed,
    /// Taken before.
    Replayed,
    /// Only the owner's phone may send this.
    NotAPhone,
    /// Too old, or without a time.
    Stale,
}

/// What decides for one computer. Save [`Gate::to_json`] after each [`Gate::accept`], before acting on the message.
#[derive(Debug, Default)]
pub struct Gate {
    /// This computer's device id.
    pub own_id: String,
    /// The approved keys.
    pub pins: Pins,
    /// The ids taken.
    pub replay: Replay,
}

impl Gate {
    /// The body of a message that may be acted on. `presented`: the sender as the hub lists it now.
    ///
    /// # Errors
    /// Why it is dropped.
    pub fn accept(&mut self, env: &Envelope, presented: &Peer, own: &DeviceKey, came: Came, now: u64) -> Result<String, Dropped> {
        if !addressed(env, &self.own_id, came) || presented.id != env.from {
            return Err(Dropped::Address);
        }
        let peer = self.pins.check(presented).ok_or(Dropped::Unpinned)?;
        // Opened first: an id is recorded only for a message its sender really sealed.
        let body = hub::open(env, own, &peer.key).map_err(|_| Dropped::Sealed)?;
        let phone = peer.kind == "phone";
        // A part of a submission is taken again until it was saved, as in the app.
        if env.kind != "research_part" && !self.replay.first(&env.id) {
            return Err(Dropped::Replayed);
        }
        if !phone && ["approval_answer", "command", "taskchat"].contains(&env.kind.as_str()) {
            return Err(Dropped::NotAPhone);
        }
        if stale(&env.kind, &body, now) {
            return Err(Dropped::Stale);
        }
        Ok(body)
    }

    /// Everything that must outlive a restart.
    pub fn to_json(&self) -> String {
        let peers = |list: &[Peer]| Value::Arr(list.iter().map(Peer::write).collect());
        Value::Obj(vec![
            ("ownId".into(), Value::text(self.own_id.clone())),
            ("pinned".into(), peers(&self.pins.pinned)),
            ("waiting".into(), peers(&self.pins.waiting)),
            ("seen".into(), Value::Arr(self.replay.order.iter().map(|id| Value::text(id.clone())).collect())),
        ])
        .write()
    }

    /// Reads it back.
    ///
    /// # Errors
    /// Anything that cannot be read whole: the link must not start with part of its memory.
    pub fn from_json(text: &str) -> Result<Gate, String> {
        const BAD: &str = "The hub link's memory cannot be read.";
        let v = Value::parse(text).ok_or(BAD)?;
        let list = |name: &str| match v.get(name) {
            Some(Value::Arr(items)) => Ok(items.as_slice()),
            _ => Err(BAD),
        };
        let peers = |name: &str| list(name)?.iter().map(|p| Peer::read(p).ok_or(BAD)).collect::<Result<Vec<_>, _>>();
        let mut gate = Gate { own_id: v.get("ownId").and_then(Value::as_str).ok_or(BAD)?.into(), ..Gate::default() };
        gate.pins = Pins { pinned: peers("pinned")?, waiting: peers("waiting")? };
        for id in list("seen")? {
            gate.replay.first(id.as_str().ok_or(BAD)?);
        }
        Ok(gate)
    }
}
