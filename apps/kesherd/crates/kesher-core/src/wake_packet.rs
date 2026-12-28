//! Pure Wake-on-LAN packet building and destination matching.
//!
//! Ports `magicPacket` and `wakeDestinations` from `packages/core/src/wake-on-lan.ts`.
//! Library only: builds bytes and computes matching LAN destinations without sockets or OS calls.

use std::fmt;
use std::net::Ipv4Addr;

/// Length in bytes of a Wake-on-LAN magic packet (`6` sync bytes + `16 * 6` MAC bytes).
pub const MAGIC_PACKET_LEN: usize = 102;

/// A hardware address and the LAN IPv4 address it was last seen on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeAdapter {
    pub address: String,
    pub mac: String,
}

/// A local IPv4 interface address and netmask on the sender side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalInterface {
    pub address: String,
    pub netmask: String,
}

/// A matching Wake-on-LAN target derived from a target adapter and local interface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeDestination {
    pub mac: String,
    pub source: String,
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
    ip.parse::<Ipv4Addr>().ok().map(Ipv4Addr::octets)
}

fn parse_private_ipv4(ip: &str) -> Option<[u8; 4]> {
    let octets = parse_ipv4(ip)?;
    let is_private = octets[0] == 10
        || (octets[0] == 172 && (16..=31).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 168);
    is_private.then_some(octets)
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
        if broadcast == ip || mask == [0; 4] {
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
        for chunk in packet[6..].chunks_exact(6) {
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
