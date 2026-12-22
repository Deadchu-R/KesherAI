//! `kesher-sync-core`: the wire schema of Kesher sync.
//!
//! Three messages, encoded as postcard-compatible bytes (varint integers, length-prefixed sequences, enum
//! variants as a varint index). Written by hand in std so the crate adds no dependency; a later switch to the
//! `postcard` crate keeps the same bytes.
//!
//! - [`Hlc`]: a hybrid logical clock timestamp (wall milliseconds, counter, device).
//! - [`PeerRecord`]: one entry of the peer allowlist (a paired device and its trust level).
//! - [`StateVector`]: per shard, the highest sequence seen from each device.

use std::fmt;

/// 16-byte device identifier.
pub type DeviceId = [u8; 16];

/// A decoding failure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireError {
    /// The input ended early.
    Eof,
    /// A varint longer than its type allows.
    VarintOverflow,
    /// An enum index no variant has.
    BadVariant(u64),
    /// A string that is not UTF-8.
    BadUtf8,
    /// Bytes left after the message.
    Trailing,
}

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WireError::Eof => write!(f, "unexpected end of input"),
            WireError::VarintOverflow => write!(f, "varint overflow"),
            WireError::BadVariant(v) => write!(f, "unknown variant {v}"),
            WireError::BadUtf8 => write!(f, "invalid utf-8"),
            WireError::Trailing => write!(f, "trailing bytes"),
        }
    }
}

impl std::error::Error for WireError {}

/// Writes postcard-style primitives.
#[derive(Default)]
struct Writer(Vec<u8>);

impl Writer {
    fn varint(&mut self, mut v: u64) {
        while v >= 0x80 {
            self.0.push((v as u8 & 0x7f) | 0x80);
            v >>= 7;
        }
        self.0.push(v as u8);
    }
    fn bytes(&mut self, b: &[u8]) {
        self.varint(b.len() as u64);
        self.0.extend_from_slice(b);
    }
}

/// Reads postcard-style primitives.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn byte(&mut self) -> Result<u8, WireError> {
        let (b, rest) = self.0.split_first().ok_or(WireError::Eof)?;
        self.0 = rest;
        Ok(*b)
    }
    fn varint(&mut self) -> Result<u64, WireError> {
        let mut out = 0u64;
        for shift in (0..70).step_by(7) {
            let b = self.byte()?;
            if shift == 63 && b > 1 {
                return Err(WireError::VarintOverflow);
            }
            out |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Ok(out);
            }
        }
        Err(WireError::VarintOverflow)
    }
    fn fixed<const N: usize>(&mut self) -> Result<[u8; N], WireError> {
        if self.0.len() < N {
            return Err(WireError::Eof);
        }
        let (head, rest) = self.0.split_at(N);
        self.0 = rest;
        Ok(head.try_into().expect("length checked"))
    }
    fn bytes(&mut self) -> Result<&'a [u8], WireError> {
        let n = usize::try_from(self.varint()?).map_err(|_| WireError::Eof)?;
        if self.0.len() < n {
            return Err(WireError::Eof);
        }
        let (head, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(head)
    }
    fn finish(&self) -> Result<(), WireError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(WireError::Trailing)
        }
    }
}

/// A hybrid logical clock timestamp. Orders by wall time, then counter, then device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Hlc {
    /// Wall clock, milliseconds since the Unix epoch.
    pub wall_ms: u64,
    /// Logical counter for events within the same millisecond.
    pub counter: u32,
    /// The device that made the timestamp.
    pub device: DeviceId,
}

impl Hlc {
    fn write(&self, w: &mut Writer) {
        w.varint(self.wall_ms);
        w.varint(u64::from(self.counter));
        w.0.extend_from_slice(&self.device);
    }
    fn read(r: &mut Reader<'_>) -> Result<Self, WireError> {
        let wall_ms = r.varint()?;
        let counter = u32::try_from(r.varint()?).map_err(|_| WireError::VarintOverflow)?;
        Ok(Hlc { wall_ms, counter, device: r.fixed()? })
    }
    /// Encodes the timestamp.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut w = Writer::default();
        self.write(&mut w);
        w.0
    }
    /// Decodes a timestamp; rejects trailing bytes.
    pub fn from_bytes(b: &[u8]) -> Result<Self, WireError> {
        let mut r = Reader(b);
        let v = Self::read(&mut r)?;
        r.finish()?;
        Ok(v)
    }
    /// The next timestamp for a local event, given the current wall clock.
    pub fn tick(&self, now_ms: u64) -> Hlc {
        if now_ms > self.wall_ms {
            Hlc { wall_ms: now_ms, counter: 0, device: self.device }
        } else {
            Hlc { wall_ms: self.wall_ms, counter: self.counter.saturating_add(1), device: self.device }
        }
    }
}

/// How far a paired device is trusted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trust {
    /// Paired but not yet confirmed on this device.
    Pending,
    /// Confirmed; its changes are accepted.
    Allowed,
    /// Removed; its changes are refused.
    Revoked,
}

impl Trust {
    fn index(self) -> u64 {
        match self {
            Trust::Pending => 0,
            Trust::Allowed => 1,
            Trust::Revoked => 2,
        }
    }
    fn from_index(i: u64) -> Result<Self, WireError> {
        match i {
            0 => Ok(Trust::Pending),
            1 => Ok(Trust::Allowed),
            2 => Ok(Trust::Revoked),
            v => Err(WireError::BadVariant(v)),
        }
    }
}

/// One peer allowlist entry: a device this one has paired with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerRecord {
    /// The peer's device id.
    pub device: DeviceId,
    /// The peer's Ed25519 public key.
    pub public_key: [u8; 32],
    /// A name the user gave the device.
    pub name: String,
    /// Trust level.
    pub trust: Trust,
    /// When the trust level last changed.
    pub updated: Hlc,
}

