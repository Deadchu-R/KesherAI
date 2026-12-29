//! Who may talk to kesherd: loopback addresses only, and a bearer token on every request.

use std::net::IpAddr;

use crate::protocol::{MIN_TOKEN_LEN, TOKEN_ENV};

/// Refuses any address that is not loopback: kesherd is never reachable from another machine.
pub fn check_bind(ip: IpAddr) -> Result<(), String> {
    if ip.is_loopback() {
        Ok(())
    } else {
        Err(format!("kesherd binds to loopback only (127.0.0.1); refused {ip}"))
    }
}

/// Checks the token from the environment. The error never contains the value.
pub fn read_token(raw: Option<String>) -> Result<String, String> {
    let t = raw.map(|s| s.trim().to_string()).unwrap_or_default();
    if t.is_empty() {
        return Err(format!("{TOKEN_ENV} is not set: kesherd needs a token and has no default"));
    }
    if t.chars().count() < MIN_TOKEN_LEN {
        return Err(format!("{TOKEN_ENV} is too short (at least {MIN_TOKEN_LEN} characters)"));
    }
    if t.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("{TOKEN_ENV} must not contain spaces or control characters"));
    }
    Ok(t)
}

/// Compares two byte strings in time that depends only on their lengths.
pub fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether an `Authorization` header carries this token as `Bearer <token>`.
pub fn token_ok(header: Option<&str>, token: &str) -> bool {
    let Some(h) = header else { return false };
    let h = h.trim();
    let b = h.as_bytes();
    if b.len() < 7 || !b[..7].eq_ignore_ascii_case(b"bearer ") {
        return false;
    }
    same_bytes(b[7..].trim_ascii(), token.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "test-token-0123456789";

    #[test]
    fn token_is_required_and_never_echoed() {
        assert!(read_token(None).is_err());
        assert!(read_token(Some("  ".into())).is_err());
        let short = "abc123";
        let e = read_token(Some(short.into())).unwrap_err();
        assert!(!e.contains(short));
        assert!(read_token(Some("has space inside 0123".into())).is_err());
        assert_eq!(read_token(Some(format!(" {TOKEN} "))).unwrap(), TOKEN);
    }

    #[test]
    fn bearer_check() {
        assert!(token_ok(Some(&format!("Bearer {TOKEN}")), TOKEN));
        assert!(token_ok(Some(&format!("bearer {TOKEN}")), TOKEN));
        assert!(!token_ok(None, TOKEN));
        assert!(!token_ok(Some(TOKEN), TOKEN));
        assert!(!token_ok(Some("Bearer "), TOKEN));
        assert!(!token_ok(Some(&format!("Bearer {TOKEN}x")), TOKEN));
        assert!(!token_ok(Some(&format!("Basic {TOKEN}")), TOKEN));
        assert!(!token_ok(Some("Beaéé ér x"), TOKEN));
    }
}
