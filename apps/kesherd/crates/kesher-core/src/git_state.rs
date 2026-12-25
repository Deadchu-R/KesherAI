//! `/v1/git-state`: what the code page's Changes panel reads from git (`gitState` in packages/core/src/git-panel.ts,
//! which stays as the fallback and still reads the output). The one part done here instead of by git is the line count
//! of new files: the TypeScript starts one git per file, up to 200. Read-only: no optional locks, nothing is written.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use crate::protocol::{error_body, json_string, Request};
use crate::worktrees::{git, plain_repository, run_git, ListError};

/// New files whose lines are counted, as in the TypeScript.
const MAX_UNTRACKED: usize = 200;
/// A bigger new file is left to git (which calls a huge one binary).
const MAX_OWN_COUNT: u64 = 32 * 1024 * 1024;
/// The most one command may print (the TypeScript's `maxBuffer`).
/// The bytes git looks at to call a file binary.
const BINARY_SNIFF: usize = 8000;
/// How long one answer may take; the caller then asks git itself.
const MAX_TIME: Duration = Duration::from_secs(30);
/// The settings the TypeScript's `git` runs with.
const SETTINGS: [&str; 4] = ["-c", "core.quotepath=false", "-c", "color.ui=false"];

/// What to read, checked.
#[derive(Debug, PartialEq)]
pub struct GitStateRequest {
    /// The project folder, a full path.
    pub repo: PathBuf,
}

impl GitStateRequest {
    /// Reads `repo` from the query string; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let repo = req.query_value("repo").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("repo must be a full path")?;
        Ok(GitStateRequest { repo })
    }
}

/// What git says about a work tree.
#[derive(Debug, PartialEq)]
pub struct GitState {
    /// `status --porcelain=v1 --branch --untracked-files=all`.
    pub status: String,
    /// `diff HEAD --numstat -M`; empty without a commit.
    pub numstat: String,
    /// `remote get-url origin`; empty without one.
    pub remote: String,
    /// `log -1 --format=%h%x00%s`; empty without a commit.
    pub head: String,
    /// New files and their line counts.
    pub untracked: Vec<(String, u64)>,
}

/// The status and body that answer a request.
pub fn git_state_reply(request: &GitStateRequest) -> (u16, String) {
    match git_state(&request.repo, Instant::now() + MAX_TIME) {
        Ok(state) => (200, git_state_json(&state)),
        Err(ListError::Unreadable) => (404, error_body("the repository cannot be read")),
        Err(ListError::TooSlow) => (503, error_body("reading the repository took too long")),
    }
}

fn git_state_json(s: &GitState) -> String {
    let untracked: Vec<String> = s.untracked.iter().map(|(path, added)| format!("{{\"path\":{},\"added\":{added}}}", json_string(path))).collect();
    format!(
        "{{\"status\":{},\"numstat\":{},\"remote\":{},\"head\":{},\"untracked\":[{}]}}",
        json_string(&s.status),
        json_string(&s.numstat),
        json_string(&s.remote),
        json_string(&s.head),
        untracked.join(",")
    )
}

/// One git command's output, trailing space cut.
fn read(repo: &Path, args: &[&str], deadline: Instant) -> Result<String, ListError> {
    let bytes = git(repo, &[&SETTINGS[..], args].concat(), deadline)?;
    Ok(String::from_utf8_lossy(&bytes).trim_end().to_string())
}

/// A command that may fail (no commit yet, no origin): empty then.
fn optional(result: Result<String, ListError>) -> Result<String, ListError> {
    match result {
        Err(ListError::Unreadable) => Ok(String::new()),
        other => other,
    }
}

/// Reads the state of a work tree; `Unreadable` when the folder is not in one, or is not a [`plain_repository`].
pub fn git_state(repo: &Path, deadline: Instant) -> Result<GitState, ListError> {
    if read(repo, &["rev-parse", "--is-inside-work-tree"], deadline)? != "true" || !plain_repository(repo, deadline)? {
        return Err(ListError::Unreadable);
    }
    let status = read(repo, &["status", "--porcelain=v1", "--branch", "--untracked-files=all"], deadline)?;
    let (numstat, remote, head) = thread::scope(|scope| {
        let numstat = scope.spawn(|| read(repo, &["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--numstat", "-M"], deadline));
        let remote = scope.spawn(|| read(repo, &["remote", "get-url", "origin"], deadline));
        let head = read(repo, &["log", "-1", "--format=%h%x00%s"], deadline);
        let join = |t: thread::ScopedJoinHandle<'_, Result<String, ListError>>| t.join().unwrap_or(Err(ListError::Unreadable));
        (join(numstat), join(remote), head)
    });
    // An address with a password in it is a secret: the app reads this repository itself.
    if remote.as_ref().is_ok_and(|r| r.split_once("://").and_then(|(_, rest)| rest.split('/').next()?.rsplit_once('@')).is_some_and(|(user, _)| user.contains(':'))) {
        return Err(ListError::Unreadable);
    }
    let untracked = count_new(repo, untracked_paths(&status), deadline)?;
    Ok(GitState { status, numstat: optional(numstat)?, remote: optional(remote)?, head: optional(head)?, untracked })
}

