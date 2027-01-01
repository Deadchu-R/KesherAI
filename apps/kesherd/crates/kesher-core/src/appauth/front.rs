//! The whole front over one connection (DH1.2, FG-01): the head within a time and a size, the app's decision
//! ([`super::app_auth`]), then the narrowing of the first stage (this computer only, one reading of the path), and only
//! then the body. Library only: nothing in kesherd listens with it.
//!
//! It never lets in what the app refuses, and refuses with the app's status and words. It refuses more: docs/security/
//! RUST_FRONT_REVIEW.md lists each difference.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::app_auth::{decide, presented, AuthRequest, AuthState, Caller, Decision};
use super::guards::{is_local_request, read_path, Headers, Lockout};
use super::head::{self, Head, HEAD_LIMIT};
use super::streams::{Held, Streams, Tracked};
use crate::protocol::{error_body, json_response};

/// A caller that sends nothing for this long is too slow, however much of its time is left.
const SILENT: Duration = Duration::from_secs(5);
/// How often a waiting read looks up. Ending a connection from another thread does not wake a blocked read everywhere
/// (Windows), so no read waits longer than this.
const LOOK: Duration = Duration::from_millis(100);

/// Reads the keys, devices and watches as they are now. Called for every request.
pub trait AuthSource {
    /// The state now; a revoked or expired watch is not in it.
    fn current(&self) -> AuthState;
}

/// The times and counts.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// For the whole head, however it is split.
    pub head_time: Duration,
    /// For the whole body.
    pub body_time: Duration,
    /// Connections whose head is not read yet. When all are taken, the one waiting longest makes room.
    pub pending: usize,
    /// Connections let in; counted apart, so a caller without a key takes no place of one with a key.
    pub open: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { head_time: Duration::from_secs(10), body_time: Duration::from_secs(60), pending: 16, open: 32 }
    }
}

/// One place of a count, given back when dropped.
struct Place(Arc<AtomicUsize>);

impl Place {
    fn take(count: &Arc<AtomicUsize>, most: usize) -> Option<Place> {
        count.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| (n < most).then_some(n + 1)).ok()?;
        Some(Place(Arc::clone(count)))
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The connections whose head is not read yet, oldest first.
#[derive(Default)]
struct Pending {
    next: u64,
    waiting: VecDeque<(u64, TcpStream)>,
}

/// One connection's place in [`Pending`], given back when dropped.
struct Waiting {
    table: Arc<Mutex<Pending>>,
    id: u64,
}

impl Waiting {
    /// Takes a place, ending the oldest waiting connection when all are taken. `None`: this one cannot be ended later.
    fn take(table: &Arc<Mutex<Pending>>, most: usize, stream: &TcpStream) -> Option<Waiting> {
        let copy = (most > 0).then(|| stream.try_clone().ok())??;
        let mut pending = table.lock().unwrap_or_else(PoisonError::into_inner);
        while pending.waiting.len() >= most {
            if let Some((_, oldest)) = pending.waiting.pop_front() {
                let _ = oldest.shutdown(Shutdown::Read);
            }
        }
        pending.next += 1;
        let id = pending.next;
        pending.waiting.push_back((id, copy));
        Some(Waiting { table: Arc::clone(table), id })
    }

    /// Whether a newer connection took this place.
    fn taken_over(&self) -> bool {
        !self.table.lock().unwrap_or_else(PoisonError::into_inner).waiting.iter().any(|(id, _)| *id == self.id)
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        self.table.lock().unwrap_or_else(PoisonError::into_inner).waiting.retain(|(id, _)| *id != self.id);
    }
}

/// A request that was let in. The connection counts as open, and can be closed, until this is dropped.
pub struct Admitted {
    /// Who.
    pub caller: Caller,
    /// The device's or watch's name, empty otherwise.
    pub name: String,
    /// The path the decision was made on.
    pub path: String,
    /// The head.
    pub head: Head,
    /// The body.
    pub body: Vec<u8>,
    _tracked: Option<Tracked>,
    _place: Place,
}

/// The head, and the bytes of the body that came with it.
type HeadAndRest = (Vec<u8>, Vec<u8>);

/// The front's own state.
pub struct Front<S> {
    source: S,
    limits: Limits,
    lockout: Mutex<Lockout>,
    streams: Arc<Streams>,
    pending: Arc<Mutex<Pending>>,
    open: Arc<AtomicUsize>,
}

/// Whether the path reads differently to the decision, to the app's router or to a file system.
fn two_readings(url: &str, path: &str) -> bool {
    let raw = url.split('?').next().unwrap_or("").to_ascii_lowercase();
    ["#", "\\", "//", "%2f", "%5c"].iter().any(|s| raw.contains(s)) || path.contains('\\') || path.chars().any(char::is_control) || path.split('/').any(|s| s == "." || s == "..")
}

/// One read before `deadline`. `ended` says the connection's place was taken: the read stops then.
fn timed_read(stream: &mut TcpStream, chunk: &mut [u8], deadline: Instant, ended: &dyn Fn() -> bool) -> Result<usize, (u16, &'static str)> {
    let silent = Instant::now() + SILENT;
    let until = deadline.min(silent);
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err((408, "too slow"));
        }
        if ended() {
            return Err((503, "too many connections"));
        }
        stream.set_read_timeout(Some(left.clamp(Duration::from_millis(1), LOOK))).map_err(|_| (400, "read failed"))?;
        return match stream.read(chunk) {
            Ok(0) => Err((400, "closed")),
            Ok(n) => Ok(n),
            // A signal can cut a read short; a timeout is a look at the times above.
            Err(e) if matches!(e.kind(), std::io::ErrorKind::Interrupted | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(_) => Err((408, "too slow")),
        };
    }
}

