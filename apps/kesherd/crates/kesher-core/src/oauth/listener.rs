//! The one-shot listener the browser comes back to (`startLoopback`): 127.0.0.1 only, path `/callback`, the Host it was
//! given to. The first such `GET` is the only one taken: `state` (and `iss`) are checked, it is answered and the port
//! closes. One thread serves every connection without blocking, so an idle one holds nothing up.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use super::flow::{query_pairs, state_matches};

/// How long KesherAI waits for the browser to come back.
pub const WAIT: Duration = Duration::from_secs(10 * 60);
const MAX_HEAD: usize = 16 * 1024;
const MAX_OPEN: usize = 16;
/// How long one connection may take to send its request.
const PATIENCE: Duration = Duration::from_secs(10);
const STOPPED: &str = "The sign-in was stopped.";

#[derive(Default)]
struct Outcome {
    result: Mutex<Option<Result<String, String>>>,
    done: Condvar,
}

impl Outcome {
    fn lock(&self) -> MutexGuard<'_, Option<Result<String, String>>> {
        self.result.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The first result stays.
    fn settle(&self, result: Result<String, String>) {
        self.lock().get_or_insert(result);
        self.done.notify_all();
    }
}

/// A running listener; dropping it closes it.
pub struct Listener {
    redirect_uri: String,
    outcome: Arc<Outcome>,
}

/// Stops a listener from elsewhere (Stop, or a new sign-in of the same server).
#[derive(Clone)]
pub struct Closer(Arc<Outcome>);

impl Closer {
    pub fn close(&self) {
        self.0.settle(Err(STOPPED.into()));
    }
}

struct Expected {
    state: String,
    issuer: Option<String>,
    host: String,
}

struct Page {
    status: u16,
    title: &'static str,
    text: String,
    result: Result<String, String>,
}

impl Page {
    fn refused(text: &str, why: String) -> Page {
        Page { status: 400, title: "Not connected", text: text.to_string(), result: Err(why) }
    }

    fn html(&self) -> String {
        let esc = |v: &str| v.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
        let tick = if self.status == 200 { "✓ " } else { "" };
        let (title, text) = (esc(self.title), esc(&self.text));
        format!(
            "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>{title}</title>\n\
             <body style=\"font-family:system-ui;background:#121213;color:#ededee;display:grid;place-items:center;min-height:100vh;margin:0\">\n\
             <main style=\"max-width:420px;text-align:center;padding:16px\"><h1 style=\"font-size:22px\">{tick}{title}</h1><p style=\"color:#94949c\">{text}</p></main>"
        )
    }
}

/// What the browser's answer means.
fn answer(query: &str, expected: &Expected) -> Page {
    let pairs = query_pairs(query);
    let get = |key: &str| pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str());
    if !state_matches(get("state"), &expected.state) {
        return Page::refused("This sign-in did not come from KesherAI, so it was refused. Start it again from KesherAI.", "The sign-in answer did not match (state), so it was refused.".into());
    }
    if expected.issuer.as_deref().is_some_and(|issuer| get("iss") != Some(issuer)) {
        return Page::refused("The answer came from a different sign-in server, so it was refused.", "The sign-in answer came from a different server (iss), so it was refused.".into());
    }
    let error = get("error").filter(|e| !e.is_empty());
    match get("code").filter(|c| !c.is_empty()) {
        Some(code) if error.is_none() => Page { status: 200, title: "Signed in", text: "KesherAI is finishing the connection. You can close this window.".into(), result: Ok(code.to_string()) },
        _ if error == Some("access_denied") => Page::refused("You cancelled. You can try again from KesherAI.", "You cancelled the sign-in.".into()),
        _ => {
            let said: String = get("error_description").or(error).unwrap_or("Something went wrong.").chars().take(200).collect();
            Page::refused(&said, format!("The service did not sign you in: {said}"))
        }
    }
}

fn respond(stream: &mut TcpStream, status: u16, extra: &str, body: &str) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Method Not Allowed",
    };
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let head = format!("HTTP/1.1 {status} {reason}\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n", body.len());
    let _ = stream.write_all(format!("{head}{body}").as_bytes());
}

/// The method, the path with its query and the Host of a whole request head.
fn request_of(head: &str) -> Option<(&str, &str, &str)> {
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, target) = (first.next()?, first.next()?);
    let mut hosts = lines.filter_map(|l| l.split_once(':')).filter(|(n, _)| n.eq_ignore_ascii_case("host")).map(|(_, v)| v.trim());
    let host = hosts.next().filter(|_| hosts.next().is_none())?;
    Some((method, target, host))
}

