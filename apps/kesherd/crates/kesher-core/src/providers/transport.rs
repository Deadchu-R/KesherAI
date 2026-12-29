//! The [`Transport`] that reaches real model servers (K24): `https` through [`crate::net::https`] (public addresses
//! only, the certificate verified by the system), plain `http` only to this computer ([`crate::net::loopback`]).
//! Anything else (a server on the home network) is refused before a byte is sent, so the app keeps doing that call.
//! Redirects follow sse.ts `fetchFollow`: the key stays with the same origin, or with a 307/308 inside the same
//! service; stricter here, a public server can never redirect to this computer. No error text repeats an address or a
//! header. Library only: no endpoint uses it yet.

use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::api::{HttpRequest, Transport};
use crate::net::url::Url;
use crate::net::https::Https;
use crate::net::loopback::{Limits, Loopback};

/// sse.ts `fetchFollow`'s limit.
const MAX_HOPS: usize = 5;
/// The longest a model may stay silent, before the head or inside the answer.
const SILENCE: Duration = Duration::from_secs(300);
/// The most of one answer.
const MAX_ANSWER: usize = 64 * 1024 * 1024;
const STOPPED: &str = "stopped";
/// Headers that carry a key.
const KEYS: [&str; 5] = ["authorization", "x-api-key", "x-goog-api-key", "api-key", "cookie"];

/// sse.ts `siteOf`: the registered domain of a host name; `None` for an address or a one-label name.
fn site_of(host: &str) -> Option<String> {
    if host.contains(':') || (!host.is_empty() && host.bytes().all(|b| b.is_ascii_digit() || b == b'.')) {
        return None;
    }
    let parts: Vec<&str> = host.split('.').filter(|p| !p.is_empty()).collect();
    let count = parts.len();
    if count < 2 {
        return None;
    }
    let country = count >= 3 && parts[count - 1].len() == 2 && ["co", "com", "net", "org", "ac", "gov", "edu"].contains(&parts[count - 2]);
    Some(parts[count - if country { 3 } else { 2 }..].join("."))
}

/// sse.ts `sameService`: whether a redirect to `to` stays with the service first asked.
fn same_service(from: &Url, to: &Url) -> bool {
    if to.protocol != "https:" {
        return from.protocol == "http:" && (to.host.as_str(), to.port) == (from.host.as_str(), from.port);
    }
    from.host == to.host || site_of(&from.host).is_some_and(|site| site_of(&to.host) == Some(site))
}

/// Runs a call while a second thread cuts its connection as soon as `stop` is set.
fn stoppable<T>(stop: &AtomicBool, call: impl FnOnce(&mut dyn FnMut(&TcpStream)) -> T) -> T {
    let socket: Mutex<Option<TcpStream>> = Mutex::new(None);
    let done = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let watcher = scope.spawn(|| {
            while !done.load(Ordering::Relaxed) {
                if stop.load(Ordering::Relaxed) {
                    if let Some(socket) = socket.lock().ok().as_ref().and_then(|s| s.as_ref()) {
                        let _ = socket.shutdown(Shutdown::Both);
                    }
                }
                std::thread::park_timeout(Duration::from_millis(50));
            }
        });
        let answer = call(&mut |s| {
            if let Ok(mut kept) = socket.lock() {
                *kept = s.try_clone().ok();
            }
        });
        done.store(true, Ordering::Relaxed);
        watcher.thread().unpark();
        answer
    })
}

/// The transport of the running program.
pub struct Net<'a> {
    https: &'a Https,
    /// The last answer's rate-limit headers.
    rate: Vec<(String, String)>,
}

impl Net<'static> {
    /// With the system's certificate verification.
    ///
    /// # Errors
    /// When the system's verifier cannot be set up.
    pub fn system() -> Result<Self, String> {
        Https::system().map(|https| Net { https, rate: Vec::new() })
    }
}

/// An answer's status, for a redirect where it points, and its rate-limit headers. A redirect's body is not handed on.
type Head = (u16, Option<String>, Vec<(String, String)>);

/// sse.ts `rateHeadersOf`: the headers that say when to try again, lower-case names, values cut at 80.
fn rate_headers_of(headers: &[(String, String)]) -> Vec<(String, String)> {
    headers
        .iter()
        .map(|(n, v)| (n.to_ascii_lowercase(), kesher_base::js::head(v, 80).to_string()))
        .filter(|(n, _)| n == "retry-after" || n.starts_with("x-ratelimit-") || n.starts_with("ratelimit-"))
        .collect()
}

