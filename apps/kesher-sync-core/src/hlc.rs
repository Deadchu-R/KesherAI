//! Hybrid Logical Clock: (wall ms, counter, node id), totally ordered.

use std::cmp::Ordering;

/// One HLC timestamp. Ordering is wall, then counter, then node, so two devices always agree on the winner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hlc {
    pub wall_ms: u64,
    pub counter: u32,
    pub node: String,
}

impl Hlc {
    pub fn new(wall_ms: u64, counter: u32, node: &str) -> Self {
        Hlc { wall_ms, counter, node: node.to_string() }
    }

    /// Fixed-width text form; string order equals clock order (node ids compare bytewise).
    pub fn encode(&self) -> String {
        format!("{:016x}-{:08x}-{}", self.wall_ms, self.counter, self.node)
    }

    pub fn decode(s: &str) -> Option<Hlc> {
        let mut p = s.splitn(3, '-');
        let wall_ms = u64::from_str_radix(p.next()?, 16).ok()?;
        let counter = u32::from_str_radix(p.next()?, 16).ok()?;
        let node = p.next()?;
        if node.is_empty() {
            return None;
        }
        Some(Hlc { wall_ms, counter, node: node.to_string() })
    }

    /// Next timestamp for a local event at physical time `now_ms`.
    pub fn tick(&self, now_ms: u64) -> Hlc {
        if now_ms > self.wall_ms {
            Hlc { wall_ms: now_ms, counter: 0, node: self.node.clone() }
        } else {
            Hlc { wall_ms: self.wall_ms, counter: self.counter + 1, node: self.node.clone() }
        }
    }

    /// Merge a remote timestamp on receive; the result is later than both inputs.
    pub fn receive(&self, remote: &Hlc, now_ms: u64) -> Hlc {
        let wall = now_ms.max(self.wall_ms).max(remote.wall_ms);
        let counter = if wall == self.wall_ms && wall == remote.wall_ms {
            self.counter.max(remote.counter) + 1
        } else if wall == self.wall_ms {
            self.counter + 1
        } else if wall == remote.wall_ms {
            remote.counter + 1
        } else {
            0
        };
        Hlc { wall_ms: wall, counter, node: self.node.clone() }
    }
}

impl Ord for Hlc {
    fn cmp(&self, o: &Self) -> Ordering {
        (self.wall_ms, self.counter, &self.node).cmp(&(o.wall_ms, o.counter, &o.node))
    }
}

impl PartialOrd for Hlc {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
