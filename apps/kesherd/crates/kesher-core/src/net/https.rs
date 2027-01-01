//! Outbound HTTPS to public web addresses only, over `rustls` with `aws-lc-rs` and the system's own certificate
//! verification (`rustls-platform-verifier`); the three crates the owner approved on 24.12. There is no option that
//! weakens the verification. The address rules are those of packages/agent/src/public-url.ts (`fetchPublic`): no
//! address of this computer or a private network, not as written, not after the DNS lookup and not behind a redirect.
//! Stricter here: `https` only, and the connection goes to the very addresses that were checked. No proxy. Headers and
//! addresses are never logged, and no error text repeats them (a key may be in one).

use std::io::{self, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use rustls::pki_types::ServerName;
use rustls::{ClientConfig, ClientConnection, StreamOwned};
use rustls_platform_verifier::BuilderVerifierExt;

use super::loopback::{clean, left, Conn, HttpResponse, Wire};
use super::address::{private_address, private_host_name};
use super::url::Url;

/// public-url.ts `MAX_REDIRECTS`.
pub const MAX_REDIRECTS: usize = 5;

/// The headers a key travels in: not sent on to another host.
const KEY_HEADERS: [&str; 6] = ["authorization", "x-api-key", "x-goog-api-key", "api-key", "cookie", "proxy-authorization"];

const NOT_PUBLIC: &str = "only public web addresses are opened, not ones on this computer or the home network";

/// How long a call may take, how much it may answer and how many redirects it follows (only a `GET` follows any).
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// For the whole call, redirects and all.
    pub timeout: Duration,
    /// Bytes of the answer's body.
    pub max: usize,
    /// Redirects followed; 0 hands the 3xx answer back.
    pub redirects: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { timeout: Duration::from_secs(20), max: 8 * 1024 * 1024, redirects: MAX_REDIRECTS }
    }
}

type Resolve = dyn Fn(&str, u16) -> io::Result<Vec<SocketAddr>> + Send + Sync;
type Connect = dyn Fn(&SocketAddr, Duration) -> io::Result<TcpStream> + Send + Sync;

/// The client. [`Https::system`] is the only one outside this crate's tests.
pub struct Https {
    tls: Arc<ClientConfig>,
    resolve: Box<Resolve>,
    connect: Box<Connect>,
}

/// The socket under the TLS stream: every read and write gets only the time that is left of the call.
pub(crate) struct Timed {
    socket: TcpStream,
    deadline: Instant,
    /// Set for a stream: the most it may stay silent. Every piece that arrives moves the deadline on.
    idle: Option<Duration>,
}

/// An answer whose head was read; the body is still on the wire.
pub(crate) type Open = (Wire<'static, StreamOwned<ClientConnection, Timed>>, HttpResponse);

impl Timed {
    fn left(&self) -> io::Result<Duration> {
        left(self.deadline).map_err(|e| io::Error::new(io::ErrorKind::TimedOut, e))
    }
}

impl Read for Timed {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        self.socket.set_read_timeout(Some(self.left()?))?;
        let n = self.socket.read(out)?;
        if let Some(idle) = self.idle.filter(|_| n > 0) {
            self.deadline = Instant::now() + idle;
        }
        Ok(n)
    }
}

impl Write for Timed {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.socket.set_write_timeout(Some(self.left()?))?;
        self.socket.write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.socket.flush()
    }
}

impl Conn for StreamOwned<ClientConnection, Timed> {
    fn limit(&mut self, _left: Duration) -> io::Result<()> {
        Ok(())
    }
}

/// Lets a streamed body run as long as it keeps arriving (a download): only the silence limit ends it.
pub(crate) fn without_end(open: &mut Open) {
    open.0.deadline = Instant::now() + Duration::from_secs(30 * 24 * 60 * 60);
}

/// Whether a looked-up address may be connected to.
fn public(ip: IpAddr) -> bool {
    let odd = ip.is_unspecified() || ip.is_multicast() || matches!(ip, IpAddr::V4(v4) if v4.octets()[0] >= 240);
    !odd && !private_address(&ip.to_string())
}

/// An `https` address as this client reads it; `None` for any other.
fn https_url(url: &str) -> Option<Url> {
    Url::parse(url).filter(|u| u.protocol == "https:")
}