impl Net<'_> {
    fn once(&self, method: &str, url: &Url, headers: &[(&str, &str)], body: &[u8], stop: &AtomicBool, on: &mut dyn FnMut(&[u8])) -> Result<Head, String> {
        let mut total = 0;
        let mut take = |piece: &[u8]| {
            total += piece.len();
            let more = total <= MAX_ANSWER && !stop.load(Ordering::Relaxed);
            if more {
                on(piece);
            }
            more
        };
        stoppable(stop, |watch| {
            if url.protocol == "http:" {
                let authority = url.port.map_or_else(|| url.host.clone(), |p| format!("{}:{p}", url.host));
                let server = Loopback::parse(&format!("http://{authority}"))?;
                // A loopback call has one time limit for all of it.
                let limits = Limits { timeout: SILENCE * 12, max: MAX_ANSWER };
                let mut redirect = false;
                let response = server.stream_with(method, &url.path, headers, body, limits, Some(stop), watch, &mut |status, piece| {
                    redirect = (300..400).contains(&status);
                    redirect || take(piece)
                })?;
                let to = response.header("location").filter(|_| (300..400).contains(&response.status)).map(str::to_string);
                return Ok((response.status, to, rate_headers_of(&response.headers)));
            }
            let (mut wire, response) = self.https.open(method, url, headers, body, Instant::now() + SILENCE, Some(SILENCE), watch)?;
            let status = response.status;
            let rate = rate_headers_of(&response.headers);
            if (300..400).contains(&status) {
                return Ok((status, response.header("location").map(str::to_string), rate));
            }
            if matches!(status, 100..=199 | 204) {
                return Ok((status, None, rate));
            }
            if response.header("content-encoding").is_some_and(|v| !v.eq_ignore_ascii_case("identity")) {
                return Err("a compressed answer".into());
            }
            wire.body(&response, &mut |piece| if take(piece) { Ok(()) } else { Err("the answer was not taken (too long?)".into()) })?;
            Ok((status, None, rate))
        })
    }
}

