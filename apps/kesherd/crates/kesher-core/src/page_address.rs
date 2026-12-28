//! The host and path of a page address, for the browser rules (`new URL(url)`'s `hostname` and `pathname`, as far as
//! the rules read them). Unlike `net::url`, which refuses anything that could be read two ways, this reads whatever a
//! browser reads: a rule that stops something must see it.
//!
//! An international host name is not turned into its `xn--` form: full-width letters and dots and invisible characters
//! are folded, and [`Address::unclear_host`] says when a host still has characters a browser may read as other ones.

use std::net::{Ipv4Addr, Ipv6Addr};

/// What the rules read of an address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Address {
    /// The host in lower case; empty when the scheme has none.
    pub host: String,
    /// The path, dot steps resolved, not percent-encoded.
    pub path: String,
}

impl Address {
    /// Whether the host holds compatibility characters that this reader does not fold.
    pub(crate) fn unclear_host(&self) -> bool {
        self.host.chars().any(|c| matches!(u32::from(c), 0x2070..=0x209f | 0x2100..=0x218f | 0x2460..=0x24ff | 0xfb00..=0xfb4f | 0xfe30..=0xffef | 0x1d400..=0x1d7ff | 0x1f100..=0x1f1ff))
    }

    /// Reads an address; `None` when a browser would refuse it.
    pub(crate) fn read(url: &str) -> Option<Address> {
        let url: String = url.trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
        let (scheme, rest) = url.split_once(':')?;
        let mut letters = scheme.chars();
        if !letters.next().is_some_and(|c| c.is_ascii_alphabetic()) || !letters.all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)) {
            return None;
        }
        let scheme = scheme.to_ascii_lowercase();
        let special = matches!(scheme.as_str(), "http" | "https" | "ws" | "wss" | "ftp");
        let slash = |c: char| c == '/' || (special && c == '\\');
        if !special {
            let body = &rest[..rest.find(['?', '#']).unwrap_or(rest.len())];
            let Some(after) = body.strip_prefix("//") else {
                let path = if body.starts_with('/') { resolved(body, slash) } else { body.to_string() };
                return Some(Address { host: String::new(), path });
            };
            let end = after.find('/').unwrap_or(after.len());
            let authority = after[..end].rsplit('@').next().unwrap_or_default();
            let host = authority.split(':').next().unwrap_or_default().to_lowercase();
            let path = if end == after.len() { String::new() } else { resolved(&after[end..], slash) };
            return Some(Address { host, path });
        }
        let rest = rest.trim_start_matches(slash);
        let end = rest.find(|c: char| slash(c) || c == '?' || c == '#').unwrap_or(rest.len());
        let host = host(rest[..end].rsplit('@').next().unwrap_or_default())?;
        let path = &rest[end..];
        Some(Address { host, path: resolved(&path[..path.find(['?', '#']).unwrap_or(path.len())], slash) })
    }
}

/// `/`-separated steps with `.` and `..` (also written `%2e`) resolved.
fn resolved(path: &str, slash: impl Fn(char) -> bool) -> String {
    let parts: Vec<&str> = path.split(slash).skip(1).collect();
    let mut kept: Vec<&str> = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        let dot = part.to_ascii_lowercase().replace("%2e", ".");
        if dot == ".." {
            kept.pop();
        }
        if dot != ".." && dot != "." {
            kept.push(part);
        } else if i + 1 == parts.len() {
            kept.push("");
        }
    }
    format!("/{}", kept.join("/"))
}

fn port_ok(port: &str) -> bool {
    port.is_empty() || (port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok())
}

/// A special scheme's `host[:port]`.
fn host(authority: &str) -> Option<String> {
    if let Some(v6) = authority.strip_prefix('[') {
        let (ip, after) = v6.split_once(']')?;
        let port = if after.is_empty() { "" } else { after.strip_prefix(':')? };
        let ip: Ipv6Addr = ip.parse().ok()?;
        return port_ok(port).then(|| format!("[{ip}]"));
    }
    let (name, port) = authority.split_once(':').unwrap_or((authority, ""));
    if !port_ok(port) {
        return None;
    }
    let name = folded(&decoded(name));
    if name.is_empty() || name.chars().any(|c| c <= ' ' || "#/:<>?@[\\]^|%\u{7f}\u{fffd}".contains(c)) {
        return None;
    }
    let mut parts: Vec<&str> = name.split('.').collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    let last = parts.last().copied().unwrap_or_default();
    let numeric = (!last.is_empty() && last.bytes().all(|b| b.is_ascii_digit())) || last.strip_prefix("0x").is_some_and(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
    if numeric {
        return ipv4(&parts);
    }
    Some(name)
}

fn decoded(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |at: usize| b.get(at).and_then(|x| char::from(*x).to_digit(16));
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(x), Some(y)) => {
                out.push((x * 16 + y) as u8);
                i += 3;
            }
            (byte, ..) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Lower case, with full-width forms and dots as ASCII and invisible characters left out.
fn folded(name: &str) -> String {
    name.chars()
        .filter(|c| !matches!(u32::from(*c), 0xad | 0x200b..=0x200d | 0x2060 | 0xfe00..=0xfe0f | 0xfeff))
        .map(|c| match u32::from(c) {
            0x3002 | 0xff0e | 0xff61 => '.',
            n @ 0xff01..=0xff5e => char::from_u32(n - 0xfee0).unwrap_or(c),
            _ => c,
        })
        .collect::<String>()
        .to_lowercase()
}

/// The number forms of IPv4 (`127.1`, `0x7f000001`), as browsers read them.
fn ipv4(parts: &[&str]) -> Option<String> {
    if parts.len() > 4 {
        return None;
    }
    let number = |p: &str| -> Option<u64> {
        let (digits, radix) = match p.strip_prefix("0x") {
            Some(hex) => (hex, 16),
            None if p.len() > 1 && p.starts_with('0') => (&p[1..], 8),
            None => (p, 10),
        };
        if digits.is_empty() {
            return (!p.is_empty()).then_some(0);
        }
        u64::from_str_radix(digits, radix).ok()
    };
    let numbers: Vec<u64> = parts.iter().map(|p| number(p)).collect::<Option<_>>()?;
    let (last, first) = numbers.split_last()?;
    if first.iter().any(|n| *n > 255) || *last >= 1u64 << (8 * (4 - first.len())) {
        return None;
    }
    let value = first.iter().enumerate().fold(*last, |all, (i, n)| all + (n << (8 * (3 - i))));
    Some(Ipv4Addr::from(u32::try_from(value).ok()?).to_string())
}