impl<S: AuthSource> Front<S> {
    /// A front over this source.
    pub fn new(source: S, limits: Limits) -> Self {
        Front { source, limits, lockout: Mutex::default(), streams: Arc::default(), pending: Arc::default(), open: Arc::default() }
    }

    /// Reads the state now and ends the connections of keys that are gone. To be called when a key is removed.
    pub fn refresh(&self) -> usize {
        self.streams.sweep(&self.source.current())
    }

    /// Takes one request from a connection whose socket address is `peer`, at `now` (ms since 1970). `None`: it was
    /// refused, and the refusal is written.
    pub fn admit(&self, stream: &mut TcpStream, peer: &str, now: u64) -> Option<Admitted> {
        match self.judge(stream, peer, now) {
            Ok(admitted) => Some(admitted),
            Err((status, message)) => {
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                let _ = stream.write_all(json_response(status, &error_body(&message)).as_bytes());
                let _ = stream.shutdown(Shutdown::Write);
                // Closing with bytes unread resets the connection, and the answer could be lost.
                let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
                let mut chunk = [0u8; 4096];
                for _ in 0..16 {
                    if !matches!(stream.read(&mut chunk), Ok(n) if n > 0) {
                        break;
                    }
                }
                None
            }
        }
    }

    fn judge(&self, stream: &mut TcpStream, peer: &str, now: u64) -> Result<Admitted, (u16, String)> {
        let owned = |(status, message): (u16, &str)| (status, message.to_string());
        let busy = (503, "too many connections");
        let waiting = Waiting::take(&self.pending, self.limits.pending, stream).ok_or(owned(busy))?;
        let read = self.read_head(stream, &|| waiting.taken_over());
        if waiting.taken_over() {
            return Err(owned(busy));
        }
        drop(waiting);
        let (head, mut body) = read.map_err(owned)?;
        let head = head::parse(&head).map_err(owned)?;
        let state = self.source.current();
        self.streams.sweep(&state);
        let headers = Headers(&head.headers);
        let request = AuthRequest { method: &head.method, url: &head.url, ip: peer, headers, now };
        let caller = match decide(request, &state, &mut self.lockout.lock().unwrap_or_else(PoisonError::into_inner)) {
            Decision::Allow(caller) => caller,
            Decision::Refuse(status, message) => return Err((status, message)),
        };
        if !is_local_request(peer, headers, &state.hostname) {
            return Err(owned((403, "Only this computer can connect here.")));
        }
        let path = read_path(&head.url).filter(|path| !two_readings(&head.url, path)).ok_or(owned((400, "Bad address")))?;
        let place = Place::take(&self.open, self.limits.open).ok_or(owned(busy))?;
        let key = presented(&head.url, headers, &path).and_then(|(header, query, in_path)| header.map(str::to_string).or(query).or(in_path.map(str::to_string)));
        let held = key.and_then(|key| Held::of(&key, &state));
        let tracked = held.map(|held| self.streams.track(held, &state, now, stream)).transpose().map_err(|_| owned(busy))?;
        // A key removed between the read above and the tracking is caught by this second sweep.
        if tracked.as_ref().is_some_and(|t| {
            self.refresh();
            !t.live()
        }) {
            return Err(owned((401, "Remote access needs a valid token")));
        }
        let name = match caller {
            Caller::Device(i) => state.devices[i].name.clone(),
            Caller::Watch(i) => state.watches[i].name.clone(),
            Caller::Plain => String::new(),
        };
        // As Node does, but only once the request is let in.
        if body.len() < head.length && Headers(&head.headers).get("expect").is_some_and(|e| e.eq_ignore_ascii_case("100-continue")) {
            stream.set_write_timeout(Some(Duration::from_secs(5))).and_then(|()| stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n")).map_err(|_| owned((400, "closed")))?;
        }
        self.read_body(stream, &mut body, head.length).map_err(owned)?;
        Ok(Admitted { caller, name, path, head, body, _tracked: tracked, _place: place })
    }

    fn read_head(&self, stream: &mut TcpStream, ended: &dyn Fn() -> bool) -> Result<HeadAndRest, (u16, &'static str)> {
        let deadline = Instant::now() + self.limits.head_time;
        let (mut buf, mut chunk) = (Vec::new(), [0u8; 1024]);
        loop {
            let n = timed_read(stream, &mut chunk, deadline, ended)?;
            buf.extend_from_slice(&chunk[..n]);
            let end = buf.windows(4).position(|w| w == b"\r\n\r\n");
            if end.unwrap_or(buf.len()) > HEAD_LIMIT {
                return Err((431, "request head too long"));
            }
            if let Some(end) = end {
                let body = buf.split_off(end + 4);
                buf.truncate(end);
                return Ok((buf, body));
            }
        }
    }

    fn read_body(&self, stream: &mut TcpStream, body: &mut Vec<u8>, length: usize) -> Result<(), (u16, &'static str)> {
        let deadline = Instant::now() + self.limits.body_time;
        let mut chunk = [0u8; 8192];
        while body.len() < length {
            let n = timed_read(stream, &mut chunk, deadline, &|| false)?;
            body.extend_from_slice(&chunk[..n]);
        }
        body.truncate(length);
        Ok(())
    }
}
