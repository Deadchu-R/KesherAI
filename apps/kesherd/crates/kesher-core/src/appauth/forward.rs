//! Passing a request the front let in on to the app, and the app's answer back (decision 3, gate 4). Library only:
//! nothing calls it, and kesherd keeps no address of the app for it.
//!
//! The request is written again from what was decided on: the same method, address and headers (with the caller's `Host`
//! and `Origin`), without headers that belong to one connection, that speak for a proxy, or that only kesherd and the app
//! use between them. The caller's address is added, with a mark only kesherd and the app know, so the app judges the
//! request by where it came from and not by where kesherd connects from (`frontedCaller` in
//! packages/core/src/rust-groups/devices.ts reads it). Bytes the caller sends after the request never reach the app,
//! except on a connection the app itself upgraded.

use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use super::front::Admitted;
use super::head::{Head, HEAD_LIMIT};

/// The mark that the request came through kesherd's front.
pub const MARK_HEADER: &str = "x-kesher-front";
/// The caller's socket address.
pub const PEER_HEADER: &str = "x-kesher-front-peer";

/// Headers of one connection or of a proxy, and those kesherd and the app use between them.
const DROPPED: [&str; 17] = [
    "connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade", "expect", "content-length",
    "forwarded", "x-forwarded-for", "x-real-ip", "x-kesher-data", "x-kesher-folder", "x-kesher-projects",
];

/// How often a waiting read looks whether the other side ended: ending a connection from another thread does not wake a
/// blocked read everywhere (Windows).
const LOOK: Duration = Duration::from_millis(100);
/// A caller that takes no bytes for this long is dropped.
const STALLED: Duration = Duration::from_secs(30);

/// The secret the app knows this run of kesherd by. Made by the caller, given to the app in memory only.
#[derive(Clone)]
pub struct Mark(String);

// No derive: never printed.
impl std::fmt::Debug for Mark {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Mark")
    }
}

impl Mark {
    /// A mark of 32 random bytes.
    pub fn random() -> Mark {
        Mark(super::pairing::random_key("kf_"))
    }

    /// A mark the caller made; `None` when it could not be sent in a header or is too short to be a secret.
    pub fn of(text: &str) -> Option<Mark> {
        (text.len() >= 32 && text.bytes().all(|b| b.is_ascii_graphic())).then(|| Mark(text.into()))
    }
}

fn upgrade_of(head: &Head) -> bool {
    head.method == "GET" && head.length == 0 && head.headers.iter().any(|(n, v)| n == "upgrade" && v.eq_ignore_ascii_case("websocket"))
}

/// The request as it is sent to the app. `peer` is the caller's socket address.
pub fn rewrite(head: &Head, body: &[u8], peer: &str, mark: &Mark) -> Vec<u8> {
    let mut out = format!("{} {} HTTP/1.1\r\n", head.method, head.url);
    let mut line = |name: &str, value: &str| {
        out.push_str(name);
        out.push_str(": ");
        out.push_str(value);
        out.push_str("\r\n");
    };
    for (name, value) in &head.headers {
        if !DROPPED.contains(&name.as_str()) && !name.starts_with(MARK_HEADER) {
            line(name, value);
        }
    }
    line(PEER_HEADER, peer);
    line(MARK_HEADER, &mark.0);
    if upgrade_of(head) {
        line("upgrade", "websocket");
        line("connection", "Upgrade");
    } else {
        if head.length > 0 {
            line("content-length", &body.len().to_string());
        }
        line("connection", "close");
    }
    out.push_str("\r\n");
    // The head's bytes are as they came: one byte each (`head::parse`).
    let mut bytes: Vec<u8> = out.chars().map(|c| u8::try_from(c).unwrap_or(b'?')).collect();
    bytes.extend_from_slice(body);
    bytes
}

/// One read that gives up when `ended` is set.
fn read_while(from: &mut TcpStream, chunk: &mut [u8], ended: &AtomicBool) -> std::io::Result<usize> {
    loop {
        if ended.load(Ordering::SeqCst) {
            return Ok(0);
        }
        match from.read(chunk) {
            Err(e) if matches!(e.kind(), ErrorKind::Interrupted | ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
            read => return read,
        }
    }
}

/// The app's answer up to the blank line, and what came after it.
fn answer_head(app: &mut TcpStream, ended: &AtomicBool) -> std::io::Result<(Vec<u8>, usize)> {
    let (mut buf, mut chunk) = (Vec::new(), [0u8; 4096]);
    loop {
        let n = read_while(app, &mut chunk, ended)?;
        if n == 0 {
            return Err(ErrorKind::UnexpectedEof.into());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            return Ok((buf, end));
        }
        if buf.len() > HEAD_LIMIT {
            return Err(ErrorKind::InvalidData.into());
        }
    }
}

/// Sends an admitted request over `app`, a connection made to the app for it alone, and the answer back to `client`.
/// Returns when either side ends; ending the caller's connection (a removed key) ends the app's too.
///
/// # Errors
/// The app could not be reached or answered with no head: nothing was written to the caller, who can be told so.
pub fn relay(admitted: &Admitted, peer: &str, mark: &Mark, client: &mut TcpStream, mut app: TcpStream) -> std::io::Result<()> {
    app.write_all(&rewrite(&admitted.head, &admitted.body, peer, mark))?;
    // Watches the caller from the start, so an ended caller ends the request even while the app says nothing.
    let mut from_client = client.try_clone()?;
    from_client.set_read_timeout(Some(LOOK))?;
    app.set_read_timeout(Some(LOOK))?;
    let mut to_app = app.try_clone()?;
    let upgraded = Arc::new(OnceLock::new());
    let (caller_gone, answer_over) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    let (pass, gone, over) = (Arc::clone(&upgraded), Arc::clone(&caller_gone), Arc::clone(&answer_over));
    let watching = std::thread::Builder::new().name("front-caller".into()).spawn(move || {
        let mut chunk = [0u8; 8192];
        while let Ok(n @ 1..) = read_while(&mut from_client, &mut chunk, &over) {
            // Only an upgraded connection carries more from the caller.
            if pass.get() == Some(&true) && to_app.write_all(&chunk[..n]).is_err() {
                break;
            }
        }
        gone.store(true, Ordering::SeqCst);
        let _ = to_app.shutdown(Shutdown::Both);
    })?;
    let result = (|| {
        let (first, end) = answer_head(&mut app, &caller_gone)?;
        let switched = upgrade_of(&admitted.head) && first[..end].starts_with(b"HTTP/1.1 101 ");
        let _ = upgraded.set(switched);
        // From here a failure is the end of the answer: part of it may have reached the caller.
        if client.set_write_timeout(Some(STALLED)).and_then(|()| client.write_all(&first)).is_ok() {
            let mut chunk = [0u8; 8192];
            while let Ok(n @ 1..) = read_while(&mut app, &mut chunk, &caller_gone) {
                if client.write_all(&chunk[..n]).is_err() {
                    break;
                }
            }
        }
        Ok(())
    })();
    answer_over.store(true, Ordering::SeqCst);
    // On a failure the caller is still owed an answer: its connection stays open for the refusal.
    if result.is_ok() {
        let _ = client.shutdown(Shutdown::Both);
    }
    let _ = app.shutdown(Shutdown::Both);
    let _ = watching.join();
    result
}
