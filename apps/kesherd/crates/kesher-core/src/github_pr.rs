//! A code session's pull request on GitHub: `core/github-pr.ts` (change them together). Library only: the host gives
//! the transport and the account's token, so nothing here opens a connection. No call is sent twice.

use crate::engines::js::encode_component;
use crate::json::Value;

const API: &str = "https://api.github.com";

/// What GitHub answered.
pub struct Reply {
    pub status: u16,
    /// The status line's words, shown when the body has no message.
    pub reason: String,
    pub body: String,
}

impl Reply {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// The host's HTTPS to `api.github.com`. It follows a log's redirect without the `authorization` header to another
/// host, and keeps a time limit (20 seconds; 30 for a log). `Err` is a request that got no answer.
pub trait Transport {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: Option<&str>) -> Result<Reply, String>;
}

/// A pull request as the page shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct PrInfo {
    pub number: u64,
    pub url: String,
    pub title: String,
    /// `open`, `closed` or `merged`.
    pub state: String,
    pub draft: bool,
    pub head: String,
    pub base: String,
    pub sha: String,
}

pub(crate) fn members(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl PrInfo {
    pub fn json(&self) -> Value {
        members(vec![
            ("number", Value::number(self.number as f64)),
            ("url", Value::text(&self.url)),
            ("title", Value::text(&self.title)),
            ("state", Value::text(&self.state)),
            ("draft", Value::Bool(self.draft)),
            ("head", Value::text(&self.head)),
            ("base", Value::text(&self.base)),
            ("sha", Value::text(&self.sha)),
        ])
    }

    fn read(p: &Value) -> Option<PrInfo> {
        let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
        let merged = p.get("merged_at").and_then(Value::as_str).is_some_and(|at| !at.is_empty());
        Some(PrInfo {
            number: number(p.get("number")?)?,
            url: text(p, "html_url")?,
            title: text(p, "title")?,
            state: if merged { "merged".to_string() } else { text(p, "state")? },
            draft: matches!(p.get("draft"), Some(Value::Bool(true))),
            head: text(p.get("head")?, "ref")?,
            sha: text(p.get("head")?, "sha")?,
            base: text(p.get("base")?, "ref")?,
        })
    }
}

fn number(v: &Value) -> Option<u64> {
    v.as_f64().filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n < 9e15).map(|n| n as u64)
}

fn unexpected() -> String {
    "GitHub: an unexpected answer".to_string()
}

/// One GitHub Actions run of a commit.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    pub id: u64,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub url: String,
    pub branch: String,
    pub at: String,
}

/// `checksState`: `none`, `pending`, `success` or `failure`.
pub fn checks_state(runs: &[Run]) -> &'static str {
    if runs.is_empty() {
        "none"
    } else if runs.iter().any(|r| r.status != "completed") {
        "pending"
    } else if runs.iter().any(|r| r.conclusion.as_deref().is_some_and(|c| !c.is_empty() && !["success", "skipped", "neutral"].contains(&c))) {
        "failure"
    } else {
        "success"
    }
}

fn runs_of(data: &Value) -> Vec<Run> {
    let Some(Value::Arr(runs)) = data.get("workflow_runs") else { return Vec::new() };
    runs.iter()
        .filter_map(|w| {
            let text = |key: &str| w.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
            Some(Run {
                id: number(w.get("id")?)?,
                name: text("name"),
                status: text("status"),
                conclusion: w.get("conclusion").and_then(Value::as_str).map(str::to_string),
                url: text("html_url"),
                branch: text("head_branch"),
                at: text("created_at"),
            })
        })
        .collect()
}

/// `cleanLog`: a job log without its timestamps and colour codes.
pub fn clean_log(text: &str) -> String {
    let stampless: String = text
        .split_inclusive('\n')
        .map(|line| {
            let b = line.as_bytes();
            let dated = b.len() > 11 && b[..11].iter().zip(b"0000-00-00T").all(|(c, p)| if *p == b'0' { c.is_ascii_digit() } else { c == p });
            if !dated {
                return line;
            }
            let time = b[11..].iter().take_while(|c| c.is_ascii_digit() || b":.".contains(c)).count();
            if time > 0 && b[11 + time..].starts_with(b"Z ") {
                &line[11 + time + 2..]
            } else {
                line
            }
        })
        .collect();
    let mut out = String::new();
    let mut rest = stampless.as_str();
    while let Some(at) = rest.find("\u{1b}[") {
        let code = &rest[at + 2..];
        let digits = code.bytes().take_while(|c| c.is_ascii_digit() || *c == b';').count();
        if code[digits..].starts_with('m') {
            out.push_str(&rest[..at]);
            rest = &code[digits + 1..];
        } else {
            out.push_str(&rest[..at + 1]);
            rest = &rest[at + 1..];
        }
    }
    out.push_str(rest);
    out
}

