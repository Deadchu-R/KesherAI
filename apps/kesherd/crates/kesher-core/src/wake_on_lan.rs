//! Wake-on-LAN as packages/core/src/wake-on-lan.ts, `Devices.wake` (devices.ts) and POST /api/devices/:id/wake
//! (routes/devices.ts) do it (DH6.2): the magic packet, which computers can be woken from which interface, and the
//! ninety seconds a computer is given to come up. Held to the recording `tests/fixtures/wake.jsonl`.
//! Library only: the network interfaces and the UDP socket are the caller's [`WakeHost`], the devices list its
//! [`Peers`]. Who may call the route is the caller's check. Change both sides together.
//!
//! A packet goes only to a broadcast address that is itself private.

use crate::json::Value;
use std::collections::HashMap;
use std::fmt;
use std::net::Ipv4Addr;

/// Length in bytes of a Wake-on-LAN magic packet (`6` sync bytes + `16 * 6` MAC bytes).
pub const MAGIC_PACKET_LEN: usize = 102;

/// A hardware address and the LAN IPv4 address it was last seen on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeAdapter {
    /// `address`.
    pub address: String,
    /// `mac`.
    pub mac: String,
}

/// One address of one of this computer's network interfaces, as the system lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Interface {
    pub address: String,
    pub netmask: String,
    pub mac: String,
    pub ipv4: bool,
    /// Loopback and the like.
    pub internal: bool,
}

/// A local IPv4 interface address and netmask on the sender side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalInterface {
    /// `address`.
    pub address: String,
    /// `netmask`.
    pub netmask: String,
}

/// A matching Wake-on-LAN target derived from a target adapter and local interface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeDestination {
    /// `mac`.
    pub mac: String,
    /// `source`.
    pub source: String,
    /// `broadcast`.
    pub broadcast: String,
}

/// Error returned when a MAC address is not six colon-separated hex byte pairs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidMacError;

impl fmt::Display for InvalidMacError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Invalid MAC address")
    }
}

impl std::error::Error for InvalidMacError {}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn parse_mac(mac: &str) -> Option<[u8; 6]> {
    let bytes = mac.as_bytes();
    if bytes.len() != 17 {
        return None;
    }
    let mut out = [0u8; 6];
    for (i, slot) in out.iter_mut().enumerate() {
        let base = i * 3;
        if i > 0 && bytes[base - 1] != b':' {
            return None;
        }
        let hi = hex_nibble(bytes[base])?;
        let lo = hex_nibble(bytes[base + 1])?;
        *slot = (hi << 4) | lo;
    }
    Some(out)
}

fn is_adapter_mac(mac: &str) -> bool {
    parse_mac(mac).is_some_and(|bytes| bytes != [0; 6] && bytes[0] & 1 == 0)
}

fn parse_ipv4(ip: &str) -> Option<[u8; 4]> {
    ip.parse::<Ipv4Addr>().ok().map(|a| a.octets())
}

fn parse_private_ipv4(ip: &str) -> Option<[u8; 4]> {
    let octets = parse_ipv4(ip)?;
    is_private(octets).then_some(octets)
}

fn is_private(octets: [u8; 4]) -> bool {
    octets[0] == 10 || (octets[0] == 172 && (16..=31).contains(&octets[1])) || (octets[0] == 192 && octets[1] == 168)
}

/// Builds a 102-byte Wake-on-LAN magic packet for a colon-separated MAC address.
///
/// Mirrors `magicPacket(mac)` in `packages/core/src/wake-on-lan.ts`.
pub fn magic_packet(mac: &str) -> Result<[u8; MAGIC_PACKET_LEN], InvalidMacError> {
    let address = parse_mac(mac).ok_or(InvalidMacError)?;
    let mut packet = [0xffu8; MAGIC_PACKET_LEN];
    for chunk in packet[6..].chunks_exact_mut(address.len()) {
        chunk.copy_from_slice(&address);
    }
    Ok(packet)
}

