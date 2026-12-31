//! Reading many files out of git with one process, and the offline half of GitHub's sign-in state: what
//! `packages/core/src/git-blobs.ts` (`parseBatch`, `batchReader`, `pairReader`) and `github.ts` (`GITHUB_SCOPES`,
//! `GitHubAuth`) do. A library nothing calls yet; the app keeps its own path. The TypeScript is the reference
//! (`tests/git_blobs.rs` compares with its golden fixture), so odd inputs behave as JavaScript treats them.
//!
//! Programs are reached only through [`BatchRunner`] and [`GitRunner`], so a test passes a fake and never starts git.
//! [`GitHubAuth`] has the parts that need no network: the answers from the saved sign-in (the device flow, Git
//! Credential Manager and the HTTP calls stay in the app).

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use kesher_base::json::Value;

/// One file read from git.
#[derive(Debug, Clone, PartialEq)]
pub struct BlobRead {
    /// Size in bytes (a number, as JavaScript has it).
    pub size: f64,
    /// The text; `None` when the file is bigger than the limit asked for.
    pub text: Option<String>,
}

/// The files found, by their spec, in the order they were first found.
pub type Blobs = Vec<(String, BlobRead)>;

/// Reads the files `specs` (`<ref>:<path>` or a blob id) of a repository; a missing one is absent from the result.
pub trait BlobReader {
    /// Reads `specs` of `repo`; text over `max_bytes` is not returned (its size is).
    fn read(&self, repo: &Path, specs: &[String], max_bytes: f64) -> Blobs;
}

/// Sets `spec` like a JavaScript `Map`: a repeated key keeps its place and takes the new value.
fn put(blobs: &mut Blobs, spec: &str, read: BlobRead) {
    match blobs.iter_mut().find(|(s, _)| s == spec) {
        Some(slot) => slot.1 = read,
        None => blobs.push((spec.to_string(), read)),
    }
}

/// `Number(text)` of JavaScript (NaN when it is not a number).
fn js_number(text: &str) -> f64 {
    let t = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if t.is_empty() {
        return 0.0;
    }
    let radix = |prefixes: [&str; 2], base: u32| prefixes.iter().find_map(|p| t.strip_prefix(p)).and_then(|d| u64::from_str_radix(d, base).ok()).map(|n| n as f64);
    if let Some(n) = radix(["0x", "0X"], 16).or_else(|| radix(["0o", "0O"], 8)).or_else(|| radix(["0b", "0B"], 2)) {
        return n;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust also reads "inf" and "nan"; JavaScript does not.
    if !t.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c)) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// Whether `n` is an integer (`Number.isInteger`).
fn is_integer(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0
}

/// Parses the output of `git cat-file --batch`: per object a header line (`<id> <type> <size>` or `<name> missing`),
/// then (for an object) its bytes and a newline.
///
/// `specs` are the names asked for, in order (the output keeps the order); text over `max_bytes` is not decoded (its
/// size is still reported). Returns each found blob by its spec.
pub fn parse_batch(out: &[u8], specs: &[String], max_bytes: f64) -> Blobs {
    let mut res = Blobs::new();
    let len = out.len() as f64;
    let mut pos = 0f64;
    for spec in specs {
        let from = pos as usize;
        let Some(nl) = out[from..].iter().position(|&b| b == b'\n').map(|i| i + from) else { break };
        let line = String::from_utf8_lossy(&out[from..nl]);
        let header: Vec<&str> = line.split(' ').collect();
        pos = (nl + 1) as f64;
        let size = header.get(2).map_or(f64::NAN, |s| js_number(s));
        let kind = header.get(1).copied();
        if kind == Some("missing") || kind == Some("ambiguous") || !is_integer(size) {
            continue;
        }
        if kind == Some("blob") {
            let text = (size <= max_bytes).then(|| {
                // `Buffer.toString(start, end)` clamps both ends and gives "" for an empty range.
                let (start, end) = (pos.min(len), (pos + size).min(len));
                if end > start { String::from_utf8_lossy(&out[start as usize..end as usize]).into_owned() } else { String::new() }
            });
            put(&mut res, spec, BlobRead { size, text });
        }
        // Past the end the next search finds no line; before the start it begins again at 0.
        pos = (pos + size + 1.0).clamp(0.0, len);
    }
    res
}

