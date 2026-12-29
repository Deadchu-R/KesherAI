//! The paired devices' keys, as packages/core/src/device-keys.ts keeps them in `config.remote.devices` and
//! `config.remote.blocked` (DH2.2). The records stay JSON, so members this code does not know are kept. Only a key's
//! SHA-256 is stored. Saving is the caller's, as is closing a removed device's open requests. Change both sides together.

use super::app_auth::{same, Device};
use super::pairing::{clean_name, random_key, random_uuid};
use crate::hash::sha256;
use crate::json::Value;
use crate::sessions_usage::iso_ms;
use kesher_base::date::iso;

/// At most this many revoked devices are remembered.
const MAX_BLOCKED: usize = 200;

/// config.remote.devices and config.remote.blocked.
#[derive(Debug, Clone, Default)]
pub struct DeviceKeys {
    /// The paired devices, as kept.
    pub list: Vec<Value>,
    /// The revoked devices, newest last.
    pub blocked: Vec<Value>,
}

fn member<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// Replaces a member in its place, or adds it last.
fn set(record: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = record else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.into(), value)),
    }
}

impl DeviceKeys {
    /// The devices as the auth decision reads them. A record without a name or a hash matches no key.
    pub(super) fn for_auth(&self) -> Vec<Device> {
        self.list
            .iter()
            .map(|d| Device {
                id: member(d, "id").map(Into::into),
                name: member(d, "name").unwrap_or("").into(),
                hash: member(d, "hash").unwrap_or("").into(),
                scope: member(d, "scope").map(Into::into),
                last_seen: d.get("lastSeen").map(|at| at.as_str().and_then(|t| iso_ms(t.as_bytes())).map(|ms| ms.max(0.0) as u64)),
            })
            .collect()
    }

    /// Makes a key for a newly paired device. The key is given once; only its hash is kept.
    pub fn issue(&mut self, name: &str, scope: Option<&str>, email: Option<&str>, now: u64) -> String {
        let key = random_key("kd_");
        let mut record = vec![
            ("id".to_string(), Value::text(random_uuid())),
            ("name".to_string(), Value::text(clean_name(name, "Device"))),
            ("hash".to_string(), Value::text(sha256(key.as_bytes()))),
            ("createdAt".to_string(), Value::text(iso(now as f64))),
        ];
        for (k, v) in [("scope", scope), ("email", email)] {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                record.push((k.into(), Value::text(v)));
            }
        }
        self.list.push(Value::Obj(record));
        key
    }

    /// The index of the device a key belongs to.
    pub fn find(&self, key: &str) -> Option<usize> {
        if !key.starts_with("kd_") {
            return None;
        }
        let hash = sha256(key.as_bytes());
        self.list.iter().position(|d| member(d, "hash").is_some_and(|h| same(h, &hash)))
    }

    /// Notes that a device came in.
    pub fn seen(&mut self, index: usize, address: &str, now: u64) {
        if let Some(d) = self.list.get_mut(index) {
            set(d, "lastSeen", Value::text(iso(now as f64)));
            set(d, "lastAddress", Value::text(address));
        }
    }

    /// Whether a revoked device by that name or from that address is kept from coming back unnoticed.
    pub fn is_blocked(&self, name: &str, address: &str) -> bool {
        let clean = (!name.is_empty()).then(|| clean_name(name, "Device"));
        self.blocked.iter().any(|b| (clean.is_some() && member(b, "name") == clean.as_deref()) || member(b, "address") == Some(address))
    }

    /// Lifts a block once the user allowed the device's pairing on this computer. Returns whether anything changed.
    pub fn unblock(&mut self, name: &str, address: &str) -> bool {
        let clean = clean_name(name, "Device");
        let before = self.blocked.len();
        self.blocked.retain(|b| member(b, "name") != Some(clean.as_str()) && member(b, "address") != Some(address));
        self.blocked.len() != before
    }

    fn index_of(&self, id: &str) -> Option<usize> {
        self.list.iter().position(|d| member(d, "id") == Some(id))
    }

    /// "Revoke link": the key stops working and the device is blocked. Returns its name.
    pub fn revoke(&mut self, id: &str, now: u64) -> Option<String> {
        let device = self.list.remove(self.index_of(id)?);
        let name = member(&device, "name").unwrap_or("").to_string();
        let mut block = vec![("name".to_string(), Value::text(name.clone()))];
        if let Some(address) = member(&device, "lastAddress").filter(|a| !a.is_empty()) {
            block.push(("address".into(), Value::text(address)));
        }
        block.push(("at".into(), Value::text(iso(now as f64))));
        self.blocked.push(Value::Obj(block));
        let over = self.blocked.len().saturating_sub(MAX_BLOCKED);
        self.blocked.drain(..over);
        Some(name)
    }

    /// Removes one device, without blocking it: its key stops working at once.
    pub fn remove(&mut self, id: &str) -> bool {
        self.index_of(id).map(|i| self.list.remove(i)).is_some()
    }
}