/// git's quotes taken off a path, as `parseStatus` does it.
pub(crate) fn unquote(path: &str) -> String {
    let Some(inner) = path.strip_prefix('"').and_then(|p| p.strip_suffix('"')) else { return path.to_string() };
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        out.push(if c == '\\' { chars.next().unwrap_or('\\') } else { c });
    }
    out
}

/// The new files of a porcelain status, named as `parseStatus` names them.
fn untracked_paths(status: &str) -> Vec<String> {
    let lines = status.lines().filter_map(|l| l.strip_prefix("?? ")).filter(|p| !p.is_empty());
    lines.map(|p| unquote(p.split(" -> ").nth(1).unwrap_or(p))).take(MAX_UNTRACKED).collect()
}

/// What `.gitattributes` says about how to count a new file.
#[derive(Clone, Copy, PartialEq)]
enum Count {
    /// Nothing: a NUL byte near the start means binary.
    Sniff,
    /// `diff` set: text.
    Text,
    /// `diff` unset: binary.
    Binary,
    /// A diff driver, a filter or an encoding, which only git applies.
    Git,
}

fn attributes(repo: &Path, paths: &[String], deadline: Instant) -> Result<HashMap<String, Count>, ListError> {
    let mut found = HashMap::new();
    // In chunks, so a command line never gets too long (Windows: 32 K).
    for chunk in paths.chunks(40) {
        let mut args = vec!["check-attr", "-z", "diff", "filter", "working-tree-encoding", "--"];
        args.extend(chunk.iter().map(String::as_str));
        let out = read(repo, &args, deadline)?;
        let fields: Vec<&str> = out.split('\0').collect();
        for t in fields.as_chunks::<3>().0 {
            let now = match (t[1], t[2]) {
                (_, "unspecified") => Count::Sniff,
                ("diff", "set") => Count::Text,
                ("diff", "unset") => Count::Binary,
                _ => Count::Git,
            };
            let entry = found.entry(t[0].to_string()).or_insert(Count::Sniff);
            if now == Count::Git || *entry == Count::Sniff {
                *entry = now;
            }
        }
    }
    Ok(found)
}

/// The added lines of a plain file, as `diff --no-index --numstat` counts them; `None` when git has to say.
fn own_count(file: &Path, how: Count) -> Option<u64> {
    let meta = fs::symlink_metadata(file).ok()?;
    if how == Count::Git || !meta.is_file() || meta.len() > MAX_OWN_COUNT {
        return None;
    }
    if how == Count::Binary {
        return Some(0);
    }
    let bytes = fs::read(file).ok()?;
    if how == Count::Sniff && bytes[..bytes.len().min(BINARY_SNIFF)].contains(&0) {
        return Some(0);
    }
    let breaks = bytes.iter().filter(|b| **b == b'\n').count() as u64;
    Some(breaks + u64::from(bytes.last().is_some_and(|b| *b != b'\n')))
}

