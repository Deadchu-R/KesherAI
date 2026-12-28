//! The WebSocket protocol (RFC 6455) as far as `/v1/socket` needs it, by hand in std: the handshake, reading masked
//! client frames, writing frames, and the small JSON messages in them. No extensions, text messages only.
//!
//! The connection loop is in [`crate::server`]; nothing here touches a socket, so all of it is tested with bytes.

use crate::protocol::Request;

/// The longest client message, over all its frames.
pub const MAX_MESSAGE: usize = 4 * 1024;
/// The longest payload of a ping, pong or close frame (RFC 6455, 5.5).
const MAX_CONTROL: usize = 125;
/// The largest `id` a call may have: JavaScript's `Number.MAX_SAFE_INTEGER`.
const MAX_ID: u64 = (1 << 53) - 1;

/// Close code: the client broke the protocol.
pub const CLOSE_PROTOCOL: u16 = 1002;
/// Close code: a binary message (only text is taken).
pub const CLOSE_UNSUPPORTED: u16 = 1003;
/// Close code: a text message that is not UTF-8.
pub const CLOSE_NOT_UTF8: u16 = 1007;
/// Close code: a message that is not a call.
pub const CLOSE_POLICY: u16 = 1008;
/// Close code: a message longer than [`MAX_MESSAGE`].
pub const CLOSE_TOO_BIG: u16 = 1009;

/// SHA-1, for the handshake's answer (RFC 6455 fixes it) and the log patterns' ids; nothing secret rests on it.
pub(crate) fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476, 0xc3d2_e1f0];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&(data.len() as u64 * 8).to_be_bytes());
    for block in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for (word, b) in w.iter_mut().zip(block.as_chunks::<4>().0) {
            *word = u32::from_be_bytes(*b);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5a82_7999),
                20..=39 => (b ^ c ^ d, 0x6ed9_eba1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1b_bcdc),
                _ => (b ^ c ^ d, 0xca62_c1d6u32),
            };
            let next = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*word);
            (e, d, c, b, a) = (d, c, b.rotate_left(30), a, next);
        }
        for (sum, v) in h.iter_mut().zip([a, b, c, d, e]) {
            *sum = sum.wrapping_add(v);
        }
    }
    let mut out = [0u8; 20];
    for (to, v) in out.as_chunks_mut::<4>().0.iter_mut().zip(h) {
        *to = v.to_be_bytes();
    }
    out
}

/// Base64 with padding.
pub(crate) fn base64(data: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            let digit = ABC[(n >> (18 - 6 * i)) as usize & 63] as char;
            out.push(if i <= c.len() { digit } else { '=' });
        }
    }
    out
}

/// The `Sec-WebSocket-Accept` value for a client's key.
pub(crate) fn accept_key(key: &str) -> String {
    base64(&sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes()))
}

/// Checks the upgrade headers of a request that already passed the token check.
///
/// # Returns
/// The `Sec-WebSocket-Accept` value, or the error status and message.
pub fn upgrade(req: &Request) -> Result<String, (u16, &'static str)> {
    let lists = |name: &str, want: &str| req.header(name).is_some_and(|v| v.split(',').any(|p| p.trim().eq_ignore_ascii_case(want)));
    if !lists("upgrade", "websocket") || !lists("connection", "upgrade") || req.header("sec-websocket-version") != Some("13") {
        return Err((426, "a WebSocket upgrade (version 13) is required"));
    }
    // 16 bytes in base64: 22 digits and two `=`.
    let key = req.header("sec-websocket-key").unwrap_or_default();
    let digits = key.strip_suffix("==").unwrap_or_default();
    if digits.len() != 22 || !digits.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/') {
        return Err((400, "bad Sec-WebSocket-Key"));
    }
    Ok(accept_key(key))
}

/// The answer that turns the connection into a WebSocket.
pub fn upgrade_response(accept: &str) -> String {
    format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n")
}

fn frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = vec![0x80 | opcode];
    match payload.len() {
        n if n <= MAX_CONTROL => out.push(n as u8),
        n if n <= usize::from(u16::MAX) => {
            out.push(126);
            out.extend_from_slice(&(n as u16).to_be_bytes());
        }
        n => {
            out.push(127);
            out.extend_from_slice(&(n as u64).to_be_bytes());
        }
    }
    out.extend_from_slice(payload);
    out
}

