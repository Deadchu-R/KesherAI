//! The host of [`crate::github_pr::Transport`]: the requests of github-pr.ts to `api.github.com` over
//! [`crate::net::https::Https`] (public addresses only, verified certificates). Nothing calls it yet.
//!
//! Every request goes out once: there is no retry, so a write that broke off half way is never sent again. An address
//! outside [`API`] is refused before anything is sent, so the token in the headers goes nowhere else. A `GET` follows
//! redirects (a job's log is one), and the client drops `authorization` on the way to another host.

use std::time::Duration;

use crate::github_pr::{Reply, Transport};
use crate::json::Value;
use crate::net::https::{Https, Limits, MAX_REDIRECTS};
use crate::net::loopback::HttpResponse;

/// Where GitHub's API is.
pub const API: &str = "https://api.github.com";

/// The most of an API answer, and of a job's log (only its end is shown).
const MAX_ANSWER: usize = 8 * 1024 * 1024;
const MAX_LOG: usize = 32 * 1024 * 1024;

/// What sends a checked request: [`Https`], or a test's fake.
pub trait Requests {
    /// `GET url`.
    ///
    /// # Errors
    /// No answer.
    fn get(&self, url: &str, headers: &[(&str, &str)], limits: Limits) -> Result<HttpResponse, String>;

    /// Any other method; a redirect is handed back.
    ///
    /// # Errors
    /// No answer.
    fn write(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String>;
}

impl Requests for Https {
    fn get(&self, url: &str, headers: &[(&str, &str)], limits: Limits) -> Result<HttpResponse, String> {
        Https::get(self, url, headers, limits)
    }

    fn write(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        self.send(method, url, headers, body, limits)
    }
}

/// The transport.
pub struct GitHubHttp<'a> {
    /// What sends.
    pub client: &'a dyn Requests,
}

/// The saved sign-in's token (`github.token` of the settings). `None` when signed out, or signed in through Git
/// Credential Manager, whose token is asked from git by the program that may run it.
pub fn saved_token(settings: &Value) -> Option<&str> {
    settings.get("github")?.get("token")?.as_str().filter(|t| !t.is_empty())
}

/// The status line's words (`statusText`), for an answer without a message.
fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        307 => "Temporary Redirect",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        410 => "Gone",
        415 => "Unsupported Media Type",
        422 => "Unprocessable Entity",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "",
    }
}

impl Transport for GitHubHttp<'_> {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: Option<&str>) -> Result<Reply, String> {
        if !url.strip_prefix(API).is_some_and(|rest| rest.starts_with('/')) {
            return Err("not an address of GitHub's API".to_string());
        }
        let log = method == "GET" && url.ends_with("/logs");
        let limits = Limits {
            timeout: Duration::from_secs(if log { 30 } else { 20 }),
            max: if log { MAX_LOG } else { MAX_ANSWER },
            redirects: MAX_REDIRECTS,
        };
        let response = if method == "GET" {
            self.client.get(url, headers, limits)?
        } else {
            self.client.write(method, url, headers, body.unwrap_or_default().as_bytes(), limits)?
        };
        Ok(Reply { status: response.status, reason: reason(response.status).to_string(), body: String::from_utf8_lossy(&response.body).into_owned() })
    }
}