fn serve(listener: TcpListener, expected: &Expected, outcome: &Outcome, until: Instant) {
    let mut open: Vec<(TcpStream, Vec<u8>, Instant)> = Vec::new();
    while outcome.lock().is_none() {
        if Instant::now() >= until {
            outcome.settle(Err("The sign-in took too long. Start it again from KesherAI.".into()));
            return;
        }
        if let Ok((stream, _)) = listener.accept() {
            if stream.set_nonblocking(true).is_ok() {
                if open.len() >= MAX_OPEN {
                    open.remove(0);
                }
                open.push((stream, Vec::new(), Instant::now()));
            }
        }
        let mut at = 0;
        while at < open.len() {
            let (stream, read, since) = &mut open[at];
            let mut piece = [0; 4096];
            let gone = match stream.read(&mut piece) {
                Ok(0) => true,
                Ok(n) => {
                    read.extend_from_slice(&piece[..n]);
                    read.len() > MAX_HEAD
                }
                Err(e) => e.kind() != ErrorKind::WouldBlock,
            };
            let whole = read.windows(4).any(|w| w == b"\r\n\r\n");
            if !whole {
                if gone || since.elapsed() > PATIENCE {
                    open.remove(at);
                } else {
                    at += 1;
                }
                continue;
            }
            let (mut stream, read, _) = open.remove(at);
            let head = String::from_utf8_lossy(&read);
            let request = request_of(&head);
            let target = request.filter(|(_, _, host)| *host == expected.host).map(|(method, target, _)| (method, target.split_once('?').unwrap_or((target, ""))));
            match target {
                Some(("GET", ("/callback", query))) => {
                    let page = answer(query, expected);
                    // The port closes before the browser hears anything: nothing else is taken.
                    drop(listener);
                    outcome.settle(page.result.clone());
                    respond(&mut stream, page.status, "content-type: text/html; charset=utf-8\r\ncache-control: no-store\r\nreferrer-policy: no-referrer\r\n", &page.html());
                    return;
                }
                Some((_, ("/callback", _))) => respond(&mut stream, 405, "", ""),
                _ => respond(&mut stream, 404, "", ""),
            }
        }
        thread::sleep(Duration::from_millis(15));
    }
}

impl Listener {
    /// Listens on `port` when it is free, else on one the system picks.
    ///
    /// # Errors
    /// No port on 127.0.0.1.
    pub fn start(state: String, issuer: Option<String>, wait: Duration, port: Option<u16>) -> Result<Listener, String> {
        let bind = |port| TcpListener::bind((Ipv4Addr::LOCALHOST, port));
        let listener = port.map_or_else(|| bind(0), |p| bind(p).or_else(|_| bind(0))).map_err(|e| format!("the sign-in could not listen: {e}"))?;
        listener.set_nonblocking(true).map_err(|e| format!("the sign-in could not listen: {e}"))?;
        let port = listener.local_addr().map_err(|e| format!("the sign-in could not listen: {e}"))?.port();
        let expected = Expected { state, issuer, host: format!("127.0.0.1:{port}") };
        let redirect_uri = format!("http://{}/callback", expected.host);
        let outcome = Arc::new(Outcome::default());
        let theirs = Arc::clone(&outcome);
        let until = Instant::now() + wait;
        thread::Builder::new()
            .name("sign-in".into())
            .spawn(move || serve(listener, &expected, &theirs, until))
            .map_err(|e| format!("the sign-in could not listen: {e}"))?;
        Ok(Listener { redirect_uri, outcome })
    }

    /// `http://127.0.0.1:<port>/callback`.
    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    pub fn closer(&self) -> Closer {
        Closer(Arc::clone(&self.outcome))
    }

    pub fn close(&self) {
        self.closer().close();
    }

    /// The code, once the browser came back with the right `state`.
    ///
    /// # Errors
    /// A refusal, a mismatch, a close or the time limit.
    pub fn wait(&self) -> Result<String, String> {
        let mut result = self.outcome.lock();
        loop {
            if let Some(result) = result.clone() {
                return result;
            }
            result = self.outcome.done.wait(result).unwrap_or_else(PoisonError::into_inner);
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.close();
    }
}
