//! The work folders of task runs and their git (WORK_PARTS TR4, K104): make or reuse a folder, check, commit and push
//! what a run made, and clean up. As packages/core/src/session-worktrees.ts, worktree-pool.ts, worktree-guard.ts,
//! worktree-cleanup.ts, remove-folder.ts, inbox-repo-checks.ts and the git parts of inbox-runner.ts have it: change them
//! together. A library; nothing calls it yet. git always gets an argument list, never a shell line, and nothing here
//! forces a push.
//!
//! Stricter than the app, on purpose: nothing is deleted unless its resolved path is inside one of the worktrees folders
//! ([`Folders::deletable`]); a failed git step of the checks keeps the folder; a cut-off run's work is committed only in a folder under the worktrees folders.

pub mod finish;
pub mod history;
pub mod inbox;
pub mod pool;
pub mod remove;
pub mod session;
pub mod tidy;
pub mod tries;

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::engines::run::run;

/// The longest a git run may take.
pub const GIT_LIMIT: Duration = Duration::from_secs(600);
/// The most output kept of a program.
const MAX_OUTPUT: usize = 4_000_000;
/// The light settings put before every git command (`GIT_FAST_FLAGS`).
pub(crate) const FAST: [&str; 8] = ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "core.untrackedCache=true", "-c", "core.preloadIndex=true"];
/// git's setting under which no hook runs.
pub(crate) const NO_HOOKS: &str = if cfg!(windows) { "core.hooksPath=NUL" } else { "core.hooksPath=/dev/null" };
/// The author of KesherAI's commits (`AUTHOR`).
pub const AUTHOR: [&str; 6] = ["-c", "user.name=KesherAI", "-c", "user.email=kesherai@noreply.invalid", "-c", "commit.gpgsign=false"];
/// Waits between tries of a `git worktree` step that fails for a busy file (milliseconds).
const RETRY_MS: [u64; 3] = [200, 600, 1800];
/// What such a failure says, lower case.
const BUSY: [&str; 8] = ["eperm", "ebusy", "eacces", "enotempty", "permission denied", "being used by another process", "directory not empty", "filename too long"];

/// How a git run ended.
#[derive(Debug, Default, Clone)]
pub struct GitOut {
    /// The exit code; -1 when git could not start or was stopped.
    pub code: i32,
    /// Standard output.
    pub stdout: String,
    /// Error output.
    pub stderr: String,
}

impl GitOut {
    /// Whether git succeeded.
    pub fn ok(&self) -> bool {
        self.code == 0
    }

    /// Both outputs, for a message.
    pub fn text(&self) -> String {
        match (self.stdout.is_empty(), self.stderr.is_empty()) {
            (false, false) => format!("{}\n{}", self.stdout.trim_end(), self.stderr),
            (true, _) => self.stderr.clone(),
            _ => self.stdout.clone(),
        }
    }

    fn into_result(self) -> Result<String, String> {
        if self.ok() { Ok(self.stdout) } else { Err(cut(&self.text(), 400)) }
    }
}

/// The first `max` characters.
pub fn cut(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Runs git. The engine gives [`SystemGit`]; tests may stand in.
pub trait Git: Sync {
    /// git with these arguments (the list starts with the git command or its `-c` options), in `cwd`.
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut;

    /// As [`Git::run`] with the usual time limit.
    fn git(&self, cwd: &Path, args: &[&str]) -> GitOut {
        self.run(cwd, args, GIT_LIMIT)
    }

    /// Standard output, or git's error.
    fn out(&self, cwd: &Path, args: &[&str]) -> Result<String, String> {
        self.git(cwd, args).into_result()
    }

    /// Standard output trimmed; empty when git failed.
    fn line(&self, cwd: &Path, args: &[&str]) -> String {
        self.out(cwd, args).unwrap_or_default().trim().to_string()
    }
}

/// The git on this computer.
#[derive(Default)]
pub struct SystemGit {
    /// The GitHub sign-in token the app handed over, in memory only; given to `push`, `fetch`, `pull` and `ls-remote`.
    pub token: Option<String>,
}

impl Git for SystemGit {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        let mut command = Command::new("git");
        // The command after its `-c` pairs: `pull` comes after the author's.
        let network = verb(args).is_some_and(|a| ["push", "fetch", "pull", "ls-remote", "clone"].contains(&a));
        command.args(FAST);
        // The engine's git runs none of the repository's hooks.
        command.args(["-c", NO_HOOKS]);
        command.args(args).current_dir(cwd);
        for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", crate::protocol::TOKEN_ENV] {
            command.env_remove(name);
        }
        command.env("GIT_TERMINAL_PROMPT", "0").envs(agent_identity());
        if let Some(token) = self.token.as_deref().filter(|t| network && !t.is_empty()) {
            let count = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.trim().parse().ok()).unwrap_or(0);
            command.envs(crate::git_panel::github_token_env(token, count));
            // A trace switched on around kesherd must not print the sign-in header.
            command.env_remove("GIT_TRACE_REDACT");
        }
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // No console window.
        outcome(&mut command, limit)
    }
}

