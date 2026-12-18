//! W3C Trace Context (https://www.w3.org/TR/trace-context/): the `traceparent` header.
//!
//! Format: `00-<trace_id 32 hex>-<parent_id 16 hex>-<flags 2 hex>`, lowercase. All-zero ids and version `ff` are
//! invalid. A request without a valid header starts a new trace; every span inside it keeps the same `trace_id`.

/// One span's place in a trace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TraceContext {
    /// 32 lowercase hex chars, shared by every span of the trace.
    pub trace_id: String,
    /// 16 lowercase hex chars, this span's id.
    pub span_id: String,
    /// The caller's span id, when the trace came in from outside.
    pub parent_span_id: Option<String>,
    /// Trace flags (bit 0 = sampled).
    pub flags: u8,
}

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn all_zero(s: &str) -> bool {
    s.bytes().all(|b| b == b'0')
}

/// Random lowercase hex of `bytes` bytes (never all zero).
pub fn random_hex(bytes: usize) -> String {
    loop {
        let mut buf = vec![0u8; bytes];
        getrandom::fill(&mut buf).expect("OS random source");
        if buf.iter().any(|b| *b != 0) {
            return buf.iter().map(|b| format!("{b:02x}")).collect();
        }
    }
}

/// Reads a `traceparent` header. Returns the caller's `(trace_id, parent_id, flags)` or `None` when invalid.
pub fn parse_traceparent(header: &str) -> Option<(String, String, u8)> {
    let header = header.trim();
    if header.len() < 55 {
        return None;
    }
    let version = header.get(0..2)?;
    if !is_hex(version, 2) || version == "ff" {
        return None;
    }
    // Version 00 is exactly 55 chars; a later version may append fields after a '-'.
    if version == "00" && header.len() != 55 {
        return None;
    }
    if header.len() > 55 && header.as_bytes()[55] != b'-' {
        return None;
    }
    let bytes = header.as_bytes();
    if bytes[2] != b'-' || bytes[35] != b'-' || bytes[52] != b'-' {
        return None;
    }
    let trace_id = &header[3..35];
    let parent_id = &header[36..52];
    let flags = &header[53..55];
    if !is_hex(trace_id, 32) || !is_hex(parent_id, 16) || !is_hex(flags, 2) || all_zero(trace_id) || all_zero(parent_id) {
        return None;
    }
    Some((trace_id.to_string(), parent_id.to_string(), u8::from_str_radix(flags, 16).ok()?))
}

impl TraceContext {
    /// A new trace with a new root span (sampled).
    pub fn new_root() -> Self {
        TraceContext { trace_id: random_hex(16), span_id: random_hex(8), parent_span_id: None, flags: 1 }
    }

    /// The server span for an incoming request: continues the caller's trace, or starts a new one.
    pub fn from_header(header: Option<&str>) -> Self {
        match header.and_then(parse_traceparent) {
            Some((trace_id, parent, flags)) => {
                TraceContext { trace_id, span_id: random_hex(8), parent_span_id: Some(parent), flags }
            }
            None => Self::new_root(),
        }
    }

    /// A child span in the same trace (for a handoff, a model call, a tool run).
    pub fn child(&self) -> Self {
        TraceContext {
            trace_id: self.trace_id.clone(),
            span_id: random_hex(8),
            parent_span_id: Some(self.span_id.clone()),
            flags: self.flags,
        }
    }

    /// The `traceparent` header value for calls made from this span.
    pub fn header(&self) -> String {
        format!("00-{}-{}-{:02x}", self.trace_id, self.span_id, self.flags)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    #[test]
    fn parses_the_spec_example() {
        let (t, p, f) = parse_traceparent(GOOD).unwrap();
        assert_eq!(t, "4bf92f3577b34da6a3ce929d0e0e4736");
        assert_eq!(p, "00f067aa0ba902b7");
        assert_eq!(f, 1);
    }

    #[test]
    fn rejects_bad_headers() {
        assert!(parse_traceparent("").is_none());
        assert!(parse_traceparent("ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01").is_none());
        assert!(parse_traceparent("00-00000000000000000000000000000000-00f067aa0ba902b7-01").is_none());
        assert!(parse_traceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01").is_none());
        assert!(parse_traceparent("00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01").is_none());
        assert!(parse_traceparent(&format!("{GOOD}-extra")).is_none());
        assert!(parse_traceparent(&format!("01{}-extra", &GOOD[2..])).is_some());
    }

    #[test]
    fn continues_or_starts_a_trace() {
        let s = TraceContext::from_header(Some(GOOD));
        assert_eq!(s.trace_id, "4bf92f3577b34da6a3ce929d0e0e4736");
        assert_eq!(s.parent_span_id.as_deref(), Some("00f067aa0ba902b7"));
        assert_ne!(s.span_id, "00f067aa0ba902b7");
        let c = s.child();
        assert_eq!(c.trace_id, s.trace_id);
        assert_eq!(c.parent_span_id.as_deref(), Some(s.span_id.as_str()));
        let fresh = TraceContext::from_header(Some("junk"));
        assert!(fresh.parent_span_id.is_none());
        assert!(parse_traceparent(&fresh.header()).is_some());
    }
}
