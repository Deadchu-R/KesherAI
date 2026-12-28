//! `/v1/worktrees`: the git worktrees of a repository that lie inside the worktree folders, each with what its
//! `git status` says. It is the listing of the worktree cleanup's preview (`cleanupWorktrees` in
//! packages/core/src/worktree-cleanup.ts, which stays as the fallback). Read-only: it runs only `git worktree list` and
//! `git status`, creates and removes nothing, and never looks into a worktree outside the folders the request names.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use crate::protocol::{error_body, json_string, Request, TOKEN_ENV};

/// The most one git run may print: the app's `maxBuffer` (git-panel.ts).
pub(crate) const MAX_GIT_OUTPUT: usize = 16 * 1024 * 1024;
/// The most folders a request may name.
const MAX_ROOTS: usize = 8;
/// `git status` runs at once: as many as the app's own background git (bg-git.ts `inboxGit`).
const WORKERS: usize = 2;
/// How long one listing may take; the caller then lists by itself.
const MAX_TIME: Duration = Duration::from_secs(60);

/// What to list, checked.
#[derive(Debug, PartialEq)]
pub struct WorktreesRequest {
    /// The repository, a full path.
    pub repo: PathBuf,
    /// The worktree folders: only worktrees strictly inside one of these are listed.
    pub roots: Vec<PathBuf>,
}

impl WorktreesRequest {
    /// Reads `repo` and `roots` (one full path per line) from the query string; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let repo = req.query_value("repo").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("repo must be a full path")?;
        let lines = req.query_value("roots").unwrap_or_default();
        let roots: Vec<PathBuf> = lines.split('\n').map(PathBuf::from).collect();
        // A drive or file system root would let every folder through.
        if roots.len() > MAX_ROOTS || !roots.iter().all(|r| r.is_absolute() && r.parent().is_some()) {
            return Err("roots must be up to 8 full folder paths, one per line");
        }
        Ok(WorktreesRequest { repo, roots })
    }
}

/// One worktree inside the folders.
#[derive(Debug, PartialEq)]
pub struct Worktree {
    /// The folder, as git writes it.
    pub path: String,
    /// The commit it is on.
    pub head: String,
    /// The branch, empty when detached.
    pub branch: String,
    /// `git worktree lock` holds it.
    pub locked: bool,
    /// The folder does not exist.
    pub gone: bool,
    /// Lines of `git status --porcelain` (changed and untracked); -1 when it failed, so never to be taken as clean.
    pub changed: i64,
}

/// Why a listing gave no answer.
#[derive(Debug, PartialEq)]
pub enum ListError {
    /// Not a repository, or git cannot be run.
    Unreadable,
    /// It ran past its deadline.
    TooSlow,
}

/// The status and body that answer a listing.
pub fn worktrees_reply(request: &WorktreesRequest) -> (u16, String) {
    match list_worktrees(request, Instant::now() + MAX_TIME) {
        Ok(list) => (200, worktrees_json(&list)),
        Err(ListError::Unreadable) => (404, error_body("the repository cannot be read")),
        Err(ListError::TooSlow) => (503, error_body("the listing took too long")),
    }
}

fn worktrees_json(list: &[Worktree]) -> String {
    let items: Vec<String> = list
        .iter()
        .map(|w| {
            format!(
                "{{\"path\":{},\"head\":{},\"branch\":{},\"locked\":{},\"gone\":{},\"changed\":{}}}",
                json_string(&w.path),
                json_string(&w.head),
                json_string(&w.branch),
                w.locked,
                w.gone,
                w.changed
            )
        })
        .collect();
    format!("{{\"worktrees\":[{}]}}", items.join(","))
}

/// Runs git in a folder and returns what it printed; a git that fails is `Unreadable`.
pub(crate) fn git(dir: &Path, args: &[&str], deadline: Instant) -> Result<Vec<u8>, ListError> {
    match run_git(dir, args, deadline)? {
        (true, bytes) => Ok(bytes),
        _ => Err(ListError::Unreadable),
    }
}