/// git's command word, past the `-c name=value` pairs before it.
fn verb<'a>(mut args: &[&'a str]) -> Option<&'a str> {
    while let ["-c", _, rest @ ..] = args {
        args = rest;
    }
    args.first().copied()
}

/// The environment that names KesherAI as author and committer.
fn agent_identity() -> [(&'static str, &'static str); 4] {
    let (name, email) = ("KesherAI", "kesherai@noreply.invalid");
    [("GIT_AUTHOR_NAME", name), ("GIT_AUTHOR_EMAIL", email), ("GIT_COMMITTER_NAME", name), ("GIT_COMMITTER_EMAIL", email)]
}

fn keep_end(mut text: String) -> String {
    if text.len() > MAX_OUTPUT {
        let mut at = text.len() - MAX_OUTPUT;
        while !text.is_char_boundary(at) {
            at += 1;
        }
        text.drain(..at);
    }
    text
}

fn outcome(command: &mut Command, limit: Duration) -> GitOut {
    match run(command, Some(limit), &AtomicBool::new(false), &mut |_| {}) {
        Ok(e) => GitOut { code: e.code.unwrap_or(-1), stdout: keep_end(e.stdout), stderr: keep_end(e.stderr) },
        Err(why) => GitOut { code: -1, stderr: why, ..GitOut::default() },
    }
}

/// A commit, ref or base a caller names: never an option, nothing git reads as two arguments.
pub fn valid_rev(rev: &str) -> bool {
    !rev.is_empty() && rev.len() <= 200 && !rev.starts_with('-') && !rev.contains("..") && !rev.contains(|c: char| c.is_control() || " :\\?*[~^".contains(c))
}

