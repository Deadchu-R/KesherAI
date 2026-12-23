//! Integration tests for the HTTP request head parser and the JSON / SSE response helpers.

use kesher_core::{error_body, heartbeat_json, hello_json, json_response, parse_request, sse_event, MAX_HEAD};

#[test]
fn parses_a_plain_request() {
    let r = parse_request(b"GET /v1/health HTTP/1.1\r\nHost: x").unwrap();
    assert_eq!((r.method.as_str(), r.path.as_str(), r.query.as_str()), ("GET", "/v1/health", ""));
    assert_eq!(r.header("host"), Some("x"));
}

#[test]
fn rejects_missing_or_extra_spaces() {
    for head in [
        "GET  / HTTP/1.1",
        "GET / HTTP/1.1 ",
        " GET / HTTP/1.1",
        "GET /  HTTP/1.1",
        "GET\t/ HTTP/1.1",
        "GET/ HTTP/1.1",
        "GET /HTTP/1.1",
        "",
        " ",
    ] {
        assert!(parse_request(head.as_bytes()).is_err(), "should reject {head:?}");
    }
}

#[test]
fn rejects_missing_or_bad_version() {
    for head in ["GET /", "GET / ", "GET / HTTP/2", "GET / HTTP", "GET / http/1.1", "GET / FOO/1.1"] {
        assert!(parse_request(head.as_bytes()).is_err(), "should reject {head:?}");
    }
    assert!(parse_request(b"GET / HTTP/1.0").is_ok());
}

#[test]
fn header_names_in_any_case() {
    let r = parse_request(b"GET / HTTP/1.1\r\nAUTHORIZATION: Bearer t\r\nx-MiXeD:  v \r\n").unwrap();
    assert_eq!(r.header("authorization"), Some("Bearer t"));
    assert_eq!(r.header("Authorization"), Some("Bearer t"));
    assert_eq!(r.header("X-Mixed"), Some("v"));
    assert!(r.headers.iter().all(|(n, _)| n.chars().all(|c| !c.is_ascii_uppercase())));
}

#[test]
fn bad_headers_are_rejected() {
    for head in [
        "GET / HTTP/1.1\r\nno colon",
        "GET / HTTP/1.1\r\n: empty name",
        "GET / HTTP/1.1\r\nBad Name: v",
        "GET / HTTP/1.1\r\nName : v",
    ] {
        assert!(parse_request(head.as_bytes()).is_err(), "should reject {head:?}");
    }
}

#[test]
fn repeated_headers_keep_order_and_first_wins() {
    let r = parse_request(b"GET / HTTP/1.1\r\nX-A: 1\r\nx-a: 2\r\nX-A: 3").unwrap();
    assert_eq!(r.headers.len(), 3);
    assert_eq!(r.header("x-a"), Some("1"));
    let values: Vec<_> = r.headers.iter().map(|(_, v)| v.as_str()).collect();
    assert_eq!(values, ["1", "2", "3"]);
}

#[test]
fn header_value_may_hold_colons_and_be_empty() {
    let r = parse_request(b"GET / HTTP/1.1\r\nHost: a:8080\r\nEmpty:").unwrap();
    assert_eq!(r.header("host"), Some("a:8080"));
    assert_eq!(r.header("empty"), Some(""));
}

#[test]
fn query_strings() {
    let r = parse_request(b"GET /a HTTP/1.1").unwrap();
    assert_eq!((r.path.as_str(), r.query.as_str()), ("/a", ""));
    let r = parse_request(b"GET /a? HTTP/1.1").unwrap();
    assert_eq!((r.path.as_str(), r.query.as_str()), ("/a", ""));
    let r = parse_request(b"GET /a?x=1&y=2 HTTP/1.1").unwrap();
    assert_eq!((r.path.as_str(), r.query.as_str()), ("/a", "x=1&y=2"));
    assert_eq!(r.query_value("y").as_deref(), Some("2"));
    let r = parse_request(b"GET /a?x=1?y=2 HTTP/1.1").unwrap();
    assert_eq!((r.path.as_str(), r.query.as_str()), ("/a", "x=1?y=2"));
    let r = parse_request(b"GET /a?x=a%20b+c&x=%zz HTTP/1.1").unwrap();
    assert_eq!(r.query_value("x").as_deref(), Some("a b c"));
    assert_eq!(r.query_values("x"), None);
}

