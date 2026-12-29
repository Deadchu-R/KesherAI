//! CX5.3: the panel's writes and the pull request go as recorded (CX5.1, tools/identity/fixtures/git-writes.ts): the
//! same answers, the same GitHub calls, the same repository and remote afterwards. Made-up repositories in a temporary
//! folder, their remote a bare folder; GitHub is answered here; git may use no protocol but local folders.

mod golden;

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Barrier;

use kesher_core::git_writes::{self as w, GitWrites, WatchStep};
use kesher_core::github_pr::{clean_log, GitHubApi, Reply, Transport};
use kesher_core::json::Value;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn json(text: &str) -> Value {
    Value::parse(text).expect("json")
}

fn isolate(root: &Path) {
    let config = root.join("gitconfig");
    fs::write(&config, "[user]\n\tname = Example\n\temail = example@example.invalid\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n").unwrap();
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            std::env::remove_var(key);
        }
    }
    let config = config.to_string_lossy().into_owned();
    for (key, value) in [("GIT_CONFIG_GLOBAL", config.as_str()), ("GIT_CONFIG_NOSYSTEM", "1"), ("GIT_ALLOW_PROTOCOL", "file"), ("GIT_AUTHOR_DATE", "2000-01-01T00:00:00Z"), ("GIT_COMMITTER_DATE", "2000-01-01T00:00:00Z"), ("LANG", "C"), ("LC_ALL", "C")] {
        std::env::set_var(key, value);
    }
}

fn run(at: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).current_dir(at).output().expect("git");
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn sh(at: &Path, args: &[&str]) -> String {
    run(at, args).unwrap_or_else(|| panic!("git {args:?}"))
}

struct Repo {
    dir: PathBuf,
    bare: PathBuf,
}

impl Repo {
    fn made(root: &Path, at: u32, github: bool, remote: bool) -> Repo {
        let (dir, bare) = (root.join(format!("chat-{at}")), root.join(format!("chat-{at}.git")));
        fs::create_dir(&dir).unwrap();
        let bare_text = bare.to_string_lossy().into_owned();
        sh(root, &["init", "-q", "--bare", &bare_text]);
        sh(&dir, &["init", "-q"]);
        fs::write(dir.join("a.txt"), "one\n").unwrap();
        fs::write(dir.join("b.txt"), "two\n").unwrap();
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-q", "-m", "start"]);
        if remote {
            sh(&dir, &["remote", "add", "origin", &bare_text]);
            sh(&dir, &["push", "-q", "-u", "origin", "main"]);
        }
        if github {
            sh(&dir, &["remote", "set-url", "origin", "https://github.com/example/example.git"]);
            sh(&dir, &["remote", "set-url", "--push", "origin", &bare_text]);
        }
        Repo { dir, bare }
    }

    fn change(&self, text: &str, message: &str) {
        fs::write(self.dir.join("a.txt"), text).unwrap();
        sh(&self.dir, &["add", "-A"]);
        sh(&self.dir, &["commit", "-q", "-m", message]);
    }

    fn write(&self, file: &str, text: &str) {
        fs::write(self.dir.join(file), text).unwrap();
    }

