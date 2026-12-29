//! JSON-RPC to one online server (Streamable HTTP), as `HttpTransport` in mcp-transports.ts.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use super::{refused, Error, SignIns};
use crate::json::Value;
use crate::net::{https, loopback};

const PROTOCOL: &str = "2025-06-18";
/// The most of one answer.
const MAX: usize = 16 * 1024 * 1024;
/// A call that never reached the service, in `fetch`'s words.
pub(super) const UNREACHABLE: &str = "fetch failed";

/// One server's connection.
pub(super) struct Http {
    id: String,
    url: String,
    headers: Vec<(String, String)>,
    sign_ins: Arc<dyn SignIns>,
    session: Mutex<Option<String>>,
    next: AtomicU64,
}

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// The value of one `name=value` or `name="value"` in a `WWW-Authenticate` header.
fn challenge(header: &str, name: &str) -> Option<String> {
    let mut found = None;
    for (at, _) in header.match_indices(name) {
        let Some(rest) = header[at + name.len()..].trim_start().strip_prefix('=') else { continue };
        let rest = rest.trim_start();
        let value = match rest.strip_prefix('"').and_then(|r| r.split_once('"')) {
            Some((quoted, _)) => quoted,
            None => rest.split(|c: char| c.is_whitespace() || c == ',').next().unwrap_or(""),
        };
        if !value.is_empty() {
            found = Some(value.to_string());
        }
    }
    found
}

/// Whether the app's own GitHub token may go to this address: GitHub's MCP server over TLS, nowhere else.
fn github_address(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    host.eq_ignore_ascii_case("api.githubcopilot.com") || host.eq_ignore_ascii_case("api.githubcopilot.com:443")
}

/// The reply in an event stream that answers request `id`.
fn from_stream(text: &str, id: u64) -> Option<Value> {
    let text = text.replace("\r\n", "\n");
    for block in text.split("\n\n") {
        let data: Vec<&str> = block.split('\n').filter_map(|l| l.strip_prefix("data:")).map(str::trim_start).collect();
        let Some(message) = Value::parse(&data.join("\n")) else { continue };
        let messages = match message {
            Value::Arr(all) => all,
            one => vec![one],
        };
        let ours = |m: &Value| match m.get("id") {
            Some(Value::Num(n)) => n.parse() == Ok(id as f64),
            Some(Value::Str(s)) => s.trim().parse() == Ok(id as f64),
            _ => false,
        };
        if let Some(found) = messages.into_iter().find(ours) {
            return Some(found);
        }
    }
    None
}

impl Http {
    pub(super) fn new(id: &str, url: &str, headers: Vec<(String, String)>, sign_ins: Arc<dyn SignIns>) -> Self {
        Http { id: id.to_string(), url: url.to_string(), headers, sign_ins, session: Mutex::new(None), next: AtomicU64::new(1) }
    }

    fn session(&self) -> Option<String> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn set_session(&self, to: Option<String>) {
        *self.session.lock().unwrap_or_else(PoisonError::into_inner) = to;
    }

    /// One HTTP request to the server's address.
    fn send(&self, method: &str, headers: &[(&str, &str)], body: &[u8], timeout: Duration, stop: Option<&AtomicBool>) -> Result<Reply, Error> {
        let unreachable = |_| refused(UNREACHABLE);
        let unsent = || Error::NotSent(UNREACHABLE.into());
        if self.url.starts_with("https://") {
            let client = https::Https::system().map_err(|_| unsent())?;
            let r = client.send(method, &self.url, headers, body, https::Limits { timeout, max: MAX, ..https::Limits::default() });
            let r = r.map_err(|e| if e.starts_with("could not connect") || e == "the name was not found" { unsent() } else { refused(UNREACHABLE) })?;
            return Ok(Reply { status: r.status, headers: r.headers, body: r.body });
        }
        let rest = self.url.strip_prefix("http://").ok_or_else(|| refused(UNREACHABLE))?;
        let (host, path) = rest.find('/').map_or((rest, "/"), |at| rest.split_at(at));
        let server = loopback::Loopback::parse(&format!("http://{host}")).map_err(|_| refused("Over plain http KesherAI reaches only this computer. Use an https:// address."))?;
        let limits = loopback::Limits { timeout, max: MAX };
        let mut collected = Vec::new();
        let never = AtomicBool::new(false);
        let mut connected = false;
        let r = server
            .stream_with(method, path, headers, body, limits, Some(stop.unwrap_or(&never)), &mut |_| connected = true, &mut |_, piece| {
                collected.extend_from_slice(piece);
                collected.len() <= MAX
            })
            .map_err(|e| if connected { unreachable(e) } else { unsent() })?;
        Ok(Reply { status: r.status, headers: r.headers, body: collected })
    }

    fn token(&self) -> Option<String> {
        let own = self.sign_ins.token(&self.id, &self.url);
        let keyed = self.headers.iter().any(|(n, v)| n.eq_ignore_ascii_case("authorization") && !v.is_empty());
        own.or_else(|| (!keyed && github_address(&self.url)).then(|| self.sign_ins.github_token()).flatten())
    }

