//! QR pairing: the daemon shows `kesher-daemon://pair?v=1&h=..&p=..&fp=..&c=..&e=..`; the phone pins `fp` (the
//! SHA-256 of the daemon's TLS certificate) and sends `c` once with its own client certificate, which the daemon pins.

use crate::VERSION;

const PREFIX: &str = "kesher-daemon://pair?";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingOffer {
    pub host: String,
    pub port: u16,
    /// 64 lowercase hex chars.
    pub cert_sha256: String,
    pub code: String,
    /// Unix ms.
    pub expires_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    NotPairing,
    Version,
    BadField,
    Expired,
}

/// `AB:CD..` or plain hex to 64 lowercase hex chars; `None` if it is not a SHA-256 fingerprint.
pub fn normalize_fingerprint(fp: &str) -> Option<String> {
    let hex: String = fp.chars().filter(|c| *c != ':' && !c.is_whitespace()).collect::<String>().to_ascii_lowercase();
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hex)
    } else {
        None
    }
}

/// Constant-time compare of two fingerprints; an invalid one never matches.
pub fn fingerprint_matches(pinned: &str, presented: &str) -> bool {
    match (normalize_fingerprint(pinned), normalize_fingerprint(presented)) {
        (Some(a), Some(b)) => a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0,
        _ => false,
    }
}

fn host_ok(h: &str) -> bool {
    !h.is_empty() && h.len() <= 253 && h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b':' || b == b'-')
}

fn code_ok(c: &str) -> bool {
    (6..=32).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Builds the QR URI. Every field is URL-safe once validated, so no escaping is needed.
pub fn pairing_uri(o: &PairingOffer) -> Result<String, Refusal> {
    let fp = normalize_fingerprint(&o.cert_sha256).ok_or(Refusal::BadField)?;
    if !host_ok(&o.host) || o.port == 0 || !code_ok(&o.code) {
        return Err(Refusal::BadField);
    }
    // ':' in an IPv6 host is written as %3A, the same as URLSearchParams does.
    let host = o.host.replace(':', "%3A");
    Ok(format!("{PREFIX}v={VERSION}&h={host}&p={}&fp={fp}&c={}&e={}", o.port, o.code, o.expires_at))
}

/// Parses a scanned URI and refuses it once `now_ms` reaches the expiry.
pub fn parse_pairing_uri(uri: &str, now_ms: u64) -> Result<PairingOffer, Refusal> {
    let query = uri.strip_prefix(PREFIX).ok_or(Refusal::NotPairing)?;
    let mut v = None;
    let (mut h, mut p, mut fp, mut c, mut e) = (None, None, None, None, None);
    for pair in query.split('&') {
        let (k, val) = pair.split_once('=').unwrap_or((pair, ""));
        let val = val.replace("%3A", ":").replace("%3a", ":");
        match k {
            "v" => v = Some(val),
            "h" => h = Some(val),
            "p" => p = val.parse::<u16>().ok(),
            "fp" => fp = normalize_fingerprint(&val),
            "c" => c = Some(val),
            "e" => e = val.parse::<u64>().ok(),
            _ => {}
        }
    }
    if v != Some(VERSION.to_string()) {
        return Err(Refusal::Version);
    }
    let (host, port, cert_sha256, code, expires_at) = match (h, p, fp, c, e) {
        (Some(h), Some(p), Some(fp), Some(c), Some(e)) if host_ok(&h) && p != 0 && code_ok(&c) => (h, p, fp, c, e),
        _ => return Err(Refusal::BadField),
    };
    if now_ms >= expires_at {
        return Err(Refusal::Expired);
    }
    Ok(PairingOffer { host, port, cert_sha256, code, expires_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer() -> PairingOffer {
        PairingOffer { host: "192.168.1.20".into(), port: 47801, cert_sha256: "ab".repeat(32), code: "K7Q2X9PZ".into(), expires_at: 1_000_000 }
    }

    #[test]
    fn round_trip_and_pin() {
        let uri = pairing_uri(&offer()).unwrap();
        assert_eq!(parse_pairing_uri(&uri, 999_999), Ok(offer()));
        assert!(fingerprint_matches(&"ab".repeat(32), &format!("{}AB", "AB:".repeat(31))));
        assert!(!fingerprint_matches(&"ab".repeat(32), &"cd".repeat(32)));
    }

    #[test]
    fn refusals() {
        let uri = pairing_uri(&offer()).unwrap();
        assert_eq!(parse_pairing_uri(&uri, 1_000_000), Err(Refusal::Expired));
        assert_eq!(parse_pairing_uri("https://example.com", 0), Err(Refusal::NotPairing));
        assert_eq!(parse_pairing_uri(&uri.replace("v=1", "v=9"), 0), Err(Refusal::Version));
        let mut bad = offer();
        bad.code = "abc".into();
        assert_eq!(pairing_uri(&bad), Err(Refusal::BadField));
    }
}