/// `detectMainBranch`: `run` answers whether git did it and what it printed.
pub(crate) fn main_branch_of(run: &mut dyn FnMut(&[&str]) -> (bool, String)) -> String {
    let has = |run: &mut dyn FnMut(&[&str]) -> (bool, String), b: &str| run(&["rev-parse", "--verify", "--quiet", &format!("refs/remotes/origin/{b}")]).0;
    if has(run, "main") {
        return "main".to_string();
    }
    let (ok, out) = run(&["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    let out = if ok { kesher_base::js::trim(&out) } else { "" };
    let name = out.strip_prefix("origin/").unwrap_or(out);
    if !name.is_empty() && name != "release" && valid_branch(name) && has(run, name) {
        return name.to_string();
    }
    if has(run, "master") { "master" } else { "main" }.to_string()
}

/// Whether a name is a safe branch name (`validBranchName`).
pub fn valid_branch(name: &str) -> bool {
    let first = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    name.len() <= 100
        && name.starts_with(first)
        && name.chars().all(|c| first(c) || "._/-".contains(c))
        && !["..", "//", "/."].iter().any(|bad| name.contains(bad))
        && !["/", ".", ".lock"].iter().any(|bad| name.ends_with(bad))
}

fn valid_name(name: &str) -> bool {
    (1..=60).contains(&name.len()) && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Full object name, as `rev-parse` prints it.
pub(crate) fn is_sha(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// A path resolved (links, short names) when it exists, else as written; for comparing.
pub(crate) fn real(path: &Path) -> PathBuf {
    fs::canonicalize(path).map(crate::worktrees::plain_path).unwrap_or_else(|_| path.components().collect())
}

/// [`real`] in lower case, as the TypeScript compares (used where a match keeps a folder).
pub(crate) fn lower(path: &Path) -> String {
    real(path).to_string_lossy().to_lowercase()
}

/// Whether `path` lies strictly under `root`, both already resolved.
pub(crate) fn under(path: &Path, root: &Path) -> bool {
    if cfg!(windows) {
        let low = |p: &Path| PathBuf::from(p.to_string_lossy().to_lowercase());
        let (p, r) = (low(path), low(root));
        p != r && p.starts_with(&r)
    } else {
        path != root && path.starts_with(root)
    }
}

/// The last part of a path.
pub(crate) fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The blocks of `git worktree list --porcelain`.
#[derive(Debug, Default)]
pub(crate) struct Listed {
    pub path: PathBuf,
    pub head: String,
    pub branch: Option<String>,
    pub locked: bool,
}

pub(crate) fn parse_list(porcelain: &str) -> Vec<Listed> {
    porcelain
        .replace("\r\n", "\n")
        .split("\n\n")
        .filter_map(|block| {
            let field = |name: &str| block.lines().find_map(|l| l.strip_prefix(name)).map(str::trim);
            Some(Listed {
                path: PathBuf::from(field("worktree ")?),
                head: field("HEAD ").unwrap_or_default().to_string(),
                branch: field("branch refs/heads/").map(str::to_string),
                locked: block.lines().any(|l| l == "locked" || l.starts_with("locked ")),
            })
        })
        .collect()
}

/// A run's own work folder.
#[derive(Debug, Clone, PartialEq)]
pub struct Worktree {
    /// The user's checkout.
    pub repo: PathBuf,
    /// The folder.
    pub path: PathBuf,
    /// Its branch.
    pub branch: String,
    /// The commit it started from.
    pub base: String,
}

/// The work folders of one installation: git, and where the folders go.
pub struct Folders<'a> {
    /// Runs git.
    pub git: &'a dyn Git,
    /// The configured worktrees folder (`getWorktreesRoot`); `None` or a relative one: inside each repository.
    pub root: Option<PathBuf>,
}

impl<'a> Folders<'a> {
    /// Folders under `root`, or inside each repository.
    pub fn new(git: &'a dyn Git, root: Option<PathBuf>) -> Folders<'a> {
        Folders { git, root: root.filter(|r| r.is_absolute()) }
    }

    /// The folder of one worktree.
    pub fn folder(&self, repo: &Path, name: &str) -> PathBuf {
        match &self.root {
            Some(root) => root.join(name_of(repo)).join(name),
            None => repo.join(".kesher").join("worktrees").join(name),
        }
    }

    /// The folders KesherAI keeps a repository's worktrees under.
    pub fn dirs(&self, repo: &Path) -> Vec<PathBuf> {
        let mut dirs = vec![repo.join(".kesher").join("worktrees")];
        dirs.extend(self.root.iter().map(|r| r.join(name_of(repo))));
        dirs
    }

    /// The worktrees folders that may be deleted in, resolved. One that a link takes elsewhere than its own place, or
    /// that holds the repository, is left out.
    fn trusted(&self, repo: &Path) -> Vec<PathBuf> {
        let Ok(real_repo) = fs::canonicalize(repo) else { return Vec::new() };
        let inside = (repo.join(".kesher").join("worktrees"), Some(real_repo.join(".kesher").join("worktrees")));
        let configured = self.root.as_ref().map(|r| (r.join(name_of(repo)), fs::canonicalize(r).ok().map(|r| r.join(name_of(repo)))));
        std::iter::once(inside)
            .chain(configured)
            .filter_map(|(dir, expected)| {
                let at = fs::canonicalize(dir).ok()?;
                (Some(&at) == expected.as_ref() && at.parent().is_some() && !real_repo.starts_with(&at)).then_some(at)
            })
            .collect()
    }

    /// The one gate to every deletion here: the path, resolved through its parent's links, is strictly inside a
    /// worktrees folder of the repository and is not itself a link. Anything that cannot be resolved is refused.
    pub fn deletable(&self, repo: &Path, path: &Path) -> Result<(), String> {
        let refuse = |why: &str| Err(format!("{why}: {}", path.display()));
        if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
            return refuse("not a full plain path");
        }
        if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
            return refuse("it is a link");
        }
        let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return refuse("it is a file system root") };
        let Ok(parent) = fs::canonicalize(parent) else { return refuse("its folder cannot be resolved") };
        let at = parent.join(name);
        if !self.trusted(repo).iter().any(|r| under(&at, r)) {
            return refuse("it is outside the worktrees folders");
        }
        if fs::canonicalize(repo).map_or(true, |r| r.starts_with(&at)) {
            return refuse("it holds the project");
        }
        Ok(())
    }

    /// Throws when this process runs inside `path`.
    fn cwd_outside(path: &Path) -> Result<(), String> {
        let Ok(cwd) = std::env::current_dir() else { return Ok(()) };
        if Path::new(&lower(&cwd)).starts_with(lower(path)) {
            return Err(format!("Cannot remove {}: the server's working folder is inside it.", path.display()));
        }
        Ok(())
    }

    /// Runs a `git worktree` step, again when a file is busy for a moment.
    pub fn git_retry(&self, repo: &Path, args: &[&str]) -> Result<String, String> {
        let adding = args.starts_with(&["worktree", "add"]);
        for attempt in 0.. {
            let mut all = vec!["-c", "core.longpaths=true"];
            // A failed `add -b` can leave its new branch behind, so the next tries may move it.
            all.extend(args.iter().map(|a| if attempt > 0 && adding && *a == "-b" { "-B" } else { *a }));
            match self.git.out(repo, &all) {
                Ok(out) => return Ok(out),
                Err(e) => {
                    let low = e.to_lowercase();
                    match RETRY_MS.get(attempt) {
                        Some(ms) if BUSY.iter().any(|b| low.contains(b)) => std::thread::sleep(Duration::from_millis(ms + ms / 8)),
                        _ => return Err(e),
                    }
                }
            }
        }
        unreachable!("the loop returns")
    }

    /// Keeps `.kesher/worktrees/` out of the user's `git status` through the repository's local exclude file.
    pub fn exclude_worktrees(&self, repo: &Path) -> Result<(), String> {
        let common = self.git.out(repo, &["rev-parse", "--git-common-dir"])?;
        let file = repo.join(common.trim()).join("info").join("exclude");
        let had = fs::read_to_string(&file).unwrap_or_default();
        let listed = had.lines().any(|l| l.replace('\\', "/").trim_start_matches('/').trim_end_matches('/') == ".kesher/worktrees");
        if !listed {
            let add = format!("{}/.kesher/worktrees/\n", if had.is_empty() || had.ends_with('\n') { "" } else { "\n" });
            let dir = file.parent().ok_or("no info folder")?;
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            let mut out = fs::OpenOptions::new().create(true).append(true).open(&file).map_err(|e| e.to_string())?;
            out.write_all(add.as_bytes()).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn branch_exists(&self, repo: &Path, branch: &str) -> bool {
        is_sha(&self.git.line(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}^{{commit}}")]))
    }

    fn commits_beyond(&self, repo: &Path, base: &str, branch: &str) -> u64 {
        self.git.out(repo, &["rev-list", "--count", &format!("{base}..refs/heads/{branch}")]).ok().map_or(1, |n| n.trim().parse().unwrap_or(0))
    }

    /// Adds a worktree at `path` on `branch`, also when an earlier run left the branch (`addWorktreeOnBranch`): a
    /// branch is never deleted and one with commits of its own never moved. Answers the branch used.
    pub fn add_on_branch(&self, repo: &Path, path: &Path, branch: &str, base: &str) -> Result<String, String> {
        if !valid_branch(branch) || !valid_rev(base) {
            return Err("Bad branch name.".to_string());
        }
        let at = path.to_str().ok_or("Bad folder name.")?;
        if !self.branch_exists(repo, branch) {
            self.git_retry(repo, &["worktree", "add", "-b", branch, at, base])?;
            return Ok(branch.to_string());
        }
        self.git.git(repo, &["worktree", "prune"]);
        let list = self.git.out(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default();
        if let Some(held) = parse_list(&list).into_iter().find(|w| w.branch.as_deref() == Some(branch)) {
            let dirty = self.git.out(&held.path, &["status", "--porcelain"]).map_or(true, |s| !s.trim().is_empty());
            // Only a folder of KesherAI's own: `remove_worktree` checks that and its cleanness again.
            if dirty || self.remove_worktree(repo, &held.path, false).is_err() {
                for i in 2..=20 {
                    let other = format!("{branch}-{i}");
                    if valid_branch(&other) && !self.branch_exists(repo, &other) {
                        self.git_retry(repo, &["worktree", "add", "-b", &other, at, base])?;
                        return Ok(other);
                    }
                }
                return Err(format!("The branch {branch} is in use by another work folder with changes, and every other name for it is taken."));
            }
        }
        if self.commits_beyond(repo, base, branch) > 0 {
            self.git_retry(repo, &["worktree", "add", at, branch])?;
        } else {
            self.git_retry(repo, &["worktree", "add", "-B", branch, at, base])?;
        }
        Ok(branch.to_string())
    }

    /// A new work folder on `branch` from `base` (`createSessionWorktree`, without copying ignored files: an outside
    /// agent's folder gets no secrets).
    pub fn create(&self, folder: &Path, name: &str, branch: &str, base: &str) -> Result<Worktree, String> {
        if !valid_name(name) {
            return Err("Bad worktree name.".to_string());
        }
        let top = self.git.out(folder, &["rev-parse", "--show-toplevel"]).map_err(|why| {
            let why = cut(why.trim().lines().next().unwrap_or_default(), 200);
            if why.to_lowercase().contains("not a git repository") {
                format!("This folder is not a git project (git: {why}), so it cannot have a worktree. Start the session without one, or run `git init` there first.")
            } else {
                format!("git could not open the project folder: {why}")
            }
        })?;
        let repo = PathBuf::from(top.trim());
        if !valid_rev(base) {
            return Err(format!("There is no commit {base} in this project."));
        }
        let sha = self.git.line(&repo, &["rev-parse", "--verify", &format!("{base}^{{commit}}")]);
        if sha.is_empty() {
            return Err(format!("There is no commit {base} in this project."));
        }
        // A folder left by an earlier run is never deleted (it may hold work): the next free name is taken.
        let mut path = self.folder(&repo, name);
        if path.exists() {
            self.git.git(&repo, &["worktree", "prune"]);
            for i in 2..=9 {
                if !path.exists() {
                    break;
                }
                let next = format!("{name}-{i}");
                path = self.folder(&repo, next[next.len().saturating_sub(60)..].trim_start_matches('-'));
            }
            if path.exists() {
                return Err("Every work folder name for this run is taken; remove old ones in Settings › Worktrees.".to_string());
            }
        }
        if self.root.is_none() {
            self.exclude_worktrees(&repo)?;
        }
        fs::create_dir_all(path.parent().ok_or("Bad folder name.")?).map_err(|e| e.to_string())?;
        let branch = self.add_on_branch(&repo, &path, branch, &sha)?;
        Ok(Worktree { repo, path, branch, base: sha })
    }

    /// Whether `dir` is a linked worktree of `repo` that git works on directly, so a forced checkout or clean there
    /// changes only that folder (`isOwnWorktree`). False on any doubt.
    pub fn is_own(&self, dir: &Path, repo: &Path) -> bool {
        let Some(gitdir) = gitdir_of(dir) else { return false };
        if !self.of_project(&gitdir, repo) {
            return false;
        }
        let top = self.git.line(dir, &["rev-parse", "--show-toplevel"]);
        !top.is_empty() && lower(Path::new(&top)) == lower(dir)
    }

    /// Whether a `.git` file points into the repository's own `worktrees` folder.
    fn of_project(&self, gitdir: &Path, repo: &Path) -> bool {
        let common = self.git.line(repo, &["rev-parse", "--git-common-dir"]);
        !common.is_empty() && gitdir.parent().is_some_and(|p| lower(p) == lower(&repo.join(common).join("worktrees")))
    }

    /// Removes a linked worktree of `repo` (`removeWorktree`). Refused for a folder outside the worktrees folders, not
    /// this repository's, locked, and, without `force`, with changed or untracked files.
    pub fn remove_worktree(&self, repo: &Path, path: &Path, force: bool) -> Result<(), String> {
        Self::cwd_outside(path)?;
        if fs::symlink_metadata(path).is_err() {
            self.git.git(repo, &["worktree", "prune"]);
            return Ok(());
        }
        self.deletable(repo, path)?;
        let gitdir = gitdir_of(path).ok_or("it has no .git file, so it is not a worktree git can vouch for")?;
        if !self.of_project(&gitdir, repo) {
            return Err("it is not a worktree of this project".to_string());
        }
        if gitdir.join("locked").exists() {
            return Err("the worktree is locked".to_string());
        }
        if !force {
            let status = self.git.out(path, &["-c", "core.longpaths=true", "status", "--porcelain", "--untracked-files=normal"]);
            if status.map_or(true, |s| !s.trim().is_empty()) {
                return Err("it has changed or untracked files".to_string());
            }
        }
        self.remove_task_folder(repo, path, force)?;
        self.git.git(repo, &["worktree", "prune"]);
        Ok(())
    }

    /// The main branch of the project (`detectMainBranch`).
    pub fn main_branch(&self, repo: &Path) -> String {
        main_branch_of(&mut |args| {
            let r = self.git.git(repo, args);
            let ok = r.ok();
            (ok, if ok { self.git.line(repo, args) } else { String::new() })
        })
    }

    /// The ref a task's work starts from (`taskBaseRef`).
    pub fn task_base_ref(&self, repo: &Path, base: &str) -> String {
        if base == "origin/main" {
            return format!("refs/remotes/origin/{}", self.main_branch(repo));
        }
        if base.starts_with("origin/") { format!("refs/remotes/{base}") } else { base.to_string() }
    }

    /// The commit a run's own changes are measured from (`runBaseCommit`).
    pub fn run_base_commit(&self, repo: &Path, start: &str, task_base: &str) -> Result<String, String> {
        if !valid_rev(start) || !valid_rev(task_base) {
            return Err("Bad base.".to_string());
        }
        let sha = self.git.out(repo, &["rev-parse", "--verify", &format!("{start}^{{commit}}")])?.trim().to_string();
        if start == task_base {
            return Ok(sha);
        }
        let merged = self.git.line(repo, &["merge-base", start, task_base]);
        Ok(if is_sha(&merged) { merged } else { sha })
    }

    /// `git fetch` without housekeeping; a broken remote-tracking ref is deleted through git and fetched again, at most
    /// twice (`fetchRepairing`, without its removal of a ref file by hand: nothing is deleted there from here).
    pub fn fetch(&self, repo: &Path, args: &[&str]) -> GitOut {
        let mut quiet = vec!["fetch", "--no-auto-maintenance"];
        quiet.extend(args);
        let limit = Duration::from_secs(60);
        let mut out = self.git.run(repo, &quiet, limit);
        for _ in 0..2 {
            if out.ok() {
                break;
            }
            let Some(broken) = broken_remote_ref(&out.text()) else { break };
            if !self.git.git(repo, &["update-ref", "-d", &broken]).ok() {
                break;
            }
            out = self.git.run(repo, &quiet, limit);
        }
        out
    }
}

/// The remote-tracking ref git says is broken (`brokenRemoteRef`).
fn broken_remote_ref(text: &str) -> Option<String> {
    let at = text.find("bad object refs/remotes/")? + "bad object ".len();
    let name: String = text[at..].chars().take_while(|c| c.is_ascii_alphanumeric() || "_./-".contains(*c)).collect();
    (name.len() > "refs/remotes/".len() && !name.contains("..")).then_some(name)
}

/// The folder a worktree's `.git` file points to; `None` for anything but such a file.
pub(crate) fn gitdir_of(dir: &Path) -> Option<PathBuf> {
    let dot = dir.join(".git");
    if !fs::symlink_metadata(&dot).is_ok_and(|m| m.is_file()) {
        return None;
    }
    let text = fs::read_to_string(dot).ok()?;
    let to = text.lines().find_map(|l| l.strip_prefix("gitdir:")).map(str::trim).filter(|t| !t.is_empty())?;
    Some(dir.join(to))
}