/// Matches advertised adapters against the sender's currently attached LANs.
///
/// Mirrors `wakeDestinations(adapters, local)` in `packages/core/src/wake-on-lan.ts`.
pub fn wake_destinations(
    adapters: &[WakeAdapter],
    local: &[LocalInterface],
) -> Vec<WakeDestination> {
    let mut out = Vec::new();
    for iface in local {
        let (Some(ip), Some(mask)) = (
            parse_private_ipv4(&iface.address),
            parse_ipv4(&iface.netmask),
        ) else {
            continue;
        };
        let subnet = [
            ip[0] & mask[0],
            ip[1] & mask[1],
            ip[2] & mask[2],
            ip[3] & mask[3],
        ];
        let broadcast = [
            ip[0] | !mask[0],
            ip[1] | !mask[1],
            ip[2] | !mask[2],
            ip[3] | !mask[3],
        ];
        if broadcast == ip || mask == [0; 4] || !is_private(broadcast) {
            continue;
        }
        let broadcast_str = Ipv4Addr::from(broadcast).to_string();
        for adapter in adapters {
            let Some(target) = parse_private_ipv4(&adapter.address) else {
                continue;
            };
            if !is_adapter_mac(&adapter.mac) {
                continue;
            }
            if target == ip || target == broadcast || target == subnet {
                continue;
            }
            let same_subnet = (0..4).all(|i| (target[i] & mask[i]) == subnet[i]);
            if same_subnet {
                out.push(WakeDestination {
                    mac: adapter.mac.clone(),
                    source: iface.address.clone(),
                    broadcast: broadcast_str.clone(),
                });
            }
        }
    }
    out
}

/// The UDP port of a magic packet.
pub const WAKE_PORT: u16 = 9;
/// How long a woken computer is given to come up.
pub const WAKING_MS: u64 = 90_000;

/// This computer's network and clock.
pub trait WakeHost {
    /// Every address of every interface, in the system's order.
    fn interfaces(&mut self) -> Vec<Interface>;
    /// Sends one UDP datagram to `to:port`, from a socket bound to `source` with broadcast allowed.
    fn broadcast(&mut self, source: &str, to: &str, port: u16, packet: &[u8]) -> Result<(), String>;
    /// Milliseconds since 1970.
    fn now_ms(&self) -> u64;
}

/// Another of the user's computers, as the devices list knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    pub online: bool,
    /// What it last published.
    pub adapters: Vec<WakeAdapter>,
}

/// The devices list, for the route.
pub trait Peers {
    /// Another computer with this id; `None` for an unknown id and for this computer itself.
    fn peer(&self, id: &str) -> Option<Peer>;
    /// What `GET /api/devices` answers now; its rows go through [`Waker::decorate`].
    fn status(&mut self, waker: &Waker, host: &mut dyn WakeHost) -> Value;
}

/// The interfaces a packet may leave from: IPv4, not internal, private, with a real hardware address.
fn local_adapters(all: Vec<Interface>) -> Vec<Interface> {
    all.into_iter().filter(|a| a.ipv4 && !a.internal && parse_private_ipv4(&a.address).is_some() && is_adapter_mac(&a.mac)).collect()
}

/// `wakeAdapters`: what this computer publishes so others can wake it.
pub fn wake_adapters(host: &mut dyn WakeHost) -> Vec<WakeAdapter> {
    local_adapters(host.interfaces()).into_iter().map(|a| WakeAdapter { address: a.address, mac: a.mac }).collect()
}

/// The adapters in a published devices list; what is not a list of text pairs is left out.
pub fn adapters_from(v: Option<&Value>) -> Vec<WakeAdapter> {
    let Some(Value::Arr(items)) = v else { return Vec::new() };
    let one = |a: &Value| Some(WakeAdapter { address: a.get("address")?.as_str()?.into(), mac: a.get("mac")?.as_str()?.into() });
    items.iter().filter_map(one).collect()
}

fn destinations(adapters: &[WakeAdapter], host: &mut dyn WakeHost) -> Vec<WakeDestination> {
    let local: Vec<LocalInterface> = local_adapters(host.interfaces()).into_iter().map(|a| LocalInterface { address: a.address, netmask: a.netmask }).collect();
    wake_destinations(adapters, &local)
}

/// Every interface refused the packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SendFailed;

/// The computers woken lately.
#[derive(Debug, Default)]
pub struct Waker {
    until: HashMap<String, u64>,
}