impl Https {
    /// The client of the running program: the system's certificate verification, the system's DNS.
    ///
    /// # Errors
    /// When the system's certificate verifier cannot be set up; the reason is the library's.
    pub fn system() -> Result<&'static Https, String> {
        static CLIENT: OnceLock<Result<Https, String>> = OnceLock::new();
        let made = CLIENT.get_or_init(|| {
            let tls = ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
                .with_safe_default_protocol_versions()
                .and_then(|b| b.with_platform_verifier())
                .map_err(|e| format!("no TLS: {e}"))?
                .with_no_client_auth();
            Ok(Https {
                tls: Arc::new(tls),
                resolve: Box::new(|host, port| Ok((host, port).to_socket_addrs()?.collect())),
                connect: Box::new(TcpStream::connect_timeout),
            })
        });
        made.as_ref().map_err(Clone::clone)
    }

    /// `GET url`, following public redirects. The headers a key travels in are not sent on to another host.
    ///
    /// # Errors
    /// A refused address, a connection or certificate that fails, a broken answer, one over the limits.
    pub fn get(&self, url: &str, headers: &[(&str, &str)], limits: Limits) -> Result<HttpResponse, String> {
        let deadline = Instant::now() + limits.timeout;
        let mut at = https_url(url).ok_or("not an https address")?;
        let mut headers = headers.to_vec();
        for hop in 0.. {
            let response = self.once("GET", &at, &headers, &[], deadline, limits.max)?;
            let to = response.header("location").filter(|to| (300..400).contains(&response.status) && !to.is_empty());
            let Some(to) = to.filter(|_| limits.redirects > 0) else { return Ok(response) };
            if hop >= limits.redirects {
                return Err("too many redirects".into());
            }
            let next = at.join(to).filter(|u| u.protocol == "https:").ok_or("redirected to something that is not https")?;
            if (next.host.as_str(), next.port) != (at.host.as_str(), at.port) {
                headers.retain(|(name, _)| !KEY_HEADERS.iter().any(|s| name.eq_ignore_ascii_case(s)));
            }
            at = next;
        }
        unreachable!("the loop returns")
    }

    /// `GET url` to one of `addresses` only (the caller looked the name up and judged it), every one still public. A
    /// redirect is handed back, never followed.
    ///
    /// # Errors
    /// As [`Https::get`], and with no address.
    pub fn get_pinned(&self, url: &str, addresses: &[IpAddr], headers: &[(&str, &str)], limits: Limits) -> Result<HttpResponse, String> {
        let at = https_url(url).ok_or("not an https address")?;
        let pinned = addresses.to_vec();
        let client = Https {
            tls: Arc::clone(&self.tls),
            resolve: Box::new(move |_, port| Ok(pinned.iter().map(|ip| SocketAddr::new(*ip, port)).collect())),
            connect: Box::new(TcpStream::connect_timeout),
        };
        client.once("GET", &at, headers, &[], Instant::now() + limits.timeout, limits.max)
    }

    /// `POST url`; a redirect is handed back, never followed.
    ///
    /// # Errors
    /// As [`Https::get`].
    pub fn post(&self, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        let at = https_url(url).ok_or("not an https address")?;
        self.once("POST", &at, headers, body, Instant::now() + limits.timeout, limits.max)
    }

    /// `PUT`, `PATCH` or `DELETE url` (the cloud sync); a redirect is handed back, never followed.
    ///
    /// # Errors
    /// As [`Https::get`], and any other method than these and `POST`.
    pub fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        if !["POST", "PUT", "PATCH", "DELETE"].contains(&method) {
            return Err("not a method this client sends".into());
        }
        let at = https_url(url).ok_or("not an https address")?;
        self.once(method, &at, headers, body, Instant::now() + limits.timeout, limits.max)
    }

    /// The addresses of the host, when every one of them is public.
    fn addresses(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        if private_host_name(host) {
            return Err(NOT_PUBLIC.into());
        }
        let bare = host.trim_start_matches('[').trim_end_matches(']');
        let found = match bare.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => (self.resolve)(bare, port).map_err(|_| "the name was not found")?,
        };
        if found.is_empty() {
            return Err("the name was not found".into());
        }
        if !found.iter().all(|a| public(a.ip())) {
            return Err(NOT_PUBLIC.into());
        }
        Ok(found)
    }

    /// Checks the address, connects, sends and reads the answer's head. `idle` lets a streamed body outlast `deadline`
    /// while it keeps arriving. `watch` gets the socket, so that another thread can cut the call off.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open(&self, method: &str, url: &Url, headers: &[(&str, &str)], body: &[u8], deadline: Instant, idle: Option<Duration>, watch: &mut dyn FnMut(&TcpStream)) -> Result<Open, String> {
        if url.protocol != "https:" {
            return Err("not an https address".into());
        }
        let port = url.port.unwrap_or(443);
        let authority = url.port.map_or_else(|| url.host.clone(), |p| format!("{}:{p}", url.host));
        // Checked before anything is looked up or connected.
        if !clean(&url.path) || !clean(&authority) {
            return Err("bad address".into());
        }
        let mut head = format!("{method} {} HTTP/1.1\r\nHost: {authority}\r\n", url.path);
        for (name, value) in headers {
            if !clean(name) || name.contains(':') || value.contains(['\r', '\n', '\0']) {
                return Err("bad header".into());
            }
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        if matches!(method, "POST" | "PUT" | "PATCH") || !body.is_empty() {
            head.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        head.push_str("Accept-Encoding: identity\r\nConnection: close\r\n\r\n");

        let mut last = "could not connect".to_string();
        let mut socket = None;
        for addr in self.addresses(&url.host, port)? {
            match (self.connect)(&addr, left(deadline)?) {
                Ok(s) => {
                    socket = Some(s);
                    break;
                }
                Err(e) => last = format!("could not connect: {e}"),
            }
        }
        let socket = socket.ok_or(last)?;
        watch(&socket);
        let name = url.host.trim_start_matches('[').trim_end_matches(']').to_string();
        let name = ServerName::try_from(name).map_err(|_| "bad host name")?;
        let tls = ClientConnection::new(self.tls.clone(), name).map_err(|e| format!("no TLS: {e}"))?;
        // A stream's own end is far off: its silence limit is what stops it.
        let end = idle.map_or(deadline, |idle| deadline + idle * 12);
        let mut wire = Wire { stream: StreamOwned::new(tls, Timed { socket, deadline, idle }), buf: Vec::new(), deadline: end, stop: None };
        wire.send(head.as_bytes())?;
        wire.send(body)?;
        let response = wire.response_head()?;
        Ok((wire, response))
    }

    fn once(&self, method: &str, url: &Url, headers: &[(&str, &str)], body: &[u8], deadline: Instant, max: usize) -> Result<HttpResponse, String> {
        let (mut wire, mut response) = self.open(method, url, headers, body, deadline, None, &mut |_| {})?;
        if matches!(response.status, 100..=199 | 204 | 304) || (300..400).contains(&response.status) {
            return Ok(response);
        }
        if response.header("content-encoding").is_some_and(|v| !v.eq_ignore_ascii_case("identity")) {
            return Err("a compressed answer".into());
        }
        let mut collected = Vec::new();
        wire.body(&response, &mut |piece| {
            if piece.len() > max - collected.len() {
                return Err("the answer is too long".into());
            }
            collected.extend_from_slice(piece);
            Ok(())
        })?;
        response.body = collected;
        Ok(response)
    }
}

