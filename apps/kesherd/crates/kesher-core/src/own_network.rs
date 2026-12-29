//! `parseTailnet` of packages/shared/src/own-tailnet.ts (KS-13): the name check of `/api/own-network`. Nothing calls it
//! yet: the route that saves the name stays with the app.
//!
//! Stricter than the TypeScript in one place: of a typed address, only a plain ASCII host is read. A host that needs the
//! URL standard's rewriting (percent escapes, non-ASCII letters, extra slashes) is refused here.

use crate::agent_rules::js_space;

const SUFFIX: &str = ".ts.net";

/// One DNS label, as a tailnet name is.
fn label(t: &str) -> bool {
    let edge = |b: Option<&u8>| b.is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    let b = t.as_bytes();
    b.len() <= 63 && edge(b.first()) && edge(b.last()) && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// Whether the URL standard reads a host as an IPv4 address (its last part is a number).
fn numeric(host: &str) -> bool {
    let last = host.strip_suffix('.').unwrap_or(host).rsplit('.').next().unwrap_or_default();
    let hex = last.strip_prefix("0x").is_some_and(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
    hex || (!last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()))
}

/// The host of `scheme://…`, when `text` starts so; `Some(None)` for an address whose host is not read.
fn address_host(text: &str) -> Option<Option<String>> {
    let (scheme, rest) = text.split_once("://")?;
    let named = scheme.bytes().next().is_some_and(|b| b.is_ascii_lowercase()) && scheme.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"+.-".contains(&b));
    if !named {
        return None;
    }
    let special = matches!(scheme, "http" | "https" | "ws" | "wss" | "ftp" | "file");
    let rest: String = rest.chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let end = rest.find(|c| matches!(c, '/' | '?' | '#') || (special && c == '\\')).unwrap_or(rest.len());
    let authority = &rest[..end];
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    let (host, port) = host_port.split_once(':').unwrap_or((host_port, ""));
    let port_ok = port.bytes().all(|b| b.is_ascii_digit()) && (port.is_empty() || port.parse::<u16>().is_ok());
    let file_ok = scheme != "file" || host_port == authority && !host_port.contains(':');
    let plain = !host.is_empty() && host.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-._".contains(&b));
    Some((port_ok && file_ok && plain && !(special && numeric(host))).then(|| host.to_string()))
}

/// Every way of typing the name gives `<name>.ts.net`; an empty text clears it (`Some("")`); `None`: not a tailnet name.
pub fn parse_tailnet(input: &str) -> Option<String> {
    let mut t = input.trim_matches(js_space).to_lowercase();
    if t.is_empty() {
        return Some(t);
    }
    if t.encode_utf16().count() > 300 {
        return None;
    }
    if let Some(host) = address_host(&t) {
        t = host?;
    }
    let t = t.strip_suffix('.').unwrap_or(&t);
    let t = match t.strip_suffix(SUFFIX) {
        Some(names) => names.rsplit('.').next().unwrap_or_default(),
        None => t,
    };
    label(t).then(|| format!("{t}{SUFFIX}"))
}