fn count_new(repo: &Path, paths: Vec<String>, deadline: Instant) -> Result<Vec<(String, u64)>, ListError> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    // Without an answer about the attributes, git counts every file.
    let how = match attributes(repo, &paths, deadline) {
        Err(ListError::TooSlow) => return Err(ListError::TooSlow),
        other => other.unwrap_or_default(),
    };
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut counted = Vec::with_capacity(paths.len());
    for path in paths {
        if Instant::now() >= deadline {
            return Err(ListError::TooSlow);
        }
        let added = match how.get(&path).and_then(|h| own_count(&repo.join(&path), *h)) {
            Some(n) => n,
            None => {
                // `--no-index` exits with 1 when the two differ, so only the output counts.
                let args = [&SETTINGS[..], &["diff", "--no-index", "--numstat", "--", null, &path]].concat();
                let (_, out) = run_git(repo, &args, deadline)?;
                String::from_utf8_lossy(&out).split('\t').next().and_then(|n| n.parse().ok()).unwrap_or(0)
            }
        };
        counted.push((path, added));
    }
    Ok(counted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::parse_request;
    use std::process::Command;

    /// A repository in a fresh folder, removed when dropped.
    struct Repo(PathBuf);

    impl Repo {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kesherd-git-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            let repo = Repo(dir);
            repo.git(&["init", "-q"]);
            repo
        }

        fn git(&self, args: &[&str]) {
            assert!(Command::new("git").arg("-C").arg(&self.0).args(args).status().unwrap().success(), "{args:?}");
        }

        fn write(&self, name: &str, bytes: &[u8]) {
            fs::write(self.0.join(name), bytes).unwrap();
        }

        fn state(&self) -> GitState {
            git_state(&self.0, Instant::now() + MAX_TIME).unwrap()
        }

        /// What git itself counts, as the TypeScript asks it.
        fn gits_count(&self, path: &str) -> u64 {
            let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
            let out = Command::new("git").arg("-C").arg(&self.0).args(["diff", "--no-index", "--numstat", "--", null, path]).output().unwrap();
            String::from_utf8_lossy(&out.stdout).split('\t').next().and_then(|n| n.parse().ok()).unwrap_or(0)
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn counts_new_files_as_git_does() {
        let r = Repo::new("counts");
        r.write(".gitattributes", b"*.nodiff -diff\n*.forced diff\n*.own diff=mine\n");
        let files: [(&str, &[u8]); 9] =
            [("a.txt", b"one\ntwo\n"), ("cut.txt", b"one\ntwo"), ("empty", b""), ("crlf", b"a\r\nb\r\n"), ("bin", b"a\0b\n"), ("x.nodiff", b"a\n"), ("x.forced", b"a\0\nb\n"), ("x.own", b"a\nb\n"), ("\u{5e9} b.txt", b"a\n")];
        for (name, bytes) in files {
            r.write(name, bytes);
        }
        let got: HashMap<String, u64> = r.state().untracked.into_iter().collect();
        assert_eq!(got.len(), files.len() + 1, "{got:?}");
        for (name, _) in files {
            assert_eq!(got.get(name), Some(&r.gits_count(name)), "{name}");
        }
        assert_eq!((got["cut.txt"], got["bin"], got["x.forced"]), (2, 0, 2));
    }

    #[test]
    fn a_work_tree_with_and_without_commits() {
        let r = Repo::new("state");
        r.write("a.txt", b"a\n");
        let fresh = r.state();
        assert!(fresh.status.contains("?? a.txt"));
        assert_eq!((fresh.numstat.as_str(), fresh.remote.as_str(), fresh.head.as_str()), ("", "", ""));
        r.git(&["add", "."]);
        r.git(&["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "first"]);
        r.git(&["remote", "add", "origin", "https://github.com/o/r.git"]);
        r.write("a.txt", b"a\nb\n");
        let s = r.state();
        assert_eq!(s.numstat, "1\t0\ta.txt");
        assert_eq!(s.remote, "https://github.com/o/r.git");
        assert!(s.head.ends_with("\0first"));
        assert!(s.untracked.is_empty());
        assert!(git_state_json(&s).contains("\"numstat\":\"1\\u00090\\u0009a.txt\""));
    }

    #[test]
    fn a_repository_with_its_own_filter_is_left_to_the_app() {
        let r = Repo::new("filter");
        r.write("a.txt", b"a\n");
        r.git(&["add", "."]);
        r.git(&["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "first"]);
        r.write(".gitattributes", b"*.txt filter=mine\n");
        r.git(&["config", "filter.mine.clean", "echo ran > ran.marker"]);
        r.write("a.txt", b"b\n");
        assert_eq!(git_state_reply(&GitStateRequest { repo: r.0.clone() }).0, 404);
        assert!(!r.0.join("ran.marker").exists(), "nothing of the repository's ran");
    }

    #[test]
    fn no_work_tree_a_passed_deadline_and_the_query() {
        let r = Repo::new("errors");
        assert_eq!(git_state_reply(&GitStateRequest { repo: r.0.join("nope") }).0, 404);
        assert_eq!(git_state_reply(&GitStateRequest { repo: r.0.join(".git") }).0, 404);
        assert_eq!(git_state(&r.0, Instant::now()), Err(ListError::TooSlow));
        let from = |query: &str| GitStateRequest::from_request(&parse_request(format!("GET /v1/git-state?{query} HTTP/1.1").as_bytes()).unwrap());
        assert!(from(if cfg!(windows) { "repo=C%3A%5Cw" } else { "repo=%2Fw" }).is_ok());
        assert!(from("repo=w").is_err());
        assert!(from("").is_err());
    }
}