/// Whether git may be asked about this folder's work tree: its own settings (the repository's and the work tree's)
/// name no program git would run and pull in no other file, and it holds no checked-out submodule (git would run
/// inside it, under that one's settings). Asked with commands that run nothing themselves. Everything else is declined
/// and left to the app.
pub(crate) fn plain_repository(dir: &Path, deadline: Instant) -> Result<bool, ListError> {
    let settings = git(dir, &["config", "--list", "--name-only", "--show-scope", "-z"], deadline)?;
    let settings = String::from_utf8_lossy(&settings);
    let mut fields = settings.split('\0');
    while let (Some(scope), Some(key)) = (fields.next(), fields.next()) {
        if matches!(scope, "local" | "worktree") && declined_key(key) {
            return Ok(false);
        }
    }
    // `:/` is the whole work tree; the paths stay relative to `dir`.
    let index = git(dir, &["ls-files", "--stage", "-z", "--", ":/"], deadline)?;
    let submodule = index.split(|b| *b == 0).filter(|e| e.starts_with(b"160000 ")).any(|entry| {
        let name = entry.splitn(2, |b| *b == b'\t').nth(1).and_then(|n| std::str::from_utf8(n).ok());
        // A name that cannot be read counts as checked out.
        name.is_none_or(|n| fs::symlink_metadata(dir.join(n).join(".git")).is_ok())
    });
    Ok(!submodule)
}

/// A setting that names a program, brings in other settings, or makes git fetch. git writes the section and the last
/// part in lower case; the name between them is as typed.
fn declined_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    let section = key.split('.').next().unwrap_or_default();
    let last = key.rsplit('.').next().unwrap_or_default();
    match section {
        "include" | "includeif" | "filter" | "gpg" => true,
        "diff" => matches!(last, "external" | "command" | "textconv"),
        "core" => matches!(last, "sshcommand" | "gitproxy" | "alternaterefscommand" | "askpass"),
        "extensions" => last == "partialclone",
        "remote" => matches!(last, "promisor" | "partialclonefilter"),
        _ => false,
    }
}

/// Runs git in a folder: whether it exited with success, and its standard output. `-C` picks the folder, so variables
/// that would point git at another repository are dropped, and so is kesherd's token: a repository's own settings may
/// name programs git runs. The program is killed at the deadline, and more than [`MAX_GIT_OUTPUT`] is `Unreadable`.
pub(crate) fn run_git(dir: &Path, args: &[&str], deadline: Instant) -> Result<(bool, Vec<u8>), ListError> {
    let mut command = Command::new("git");
    let no_hooks = if cfg!(windows) { "core.hooksPath=NUL" } else { "core.hooksPath=/dev/null" };
    command.arg("-C").arg(dir).args(["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", no_hooks, "-c", "log.showSignature=false"]).args(args);
    command.env("GIT_NO_LAZY_FETCH", "1");
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", TOKEN_ENV] {
        command.env_remove(name);
    }
    // No console window, and below the normal priority like the app's own git.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000 | 0x0000_4000);
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| ListError::Unreadable)?;
    let out = child.stdout.take().ok_or(ListError::Unreadable)?;
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let _ = send.send(read_capped(out, MAX_GIT_OUTPUT));
    });
    let read = receive.recv_timeout(deadline.saturating_duration_since(Instant::now()));
    if read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|_| ListError::Unreadable)?;
    match read {
        Err(_) => Err(ListError::TooSlow),
        Ok(Ok(bytes)) => Ok((status.success(), bytes)),
        Ok(Err(_)) => Err(ListError::Unreadable),
    }
}

