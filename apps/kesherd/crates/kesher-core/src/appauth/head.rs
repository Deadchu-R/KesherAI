//! A request head as the front takes it (FG-01): the headers as Node hands them to the app's hook, and anything that
//! could be read two ways refused before any check. Stricter than Node: HTTP/1.1 only, a `Host`, no chunked body.

use super::guards::BODY_LIMIT;

/// The longest head read (Node's `maxHeaderSize`).
pub const HEAD_LIMIT: usize = 16 * 1024;
/// The most header lines taken.
pub const HEADER_COUNT: usize = 100;

/// Headers a check reads: a second one, or a byte outside ASCII, could be read two ways.
const ONCE: [&str; 11] = [
    "host",
    "authorization",
    "x-api-key",
    "origin",
    "content-length",
    "transfer-encoding",
    "sec-fetch-site",
    "sec-fetch-mode",
    "cf-connecting-ip",
    "tailscale-funnel-request",
    "access-control-request-method",
];

/// Headers of which Node keeps the first and drops the rest.
const FIRST: [&str; 12] = [
    "age", "content-type", "etag", "expires", "from", "if-modified-since", "if-unmodified-since", "last-modified", "location", "referer", "server", "user-agent",
];

/// Why a request is not let in: the status and the words.
pub type Refusal = (u16, &'static str);

const BAD: Refusal = (400, "bad request");

/// One parsed head.
#[derive(Clone, PartialEq, Eq)]
pub struct Head {
    /// Upper-case letters.
    pub method: String,
    /// The path and query as sent: visible ASCII.
    pub url: String,
    /// Lower-case names, one value each.
    pub headers: Vec<(String, String)>,
    /// The body's length.
    pub length: usize,
}

// No derive: the headers and the query carry keys.
impl std::fmt::Debug for Head {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Head {{ method: {}, length: {} }}", self.method, self.length)
    }
}

fn token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)
}

/// Parses everything before the blank line.
///
/// # Errors
/// A head that is not plain HTTP/1.1, or that two readers could read differently.
pub fn parse(bytes: &[u8]) -> Result<Head, Refusal> {
    let mut lines = Vec::new();
    let mut rest = bytes;
    while let Some(at) = rest.windows(2).position(|w| w == b"\r\n") {
        lines.push(&rest[..at]);
        rest = &rest[at + 2..];
    }
    lines.push(rest);
    // A lone CR or LF is a control character like any other.
    if lines.iter().any(|l| l.iter().any(|b| b.is_ascii_control() && *b != b'\t')) {
        return Err(BAD);
    }
    let first = std::str::from_utf8(lines[0]).map_err(|_| BAD)?;
    let [method, url, "HTTP/1.1"] = first.split(' ').collect::<Vec<_>>()[..] else { return Err(BAD) };
    if method.is_empty() || !method.bytes().all(|b| b.is_ascii_uppercase()) || !url.starts_with('/') || !url.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(BAD);
    }
    if lines.len() > HEADER_COUNT + 1 {
        return Err((431, "too many headers"));
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in &lines[1..] {
        let colon = line.iter().position(|b| *b == b':').ok_or(BAD)?;
        let (name, value) = (&line[..colon], &line[colon + 1..]);
        if name.is_empty() || !name.iter().all(|b| token_byte(*b)) {
            return Err(BAD);
        }
        let name = String::from_utf8_lossy(name).to_ascii_lowercase();
        // Node reads header bytes as latin1 and trims only spaces and tabs.
        let value: String = value.iter().map(|b| char::from(*b)).collect();
        let value = value.trim_matches([' ', '\t']).to_string();
        let checked = ONCE.contains(&name.as_str());
        if checked && !value.is_ascii() {
            return Err(BAD);
        }
        match headers.iter_mut().find(|(n, _)| *n == name) {
            None => headers.push((name, value)),
            Some(_) if checked => return Err((400, "a header given twice")),
            Some(_) if FIRST.contains(&name.as_str()) => {}
            Some((_, held)) => {
                held.push_str(if name == "cookie" { "; " } else { ", " });
                held.push_str(&value);
            }
        }
    }
    let given = |name: &str| headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str());
    if given("host").is_none_or(str::is_empty) || given("transfer-encoding").is_some() {
        return Err(BAD);
    }
    let length = match given("content-length") {
        None => 0,
        Some(n) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => n.parse().ok().filter(|n| *n <= BODY_LIMIT).ok_or((413, "Request body is too large"))?,
        Some(_) => return Err(BAD),
    };
    Ok(Head { method: method.to_string(), url: url.to_string(), headers, length })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_come_as_node_gives_them_and_two_readings_are_refused() {
        let head = parse(b"GET /a?b=1 HTTP/1.1\r\nHost: \t pc \r\nAccept: a\r\nAccept: b\r\nCookie: x=1\r\nCookie: y=2\r\nUser-Agent: \xe9\r\nUser-Agent: z").unwrap();
        let pairs: Vec<(&str, &str)> = head.headers.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
        assert_eq!(pairs, [("host", "pc"), ("accept", "a, b"), ("cookie", "x=1; y=2"), ("user-agent", "\u{e9}")]);
        for extra in ["Host: pc", "Sec-Fetch-Site: cross-site\r\nSec-Fetch-Site: cross-site", "Origin: a\r\norigin: a", "Transfer-Encoding: chunked", "Content-Length: +1", "Content-Length: 1, 1", " folded: x", "Name : x", "nocolon", "A: b\nOrigin: c", "A: b\rc", "Authorization: \u{a0}x"] {
            assert!(parse(format!("GET / HTTP/1.1\r\nHost: pc\r\n{extra}").as_bytes()).is_err(), "{extra:?}");
        }
        for line in ["GET / HTTP/1.0", "get / HTTP/1.1", "GET http://pc/ HTTP/1.1", "GET  / HTTP/1.1", "GET /a b HTTP/1.1", "GET /\u{e9} HTTP/1.1"] {
            assert!(parse(format!("{line}\r\nHost: pc").as_bytes()).is_err(), "{line:?}");
        }
        assert!(parse(b"GET / HTTP/1.1").is_err(), "no Host");
        assert_eq!(parse(format!("POST / HTTP/1.1\r\nHost: pc\r\nContent-Length: {}", BODY_LIMIT + 1).as_bytes()).unwrap_err().0, 413);
        assert_eq!(parse(format!("GET / HTTP/1.1\r\nHost: pc{}", "\r\na: b".repeat(HEADER_COUNT)).as_bytes()).unwrap_err().0, 431);
    }
}