/// A local TLS server with certificates made as the test runs, and a client that trusts only its authority and
/// takes every name to it. Nothing here is built into the program.
#[cfg(test)]
pub(crate) mod testing {
    use std::net::TcpListener;
    use std::sync::Mutex;

    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
    use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
    use rustls::{RootCertStore, ServerConfig, ServerConnection};

    use super::*;

    fn der(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
        let body = parts.concat();
        let mut out = vec![tag];
        match body.len() {
            n @ 0..=127 => out.push(n as u8),
            n @ 128..=255 => out.extend([0x81, n as u8]),
            n => out.extend([0x82, (n >> 8) as u8, n as u8]),
        }
        out.extend(body);
        out
    }

    fn name(common: &str) -> Vec<u8> {
        let attribute = der(0x30, &[&der(0x06, &[&[0x55, 0x04, 0x03]]), &der(0x0c, &[common.as_bytes()])]);
        der(0x30, &[&der(0x31, &[&attribute])])
    }

    /// A version 3 certificate with one extension, signed with ECDSA P-256.
    fn certificate(subject: &str, issuer: &str, key: &[u8], signer: &EcdsaKeyPair, extension: (u8, &[u8])) -> Vec<u8> {
        let algorithm = der(0x30, &[&der(0x06, &[&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]])]);
        let curve = der(0x30, &[&der(0x06, &[&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]]), &der(0x06, &[&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]])]);
        let public = der(0x30, &[&curve, &der(0x03, &[&[0], key])]);
        let valid = der(0x30, &[&der(0x17, &[b"200101000000Z"]), &der(0x17, &[b"491231235959Z"])]);
        let extension = der(0x30, &[&der(0x06, &[&[0x55, 0x1d, extension.0]]), &der(0x04, &[extension.1])]);
        let body = der(0x30, &[&der(0xa0, &[&der(0x02, &[&[2]])]), &der(0x02, &[&[1]]), &algorithm, &name(issuer), &valid, &name(subject), &public, &der(0xa3, &[&der(0x30, &[&extension])])]);
        let signature = signer.sign(&SystemRandom::new(), &body).unwrap();
        der(0x30, &[&body, &algorithm, &der(0x03, &[&[0], signature.as_ref()])])
    }

    fn new_key() -> (Vec<u8>, EcdsaKeyPair) {
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &SystemRandom::new()).unwrap();
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref()).unwrap();
        (pkcs8.as_ref().to_vec(), pair)
    }

    fn provider() -> Arc<rustls::crypto::CryptoProvider> {
        Arc::new(rustls::crypto::aws_lc_rs::default_provider())
    }

    /// A server that answers each connection with the next of `answers`, and keeps each request.
    pub(crate) struct Server {
        pub(crate) addr: SocketAddr,
        pub(crate) authority: CertificateDer<'static>,
        pub(crate) seen: Arc<Mutex<Vec<String>>>,
    }

    /// Serves `names` on a port of 127.0.0.1.
    pub(crate) fn serve(names: &[&str], answers: Vec<Vec<u8>>) -> Server {
        let mut answers = answers.into_iter();
        let count = answers.len();
        serve_by(names, count, move |_| answers.next().unwrap_or_default())
    }

    /// [`serve`] with the answer made from each request, for `count` connections that may come in any order.
    pub(crate) fn serve_by(names: &[&str], count: usize, mut answer: impl FnMut(&str) -> Vec<u8> + Send + 'static) -> Server {
        let (_, authority) = new_key();
        // basicConstraints: CA.
        let root = certificate("test authority", "test authority", authority.public_key().as_ref(), &authority, (19, &der(0x30, &[&der(0x01, &[&[0xff]])])));
        let (leaf_pkcs8, leaf) = new_key();
        let alt: Vec<u8> = names.iter().flat_map(|n| der(0x82, &[n.as_bytes()])).collect();
        let leaf = certificate("test server", "test authority", leaf.public_key().as_ref(), &authority, (17, &der(0x30, &[&alt])));
        let tls = ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![leaf.into()], PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_pkcs8)))
            .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (tls, kept) = (Arc::new(tls), seen.clone());
        std::thread::spawn(move || {
            for _ in 0..count {
                let Ok((socket, _)) = listener.accept() else { return };
                let mut stream = StreamOwned::new(ServerConnection::new(tls.clone()).unwrap(), socket);
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                // The head, and a POST's body as long as it says.
                let whole = |request: &[u8]| {
                    request.windows(4).position(|w| w == b"\r\n\r\n").is_some_and(|end| {
                        let head = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
                        let length = head.lines().find_map(|l| l.strip_prefix("content-length: ")).and_then(|v| v.parse().ok());
                        request.len() >= end + 4 + length.unwrap_or(0usize)
                    })
                };
                while !whole(&request) {
                    match stream.read(&mut chunk) {
                        Ok(n) if n > 0 => request.extend_from_slice(&chunk[..n]),
                        _ => break,
                    }
                }
                let request = String::from_utf8_lossy(&request).into_owned();
                let reply = answer(&request);
                kept.lock().unwrap().push(request);
                let _ = stream.write_all(&reply);
                stream.conn.send_close_notify();
                let _ = stream.flush();
            }
        });
        Server { addr, authority: root.into(), seen }
    }

    impl Server {
        /// A client that trusts this server's authority, finds every name at `found` and connects to this server.
        pub(crate) fn client_finding(&self, found: &[&str]) -> Https {
            let mut roots = RootCertStore::empty();
            roots.add(self.authority.clone()).unwrap();
            let tls = ClientConfig::builder_with_provider(provider()).with_safe_default_protocol_versions().unwrap().with_root_certificates(roots).with_no_client_auth();
            let found: Vec<IpAddr> = found.iter().map(|a| a.parse().unwrap()).collect();
            let to = self.addr;
            Https {
                tls: Arc::new(tls),
                resolve: Box::new(move |_, port| Ok(found.iter().map(|ip| SocketAddr::new(*ip, port)).collect())),
                connect: Box::new(move |_, time| TcpStream::connect_timeout(&to, time)),
            }
        }

        /// [`Server::client_finding`] with a public address.
        pub(crate) fn client(&self) -> Https {
            self.client_finding(&["93.184.215.14"])
        }
    }

    /// An answer with a `Content-Length`.
    pub(crate) fn answer(status: &str, headers: &str, body: &[u8]) -> Vec<u8> {
        [format!("HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\n\r\n", body.len()).as_bytes(), body].concat()
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{answer, serve};
    use super::*;

    fn ok(body: &str) -> Vec<u8> {
        answer("200 OK", "", body.as_bytes())
    }

    fn to(location: &str) -> Vec<u8> {
        answer("302 Found", &format!("Location: {location}\r\n"), b"")
    }

    #[test]
    fn a_get_over_tls_sends_its_headers_and_reads_the_body() {
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n".to_vec();
        let server = serve(&["site.example"], vec![ok("hello"), chunked, b"HTTP/1.1 200 OK\r\n\r\nto the end".to_vec()]);
        let https = server.client();
        let got = https.get("https://site.example/a?b=1", &[("x-one", "1")], Limits::default()).unwrap();
        assert_eq!((got.status, got.body.as_slice()), (200, b"hello".as_slice()));
        assert_eq!(https.get("https://site.example/", &[], Limits::default()).unwrap().body, b"abc");
        assert_eq!(https.get("https://site.example/", &[], Limits::default()).unwrap().body, b"to the end");
        let first = server.seen.lock().unwrap()[0].clone();
        assert!(first.starts_with("GET /a?b=1 HTTP/1.1\r\nHost: site.example\r\nx-one: 1\r\n"), "{first}");
    }

    #[test]
    fn the_running_programs_client_refuses_an_unknown_authority() {
        let server = serve(&["site.example"], vec![ok("never")]);
        let mut https = server.client();
        https.tls = Https::system().unwrap().tls.clone();
        let error = https.get("https://site.example/", &[("authorization", "Bearer k3y")], Limits::default()).unwrap_err();
        assert!(error.to_lowercase().contains("certificate"), "{error}");
        assert!(!error.contains("k3y"));
        assert_eq!(server.seen.lock().unwrap().concat(), "", "nothing was sent");
    }

    #[test]
    fn another_name_than_the_certificates_is_refused() {
        let server = serve(&["site.example"], vec![ok("never")]);
        let error = server.client().get("https://other.example/", &[], Limits::default()).unwrap_err();
        assert!(error.to_lowercase().contains("certificate"), "{error}");
    }

    #[test]
    fn addresses_of_this_computer_and_the_home_network_are_refused() {
        let server = serve(&["site.example"], vec![ok("never")]);
        let https = server.client();
        for url in ["https://localhost/", "https://127.0.0.1/", "https://2130706433/", "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://192.168.1.1/", "https://100.64.0.1/", "https://169.254.169.254/", "https://router/", "https://nas.local/", "https://224.0.0.1/", "https://[fd00::1]/"] {
            assert_eq!(https.get(url, &[], Limits::default()).unwrap_err(), NOT_PUBLIC, "{url}");
        }
        for url in ["http://site.example/", "ftp://site.example/", "https://user@site.example/", "site.example"] {
            assert_eq!(https.get(url, &[], Limits::default()).unwrap_err(), "not an https address", "{url}");
        }
        // A public name that points inside, even among public addresses.
        for found in [&["127.0.0.1"][..], &["93.184.215.14", "10.0.0.1"], &["::ffff:192.168.0.1"]] {
            assert_eq!(server.client_finding(found).get("https://site.example/", &[], Limits::default()).unwrap_err(), NOT_PUBLIC);
        }
        assert!(server.seen.lock().unwrap().is_empty());
    }

    #[test]
    fn every_redirect_is_checked_again() {
        for (location, error) in [("https://127.0.0.1/x", NOT_PUBLIC), ("http://site.example/x", "redirected to something that is not https"), ("https://printer.local/", NOT_PUBLIC)] {
            let server = serve(&["site.example"], vec![to(location)]);
            assert_eq!(server.client().get("https://site.example/", &[], Limits::default()).unwrap_err(), error, "{location}");
        }
        let server = serve(&["site.example"], vec![to("/again"); MAX_REDIRECTS + 1]);
        assert_eq!(server.client().get("https://site.example/", &[], Limits::default()).unwrap_err(), "too many redirects");
        let server = serve(&["site.example"], vec![to("/again")]);
        let kept = server.client().get("https://site.example/", &[], Limits { redirects: 0, ..Limits::default() }).unwrap();
        assert_eq!(kept.status, 302);
    }

    #[test]
    fn a_key_is_not_sent_on_to_another_host() {
        let server = serve(&["site.example", "cdn.example"], vec![to("/same"), to("https://cdn.example/x"), ok("done")]);
        let got = server.client().get("https://site.example/", &[("Authorization", "Bearer k3y"), ("X-Api-Key", "k3y-too"), ("accept", "a/b")], Limits::default()).unwrap();
        assert_eq!(got.body, b"done");
        let seen = server.seen.lock().unwrap();
        assert!(seen[0].contains("Bearer k3y") && seen[1].contains("Bearer k3y"));
        assert!(!seen[2].contains("k3y") && seen[2].contains("accept: a/b"), "{}", seen[2]);
    }

    #[test]
    fn long_short_and_compressed_answers_are_errors() {
        let cut = b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc".to_vec();
        let zipped = answer("200 OK", "Content-Encoding: gzip\r\n", b"x");
        let server = serve(&["site.example"], vec![ok("12345"), cut, zipped]);
        let https = server.client();
        let small = Limits { max: 4, ..Limits::default() };
        assert_eq!(https.get("https://site.example/", &[], small).unwrap_err(), "the answer is too long");
        assert!(https.get("https://site.example/", &[], Limits::default()).is_err());
        assert_eq!(https.get("https://site.example/", &[], Limits::default()).unwrap_err(), "a compressed answer");
        assert_eq!(https.get("https://site.example/", &[("x", "a\r\ny: b")], Limits::default()).unwrap_err(), "bad header");
    }

    #[test]
    fn a_post_sends_its_body_and_follows_nothing() {
        let server = serve(&["site.example"], vec![to("https://127.0.0.1/")]);
        let got = server.client().post("https://site.example/t", &[], b"the body", Limits::default()).unwrap();
        assert_eq!(got.status, 302);
        assert!(server.seen.lock().unwrap()[0].ends_with("Content-Length: 8\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\nthe body"));
    }

    #[test]
    fn send_takes_put_patch_and_delete_and_follows_nothing() {
        let server = serve(&["site.example"], vec![to("https://127.0.0.1/"), answer("204 No Content", "", b""), answer("204 No Content", "", b"")]);
        let https = server.client();
        assert_eq!(https.send("PUT", "https://site.example/t", &[], b"the body", Limits::default()).unwrap().status, 302);
        assert_eq!(https.send("PATCH", "https://site.example/t", &[], b"new", Limits::default()).unwrap().status, 204);
        assert_eq!(https.send("DELETE", "https://site.example/t", &[], b"", Limits::default()).unwrap().status, 204);
        assert!(https.send("GET", "https://site.example/t", &[], b"", Limits::default()).is_err());
        let seen = server.seen.lock().unwrap();
        assert!(seen[0].starts_with("PUT /t ") && seen[0].contains("Content-Length: 8\r\n") && seen[0].ends_with("the body"));
        assert!(seen[1].contains("Content-Length: 3\r\n") && !seen[2].contains("Content-Length"));
    }
}
