//! `POST /api/mcp/servers/:id/sign-in` and `sign-out` (routes/mcp.ts, and `startSignIn` / `signOut` of mcp.ts). The
//! browser comes back to the one-shot listener ([`super::listener`]), not to a route: there is no `/api/mcp/callback`.
//! Not mounted: sign-ins wait for their security review.
//!
//! Differences from the TypeScript, each stricter: a Stop closes a waiting sign-in and nothing it brings is kept; a
//! sign-out, a removal or a newer sign-in of the server does the same; no request goes to an address a sign-in may not
//! use; and the listener closes when the PC's browser could not open the page. A registered client is kept in memory
//! only (the app's file is the app's).

use std::sync::Arc;
use std::thread;
use std::time::Duration;

use super::flow::{self, Challenge, Client, Pending, Revoked, Start, Web};
use super::tokens::{Attempt, Holder};
use crate::json::Value;
use crate::mcp::Caller;
use crate::net::url::Url;

const NOT_HERE: &str = "Sign in from the computer that runs KesherAI, or open the PC's browser from the phone.";
const ONLINE_ONLY: &str = "Only online servers sign in.";
const STOPPED: &str = "The sign-in was stopped.";
const MOVED: &str = "The server's address changed during the sign-in. Sign in again.";
const PROBE: Duration = Duration::from_secs(15);

/// A configured online server.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Server {
    pub name: String,
    pub url: String,
    /// `oauth.clientId` of its config.
    pub client_id: Option<String>,
    /// `oauth.scope` of its config.
    pub scope: Option<String>,
}

/// What a sign-in needs to know of the connectors.
pub trait Connectors: Send + Sync {
    /// `None`: no such server, or not an online one.
    fn server(&self, id: &str) -> Option<Server>;
    /// The secret typed with the client id; the app keeps it sealed.
    fn client_secret(&self, _id: &str) -> Option<String> {
        None
    }
    /// The scopes a call needed beyond the sign-in's (step-up).
    fn needs_scope(&self, _id: &str) -> Option<String> {
        None
    }
    /// Drops the server's connection, and connects again when it is turned on.
    fn reconnect(&self, id: &str);
}

/// The PC's own browser pane, which the phone drives.
pub trait Pane: Send + Sync {
    /// Opens an address in a new tab.
    ///
    /// # Errors
    /// The browser is not open.
    fn open(&self, url: &str) -> Result<(), String>;
}

type Clock = Arc<dyn Fn() -> f64 + Send + Sync>;

/// The two routes. Everything it holds is shared with the threads that wait for the browser.
#[derive(Clone)]
pub struct SignInRoutes {
    holder: Arc<Holder>,
    web: Arc<dyn Web>,
    connectors: Arc<dyn Connectors>,
    pane: Arc<dyn Pane>,
    now: Clock,
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, text: impl Into<String>) -> (u16, Value) {
    (status, object(vec![("error", Value::Str(text.into()))]))
}

fn filled(text: Option<String>) -> Option<String> {
    text.filter(|t| !t.is_empty())
}

fn origin(url: &str) -> Option<(&'static str, String, Option<u16>)> {
    Url::parse(url).map(|u| (u.protocol, u.host, u.port))
}

/// Asks the server without a token: its refusal says where the sign-in details are.
fn challenge_of(web: &dyn Web, url: &str) -> Challenge {
    if !flow::is_safe_auth_url(url) {
        return Challenge::default();
    }
    let hello = br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"KesherAI","version":"1"}}}"#;
    let headers = [("content-type", "application/json"), ("accept", "application/json, text/event-stream")];
    let Ok(answer) = web.send("POST", url, &headers, hello, PROBE) else { return Challenge::default() };
    let said = flow::parse_challenge(answer.header("www-authenticate").unwrap_or(""));
    match answer.status {
        401 => said,
        403 if said.error.as_deref() == Some("insufficient_scope") => said,
        _ => Challenge::default(),
    }
}

impl SignInRoutes {
    pub fn new(holder: Arc<Holder>, web: Arc<dyn Web>, connectors: Arc<dyn Connectors>, pane: Arc<dyn Pane>, now: impl Fn() -> f64 + Send + Sync + 'static) -> Self {
        SignInRoutes { holder, web, connectors, pane, now: Arc::new(now) }
    }

    /// Answers a sign-in or sign-out, or `None` for any other request. `target` is the path with its query. The caller
    /// has already passed the access guard.
    pub fn handle(&self, caller: Caller, method: &str, target: &str, body: &Value) -> Option<(u16, Value)> {
        let path = target.split_once('?').map_or(target, |(path, _)| path);
        let parts: Vec<&str> = path.strip_prefix("/api/")?.split('/').collect();
        match (method, parts.as_slice()) {
            ("POST", ["mcp", "servers", id, "sign-in"]) => {
                let on_pc = body.get("where").and_then(Value::as_str) == Some("pc-browser");
                // The phone may only have the page opened on the PC: the address never goes to it.
                if !caller.local && !(on_pc && caller.paired) {
                    return Some(error(403, NOT_HERE));
                }
                Some(self.sign_in(id, on_pc).unwrap_or_else(|why| error(400, why)))
            }
            ("POST", ["mcp", "servers", id, "sign-out"]) => Some(self.sign_out(id)),
            _ => None,
        }
    }