impl Transport for Net<'_> {
    fn rate_headers(&self) -> Vec<(String, String)> {
        self.rate.clone()
    }

    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.rate.clear();
        let first = Url::parse(&request.url).ok_or("bad address")?;
        let mut at = first.clone();
        let mut method = request.method;
        let mut body = request.body.as_slice();
        let mut headers: Vec<(&str, &str)> = request.headers.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect();
        for hop in 0.. {
            if stop.load(Ordering::Relaxed) {
                return Err(STOPPED.into());
            }
            let answer = self.once(method, &at, &headers, body, stop, on_bytes);
            if stop.load(Ordering::Relaxed) {
                return Err(STOPPED.into());
            }
            let (status, to, rate) = answer?;
            self.rate = rate;
            let Some(to) = to.filter(|to| !to.is_empty() && status != 304 && hop < MAX_HOPS) else { return Ok(status) };
            let next = at.join(&to).ok_or("redirected to a bad address")?;
            if at.protocol == "https:" && next.protocol != "https:" {
                return Err("redirected to something that is not https".into());
            }
            let resend = status == 307 || status == 308;
            let same_origin = (next.protocol, &next.host, next.port) == (at.protocol, &at.host, at.port);
            if !(same_origin || resend && same_service(&first, &next)) {
                headers.retain(|(name, _)| !KEYS.iter().any(|k| name.eq_ignore_ascii_case(k)));
            }
            if !(resend || method == "GET") {
                headers.retain(|(name, _)| !name.eq_ignore_ascii_case("content-type"));
                (method, body) = ("GET", &[]);
            }
            at = next;
        }
        unreachable!("the loop returns")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::https::testing::{answer, serve};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn request(method: &'static str, url: &str) -> HttpRequest {
        HttpRequest { method, url: url.into(), headers: vec![("authorization".into(), "Bearer k3y".into()), ("content-type".into(), "application/json".into())], body: if method == "POST" { b"{}".to_vec() } else { vec![] } }
    }

    fn send(net: &mut Net, request: &HttpRequest) -> (Result<u16, String>, String) {
        let mut body = Vec::new();
        let status = net.send(request, &AtomicBool::new(false), &mut |b| body.extend_from_slice(b));
        (status, String::from_utf8(body).unwrap())
    }

    /// A plain server on this computer: each connection gets the next answer, after its request's head was read.
    fn plain(answers: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let server = std::thread::spawn(move || {
            answers
                .into_iter()
                .map(|answer| {
                    let (mut socket, _) = listener.accept().unwrap();
                    let mut seen = Vec::new();
                    let mut chunk = [0u8; 4096];
                    while !seen.windows(4).any(|w| w == b"\r\n\r\n") {
                        let n = socket.read(&mut chunk).unwrap();
                        seen.extend_from_slice(&chunk[..n]);
                    }
                    socket.write_all(answer.as_bytes()).unwrap();
                    // Waits for the client, so that nothing unread turns the close into a reset.
                    let _ = socket.shutdown(Shutdown::Write);
                    while socket.read(&mut chunk).is_ok_and(|n| n > 0) {}
                    String::from_utf8_lossy(&seen).into_owned()
                })
                .collect()
        });
        (base, server)
    }

    #[test]
    fn same_service_as_the_typescript() {
        // The cases of redirect-key.test.ts.
        let same = |a: &str, b: &str| same_service(&Url::parse(a).unwrap(), &Url::parse(b).unwrap());
        let base = "https://ghostcli.cloud/v1/chat/completions";
        assert!(same(base, "https://us-server-3.ghostcli.cloud/v1/chat/completions"));
        assert!(same(base, "https://ghostcli.cloud/v2"));
        for other in ["http://us-server-3.ghostcli.cloud/v1", "https://evil.example/v1", "https://ghostcli.cloud.evil.example/v1", "https://notghostcli.cloud/v1"] {
            assert!(!same(base, other), "{other}");
        }
        assert!(same("https://api.ghostcli.cloud/v1", "https://us-server-2.ghostcli.cloud/v1"));
        assert!(!same("https://api.example.co.uk/v1", "https://other.co.uk/v1"));
        assert!(!same("https://10.0.0.1/v1", "https://10.0.0.2/v1"));
        assert_eq!(site_of("us-server-1.ghostcli.cloud").as_deref(), Some("ghostcli.cloud"));
    }

    #[test]
    fn a_stream_over_tls_keeps_the_key_with_its_service_only() {
        let sse = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n6\r\ndata: \r\n3\r\nok\n\r\n0\r\n\r\n".to_vec();
        let to = |status: &str, url: &str| answer(status, &format!("Location: {url}\r\n"), b"moved");
        let server = serve(&["api.site.example", "us.site.example", "other.example"], vec![to("307 Moved", "https://us.site.example/v1"), sse, to("308 Moved", "https://other.example/v1"), answer("401 Unauthorized", "", b"no key")]);
        let https = server.client();
        let mut net = Net { https: &https, rate: Vec::new() };
        assert_eq!(send(&mut net, &request("POST", "https://api.site.example/v1")), (Ok(200), "data: ok\n".into()));
        assert_eq!(send(&mut net, &request("POST", "https://api.site.example/v1")), (Ok(401), "no key".into()));
        let seen = server.seen.lock().unwrap();
        assert!(seen[1].starts_with("POST /v1 ") && seen[1].contains("k3y") && seen[1].ends_with("{}"), "{}", seen[1]);
        assert!(!seen[3].contains("k3y") && seen[3].ends_with("{}"), "{}", seen[3]);
    }

    #[test]
    fn private_addresses_and_downgrades_are_refused() {
        let server = serve(&["site.example"], vec![answer("307 Moved", "Location: http://127.0.0.1:1/x\r\n", b"")]);
        let https = server.client();
        let mut net = Net { https: &https, rate: Vec::new() };
        assert_eq!(send(&mut net, &request("GET", "https://site.example/")).0.unwrap_err(), "redirected to something that is not https");
        for url in ["http://192.168.1.20:11434/v1", "http://site.example/v1", "https://127.0.0.1/v1", "https://10.0.0.1/v1", "ftp://site.example/"] {
            let error = send(&mut net, &request("GET", url)).0.unwrap_err();
            assert!(!error.contains("k3y") && !error.contains("site.example"), "{error}");
        }
        assert_eq!(server.seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_server_on_this_computer_is_followed_and_a_302_becomes_a_get() {
        let (base, server) = plain(vec!["HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 5\r\n\r\nmoved".into(), "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi".into()]);
        let https = serve(&["x.example"], vec![]).client();
        assert_eq!(send(&mut Net { https: &https, rate: Vec::new() }, &request("POST", &format!("{base}/v1"))), (Ok(200), "hi".into()));
        let seen = server.join().unwrap();
        assert!(seen[1].starts_with("GET /next ") && seen[1].contains("k3y") && !seen[1].contains("content-type"), "{}", seen[1]);
    }

    #[test]
    fn a_refusal_keeps_its_rate_headers_until_the_next_call() {
        let refused = "HTTP/1.1 429 Slow\r\nRetry-After: 7\r\nX-RateLimit-Remaining: 0\r\nX-Other: no\r\nContent-Length: 0\r\n\r\n";
        let (base, server) = plain(vec![refused.into(), "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".into()]);
        let https = serve(&["x.example"], vec![]).client();
        let mut net = Net { https: &https, rate: Vec::new() };
        assert_eq!(send(&mut net, &request("GET", &base)).0, Ok(429));
        assert_eq!(net.rate_headers(), [("retry-after".into(), "7".into()), ("x-ratelimit-remaining".into(), "0".into())]);
        assert_eq!(send(&mut net, &request("GET", &base)).0, Ok(200));
        assert!(net.rate_headers().is_empty());
        server.join().unwrap();
    }

    #[test]
    fn stop_cuts_a_silent_answer() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/v1", listener.local_addr().unwrap().port());
        let https = serve(&["x.example"], vec![]).client();
        let stop = AtomicBool::new(false);
        let started = Instant::now();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(200));
                stop.store(true, Ordering::Relaxed);
            });
            assert_eq!(Net { https: &https, rate: Vec::new() }.send(&request("GET", &url), &stop, &mut |_| {}), Err(STOPPED.to_string()));
        });
        assert!(started.elapsed() < Duration::from_secs(30));
        drop(listener);
    }
}