/// The specs a batch reads: each once, in order, none empty or holding a line break (it would be read as two names).
fn batch_names(specs: &[String]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for s in specs {
        if !s.is_empty() && !s.contains(['\r', '\n']) && !names.contains(s) {
            names.push(s.clone());
        }
    }
    names
}

/// Runs `git cat-file --batch` in a repository.
pub trait BatchRunner {
    /// Feeds `input` to the process and returns what it wrote; `None` when it could not be started.
    fn run(&self, repo: &Path, input: &[u8]) -> Option<Vec<u8>>;
}

/// The real process: the git program, an optional environment (none: this process's) and the longest it may run.
pub struct GitProcess {
    /// The git program.
    pub git: PathBuf,
    /// The environment for it; `None` keeps this process's own. Git is never asked for a password in either case.
    pub env: Option<Vec<(String, String)>>,
    /// After this long the process is killed and what it wrote so far is used (the app uses 60 s).
    pub timeout: Duration,
}

impl BatchRunner for GitProcess {
    fn run(&self, repo: &Path, input: &[u8]) -> Option<Vec<u8>> {
        let mut cmd = Command::new(&self.git);
        cmd.args(["cat-file", "--batch"]).current_dir(repo).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        if let Some(env) = &self.env {
            cmd.env_clear().envs(env.iter().map(|(k, v)| (k, v)));
        }
        cmd.env("GIT_TERMINAL_PROMPT", "0");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
        let mut child = cmd.spawn().ok()?;
        let mut stdin = child.stdin.take()?;
        let mut stdout = child.stdout.take()?;
        let input = input.to_vec();
        // A thread each, so neither a full pipe nor a process that stops reading can stall the other.
        let writer = thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
        let reader = thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = stdout.read_to_end(&mut bytes);
            bytes
        });
        let started = Instant::now();
        while let Ok(None) = child.try_wait() {
            if started.elapsed() >= self.timeout {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let _ = writer.join();
        reader.join().ok()
    }
}

/// Reads files with a single `git cat-file --batch` process.
pub struct BatchReader<R: BatchRunner> {
    runner: R,
}

impl<R: BatchRunner> BatchReader<R> {
    /// A reader that runs git through `runner`.
    pub fn new(runner: R) -> Self {
        Self { runner }
    }
}

impl<R: BatchRunner> BlobReader for BatchReader<R> {
    fn read(&self, repo: &Path, specs: &[String], max_bytes: f64) -> Blobs {
        let names = batch_names(specs);
        if names.is_empty() {
            return Blobs::new();
        }
        let input = format!("{}\n", names.join("\n"));
        match self.runner.run(repo, input.as_bytes()) {
            Some(out) => parse_batch(&out, &names, max_bytes),
            None => Blobs::new(),
        }
    }
}

/// What one git command gave.
#[derive(Debug, Clone, PartialEq)]
pub struct GitOutput {
    /// The exit code.
    pub code: i32,
    /// Standard output as text.
    pub out: String,
}

/// Runs git with arguments in a folder.
pub trait GitRunner {
    /// Runs `git <args>` in `cwd`.
    fn run(&self, cwd: &Path, args: &[&str]) -> GitOutput;
}

/// The slow way, one pair of commands per file: for tests with a fake git, and where the batch process cannot start.
pub struct PairReader<G: GitRunner> {
    git: G,
}

impl<G: GitRunner> PairReader<G> {
    /// A reader that runs git through `git`.
    pub fn new(git: G) -> Self {
        Self { git }
    }
}

impl<G: GitRunner> BlobReader for PairReader<G> {
    fn read(&self, repo: &Path, specs: &[String], max_bytes: f64) -> Blobs {
        let mut res = Blobs::new();
        let mut seen: Vec<&str> = Vec::new();
        for spec in specs {
            if seen.contains(&spec.as_str()) {
                continue;
            }
            seen.push(spec);
            let size = self.git.run(repo, &["cat-file", "-s", spec]);
            let n = js_number(&size.out);
            if size.code != 0 || !n.is_finite() {
                continue;
            }
            if n > max_bytes {
                put(&mut res, spec, BlobRead { size: n, text: None });
                continue;
            }
            let body = self.git.run(repo, &["show", spec]);
            if body.code == 0 {
                put(&mut res, spec, BlobRead { size: n, text: Some(body.out) });
            }
        }
        res
    }
}

