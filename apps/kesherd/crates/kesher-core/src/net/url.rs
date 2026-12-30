//! The narrow reader of web addresses (no user name, no encoded or non-ASCII host), used by every outbound fetch.

use std::net::{Ipv4Addr, Ipv6Addr};

/// An address the web tools may consider: `scheme://host[:port]path`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    /// `http:` or `https:`.
    pub protocol: &'static str,
    /// The host in lower case; IPv4 in dotted form, IPv6 compressed in brackets.
    pub host: String,
    /// The port when it is not the scheme's own.
    pub port: Option<u16>,
    /// Path and query, starting with `/`, with nothing unprintable in it. No fragment.
    pub path: String,
}

impl Url {
    /// `url.href`.
    pub fn href(&self) -> String {
        let port = self.port.map_or_else(String::new, |p| format!(":{p}"));
        format!("{}//{}{port}{}", self.protocol, self.host, self.path)
    }

    /// Reads an address. `None` for anything that could be read two ways.
    pub fn parse(raw: &str) -> Option<Url> {
        let raw = raw.trim_matches(|c: char| c <= ' ');
        let (scheme, rest) = raw.split_once("://")?;
        let (protocol, default) = match scheme.to_ascii_lowercase().as_str() {
            "http" => ("http:", 80),
            "https" => ("https:", 443),
            _ => return None,
        };
        let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let (authority, path) = rest.split_at(end);
        if authority.contains(['@', '\\', '%']) {
            return None;
        }
        let (host, port) = match authority.strip_prefix('[') {
            Some(v6) => {
                let (ip, after) = v6.split_once(']')?;
                (format!("[{}]", browser_v6(ip.parse().ok()?)), if after.is_empty() { None } else { Some(after.strip_prefix(':')?) })
            }
            None => {
                let (host, port) = authority.split_once(':').map_or((authority, None), |(h, p)| (h, Some(p)));
                (host_name(host)?, port)
            }
        };
        let port = match port {
            None | Some("") => None,
            Some(p) if p.bytes().all(|b| b.is_ascii_digit()) => Some(p.parse::<u16>().ok()?).filter(|p| *p != default),
            Some(_) => return None,
        };
        let path = path.split('#').next().unwrap_or_default();
        if path.chars().any(|c| c.is_control() || c == '\\') {
            return None;
        }
        let mut clean = if path.starts_with('/') { String::new() } else { "/".to_string() };
        for b in path.bytes() {
            if b > b' ' && b < 0x7f && !b"\"<>`".contains(&b) {
                clean.push(char::from(b));
            } else {
                clean.push_str(&format!("%{b:02X}"));
            }
        }
        Some(Url { protocol, host, port, path: clean })
    }

    /// Where a redirect to `location` leads.
    pub fn join(&self, location: &str) -> Option<Url> {
        let to = location.trim_matches(|c: char| c <= ' ');
        let scheme = to.find(':').filter(|at| *at > 0 && to[..*at].bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b)));
        if scheme.is_some() {
            return Url::parse(to);
        }
        if let Some(rest) = to.strip_prefix("//") {
            return Url::parse(&format!("{}//{rest}", self.protocol));
        }
        let base = self.path.split('?').next().unwrap_or("/");
        let path = if to.starts_with('/') {
            to.to_string()
        } else if to.is_empty() || to.starts_with('#') {
            self.path.clone()
        } else if to.starts_with('?') {
            format!("{base}{to}")
        } else {
            format!("{}{to}", &base[..=base.rfind('/').unwrap_or(0)])
        };
        let at = path.find(['?', '#']).unwrap_or(path.len());
        let (dirs, query) = path.split_at(at);
        let mut kept: Vec<&str> = Vec::new();
        let parts: Vec<&str> = dirs.split('/').skip(1).collect();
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
        let port = self.port.map_or_else(String::new, |p| format!(":{p}"));
        Url::parse(&format!("{}//{}{port}/{}{query}", self.protocol, self.host, kept.join("/")))
    }
}

/// An IPv6 address as browsers write it: a mapped IPv4 address stays in hex.
fn browser_v6(ip: Ipv6Addr) -> String {
    if ip.to_ipv4_mapped().is_none() {
        return ip.to_string();
    }
    let s = ip.segments();
    format!("::ffff:{:x}:{:x}", s[6], s[7])
}

/// A host name, with the number forms of IPv4 (`127.1`, `0x7f000001`, `2130706433`) read as browsers read them.
pub(crate) fn host_name(host: &str) -> Option<String> {
    if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b)) {
        return None;
    }
    let host = host.to_ascii_lowercase();
    let mut parts: Vec<&str> = host.split('.').collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    let number = |p: &str| -> Option<u64> {
        let (digits, radix) = if let Some(hex) = p.strip_prefix("0x") {
            (hex, 16)
        } else if p.len() > 1 && p.starts_with('0') {
            (&p[1..], 8)
        } else {
            (p, 10)
        };
        if digits.is_empty() {
            return (!p.is_empty()).then_some(0);
        }
        u64::from_str_radix(digits, radix).ok()
    };
    let last = parts.last().copied().unwrap_or_default();
    let numeric = (!last.is_empty() && last.bytes().all(|b| b.is_ascii_digit())) || last.strip_prefix("0x").is_some_and(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
    if !numeric {
        return Some(host);
    }
    if parts.len() > 4 {
        return None;
    }
    let numbers: Vec<u64> = parts.iter().map(|p| number(p)).collect::<Option<_>>()?;
    let (last, first) = numbers.split_last()?;
    if first.iter().any(|n| *n > 255) || *last >= 1u64 << (8 * (4 - first.len())) {
        return None;
    }
    let value = first.iter().enumerate().fold(*last, |all, (i, n)| all + (n << (8 * (3 - i))));
    Some(Ipv4Addr::from(u32::try_from(value).ok()?).to_string())
}