#[test]
fn very_long_lines_do_not_panic() {
    let long = "a".repeat(MAX_HEAD * 4);
    let head = format!("GET /{long}?q={long} HTTP/1.1\r\nX-Long: {long}");
    let r = parse_request(head.as_bytes()).unwrap();
    assert_eq!(r.path.len(), long.len() + 1);
    assert_eq!(r.header("x-long").map(str::len), Some(long.len()));
    assert!(parse_request(format!("{long} / HTTP/1.1").as_bytes()).is_ok());
    assert!(parse_request(long.as_bytes()).is_err());
}

#[test]
fn non_ascii_bytes() {
    let r = parse_request("GET /é?q=ü HTTP/1.1\r\nX-Name: שלום".as_bytes()).unwrap();
    assert_eq!(r.path, "/é");
    assert_eq!(r.header("x-name"), Some("שלום"));
    assert!(parse_request(b"GET /\xff HTTP/1.1").is_err());
    assert!(parse_request(b"GET / HTTP/1.1\r\nX: \xc3").is_err());
    // Non-ASCII header names are lower-cased only in ASCII; they must not panic.
    assert!(parse_request("GET / HTTP/1.1\r\nÄb: v".as_bytes()).is_ok());
}

#[test]
fn blank_line_ends_the_headers() {
    let r = parse_request(b"GET / HTTP/1.1\r\nA: 1\r\n\r\nnot a header").unwrap();
    assert_eq!(r.headers.len(), 1);
}

/// A tiny xorshift generator, so the random test is repeatable.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

#[test]
fn random_input_never_panics() {
    let pieces: [&[u8]; 14] = [
        b"GET", b" ", b"/", b"?", b"&", b"=", b"HTTP/1.1", b"\r\n", b":", b"%", b"\xff", "é".as_bytes(), b"Host", b"\0",
    ];
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for _ in 0..5000 {
        let mut head = Vec::new();
        for _ in 0..(rng.next() % 40) {
            if rng.next().is_multiple_of(4) {
                head.push((rng.next() & 0xff) as u8);
            } else {
                head.extend_from_slice(pieces[(rng.next() % pieces.len() as u64) as usize]);
            }
        }
        if let Ok(r) = parse_request(&head) {
            assert!(r.path.starts_with('/'));
            let _ = r.query_value("a");
            let _ = r.query_values("a");
            let _ = r.header("host");
        }
    }
}

/// A minimal check that `s` is one JSON object `{"error":"…"}` with a properly escaped string.
fn error_message(body: &str) -> Option<String> {
    let inner = body.strip_prefix("{\"error\":\"")?.strip_suffix("\"}")?;
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return None,
            c if c < ' ' => return None,
            '\\' => match chars.next()? {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                'u' => {
                    let hex: String = chars.by_ref().take(4).collect();
                    out.push(char::from_u32(u32::from_str_radix(&hex, 16).ok()?)?);
                }
                _ => return None,
            },
            c => out.push(c),
        }
    }
    Some(out)
}

#[test]
fn error_body_plain_text() {
    assert_eq!(error_body("not found"), "{\"error\":\"not found\"}");
}

#[test]
fn error_body_escapes_quotes_and_control_characters() {
    for msg in ["say \"hi\"", "back\\slash", "line\nbreak", "tab\there", "nul\0byte", "\r\n\u{1}\u{1f}", "שלום \"é\""] {
        let body = error_body(msg);
        assert!(!body.contains('\n') && !body.contains('\0'), "raw control character in {body:?}");
        assert_eq!(error_message(&body).as_deref(), Some(msg), "body {body:?}");
    }
}

#[test]
fn json_response_has_a_matching_content_length() {
    let body = error_body("é");
    let r = json_response(404, &body);
    assert!(r.starts_with("HTTP/1.1 404 Not Found\r\n"));
    let (head, rest) = r.split_once("\r\n\r\n").unwrap();
    assert_eq!(rest, body);
    assert!(head.contains(&format!("Content-Length: {}", body.len())));
    assert!(json_response(401, "{}").contains("WWW-Authenticate: Bearer\r\n"));
    assert!(json_response(426, "{}").contains("Upgrade: websocket\r\n"));
    assert!(json_response(999, "{}").starts_with("HTTP/1.1 999 Error\r\n"));
}

#[test]
fn sse_and_small_json_helpers() {
    assert_eq!(sse_event("hello", "{}"), "event: hello\ndata: {}\n\n");
    assert_eq!(heartbeat_json(3, 99), "{\"seq\":3,\"at\":99}");
    assert_eq!(heartbeat_json(u64::MAX, u128::MAX), format!("{{\"seq\":{},\"at\":{}}}", u64::MAX, u128::MAX));
    let hello = hello_json();
    assert!(hello.starts_with("{\"service\":\"") && hello.ends_with("\"}"));
    assert!(hello.contains("\"version\":\"") && hello.contains("\"rpc\":\""));
}