/// Permissions asked for: repositories (code, issues, pull requests), organisations (read), workflows. `GET /user` needs
/// no extra scope.
pub const GITHUB_SCOPES: &str = "repo read:org workflow";

/// Saved GitHub sign-in.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GitHubConfig {
    /// The device flow's token.
    pub token: Option<String>,
    /// Signed in through Git Credential Manager: the token stays in GCM, never here.
    pub via_gcm: bool,
    /// The account name.
    pub login: Option<String>,
    /// The scopes GitHub reported.
    pub scopes: Option<String>,
    /// The user's own OAuth App client id, used instead of the project's.
    pub client_id: Option<String>,
}

/// GitHub's sign-in state, without the network: the answers the settings page and the push need.
#[derive(Debug, Clone, PartialEq)]
pub struct GitHubAuth {
    config: GitHubConfig,
    default_client_id: Option<String>,
    web: String,
    /// GCM's token and the time (ms) it stops being used; kept in memory only.
    gcm_cache: Option<(String, u64)>,
}

impl GitHubAuth {
    /// A sign-in state from the saved `config`, the project's OAuth App client id and github.com's address.
    pub fn new(config: GitHubConfig, default_client_id: Option<String>, web: Option<&str>) -> Self {
        Self { config, default_client_id, web: web.unwrap_or("https://github.com").to_string(), gcm_cache: None }
    }

    /// Keeps GCM's token for 10 minutes from `now_ms` (GCM is asked again after that).
    pub fn remember_gcm_token(&mut self, token: &str, now_ms: u64) {
        self.gcm_cache = Some((token.to_string(), now_ms + 10 * 60_000));
    }

    /// The client id: the user's own, else the project's; an empty one counts as none.
    fn client_id(&self) -> Option<&str> {
        [self.config.client_id.as_deref(), self.default_client_id.as_deref()].into_iter().flatten().find(|id| !id.is_empty())
    }

    /// Whether a client id is available.
    pub fn configured(&self) -> bool {
        self.client_id().is_some()
    }

    /// Whether the user is signed in (with a device token, or through GCM).
    pub fn connected(&self) -> bool {
        self.config.token.as_deref().is_some_and(|t| !t.is_empty()) || self.config.via_gcm
    }

    /// The token when it is at hand without waiting: the device token, or GCM's recent one.
    pub fn token(&self, now_ms: u64) -> Option<&str> {
        match (&self.config.token, &self.gcm_cache) {
            (Some(t), _) => Some(t),
            (None, Some((t, until))) if *until > now_ms => Some(t),
            _ => None,
        }
    }

    /// The token git pushes need from KesherAI: the device token only (with GCM, git asks GCM itself).
    pub fn push_token(&self) -> Option<&str> {
        self.config.token.as_deref()
    }

    /// Where the user revokes KesherAI's access on github.com.
    pub fn revoke_url(&self) -> String {
        let id = if self.config.via_gcm { None } else { self.client_id() };
        match id.filter(|id| id.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))) {
            Some(id) => format!("{}/settings/connections/applications/{id}", self.web),
            None => format!("{}/settings/applications", self.web),
        }
    }

    /// Status for the settings page (never the token). No sign-in is under way here, so `pending` is `null`.
    pub fn status(&self) -> Value {
        let text = |v: &Option<String>| v.as_deref().map_or(Value::Null, Value::text);
        let via = match (self.connected(), self.config.via_gcm) {
            (false, _) => Value::Null,
            (true, true) => Value::text("gcm"),
            (true, false) => Value::text("device"),
        };
        let member = |k: &str, v: Value| (k.to_string(), v);
        Value::Obj(vec![
            member("configured", Value::Bool(self.configured())),
            member("connected", Value::Bool(self.connected())),
            member("via", via),
            member("login", text(&self.config.login)),
            member("scopes", text(&self.config.scopes)),
            member("customClient", Value::Bool(self.config.client_id.as_deref().is_some_and(|s| !s.is_empty()))),
            member("revokeUrl", Value::text(self.revoke_url())),
            member("pending", Value::Null),
        ])
    }
}
