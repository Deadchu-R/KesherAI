//! Which addresses and host names are this computer's or the home network's (public-url.ts). Change the rules together
//! with the TypeScript.

use std::net::{Ipv4Addr, Ipv6Addr};

/// `net.isIP`: 4, 6 or 0. An IPv6 address may carry a zone (`%eth0`).
pub(crate) fn ip_kind(text: &str) -> u8 {
    if text.parse::<Ipv4Addr>().is_ok() {
        4
    } else if text.split_once('%').map_or(text, |(a, zone)| if zone.is_empty() { text } else { a }).parse::<Ipv6Addr>().is_ok() {
        6
    } else {
        0
    }
}

/// Whether an address is this computer's or a private network's.
pub fn private_address(ip: &str) -> bool {
    let a = ip.to_ascii_lowercase();
    match ip_kind(&a) {
        6 => {
            if a == "::" || a == "::1" || ["fc", "fd", "fe8", "fe9", "fea", "feb"].iter().any(|p| a.starts_with(p)) {
                return true;
            }
            let Some(rest) = a.strip_prefix("::ffff:") else { return false };
            if rest.parse::<Ipv4Addr>().is_ok() {
                return private_address(rest);
            }
            let hex = |s: &str| (!s.is_empty() && s.len() <= 4 && s.bytes().all(|b| b.is_ascii_hexdigit())).then(|| u16::from_str_radix(s, 16).ok()).flatten();
            match rest.split_once(':').and_then(|(hi, lo)| Some((hex(hi)?, hex(lo)?))) {
                Some((hi, lo)) => private_address(&format!("{}.{}.{}.{}", hi >> 8, hi & 255, lo >> 8, lo & 255)),
                None => false,
            }
        }
        4 => a.parse::<Ipv4Addr>().is_ok_and(|v4| {
            let [x, y, ..] = v4.octets();
            matches!((x, y), (0 | 10 | 127, _) | (169, 254) | (192, 168) | (172, 16..=31) | (100, 64..=127))
        }),
        _ => false,
    }
}

pub(crate) fn bare(host: &str) -> &str {
    let host = host.strip_prefix('[').unwrap_or(host);
    host.strip_suffix(']').unwrap_or(host)
}

/// Whether a URL's host names this computer or the home network.
pub fn private_host_name(hostname: &str) -> bool {
    let host = bare(hostname).to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    if host.is_empty() || host == "localhost" || [".localhost", ".local", ".internal"].iter().any(|s| host.ends_with(s)) {
        return true;
    }
    if ip_kind(host) != 0 {
        return private_address(host);
    }
    !host.contains('.')
}