/// A text message in one frame.
pub fn text_frame(text: &str) -> Vec<u8> {
    frame(0x1, text.as_bytes())
}

/// The answer to a ping, with the ping's payload.
pub fn pong_frame(payload: &[u8]) -> Vec<u8> {
    frame(0xa, payload)
}

/// A close frame; `None` answers a close that gave no code.
pub fn close_frame(code: Option<u16>) -> Vec<u8> {
    match code {
        Some(c) => frame(0x8, &c.to_be_bytes()),
        None => frame(0x8, &[]),
    }
}

/// What the client sent.
#[derive(Debug, PartialEq)]
pub enum Incoming {
    /// A whole text message (its frames joined).
    Text(String),
    /// A ping: answer with [`pong_frame`].
    Ping(Vec<u8>),
    /// The client closes, with this code when it gave one.
    Close(Option<u16>),
}

/// Joins the bytes the client sends into messages, however they are split over reads and frames. After an error (a
/// close code) the connection has to be closed.
#[derive(Debug, Default)]
pub struct Decoder {
    buf: Vec<u8>,
    /// The start of a text message whose last frame has not come yet.
    partial: Option<Vec<u8>>,
    /// The most bytes of one message, when not [`MAX_MESSAGE`].
    max: Option<usize>,
}

impl Decoder {
    /// A decoder for a peer whose messages may be up to `max` bytes (the game editors send pictures and graphs).
    pub fn with_max(max: usize) -> Decoder {
        Decoder { max: Some(max), ..Decoder::default() }
    }

    /// Adds bytes read from the connection.
    pub fn push(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
    }

    /// The next message, `None` when more bytes are needed, or the code to close with.
    pub fn next_message(&mut self) -> Result<Option<Incoming>, u16> {
        while let Some((fin, opcode, payload)) = self.next_frame()? {
            match opcode {
                0x0 | 0x1 => {
                    // A continuation needs a started message; a new text message must not interrupt one.
                    let mut text = match (opcode, self.partial.take()) {
                        (0x0, Some(start)) => start,
                        (0x1, None) => Vec::new(),
                        _ => return Err(CLOSE_PROTOCOL),
                    };
                    text.extend_from_slice(&payload);
                    if text.len() > self.max.unwrap_or(MAX_MESSAGE) {
                        return Err(CLOSE_TOO_BIG);
                    }
                    if fin {
                        return String::from_utf8(text).map(|t| Some(Incoming::Text(t))).map_err(|_| CLOSE_NOT_UTF8);
                    }
                    self.partial = Some(text);
                }
                0x2 => return Err(CLOSE_UNSUPPORTED),
                0x8 => return close_code(&payload).map(|c| Some(Incoming::Close(c))),
                0x9 => return Ok(Some(Incoming::Ping(payload))),
                0xa => {} // A pong needs no answer.
                _ => return Err(CLOSE_PROTOCOL),
            }
        }
        Ok(None)
    }

    /// Takes one whole frame (last-frame bit, opcode, unmasked payload) off the buffer. The length is checked before
    /// the payload is waited for, so a client cannot make kesherd hold more than one message of the limit.
    fn next_frame(&mut self) -> Result<Option<(bool, u8, Vec<u8>)>, u16> {
        let &[first, second, ..] = self.buf.as_slice() else { return Ok(None) };
        let (fin, opcode, short) = (first & 0x80 != 0, first & 0x0f, usize::from(second & 0x7f));
        let control = opcode & 0x8 != 0;
        // Reserved bits are for extensions (none here), and every client frame is masked.
        if first & 0x70 != 0 || second & 0x80 == 0 || (control && (!fin || short > MAX_CONTROL)) {
            return Err(CLOSE_PROTOCOL);
        }
        let extra = match short {
            126 => 2,
            127 => 8,
            _ => 0,
        };
        let Some(long) = self.buf.get(2..2 + extra) else { return Ok(None) };
        let len = if extra == 0 { short as u64 } else { long.iter().fold(0u64, |n, b| n << 8 | u64::from(*b)) };
        if len > self.max.unwrap_or(MAX_MESSAGE) as u64 {
            return Err(CLOSE_TOO_BIG);
        }
        let start = 2 + extra + 4;
        let end = start + len as usize;
        if self.buf.len() < end {
            return Ok(None);
        }
        let mask = &self.buf[start - 4..start];
        let payload = self.buf[start..end].iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m).collect();
        self.buf.drain(..end);
        Ok(Some((fin, opcode, payload)))
    }
}