    fn sign_in(&self, id: &str, on_pc: bool) -> Result<(u16, Value), String> {
        let attempt = self.holder.begin(id);
        let result = self.start(id, &attempt, on_pc);
        if result.is_err() {
            self.holder.end(&attempt);
        }
        result
    }

    fn start(&self, id: &str, attempt: &Attempt, on_pc: bool) -> Result<(u16, Value), String> {
        let server = self.connectors.server(id).filter(|s| !s.url.is_empty()).ok_or(ONLINE_ONLY)?;
        let web = self.web.as_ref();
        let mut challenge = challenge_of(web, &server.url);
        // A step-up asks for what the sign-in had plus what the server now wants.
        let scope = match self.connectors.needs_scope(id) {
            Some(more) => {
                let had = self.holder.get(id).and_then(|s| s.scope);
                flow::merge_scopes(&[had.as_deref(), server.scope.as_deref(), Some(&more), challenge.scope.as_deref()])
            }
            None => server.scope.clone().or_else(|| challenge.scope.clone()),
        };
        challenge.scope = filled(scope).or(challenge.scope);
        let discovery = flow::discover(web, &server.url, &challenge)?;
        self.holder.close_running(id);
        let own = filled(server.client_id.clone()).map(|client| Client { id: client, secret: filled(self.connectors.client_secret(id)), auth_method: None });
        let registered = own.is_none().then(|| self.holder.registered(id)).flatten().filter(|r| r.issuer == discovery.issuer);
        let had_client = registered.is_some();
        let (holder, theirs) = (Arc::clone(&self.holder), attempt.clone());
        let listening = Box::new(move |closer| {
            holder.listening(&theirs, closer);
        });
        let pending = flow::start_sign_in(web, discovery, Start { own, registered, wait: None, listening: Some(listening) })?;
        // Stopped while the client was registered: the page is not handed out.
        if !self.holder.listening(attempt, pending.listener.closer()) {
            return Err(STOPPED.into());
        }
        let made = pending.registered.clone();
        if made.is_some() {
            self.holder.keep_registered(attempt, made.clone());
        }
        let url = pending.url.clone();
        let answer = if on_pc {
            self.pane.open(&url)?;
            object(vec![("opened", Value::text("pc-browser"))])
        } else {
            object(vec![("url", Value::Str(url))])
        };
        self.wait_for(id, server.url, attempt.clone(), pending, had_client && made.is_none())?;
        Ok((200, answer))
    }

    /// The browser's answer, in the background; the connectors list shows the result.
    fn wait_for(&self, id: &str, url: String, attempt: Attempt, pending: Pending, used_kept_client: bool) -> Result<(), String> {
        let (routes, id) = (self.clone(), id.to_string());
        let finish = move || {
            let result = pending.finish(routes.web.as_ref(), routes.now.as_ref()).and_then(|sign_in| {
                let now_at = routes.connectors.server(&id).map(|s| s.url);
                if now_at.as_deref().and_then(origin) != origin(&url) {
                    return Err(MOVED.to_string());
                }
                if routes.holder.keep_new(&attempt, sign_in) {
                    Ok(())
                } else {
                    Err(STOPPED.to_string())
                }
            });
            match result {
                Ok(()) => routes.connectors.reconnect(&id),
                // A kept client that did not work (the service may have dropped it): register again next time.
                Err(_) => {
                    if used_kept_client {
                        routes.holder.keep_registered(&attempt, None);
                    }
                    routes.holder.end(&attempt);
                }
            }
        };
        thread::Builder::new().name("sign-in-finish".into()).spawn(finish).map(|_| ()).map_err(|e| format!("the sign-in could not start: {e}"))
    }

    /// `revoked`: the service cancelled the tokens; `forgotten`: it has no way to, so they were only forgotten here.
    fn sign_out(&self, id: &str) -> (u16, Value) {
        let saved = self.holder.get(id);
        self.holder.sign_out(id);
        self.connectors.reconnect(id);
        let tokens = match saved {
            Some(mut saved) => {
                if saved.client_secret.as_deref().is_none_or(str::is_empty) {
                    saved.client_secret = filled(self.connectors.client_secret(id));
                }
                match flow::revoke(self.web.as_ref(), &saved) {
                    Revoked::Revoked => "revoked",
                    Revoked::Failed => "failed",
                    Revoked::NoEndpoint => "forgotten",
                }
            }
            None => "forgotten",
        };
        (200, object(vec![("ok", Value::Bool(true)), ("tokens", Value::text(tokens))]))
    }
}
