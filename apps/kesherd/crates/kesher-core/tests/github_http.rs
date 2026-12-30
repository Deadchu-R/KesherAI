//! The transport to api.github.com against a fake sender: the same requests as github-pr.ts, one send each.

use std::sync::Mutex;

use kesher_core::github_http::{saved_token, GitHubHttp, Requests};
use kesher_core::github_pr::{GitHubApi, Transport};
use kesher_core::json::Value;
use kesher_core::net::https::Limits;
use kesher_core::net::loopback::HttpResponse;

#[derive(Debug, PartialEq)]
struct Sent {
    method: String,
    url: String,
    authorized: bool,
    body: String,
    seconds: u64,
}

#[derive(Default)]
struct Fake {
    sent: Mutex<Vec<Sent>>,
    status: u16,
    answer: &'static str,
    broken: bool,
}

impl Fake {
    fn take(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        let authorized = headers.iter().any(|(n, v)| *n == "authorization" && *v == "Bearer made-up");
        let body = String::from_utf8_lossy(body).into_owned();
        self.sent.lock().unwrap().push(Sent { method: method.into(), url: url.into(), authorized, body, seconds: limits.timeout.as_secs() });
        if self.broken {
            return Err("the connection closed".into());
        }
        Ok(HttpResponse { status: self.status, headers: Vec::new(), body: self.answer.as_bytes().to_vec() })
    }
}

impl Requests for Fake {
    fn get(&self, url: &str, headers: &[(&str, &str)], limits: Limits) -> Result<HttpResponse, String> {
        self.take("GET", url, headers, &[], limits)
    }

    fn write(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        self.take(method, url, headers, body, limits)
    }
}

fn api<'a>(transport: &'a GitHubHttp<'a>) -> GitHubApi<'a> {
    GitHubApi { transport, token: Some("made-up"), connected: true }
}

#[test]
fn reads_and_writes_go_out_once() {
    let fake = Fake { status: 200, answer: r#"{"default_branch":"trunk"}"#, ..Fake::default() };
    let transport = GitHubHttp { client: &fake };
    assert_eq!(api(&transport).default_branch("a/b").unwrap(), "trunk");
    api(&transport).merge("a/b", 7, "").unwrap();
    let sent = fake.sent.lock().unwrap();
    assert_eq!(sent[0], Sent { method: "GET".into(), url: "https://api.github.com/repos/a/b".into(), authorized: true, body: String::new(), seconds: 20 });
    assert_eq!(sent[1], Sent { method: "PUT".into(), url: "https://api.github.com/repos/a/b/pulls/7/merge".into(), authorized: true, body: r#"{"merge_method":"squash"}"#.into(), seconds: 20 });
    assert_eq!(sent.len(), 2);
}

#[test]
fn a_broken_write_is_not_sent_again() {
    let fake = Fake { broken: true, ..Fake::default() };
    let transport = GitHubHttp { client: &fake };
    assert!(api(&transport).create_pr("a/b", "h", "main", "t", "x", false).is_err());
    assert_eq!(fake.sent.lock().unwrap().len(), 1);
}

#[test]
fn a_refusal_carries_the_status_words_and_a_log_gets_longer() {
    let fake = Fake { status: 404, answer: "nothing", ..Fake::default() };
    let transport = GitHubHttp { client: &fake };
    assert_eq!(api(&transport).default_branch("a/b").unwrap_err(), "GitHub: Not Found (404)");
    transport.send("GET", "https://api.github.com/repos/a/b/actions/jobs/1/logs", &[], None).unwrap();
    assert_eq!(fake.sent.lock().unwrap()[1].seconds, 30);
}

#[test]
fn only_the_api_address_is_sent_to() {
    let fake = Fake::default();
    let transport = GitHubHttp { client: &fake };
    for url in ["http://api.github.com/user", "https://api.github.com.example.com/user", "https://api.github.com@example.com/", "https://api.github.com:8443/", "https://example.com/"] {
        assert!(transport.send("GET", url, &[("authorization", "Bearer made-up")], None).is_err(), "{url}");
    }
    assert!(fake.sent.lock().unwrap().is_empty());
}

#[test]
fn the_saved_token() {
    let read = |text: &str| Value::parse(text).unwrap();
    assert_eq!(saved_token(&read(r#"{"github":{"token":"made-up"}}"#)), Some("made-up"));
    assert_eq!(saved_token(&read(r#"{"github":{"via":"gcm"}}"#)), None);
    assert_eq!(saved_token(&read(r#"{"github":{"token":""}}"#)), None);
}