/// The code in a close frame's payload; an error for a payload or code the protocol does not allow.
fn close_code(payload: &[u8]) -> Result<Option<u16>, u16> {
    match payload {
        [] => Ok(None),
        [a, b, reason @ ..] => match u16::from_be_bytes([*a, *b]) {
            c @ (1000..=1003 | 1007..=1014 | 3000..=4999) if std::str::from_utf8(reason).is_ok() => Ok(Some(c)),
            _ => Err(CLOSE_PROTOCOL),
        },
        _ => Err(CLOSE_PROTOCOL),
    }
}

/// One call from the client: `{"call":"status","id":1}`, or `{"call":"watch","id":2,"run":7}`.
#[derive(Debug, PartialEq)]
pub struct Call {
    /// The call's name. It comes from the client: never put it in an answer.
    pub name: String,
    /// The client's number for the call; the answer repeats it.
    pub id: u64,
    /// The run a `watch` call names.
    pub run: Option<u64>,
}

/// Reads a call. Only this flat shape is taken: `call`, `id` and at most one `run`, once each in any order, the name
/// without escapes, the numbers whole and up to 2^53 - 1. Anything else is `None`.
pub fn parse_call(text: &str) -> Option<Call> {
    let mut rest = text.trim().strip_prefix('{')?;
    let (mut name, mut id, mut run) = (None, None, None);
    loop {
        let (key, after) = json_string(rest.trim_start())?;
        rest = after.trim_start().strip_prefix(':')?.trim_start();
        match key {
            "call" if name.is_none() => {
                let (v, after) = json_string(rest)?;
                (name, rest) = (Some(v.to_string()), after);
            }
            "id" if id.is_none() => {
                let (v, after) = json_count(rest)?;
                (id, rest) = (Some(v), after);
            }
            "run" if run.is_none() => {
                let (v, after) = json_count(rest)?;
                (run, rest) = (Some(v), after);
            }
            _ => return None,
        }
        rest = rest.trim_start();
        match rest.strip_prefix(',') {
            Some(after) => rest = after,
            None => return if rest == "}" { Some(Call { name: name?, id: id?, run }) } else { None },
        }
    }
}

/// A whole number up to 2^53 - 1 at the start of `s`, without a leading zero, and what follows it.
fn json_count(s: &str) -> Option<(u64, &str)> {
    let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let (digits, after) = s.split_at(end);
    if digits.len() > 1 && digits.starts_with('0') {
        return None;
    }
    Some((digits.parse().ok().filter(|n| *n <= MAX_ID)?, after))
}

/// A JSON string without escapes at the start of `s`, and what follows it.
fn json_string(s: &str) -> Option<(&str, &str)> {
    let (value, after) = s.strip_prefix('"')?.split_once('"')?;
    (!value.contains(|c: char| c == '\\' || c.is_control())).then_some((value, after))
}

/// A message to the client: the event's name, and the same data the server-sent event would have.
pub fn event_json(name: &str, data: &str) -> String {
    format!("{{\"event\":\"{name}\",\"data\":{data}}}")
}

/// The `pong` event's data (the answer to the `ping` call).
pub fn pong_json(id: u64) -> String {
    format!("{{\"id\":{id}}}")
}

/// The `status-reply` event's data (the answer to the `status` call).
pub fn status_reply_json(id: u64, uptime_secs: u64, restarts: u64, launcher: &str) -> String {
    format!("{{\"id\":{id},\"uptimeSecs\":{uptime_secs},\"restarts\":{restarts},\"launcher\":\"{launcher}\"}}")
}