impl PeerRecord {
    /// Encodes the record.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut w = Writer::default();
        w.0.extend_from_slice(&self.device);
        w.0.extend_from_slice(&self.public_key);
        w.bytes(self.name.as_bytes());
        w.varint(self.trust.index());
        self.updated.write(&mut w);
        w.0
    }
    /// Decodes a record; rejects trailing bytes.
    pub fn from_bytes(b: &[u8]) -> Result<Self, WireError> {
        let mut r = Reader(b);
        let device = r.fixed()?;
        let public_key = r.fixed()?;
        let name = std::str::from_utf8(r.bytes()?).map_err(|_| WireError::BadUtf8)?.to_string();
        let trust = Trust::from_index(r.varint()?)?;
        let updated = Hlc::read(&mut r)?;
        r.finish()?;
        Ok(PeerRecord { device, public_key, name, trust, updated })
    }
}

/// The highest sequence number seen from each device, for one shard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShardClock {
    /// Shard number.
    pub shard: u16,
    /// (device, highest sequence); sorted by device on the wire for stable bytes.
    pub seen: Vec<(DeviceId, u64)>,
}

/// A sharded CRDT state vector: what this device has, so a peer sends only the rest.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StateVector {
    /// One clock per shard; sorted by shard on the wire.
    pub shards: Vec<ShardClock>,
}

impl StateVector {
    /// Encodes the vector with shards and devices in sorted order.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut shards: Vec<&ShardClock> = self.shards.iter().collect();
        shards.sort_by_key(|s| s.shard);
        let mut w = Writer::default();
        w.varint(shards.len() as u64);
        for s in shards {
            w.varint(u64::from(s.shard));
            let mut seen = s.seen.clone();
            seen.sort();
            w.varint(seen.len() as u64);
            for (d, n) in seen {
                w.0.extend_from_slice(&d);
                w.varint(n);
            }
        }
        w.0
    }
    /// Decodes a vector; rejects trailing bytes.
    pub fn from_bytes(b: &[u8]) -> Result<Self, WireError> {
        let mut r = Reader(b);
        let count = r.varint()?;
        let mut shards = Vec::new();
        for _ in 0..count {
            let shard = u16::try_from(r.varint()?).map_err(|_| WireError::VarintOverflow)?;
            let n = r.varint()?;
            let mut seen = Vec::new();
            for _ in 0..n {
                let d: DeviceId = r.fixed()?;
                seen.push((d, r.varint()?));
            }
            shards.push(ShardClock { shard, seen });
        }
        r.finish()?;
        Ok(StateVector { shards })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hlc() -> Hlc {
        Hlc { wall_ms: 1_766_000_000_123, counter: 7, device: [9; 16] }
    }

    #[test]
    fn hlc_round_trips() {
        for h in [hlc(), Hlc { wall_ms: 0, counter: 0, device: [0; 16] }, Hlc { wall_ms: u64::MAX, counter: u32::MAX, device: [255; 16] }] {
            assert_eq!(Hlc::from_bytes(&h.to_bytes()), Ok(h));
        }
    }

    #[test]
    fn hlc_known_bytes_and_order() {
        let h = Hlc { wall_ms: 300, counter: 1, device: [0; 16] };
        assert_eq!(&h.to_bytes()[..3], &[0xac, 0x02, 0x01]);
        let next = h.tick(300);
        assert!(next > h && next.counter == 2);
        assert_eq!(h.tick(500).counter, 0);
    }

    #[test]
    fn hlc_rejects_bad_input() {
        let mut b = hlc().to_bytes();
        assert_eq!(Hlc::from_bytes(&b[..b.len() - 1]), Err(WireError::Eof));
        b.push(0);
        assert_eq!(Hlc::from_bytes(&b), Err(WireError::Trailing));
        assert_eq!(Hlc::from_bytes(&[0xff; 11]), Err(WireError::VarintOverflow));
    }

    #[test]
    fn peer_record_round_trips() {
        for trust in [Trust::Pending, Trust::Allowed, Trust::Revoked] {
            let p = PeerRecord { device: [1; 16], public_key: [2; 32], name: "טלפון של רועי".into(), trust, updated: hlc() };
            assert_eq!(PeerRecord::from_bytes(&p.to_bytes()), Ok(p));
        }
    }

    #[test]
    fn peer_record_rejects_unknown_trust_and_bad_utf8() {
        let p = PeerRecord { device: [1; 16], public_key: [2; 32], name: "a".into(), trust: Trust::Allowed, updated: hlc() };
        let mut b = p.to_bytes();
        b[16 + 32 + 2] = 9; // trust index
        assert_eq!(PeerRecord::from_bytes(&b), Err(WireError::BadVariant(9)));
        let mut b = p.to_bytes();
        b[16 + 32 + 1] = 0xff;
        assert_eq!(PeerRecord::from_bytes(&b), Err(WireError::BadUtf8));
    }

    #[test]
    fn state_vector_round_trips_and_is_canonical() {
        let v = StateVector {
            shards: vec![
                ShardClock { shard: 300, seen: vec![([2; 16], 5), ([1; 16], u64::MAX)] },
                ShardClock { shard: 0, seen: vec![] },
            ],
        };
        let back = StateVector::from_bytes(&v.to_bytes()).unwrap();
        assert_eq!(back.shards[0], ShardClock { shard: 0, seen: vec![] });
        assert_eq!(back.shards[1].seen, vec![([1; 16], u64::MAX), ([2; 16], 5)]);
        assert_eq!(back.to_bytes(), v.to_bytes());
        let empty = StateVector::default();
        assert_eq!(StateVector::from_bytes(&empty.to_bytes()), Ok(empty));
    }
}