impl Waker {
    /// `Devices.wake`: `true` when the computer is reachable, already waking, or was sent a packet.
    pub fn wake(&mut self, id: &str, peer: Option<&Peer>, host: &mut dyn WakeHost) -> Result<bool, SendFailed> {
        let Some(peer) = peer else { return Ok(false) };
        if peer.online || self.until.get(id).is_some_and(|until| *until > host.now_ms()) {
            return Ok(true);
        }
        let to = destinations(&peer.adapters, host);
        if to.is_empty() {
            return Ok(false);
        }
        self.until.insert(id.into(), host.now_ms() + WAKING_MS);
        let mut sent = false;
        // Every interface is tried; one that works is enough.
        for d in to {
            let Ok(packet) = magic_packet(&d.mac) else { continue };
            sent |= host.broadcast(&d.source, &d.broadcast, WAKE_PORT, &packet).is_ok();
        }
        if !sent {
            self.until.remove(id);
            return Err(SendFailed);
        }
        Ok(true)
    }

    /// The members the devices list adds to the row of an offline computer: `canWake`, `waking`, `wakeTimedOut`.
    /// This computer and online ones stay as they are.
    pub fn decorate(&self, row: &mut Value, adapters: &[WakeAdapter], host: &mut dyn WakeHost) {
        let on = |key| matches!(row.get(key), Some(Value::Bool(true)));
        if on("me") || on("online") {
            return;
        }
        let deadline = row.get("id").and_then(Value::as_str).and_then(|id| self.until.get(id)).copied();
        let can = !destinations(adapters, host).is_empty();
        let now = host.now_ms();
        let Value::Obj(members) = row else { return };
        for (key, value) in [("canWake", can), ("waking", deadline.is_some_and(|d| d > now)), ("wakeTimedOut", deadline.is_some_and(|d| d <= now))] {
            members.retain(|(k, _)| k != key);
            members.push((key.into(), Value::Bool(value)));
        }
    }