    fn hook(&self, script: &str) {
        let hook = self.dir.join(".git/hooks/pre-commit");
        fs::write(&hook, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    /// What the repository and its remote hold now.
    fn holds(&self) -> Vec<(&'static str, Value)> {
        let lines = |s: String| s.lines().filter(|l| !l.is_empty()).map(Value::text).collect::<Vec<_>>();
        let branches = |at: &Path| {
            let names = sh(at, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
            Value::Obj(names.lines().map(|b| (b.to_string(), Value::Arr(lines(sh(at, &["log", "--format=%s", b, "--"]))))).collect())
        };
        // `trim` took the first status line's leading space.
        let status = Command::new("git").args(["status", "--porcelain", "--untracked-files=all"]).current_dir(&self.dir).output().expect("git");
        vec![
            ("branch", Value::Str(sh(&self.dir, &["branch", "--show-current"]))),
            ("upstream", run(&self.dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).map_or(Value::Null, Value::Str)),
            ("changed", Value::Arr(lines(String::from_utf8_lossy(&status.stdout).into_owned()))),
            ("local", branches(&self.dir)),
            ("remote", branches(&self.bare)),
        ]
    }
}

/// One answer as recorded: git's own words and commit ids are left out.
fn recorded((status, mut body): w::Answer) -> Vec<(&'static str, Value)> {
    if let Value::Obj(members) = &mut body {
        for (key, value) in members {
            let Value::Str(s) = value else { continue };
            match key.as_str() {
                "out" if !(s.starts_with("The ") || s.starts_with("That ")) => *s = "(git's output)".into(),
                "error" if s.starts_with("Push failed: ") => *s = "Push failed: (git's output)".into(),
                "sha" => *s = "<sha>".into(),
                _ => {}
            }
        }
    }
    vec![("status", Value::number(f64::from(status))), ("body", body)]
}

fn answer(a: w::Answer) -> Value {
    obj(recorded(a))
}

fn then(a: w::Answer, repo: &Repo) -> Value {
    let mut all = recorded(a);
    all.extend(repo.holds());
    obj(all)
}

/// GitHub, answered here.
#[derive(Default)]
struct Fake {
    asked: RefCell<Vec<Value>>,
    prs: RefCell<Vec<(String, String)>>,
    create_fails: RefCell<Option<u16>>,
    merge_fails: RefCell<Option<u16>>,
}

fn pr(number: usize, head: &str, title: &str) -> String {
    let zeros = "0".repeat(40);
    format!(r#"{{"number":{number},"html_url":"https://github.com/example/example/pull/{number}","title":"{title}","state":"open","head":{{"ref":"{head}","sha":"{zeros}"}},"base":{{"ref":"main"}}}}"#)
}

impl Transport for Fake {
    fn send(&self, method: &str, url: &str, _headers: &[(&str, &str)], body: Option<&str>) -> Result<Reply, String> {
        let path = url.strip_prefix("https://api.github.com").expect("only GitHub's API");
        let said = body.map_or(String::new(), |b| format!(" {b}"));
        self.asked.borrow_mut().push(Value::Str(format!("{method} {path}{said}")));
        let reply = |status: u16, body: String| Ok(Reply { status, reason: String::new(), body });
        let refused = |status: u16| reply(status, r#"{"message":"made-up refusal"}"#.into());
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        match (method, path) {
            (_, "/repos/example/example") => reply(200, r#"{"default_branch":"main"}"#.into()),
            ("GET", "/repos/example/example/pulls") => {
                let found: Vec<String> = self.prs.borrow().iter().enumerate().filter(|(_, (head, _))| query.starts_with(&format!("head=example%3A{}&", head.replace('/', "%2F")))).map(|(i, (h, t))| pr(i + 1, h, t)).collect();
                reply(200, format!("[{}]", found.join(",")))
            }
            (_, "/repos/example/example/pulls") => {
                if let Some(status) = *self.create_fails.borrow() {
                    return refused(status);
                }
                let asked = json(body.expect("a body"));
                let text = |key: &str| asked.get(key).and_then(Value::as_str).unwrap().to_string();
                self.prs.borrow_mut().push((text("head"), text("title")));
                reply(201, pr(self.prs.borrow().len(), &text("head"), &text("title")))
            }
            (_, p) if p.ends_with("/merge") => self.merge_fails.borrow().map_or_else(|| reply(200, "{}".into()), refused),
            (_, p) if p.ends_with("/actions/runs") => reply(200, r#"{"workflow_runs":[]}"#.into()),
            _ => reply(404, r#"{"message":"Not Found"}"#.into()),
        }
    }
}

fn commits(root: &Path, writes: &GitWrites) -> Value {
    let message = |m: &str| obj(vec![("message", Value::text(m))]);
    let r = Repo::made(root, 1, false, true);
    let at = Some(r.dir.as_path());
    let mut out = vec![("t", Value::text("commit"))];
    out.push(("noChat", answer(writes.commit(None, &message("x")))));
    out.push(("emptyMessage", answer(writes.commit(at, &message("  \n ")))));
    out.push(("tooLong", answer(writes.commit(at, &message(&"x".repeat(20_001))))));
    out.push(("nothingToCommit", then(writes.commit(at, &message("x")), &r)));
    r.write("a.txt", "one, changed\n");
    fs::remove_file(r.dir.join("b.txt")).unwrap();
    r.write("new.txt", "new\n");
    let Value::Obj(mut changed) = then(writes.commit(at, &message("  change\r\n\r\nbody\r\n  ")), &r) else { unreachable!() };
    changed.push(("message".into(), Value::Str(sh(&r.dir, &["log", "-1", "--format=%B"]))));
    out.push(("changedDeletedNew", Value::Obj(changed)));
    r.write("a.txt", "again\n");
    // The first write is slow enough for the second to find it running.
    r.hook("#!/bin/sh\nsleep 2\n");
    let start = Barrier::new(2);
    let tap = || {
        start.wait();
        writes.commit(at, &message("double tap"))
    };
    let mut both = std::thread::scope(|s| {
        let other = s.spawn(tap);
        vec![tap(), other.join().unwrap()]
    });
    both.sort_by_key(|(status, _)| *status);
    let mut two = vec![("both", Value::Arr(both.into_iter().map(answer).collect()))];
    two.extend(r.holds());
    out.push(("twoAtOnce", obj(two)));
    let r = Repo::made(root, 2, false, true);
    r.hook("#!/bin/sh\nexit 1\n");
    r.write("a.txt", "refused\n");
    out.push(("hookRefuses", then(writes.commit(Some(&r.dir), &message("x")), &r)));
    obj(out)
}

fn pushes(root: &Path, writes: &GitWrites) -> Value {
    let mut out = vec![("t", Value::text("push"))];
    let r = Repo::made(root, 3, false, true);
    let push = |r: &Repo| then(writes.push(Some(&r.dir), None), r);
    r.change("1\n", "on main");
    out.push(("sameName", push(&r)));
    sh(&r.dir, &["switch", "-q", "-c", "feature/one"]);
    r.change("2\n", "on the branch");
    out.push(("firstPushOfBranch", push(&r)));
    out.push(("nothingNew", push(&r)));
    sh(&r.dir, &["switch", "-q", "-c", "own"]);
    sh(&r.dir, &["branch", "-q", "--set-upstream-to=origin/main"]);
    sh(&r.dir, &["config", "push.default", "upstream"]);
    r.change("3\n", "follows main");
    out.push(("followsAnotherBranch", push(&r)));
    let r = Repo::made(root, 4, false, true);
    let other = root.join("other");
    sh(root, &["clone", "-q", &r.bare.to_string_lossy(), &other.to_string_lossy()]);
    fs::write(other.join("c.txt"), "theirs\n").unwrap();
    sh(&other, &["add", "-A"]);
    sh(&other, &["commit", "-q", "-m", "theirs"]);
    sh(&other, &["push", "-q"]);
    r.change("mine\n", "mine");
    out.push(("remoteIsAhead", push(&r)));
    out.push(("pullWhenDiverged", then(writes.pull(Some(&r.dir)), &r)));
    sh(&r.dir, &["reset", "-q", "--hard", "HEAD~1"]);
    out.push(("pullBehind", then(writes.pull(Some(&r.dir)), &r)));
    out.push(("noRemote", push(&Repo::made(root, 5, false, false))));
    let r = Repo::made(root, 6, false, true);
    sh(&r.dir, &["switch", "-q", "--detach"]);
    out.push(("detached", push(&r)));
    obj(out)
}

fn switches(root: &Path, writes: &GitWrites) -> Value {
    let r = Repo::made(root, 7, false, true);
    sh(&r.dir, &["push", "-q", "origin", "main:theirs"]);
    sh(&r.dir, &["fetch", "-q"]);
    let mut out = vec![("t", Value::text("switch"))];
    for (name, branch, create) in [("badName", "-f", false), ("create", "feature/two", true), ("createAgain", "feature/two", true), ("back", "main", false), ("remoteBranch", "origin/theirs", false), ("unknown", "nothing", false)] {
        let mut body = vec![("name", Value::text(branch))];
        if create {
            body.push(("create", Value::Bool(true)));
        }
        out.push((name, then(writes.switch(Some(&r.dir), &obj(body)), &r)));
    }
    obj(out)
}

fn requests(root: &Path, writes: &GitWrites) -> Value {
    let fake = Fake::default();
    let gh = |connected: bool| GitHubApi { transport: &fake, token: Some("made-up"), connected };
    let title = json(r#"{"title":"  Add one  ","body":"made-up","draft":true}"#);
    let mut out = vec![("t", Value::text("pr"))];
    let step = |answer: w::Answer, repo: &Repo| {
        let mut all = recorded(answer);
        all.push(("asked", Value::Arr(fake.asked.take())));
        all.extend(repo.holds());
        obj(all)
    };
    let r = Repo::made(root, 8, true, true);
    let at = Some(r.dir.as_path());
    let open = |body: &Value, connected: bool| writes.open_pr(at, body, None, &gh(connected));
    out.push(("noTitle", step(open(&json(r#"{"title":" "}"#), true), &r)));
    r.change("1\n", "on main");
    out.push(("onTheBaseBranch", step(open(&title, true), &r)));
    sh(&r.dir, &["switch", "-q", "-c", "feature/pr"]);
    r.change("2\n", "work");
    *fake.create_fails.borrow_mut() = Some(422);
    out.push(("createRefused", step(open(&title, true), &r)));
    *fake.create_fails.borrow_mut() = None;
    out.push(("askedAgain", step(open(&title, true), &r)));
    out.push(("alreadyOpen", step(open(&title, true), &r)));
    *fake.merge_fails.borrow_mut() = Some(405);
    out.push(("mergeRefused", step(writes.merge(at, &gh(true)), &r)));
    *fake.merge_fails.borrow_mut() = None;
    out.push(("merge", step(writes.merge(at, &gh(true)), &r)));
    sh(&r.dir, &["switch", "-q", "-c", "feature/no-account"]);
    r.change("3\n", "more");
    out.push(("noAccount", step(open(&title, false), &r)));
    out.push(("mergeNoAccount", step(writes.merge(at, &gh(false)), &r)));
    out.push(("mergeWithoutPr", step(writes.merge(at, &gh(true)), &r)));
    sh(&r.dir, &["remote", "set-url", "--push", "origin", &root.join("not-there.git").to_string_lossy()]);
    r.change("4\n", "not pushed");
    out.push(("pushFails", step(open(&title, true), &r)));
    let r = Repo::made(root, 9, false, true);
    out.push(("notOnGitHub", step(writes.open_pr(Some(&r.dir), &json(r#"{"title":"x"}"#), None, &gh(true)), &r)));
    obj(out)
}

#[test]
fn the_writes_and_the_pull_request_go_as_recorded() {
    let root = std::env::temp_dir().join(format!("kesher-git-writes-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    isolate(&root);
    let writes = GitWrites::default();
    let got = [commits(&root, &writes), pushes(&root, &writes), switches(&root, &writes), requests(&root, &writes)];
    let want = golden::cases("git-writes");
    assert_eq!(want.len(), got.len());
    for ((line, _), got) in want.iter().zip(got) {
        assert_eq!(&got.write(), line);
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn only_github_itself_is_github() {
    for url in ["https://github.com/o/r.git", "git@github.com:o/r.git", "ssh://git@github.com:22/o/r", "https://github.com/o/r/"] {
        assert_eq!(w::github_slug(url).as_deref(), Some("o/r"), "{url}");
    }
    for url in ["https://evilgithub.com/o/r", "https://example.invalid/github.com/o/r", "https://github.com.example.invalid/o/r", "https://github.com@example.invalid/o/r", "/tmp/github.com/o/r", "https://github.com/../r", "https://github.com/o/r?x=1"] {
        assert_eq!(w::github_slug(url), None, "{url}");
    }
}

#[test]
fn the_watch_fixes_a_commit_once_and_merges_only_on_green() {
    let fake = Fake::default();
    let gh = GitHubApi { transport: &fake, token: None, connected: true };
    fake.prs.borrow_mut().push(("feature".into(), "t".into()));
    let pr = gh.pr_for("example/example", "feature").unwrap().unwrap();
    let watch = json(r#"{"autoFix":true,"autoMerge":true}"#);
    assert_eq!(w::watch_step(&watch, Some(&pr), "failure"), WatchStep::Fix(pr.sha.clone()));
    let fixed = obj(vec![("autoFix", Value::Bool(true)), ("fixedSha", Value::text(&pr.sha))]);
    assert_eq!(w::watch_step(&fixed, Some(&pr), "failure"), WatchStep::Wait);
    assert_eq!(w::watch_step(&watch, Some(&pr), "success"), WatchStep::Merge);
    for checks in ["none", "pending"] {
        assert_eq!(w::watch_step(&watch, Some(&pr), checks), WatchStep::Wait);
    }
    let merged = kesher_core::github_pr::PrInfo { state: "merged".into(), ..pr };
    assert_eq!(w::watch_step(&watch, Some(&merged), "success"), WatchStep::Forget);
    let pr = kesher_core::github_pr::PrInfo { state: "open".into(), ..merged };
    // A merge that failed is not tried again.
    let off = w::watch_after_failed_merge(&watch);
    assert_eq!(off, json(r#"{"autoFix":true,"autoMerge":false}"#));
    assert_eq!(w::watch_step(&off, Some(&pr), "success"), WatchStep::Wait);
    assert_eq!(w::watch_after_failed_merge(&json(r#"{"autoFix":false,"autoMerge":true}"#)), Value::Null);
    assert!(w::github_slug("ssh://git@github.com/a/b.git").is_some());
    for url in ["https://notgithub.com/a/b", "git@evil-github.com:a/b", "dir/x@github.com:a/b"] {
        assert_eq!(w::github_slug(url), None, "{url}");
    }
    assert!(w::request_watch(&watch, false).is_err());
    assert_eq!(w::request_watch(&json("{}"), false), Ok(Value::Null));
    assert_eq!(clean_log("2000-01-01T00:00:00.000Z \u{1b}[31mbad\u{1b}[0m\n2000 plain \u{1b}[x\n"), "bad\n2000 plain \u{1b}[x\n");
}

/// A pull request whose one check failed.
struct Red;

impl Transport for Red {
    fn send(&self, _method: &str, url: &str, _headers: &[(&str, &str)], _body: Option<&str>) -> Result<Reply, String> {
        let body = if url.contains("/pulls?") {
            format!("[{}]", pr(7, "main", "t"))
        } else if url.ends_with("/logs") {
            "2000-01-01T00:00:00.000Z it broke".into()
        } else if url.contains("/jobs?") {
            r#"{"jobs":[{"id":3,"name":"unit","conclusion":"failure"},{"id":4,"name":"ok","conclusion":"success"}]}"#.into()
        } else {
            r#"{"workflow_runs":[{"id":2,"name":"CI","status":"completed","conclusion":"failure","html_url":"u","head_branch":"main","created_at":"d"}]}"#.into()
        };
        Ok(Reply { status: 200, reason: "OK".into(), body })
    }
}

#[test]
fn the_pull_requests_state_runs_and_failed_checks() {
    let repo = std::env::temp_dir().join(format!("kesher-git-pr-{}", std::process::id()));
    let _ = fs::remove_dir_all(&repo);
    fs::create_dir_all(&repo).unwrap();
    // Local settings only: nothing here talks to the remote.
    sh(&repo, &["init", "-q"]);
    sh(&repo, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    sh(&repo, &["remote", "add", "origin", "https://github.com/example/example.git"]);
    let gh = GitHubApi { transport: &Red, token: None, connected: true };
    let at = Some(repo.as_path());
    let (status, state) = w::pr_state(at, &gh, Value::Null);
    assert_eq!((status, state.get("onBase")), (200, Some(&Value::Bool(true))));
    assert_eq!(state.get("checks").and_then(|c| c.get("state")).and_then(Value::as_str), Some("failure"));
    let said = w::failed_checks_message(&repo, &gh).unwrap().unwrap();
    assert!(said.starts_with("The checks of PR #7 failed (CI).") && said.ends_with("## unit\nit broke"), "{said}");
    let (status, runs) = w::commit_runs(at, &gh, "0123abc");
    assert_eq!(status, 200);
    assert!(runs.write().contains(r#""branch":"main","at":"d""#));
    assert_eq!(w::commit_runs(at, &gh, "main; x").0, 400);
    assert_eq!(w::commit_runs(None, &gh, "").0, 404);
    let off = GitHubApi { transport: &Red, token: None, connected: false };
    let (_, state) = w::pr_state(at, &off, Value::Null);
    assert_eq!(state.get("compare").and_then(Value::as_str), Some("https://github.com/example/example/compare/main...main?expand=1"));
    assert!(w::failed_checks_message(&repo, &off).is_err());
    fs::remove_dir_all(&repo).unwrap();
}