/// Everything `from` gives, up to `max` bytes; an error past that. The pipe closes on return, so a program still
/// writing ends instead of waiting.
fn read_capped(from: impl Read, max: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    from.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

/// A path in one comparable form: links and short names resolved when it exists, lower case (as the TypeScript's `real`).
fn comparable(path: &Path) -> PathBuf {
    let real = path.canonicalize().map(plain_path).unwrap_or_else(|_| path.components().collect());
    PathBuf::from(real.to_string_lossy().to_lowercase())
}

/// A canonical path without the `\\?\` (`\\?\UNC\`) Windows' `canonicalize` puts in front, which git does not take and a
/// path as written does not have.
pub(crate) fn plain_path(path: PathBuf) -> PathBuf {
    let Some(text) = path.to_str() else { return path };
    match (text.strip_prefix(r"\\?\UNC\"), text.strip_prefix(r"\\?\")) {
        (Some(share), _) => PathBuf::from(format!(r"\\{share}")),
        (None, Some(rest)) => PathBuf::from(rest),
        _ => path,
    }
}

/// The worktrees in `git worktree list --porcelain` that lie strictly inside one of `roots`; status not asked yet.
fn inside_roots(porcelain: &str, roots: &[PathBuf]) -> Vec<Worktree> {
    let roots: Vec<PathBuf> = roots.iter().map(|r| comparable(r)).collect();
    let mut list = Vec::new();
    let porcelain = porcelain.replace("\r\n", "\n");
    for block in porcelain.split("\n\n") {
        let field = |name: &str| block.lines().find_map(|l| l.strip_prefix(name)).map(str::trim);
        let (Some(path), Some(head)) = (field("worktree "), field("HEAD ")) else { continue };
        let at = comparable(Path::new(path));
        // `/a/..` or a link to the top resolves to a whole drive, which the check on the request's text lets through.
        if !roots.iter().any(|r| r.parent().is_some() && at != *r && at.starts_with(r)) {
            continue;
        }
        list.push(Worktree {
            path: path.to_string(),
            head: head.to_string(),
            branch: field("branch refs/heads/").unwrap_or_default().to_string(),
            locked: block.lines().any(|l| l == "locked" || l.starts_with("locked ")),
            gone: !Path::new(path).exists(),
            changed: 0,
        });
    }
    list
}

/// Lists the worktrees inside the folders and asks git for each one's status, `WORKERS` at a time.
pub fn list_worktrees(request: &WorktreesRequest, deadline: Instant) -> Result<Vec<Worktree>, ListError> {
    if !plain_repository(&request.repo, deadline)? {
        return Err(ListError::Unreadable);
    }
    let porcelain = String::from_utf8(git(&request.repo, &["worktree", "list", "--porcelain"], deadline)?).map_err(|_| ListError::Unreadable)?;
    let mut list = inside_roots(&porcelain, &request.roots);
    let next = AtomicUsize::new(0);
    let declined = AtomicBool::new(false);
    let counts: Vec<(usize, Result<i64, ListError>)> = thread::scope(|scope| {
        let workers: Vec<_> = (0..WORKERS)
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let i = next.fetch_add(1, Ordering::SeqCst);
                        let Some(w) = list.get(i) else { return done };
                        if !w.gone {
                            let at = Path::new(&w.path);
                            // A work tree has settings of its own, so each is asked before its status.
                            let status = plain_repository(at, deadline).and_then(|plain| {
                                if !plain {
                                    declined.store(true, Ordering::SeqCst);
                                    return Err(ListError::Unreadable);
                                }
                                git(at, &["status", "--porcelain"], deadline)
                            });
                            done.push((i, status.map(|s| s.split(|b| *b == b'\n').filter(|l| !l.is_empty()).count() as i64)));
                        }
                    }
                })
            })
            .collect();
        workers.into_iter().flat_map(|w| w.join().unwrap_or_default()).collect()
    });
    let wanted = list.iter().filter(|w| !w.gone).count();
    if counts.len() != wanted || declined.load(Ordering::SeqCst) {
        return Err(ListError::Unreadable);
    }
    for (i, count) in counts {
        list[i].changed = match count {
            Ok(n) => n,
            Err(ListError::TooSlow) => return Err(ListError::TooSlow),
            Err(ListError::Unreadable) => -1,
        };
    }
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::parse_request;

    /// A repository in a fresh folder, removed when dropped.
    struct Repo(PathBuf);

    impl Repo {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kesherd-worktrees-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(dir.join("repo")).unwrap();
            let repo = Repo(dir);
            repo.git(&["init", "-q"]);
            fs::write(repo.path().join("a.txt"), "a\n").unwrap();
            repo.git(&["add", "."]);
            repo.git(&["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "first"]);
            repo
        }

        fn path(&self) -> PathBuf {
            self.0.join("repo")
        }

        fn root(&self) -> PathBuf {
            self.path().join(".kesher").join("worktrees")
        }

        fn git(&self, args: &[&str]) {
            assert!(Command::new("git").arg("-C").arg(self.path()).args(args).status().unwrap().success(), "{args:?}");
        }

        fn add(&self, folder: &Path, branch: &str) {
            self.git(&["worktree", "add", "-q", "-b", branch, folder.to_str().unwrap()]);
        }

        fn list(&self) -> Vec<Worktree> {
            let request = WorktreesRequest { repo: self.path(), roots: vec![self.root()] };
            list_worktrees(&request, Instant::now() + MAX_TIME).unwrap()
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_only_the_folders_inside_the_roots_with_their_status() {
        let r = Repo::new("lists");
        for name in ["clean", "dirty", "gone", "held"] {
            r.add(&r.root().join(name), &format!("kesher/{name}"));
        }
        r.add(&r.0.join("outside"), "outside");
        r.add(&r.path().join(".kesher").join("worktrees-other"), "sibling");
        fs::write(r.root().join("dirty").join("a.txt"), "changed\n").unwrap();
        fs::write(r.root().join("dirty").join("new.txt"), "new\n").unwrap();
        fs::remove_dir_all(r.root().join("gone")).unwrap();
        r.git(&["worktree", "lock", r.root().join("held").to_str().unwrap()]);
        let mut list = r.list();
        list.sort_by(|a, b| a.branch.cmp(&b.branch));
        let seen: Vec<_> = list.iter().map(|w| (w.branch.as_str(), w.changed, w.gone, w.locked)).collect();
        assert_eq!(seen, [("kesher/clean", 0, false, false), ("kesher/dirty", 2, false, false), ("kesher/gone", 0, true, false), ("kesher/held", 0, false, true)]);
        assert!(list.iter().all(|w| w.head.len() >= 40));
        assert!(r.root().join("dirty").join("new.txt").exists(), "nothing is removed");
    }

    #[test]
    fn a_folder_git_cannot_read_is_never_clean() {
        let r = Repo::new("broken");
        r.add(&r.root().join("broken"), "kesher/broken");
        fs::write(r.root().join("broken").join(".git"), "gitdir: nowhere\n").unwrap();
        assert_eq!(r.list()[0].changed, -1);
    }

    #[test]
    fn no_repository_and_a_passed_deadline_are_errors() {
        let r = Repo::new("errors");
        let request = |repo: PathBuf| WorktreesRequest { repo, roots: vec![r.root()] };
        assert_eq!(worktrees_reply(&request(r.0.join("nope"))).0, 404);
        assert_eq!(list_worktrees(&request(r.path()), Instant::now()), Err(ListError::TooSlow));
        assert_eq!(worktrees_reply(&request(r.path())), (200, r#"{"worktrees":[]}"#.to_string()));
    }

    #[test]
    fn git_and_what_it_runs_never_get_the_token() {
        let r = Repo::new("token");
        std::env::set_var(TOKEN_ENV, "secret-token-0123456789");
        let env = run_git(&r.path(), &["-c", "alias.shown=!env", "shown"], Instant::now() + MAX_TIME);
        std::env::remove_var(TOKEN_ENV);
        let (ok, out) = env.unwrap();
        let out = String::from_utf8_lossy(&out);
        assert!(ok && out.contains("PATH=") && !out.contains("secret-token"), "{out}");
    }

    #[test]
    fn git_output_past_the_cap_is_an_error() {
        assert_eq!(read_capped(&b"1234"[..], 4).unwrap(), b"1234");
        assert!(read_capped(&b"12345"[..], 4).is_err());
        assert!(read_capped(std::io::repeat(b'x'), 1024).is_err(), "endless output stops at the cap");
    }

    #[test]
    fn a_folder_that_resolves_to_the_top_lists_nothing() {
        let r = Repo::new("top");
        r.add(&r.root().join("t1"), "kesher/t1");
        let porcelain = String::from_utf8(git(&r.path(), &["worktree", "list", "--porcelain"], Instant::now() + MAX_TIME).unwrap()).unwrap();
        // Without Windows' `\\?\` prefix, under which `push("..")` would resolve at once.
        let full = r.root().canonicalize().unwrap().display().to_string();
        let mut top = std::path::PathBuf::from(full.strip_prefix(r"\\?\").unwrap_or(&full));
        for _ in 1..top.components().count() {
            top.push("..");
        }
        assert!(top.parent().is_some(), "passes the check on the text");
        assert_eq!(inside_roots(&porcelain, &[top]), []);
        assert_eq!(inside_roots(&porcelain, &[r.root()]).len(), 1);
    }

    #[test]
    fn a_repository_whose_settings_name_programs_is_left_to_the_app() {
        let r = Repo::new("settings");
        r.add(&r.root().join("t1"), "kesher/t1");
        let plain = || plain_repository(&r.path(), Instant::now() + MAX_TIME).unwrap();
        r.git(&["config", "diff.renames", "true"]);
        r.git(&["config", "diff.mine.xfuncname", "^x"]);
        fs::write(r.path().join(".gitattributes"), "*.txt filter=mine diff=mine\n").unwrap();
        assert!(plain(), "attributes alone name no program");
        for key in ["filter.mine.clean", "filter.mine.process", "diff.external", "diff.mine.textconv", "include.path", "includeIf.onbranch:x.path", "core.sshCommand", "gpg.program", "remote.o.promisor"] {
            r.git(&["config", key, "true"]);
            assert!(!plain(), "{key}");
            assert_eq!(worktrees_reply(&WorktreesRequest { repo: r.path(), roots: vec![r.root()] }).0, 404, "{key}");
            r.git(&["config", "--unset", key]);
        }
        assert!(plain());
        // Only the work tree's own settings.
        r.git(&["config", "extensions.worktreeConfig", "true"]);
        let t1 = r.root().join("t1");
        r.git(&["-C", t1.to_str().unwrap(), "config", "--worktree", "filter.mine.clean", "true"]);
        assert!(plain());
        assert_eq!(worktrees_reply(&WorktreesRequest { repo: r.path(), roots: vec![r.root()] }).0, 404);
    }

    #[test]
    fn a_checked_out_submodule_is_left_to_the_app() {
        let r = Repo::new("submodule");
        let plain = || plain_repository(&r.path(), Instant::now() + MAX_TIME).unwrap();
        r.git(&["update-index", "--add", "--cacheinfo", "160000,1111111111111111111111111111111111111111,sub dir"]);
        assert!(plain(), "not checked out");
        fs::create_dir_all(r.path().join("sub dir").join(".git")).unwrap();
        assert!(!plain());
        fs::create_dir_all(r.path().join("other")).unwrap();
        assert!(!plain_repository(&r.path().join("other"), Instant::now() + MAX_TIME).unwrap(), "asked from below the top");
    }

    #[test]
    fn checks_the_query() {
        let from = |query: &str| WorktreesRequest::from_request(&parse_request(format!("GET /v1/worktrees?{query} HTTP/1.1").as_bytes()).unwrap());
        let (dir, top) = if cfg!(windows) { ("C%3A%5Cw", "C%3A%5C") } else { ("%2Fw", "%2F") };
        assert_eq!(from(&format!("repo={dir}&roots={dir}%0A{dir}")).unwrap().roots.len(), 2);
        assert!(from(&format!("roots={dir}")).is_err(), "no repo");
        assert!(from(&format!("repo={dir}")).is_err(), "no roots");
        assert!(from(&format!("repo={dir}&roots=w")).is_err(), "not a full path");
        assert!(from(&format!("repo={dir}&roots={top}")).is_err(), "a whole drive");
        assert!(from(&format!("repo={dir}&roots={}", [dir; 9].join("%0A"))).is_err(), "too many");
    }
}