    /// `POST /api/devices/:id/wake`; `None` for any other request. `path` is without its query.
    pub fn route(&mut self, method: &str, path: &str, peers: &mut dyn Peers, host: &mut dyn WakeHost) -> Option<(u16, Value)> {
        let id = path.strip_prefix("/api/devices/")?.strip_suffix("/wake")?;
        if method != "POST" || id.contains('/') {
            return None;
        }
        let error = |status, what: &str| (status, Value::Obj(vec![("error".into(), Value::text(what))]));
        Some(match self.wake(id, peers.peer(id).as_ref(), host) {
            Ok(true) => (200, peers.status(self, host)),
            Ok(false) => error(409, "No matching LAN adapter for this computer."),
            Err(SendFailed) => error(502, "The wake packet could not be sent."),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adapter(address: &str, mac: &str) -> WakeAdapter {
        WakeAdapter {
            address: address.to_string(),
            mac: mac.to_string(),
        }
    }

    fn iface(address: &str, netmask: &str) -> LocalInterface {
        LocalInterface {
            address: address.to_string(),
            netmask: netmask.to_string(),
        }
    }

    #[test]
    fn magic_packet_builds_sync_header_and_sixteen_repeats() {
        let packet = magic_packet("02:aa:BB:04:05:06").unwrap();
        assert_eq!(packet.len(), 102);
        assert_eq!(&packet[..6], &[0xff; 6]);
        let expected = [0x02, 0xaa, 0xbb, 0x04, 0x05, 0x06];
        for chunk in packet[6..].as_chunks::<6>().0 {
            assert_eq!(chunk, &expected);
        }
    }

    #[test]
    fn magic_packet_accepts_zero_and_multicast_like_ts() {
        let zero = magic_packet("00:00:00:00:00:00").unwrap();
        assert_eq!(&zero[..6], &[0xff; 6]);
        assert!(zero[6..].iter().all(|&b| b == 0));

        let bcast = magic_packet("ff:ff:ff:ff:ff:ff").unwrap();
        assert!(bcast.iter().all(|&b| b == 0xff));
    }

    #[test]
    fn magic_packet_rejects_invalid_macs() {
        for bad in [
            "",
            "02-00-00-00-00-01",
            "02:00:00:00:00",
            "02:00:00:00:00:01:02",
            "02:00:00:00:00:gg",
            " 02:00:00:00:00:01",
            "02:00:00:00:00:01 ",
            "020000000001",
            "02:00:00:00:00:1",
            "02:00:00:00:00:0é",
        ] {
            assert_eq!(magic_packet(bad), Err(InvalidMacError), "should reject {bad:?}");
        }
        assert_eq!(InvalidMacError.to_string(), "Invalid MAC address");
    }

    #[test]
    fn wake_destinations_matches_same_subnet_and_preserves_order() {
        let local = [
            iface("192.168.10.20", "255.255.255.0"),
            iface("10.20.0.5", "255.255.0.0"),
        ];
        let adapters = [
            adapter("192.168.10.42", "02:AA:BB:CC:DD:01"),
            adapter("10.20.30.40", "02:00:00:00:00:02"),
            adapter("172.16.5.5", "02:00:00:00:00:03"),
            adapter("192.168.10.99", "02:00:00:00:00:04"),
        ];

        assert_eq!(
            wake_destinations(&adapters, &local),
            vec![
                WakeDestination {
                    mac: "02:AA:BB:CC:DD:01".to_string(),
                    source: "192.168.10.20".to_string(),
                    broadcast: "192.168.10.255".to_string(),
                },
                WakeDestination {
                    mac: "02:00:00:00:00:04".to_string(),
                    source: "192.168.10.20".to_string(),
                    broadcast: "192.168.10.255".to_string(),
                },
                WakeDestination {
                    mac: "02:00:00:00:00:02".to_string(),
                    source: "10.20.0.5".to_string(),
                    broadcast: "10.20.255.255".to_string(),
                },
            ]
        );
    }

    #[test]
    fn wake_destinations_filters_invalid_private_ranges_and_macs() {
        let local = [
            iface("172.16.0.10", "255.255.255.0"),
            iface("172.31.1.10", "255.255.255.0"),
            iface("172.15.0.10", "255.255.255.0"),
            iface("172.32.0.10", "255.255.255.0"),
            iface("192.168.1.10", "0.0.0.0"),
            iface("192.168.1.10", "255.255.255.255"),
            iface("192.168.1.10", "not-a-mask"),
            iface("192.168.01.10", "255.255.255.0"),
        ];
        let adapters = [
            adapter("172.16.0.10", "02:00:00:00:00:01"), // equals source
            adapter("172.16.0.0", "02:00:00:00:00:02"), // equals subnet
            adapter("172.16.0.255", "02:00:00:00:00:03"), // equals broadcast
            adapter("172.16.0.20", "00:00:00:00:00:00"), // zero MAC
            adapter("172.16.0.21", "01:00:00:00:00:01"), // multicast MAC
            adapter("172.16.0.22", "03:00:00:00:00:01"), // multicast MAC
            adapter("172.16.0.23", "ff:ff:ff:ff:ff:ff"), // broadcast MAC
            adapter("172.16.0.24", "02-00-00-00-00-01"), // wrong separator
            adapter("172.16.0.25", "02:00:00:00:00:0a"), // valid
            adapter("172.31.1.25", "0a:00:00:00:00:0b"), // valid upper 172.x
            adapter("172.15.0.25", "02:00:00:00:00:0c"), // non-private
            adapter("172.32.0.25", "02:00:00:00:00:0d"), // non-private
            adapter("192.168.1.25", "02:00:00:00:00:0e"), // local skipped
        ];

        assert_eq!(
            wake_destinations(&adapters, &local),
            vec![
                WakeDestination {
                    mac: "02:00:00:00:00:0a".to_string(),
                    source: "172.16.0.10".to_string(),
                    broadcast: "172.16.0.255".to_string(),
                },
                WakeDestination {
                    mac: "0a:00:00:00:00:0b".to_string(),
                    source: "172.31.1.10".to_string(),
                    broadcast: "172.31.1.255".to_string(),
                },
            ]
        );
    }

    #[test]
    fn wake_destinations_handles_empty_and_non_24_masks() {
        assert!(wake_destinations(&[], &[iface("10.0.0.1", "255.255.255.0")]).is_empty());
        assert!(wake_destinations(&[adapter("10.0.0.2", "02:00:00:00:00:01")], &[]).is_empty());

        let local = [iface("192.168.1.130", "255.255.255.192")];
        let adapters = [
            adapter("192.168.1.127", "02:00:00:00:00:01"), // previous /26
            adapter("192.168.1.128", "02:00:00:00:00:02"), // subnet
            adapter("192.168.1.190", "02:00:00:00:00:03"), // inside /26
            adapter("192.168.1.191", "02:00:00:00:00:04"), // broadcast
            adapter("192.168.1.192", "02:00:00:00:00:05"), // next /26
        ];

        assert_eq!(
            wake_destinations(&adapters, &local),
            vec![WakeDestination {
                mac: "02:00:00:00:00:03".to_string(),
                source: "192.168.1.130".to_string(),
                broadcast: "192.168.1.191".to_string(),
            }]
        );
    }
}