/// The last `max` UTF-16 units.
pub(crate) fn tail(s: &str, max: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    String::from_utf16_lossy(&units[units.len().saturating_sub(max)..])
}

/// `owner/name` with nothing that changes the meaning of a path.
pub fn valid_slug(slug: &str) -> bool {
    let part = |p: &str| !p.is_empty() && p != "." && p != ".." && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b));
    slug.split_once('/').is_some_and(|(owner, name)| part(owner) && part(name))
}

/// GitHub's REST API with the connected account's token.
pub struct GitHubApi<'a> {
    pub transport: &'a dyn Transport,
    pub token: Option<&'a str>,
    /// Whether an account is connected (a token to open and merge with).
    pub connected: bool,
}

impl GitHubApi<'_> {
    fn call(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
        let auth = self.token.filter(|t| !t.is_empty()).map(|t| format!("Bearer {t}"));
        let mut headers = vec![("accept", "application/vnd.github+json"), ("user-agent", "KesherAI"), ("x-github-api-version", "2022-11-28")];
        if let Some(auth) = &auth {
            headers.push(("authorization", auth));
        }
        if body.is_some() {
            headers.push(("content-type", "application/json"));
        }
        let body = body.map(|b| b.write());
        let reply = self.transport.send(method, &format!("{API}{path}"), &headers, body.as_deref())?;
        if !reply.ok() {
            let said = Value::parse(&reply.body).and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string));
            return Err(format!("GitHub: {} ({})", said.unwrap_or(reply.reason), reply.status));
        }
        if reply.status == 204 {
            return Ok(Value::Null);
        }
        Value::parse(&reply.body).ok_or_else(unexpected)
    }

    fn repo_path(slug: &str) -> Result<String, String> {
        if valid_slug(slug) {
            Ok(format!("/repos/{slug}"))
        } else {
            Err("That is not a repository name.".to_string())
        }
    }

    /// The repository's default branch.
    pub fn default_branch(&self, slug: &str) -> Result<String, String> {
        let data = self.call("GET", &Self::repo_path(slug)?, None)?;
        Ok(data.get("default_branch").and_then(Value::as_str).unwrap_or("main").to_string())
    }

    /// The newest pull request from a branch (an open one first).
    pub fn pr_for(&self, slug: &str, branch: &str) -> Result<Option<PrInfo>, String> {
        let owner = slug.split('/').next().unwrap_or_default();
        let path = format!("{}/pulls?head={}&state=all&per_page=5", Self::repo_path(slug)?, encode_component(&format!("{owner}:{branch}")));
        let Value::Arr(list) = self.call("GET", &path, None)? else { return Err(unexpected()) };
        let pick = list.iter().find(|p| p.get("state").and_then(Value::as_str) == Some("open")).or_else(|| list.first());
        pick.map(|p| PrInfo::read(p).ok_or_else(unexpected)).transpose()
    }

    pub fn create_pr(&self, slug: &str, head: &str, base: &str, title: &str, body: &str, draft: bool) -> Result<PrInfo, String> {
        let asked = members(vec![("head", Value::text(head)), ("base", Value::text(base)), ("title", Value::text(title)), ("body", Value::text(body)), ("draft", Value::Bool(draft))]);
        PrInfo::read(&self.call("POST", &format!("{}/pulls", Self::repo_path(slug)?), Some(asked))?).ok_or_else(unexpected)
    }

    /// One pull request by its number.
    pub fn pr(&self, slug: &str, number: u64) -> Result<PrInfo, String> {
        PrInfo::read(&self.call("GET", &format!("{}/pulls/{number}", Self::repo_path(slug)?), None)?).ok_or_else(unexpected)
    }

    /// Closes a pull request without merging it.
    pub fn close(&self, slug: &str, number: u64) -> Result<(), String> {
        let body = members(vec![("state", Value::text("closed"))]);
        self.call("PATCH", &format!("{}/pulls/{number}", Self::repo_path(slug)?), Some(body)).map(|_| ())
    }

    /// The latest completed runs on a branch, newest first.
    pub fn recent_runs(&self, slug: &str, branch: &str) -> Result<Vec<Run>, String> {
        let path = format!("{}/actions/runs?branch={}&status=completed&per_page=20", Self::repo_path(slug)?, encode_component(branch));
        Ok(runs_of(&self.call("GET", &path, None)?))
    }

    /// A commit's checks (GitHub Actions runs).
    pub fn checks(&self, slug: &str, sha: &str) -> Result<Vec<Run>, String> {
        let path = format!("{}/actions/runs?head_sha={}&per_page=30", Self::repo_path(slug)?, encode_component(sha));
        Ok(runs_of(&self.call("GET", &path, None)?))
    }

    /// Squash merge.
    /// Squash merges. With a `sha`, GitHub merges only while the PR's head is still that commit.
    pub fn merge(&self, slug: &str, number: u64, sha: &str) -> Result<(), String> {
        let mut fields = vec![("merge_method", Value::text("squash"))];
        if !sha.is_empty() {
            fields.push(("sha", Value::text(sha)));
        }
        let body = members(fields);
        self.call("PUT", &format!("{}/pulls/{number}/merge", Self::repo_path(slug)?), Some(body)).map(|_| ())
    }

    /// The end of the log of each failed job in a run (at most 3 jobs).
    pub fn failed_logs(&self, slug: &str, run: u64) -> Result<String, String> {
        self.failed_logs_capped(slug, run, 6000)
    }

    /// [`GitHubApi::failed_logs`] with at most `max` characters of each job.
    pub fn failed_logs_capped(&self, slug: &str, run: u64, max: usize) -> Result<String, String> {
        let repo = Self::repo_path(slug)?;
        let jobs = self.call("GET", &format!("{repo}/actions/runs/{run}/jobs?per_page=50"), None)?;
        let Some(Value::Arr(jobs)) = jobs.get("jobs") else { return Ok(String::new()) };
        let failed = jobs.iter().filter(|j| j.get("conclusion").and_then(Value::as_str) == Some("failure")).take(3);
        let auth = self.token.filter(|t| !t.is_empty()).map(|t| format!("Bearer {t}"));
        let parts = failed.map(|job| {
            let mut headers = vec![("user-agent", "KesherAI")];
            if let Some(auth) = &auth {
                headers.push(("authorization", auth));
            }
            let reply = job.get("id").and_then(number).and_then(|id| self.transport.send("GET", &format!("{API}{repo}/actions/jobs/{id}/logs"), &headers, None).ok());
            let text = reply.filter(Reply::ok).map_or_else(|| "(the log could not be read)".to_string(), |r| r.body);
            let name = job.get("name").and_then(Value::as_str).unwrap_or_default();
            format!("## {name}\n{}", tail(&clean_log(&text), max))
        });
        Ok(parts.collect::<Vec<_>>().join("\n\n"))
    }

    /// The runs of a commit for the panel; the reason when they cannot be read.
    pub fn commit_runs(&self, slug: &str, sha: &str) -> Result<Vec<Run>, &'static str> {
        let repo = Self::repo_path(slug).map_err(|_| "not-github")?;
        let auth = self.token.filter(|t| !t.is_empty()).map(|t| format!("Bearer {t}"));
        let mut headers = vec![("accept", "application/vnd.github+json"), ("user-agent", "KesherAI")];
        if let Some(auth) = &auth {
            headers.push(("authorization", auth));
        }
        let url = format!("{API}{repo}/actions/runs?head_sha={}&per_page=20", encode_component(sha));
        match self.transport.send("GET", &url, &headers, None) {
            Ok(r) if r.ok() => Value::parse(&r.body).map(|v| runs_of(&v)).ok_or("offline"),
            Ok(r) if r.status == 404 => Err(if auth.is_some() { "no-access" } else { "connect-github" }),
            _ => Err("offline"),
        }
    }

    /// Whether the text is a commit id the panel may ask about.
    pub fn commit_id(sha: &str) -> bool {
        (7..=40).contains(&sha.len()) && sha.bytes().all(|b| b.is_ascii_hexdigit())
    }
}