    fn post(&self, body: &Value, stop: Option<&AtomicBool>) -> Result<Reply, Error> {
        let long = body.get("method").and_then(Value::as_str) == Some("tools/call");
        let timeout = Duration::from_secs(if long { 300 } else { 60 });
        let text = body.write();
        let mut retried = false;
        loop {
            let token = self.token();
            let mut headers: Vec<(String, String)> = [("content-type", "application/json"), ("accept", "application/json, text/event-stream"), ("mcp-protocol-version", PROTOCOL)]
                .iter()
                .map(|(n, v)| (n.to_string(), v.to_string()))
                .collect();
            if let Some(session) = self.session() {
                headers.push(("mcp-session-id".into(), session));
            }
            if let Some(token) = &token {
                headers.push(("authorization".into(), format!("Bearer {token}")));
            }
            // The server's own headers replace ours; those that frame the request are the client's alone.
            for (name, value) in &self.headers {
                if ["host", "content-length", "transfer-encoding", "connection"].iter().any(|f| name.eq_ignore_ascii_case(f)) {
                    continue;
                }
                headers.retain(|(n, _)| !n.eq_ignore_ascii_case(name));
                headers.push((name.clone(), value.clone()));
            }
            let headers: Vec<(&str, &str)> = headers.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect();
            if stop.is_some_and(|s| s.load(Ordering::SeqCst)) {
                return Err(refused("stopped"));
            }
            let reply = self.send("POST", &headers, text.as_bytes(), timeout, stop)?;
            let header = reply.header("www-authenticate").unwrap_or("");
            if reply.status == 401 {
                if !retried && token.as_deref().is_some_and(|t| self.sign_ins.refresh(&self.id, t)) {
                    retried = true;
                    continue;
                }
                return Err(Error::NeedsSignIn { scope: challenge(header, "scope"), insufficient: false });
            }
            if reply.status == 403 && challenge(header, "error").as_deref() == Some("insufficient_scope") {
                return Err(Error::NeedsSignIn { scope: challenge(header, "scope"), insufficient: true });
            }
            if let Some(session) = reply.header("mcp-session-id") {
                self.set_session(Some(session.to_string()));
            }
            return Ok(reply);
        }
    }

    /// Sends a request and gives its result, and whether the answer escaped half a surrogate pair (which [`Value`]
    /// cannot hold, so such a tool list cannot be pinned).
    pub(super) fn request(&self, method: &str, params: Value, stop: Option<&AtomicBool>) -> Result<(Value, bool), Error> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let body = Value::Obj(vec![
            ("jsonrpc".into(), Value::text("2.0")),
            ("id".into(), Value::number(id as f64)),
            ("method".into(), Value::text(method)),
            ("params".into(), params),
        ]);
        let reply = self.post(&body, stop)?;
        if reply.status == 404 && self.session().is_some() && method != "initialize" {
            self.set_session(None);
            return Err(Error::NotSent("The service forgot this session; reconnect it.".into()));
        }
        let text = String::from_utf8_lossy(&reply.body);
        if !(200..300).contains(&reply.status) {
            let start: String = text.chars().take(200).collect();
            return Err(refused(format!("The service answered {}: {start}", reply.status)));
        }
        let stream = reply.header("content-type").is_some_and(|t| t.contains("text/event-stream"));
        let message = if stream { from_stream(&text, id) } else { Value::parse(&text) };
        let message = message.ok_or_else(|| refused("The service did not answer."))?;
        if let Some(error) = message.get("error").filter(|e| **e != Value::Null) {
            return Err(refused(error.get("message").and_then(Value::as_str).unwrap_or("The service answered with an error.")));
        }
        let half = crate::mcp_pin::half_surrogate(&text);
        Ok((message.get("result").cloned().unwrap_or(Value::Null), half))
    }

    /// Sends a notification; a failure is not reported.
    pub(super) fn notify(&self, method: &str) {
        let body = Value::Obj(vec![("jsonrpc".into(), Value::text("2.0")), ("method".into(), Value::text(method))]);
        let _ = self.post(&body, None);
    }
}

/// Ends the session, without making the caller wait.
pub(super) fn close(connection: &Arc<Http>) {
    let Some(session) = connection.session() else { return };
    let connection = Arc::clone(connection);
    std::thread::spawn(move || {
        let _ = connection.send("DELETE", &[("mcp-session-id", &session)], &[], Duration::from_secs(5), None);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_github_token_goes_to_github_alone() {
        assert!(github_address("https://api.githubcopilot.com/mcp/"));
        for url in ["http://api.githubcopilot.com/mcp/", "https://example.com/api.githubcopilot.com", "https://api.githubcopilot.com.example.com/", "https://api.githubcopilot.com@example.com/"] {
            assert!(!github_address(url), "{url}");
        }
    }

    #[test]
    fn a_challenge_is_read() {
        let header = "Bearer error=\"insufficient_scope\", scope=\"files.write\"";
        assert_eq!(challenge(header, "scope").as_deref(), Some("files.write"));
        assert_eq!(challenge(header, "error").as_deref(), Some("insufficient_scope"));
        assert_eq!(challenge("Bearer scope=a, x=1", "scope").as_deref(), Some("a"));
    }
}