/// The `refused` event's data: a call kesherd does not know (`message` is fixed text).
pub fn refused_json(id: u64, message: &str) -> String {
    format!("{{\"id\":{id},\"error\":\"{message}\"}}")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A client frame: masked, with `first` as its first byte.
    fn client(first: u8, payload: &[u8]) -> Vec<u8> {
        let mask = [0x37, 0xfa, 0x21, 0x3d];
        let mut out = vec![first];
        if payload.len() <= 125 {
            out.push(0x80 | payload.len() as u8);
        } else {
            out.push(0x80 | 126);
            out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        }
        out.extend_from_slice(&mask);
        out.extend(payload.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
        out
    }

    fn decode(bytes: &[u8]) -> Result<Option<Incoming>, u16> {
        let mut d = Decoder::default();
        d.push(bytes);
        d.next_message()
    }

    fn text(s: &str) -> Result<Option<Incoming>, u16> {
        Ok(Some(Incoming::Text(s.into())))
    }

    #[test]
    fn hashes_and_the_rfc_handshake() {
        let hex = |d: &[u8]| sha1(d).iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        // 56 bytes: the length no longer fits in the first block.
        assert_eq!(hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "84983e441c3bd26ebaae4aa1f95129e5e54670f1");
        assert_eq!([base64(b"f"), base64(b"fo"), base64(b"foo")], ["Zg==", "Zm8=", "Zm9v"]);
        assert_eq!(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn upgrade_headers() {
        let try_with = |change: (&str, &str)| {
            let mut headers = vec![("upgrade", "WebSocket"), ("connection", "keep-alive, Upgrade"), ("sec-websocket-version", "13"), ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")];
            headers.iter_mut().filter(|h| h.0 == change.0).for_each(|h| h.1 = change.1);
            let headers = headers.into_iter().map(|(n, v)| (n.to_string(), v.to_string())).collect();
            upgrade(&Request { method: "GET".into(), path: "/v1/socket".into(), query: String::new(), headers }).map_err(|e| e.0)
        };
        assert_eq!(try_with(("", "")), Ok("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=".into()));
        assert_eq!(try_with(("upgrade", "h2c")), Err(426));
        assert_eq!(try_with(("connection", "close")), Err(426));
        assert_eq!(try_with(("sec-websocket-version", "8")), Err(426));
        assert_eq!(try_with(("sec-websocket-key", "short==")), Err(400));
        assert_eq!(try_with(("sec-websocket-key", "dGhlIHNhbXBsZSBub25j\"Q==")), Err(400));
    }

    #[test]
    fn frames_are_joined_over_reads_and_fragments() {
        assert_eq!(decode(&client(0x81, b"Hello")), text("Hello"));
        // Byte by byte.
        let mut d = Decoder::default();
        let long = "x".repeat(300);
        let bytes = client(0x81, long.as_bytes());
        for b in &bytes[..bytes.len() - 1] {
            d.push(&[*b]);
            assert_eq!(d.next_message(), Ok(None));
        }
        d.push(&bytes[bytes.len() - 1..]);
        assert_eq!(d.next_message(), text(&long));
        // A ping between two fragments, then the rest; both in one read.
        let all = [client(0x01, b"Hel"), client(0x8a, b""), client(0x89, b"p"), client(0x80, b"lo"), client(0x88, &[0x03, 0xe8])].concat();
        d.push(&all);
        assert_eq!(d.next_message(), Ok(Some(Incoming::Ping(b"p".to_vec()))));
        assert_eq!(d.next_message(), text("Hello"));
        assert_eq!(d.next_message(), Ok(Some(Incoming::Close(Some(1000)))));
        assert_eq!(d.next_message(), Ok(None));
    }

    #[test]
    fn bad_frames_give_a_close_code() {
        assert_eq!(decode(&[0x81, 0x01, b'a']), Err(CLOSE_PROTOCOL), "not masked");
        assert_eq!(decode(&client(0xc1, b"a")), Err(CLOSE_PROTOCOL), "reserved bit");
        assert_eq!(decode(&client(0x83, b"a")), Err(CLOSE_PROTOCOL), "unknown opcode");
        assert_eq!(decode(&client(0x80, b"a")), Err(CLOSE_PROTOCOL), "nothing to continue");
        assert_eq!(decode(&[client(0x01, b"a"), client(0x81, b"b")].concat()), Err(CLOSE_PROTOCOL), "a message inside a message");
        assert_eq!(decode(&client(0x09, b"")), Err(CLOSE_PROTOCOL), "a ping in fragments");
        assert_eq!(decode(&client(0x89, &[0; 126])), Err(CLOSE_PROTOCOL), "a long ping");
        assert_eq!(decode(&client(0x82, b"a")), Err(CLOSE_UNSUPPORTED));
        assert_eq!(decode(&client(0x81, &[0xff])), Err(CLOSE_NOT_UTF8));
        assert_eq!(decode(&client(0x88, &[3])), Err(CLOSE_PROTOCOL), "half a close code");
        assert_eq!(decode(&client(0x88, &1005u16.to_be_bytes())), Err(CLOSE_PROTOCOL), "a code that is never sent");
        assert_eq!(decode(&client(0x88, b"")), Ok(Some(Incoming::Close(None))));
    }

    #[test]
    fn long_messages_are_refused_before_they_are_read() {
        assert_eq!(decode(&client(0x81, &[b'a'; MAX_MESSAGE])), text(&"a".repeat(MAX_MESSAGE)));
        assert_eq!(decode(&[0x81, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Err(CLOSE_TOO_BIG), "only the head came");
        let halves = [client(0x01, &[b'a'; MAX_MESSAGE]), client(0x80, b"a")].concat();
        assert_eq!(decode(&halves), Err(CLOSE_TOO_BIG));
    }

    #[test]
    fn server_frames() {
        assert_eq!(text_frame("Hello"), b"\x81\x05Hello");
        assert_eq!(text_frame(&"x".repeat(300))[..4], [0x81, 126, 1, 44]);
        assert_eq!(text_frame(&"x".repeat(70_000))[..10], [0x81, 127, 0, 0, 0, 0, 0, 1, 0x11, 0x70]);
        assert_eq!(pong_frame(b"p"), b"\x8a\x01p");
        assert_eq!(close_frame(Some(1000)), [0x88, 2, 3, 0xe8]);
        assert_eq!(close_frame(None), [0x88, 0]);
    }

    #[test]
    fn calls() {
        let call = |name: &str, id| Some(Call { name: name.into(), id, run: None });
        assert_eq!(parse_call(r#"{"call":"status","id":7}"#), call("status", 7));
        assert_eq!(parse_call(" { \"id\" : 0 , \"call\" : \"ping\" }\n"), call("ping", 0));
        assert_eq!(parse_call(r#"{"call":"a","id":9007199254740991}"#), call("a", MAX_ID));
        for bad in [
            "", "{}", "[]", "null", r#"{"call":"a"}"#, r#"{"id":1}"#, r#"{"call":"a","id":"1"}"#, r#"{"call":"a","id":-1}"#,
            r#"{"call":"a","id":1.5}"#, r#"{"call":"a","id":01}"#, r#"{"call":"a","id":}"#, r#"{"call":"a","id":9007199254740992}"#,
            r#"{"call":"a","id":1,}"#, r#"{"call":"a","id":1}}"#, r#"{"call":"a","id":1"#, r#"{"call":"a","call":"b","id":1}"#,
            r#"{"call":"a\n","id":1}"#, r#"{"call":"a","id":1,"x":2}"#, r#"{"call":"a" "id":1}"#,
        ] {
            assert_eq!(parse_call(bad), None, "{bad}");
        }
    }

    #[test]
    fn messages() {
        assert_eq!(event_json("pong", &pong_json(3)), r#"{"event":"pong","data":{"id":3}}"#);
        assert_eq!(status_reply_json(1, 5, 2, "idle"), r#"{"id":1,"uptimeSecs":5,"restarts":2,"launcher":"idle"}"#);
        assert_eq!(refused_json(4, "no such call"), r#"{"id":4,"error":"no such call"}"#);
    }
}
