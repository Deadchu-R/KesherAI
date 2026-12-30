//! Cleaning up work folders and branches, as `sweepWorktrees` and its helpers in packages/core/src/session-worktrees.ts,
//! worktree-cleanup.ts and rejected-branches.ts: change them together. Every removal goes through
//! [`Folders::deletable`]; a remote branch is never touched.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use super::remove::{drive_stopped, identity, millis, note_of, DELETING};
use super::{gitdir_of, is_sha, lower, name_of, parse_list, real, under, valid_branch, valid_rev, Folders};
use crate::json::Value;

const DAY: u64 = 24 * 3_600_000;
/// On a nearly full drive a safe task leftover waits only this long.
const NEARLY_FULL_AGE: u64 = 10 * 60_000;
const GB: u64 = 1024 * 1024 * 1024;
/// Folder names a build writes to.
const OUTPUT_DIRS: [&str; 7] = ["target", "dist", "build", "out", ".next", ".turbo", "coverage"];

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// The task id of a run folder, `<lane>-<x>-<YYYYMMDD>-<n>-<try>` (`TASK_RUN_FOLDER`).
pub fn run_task_id(folder: &str) -> Option<String> {
    let parts: Vec<&str> = folder.split('-').collect();
    let [lane, kind, day, number, tries @ ..] = parts.as_slice() else { return None };
    let letters = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase());
    let ok = letters(lane) && kind.len() == 1 && letters(kind) && day.len() == 8 && digits(day) && digits(number) && !tries.is_empty() && tries.iter().all(|t| digits(t));
    ok.then(|| format!("{kind}-{day}-{number}"))
}

/// A pool slot's folder, `pool-<lane>-<n>`.
fn pool_folder(name: &str) -> bool {
    name.strip_prefix("pool-").and_then(|r| r.rsplit_once('-')).is_some_and(|(lane, n)| !lane.is_empty() && digits(n))
}

/// Whether a folder is named for one of these task ids (`openMarks`).
pub fn names_task(path: &Path, ids: &[String]) -> bool {
    let name = format!("-{}-", name_of(path));
    ids.iter().any(|id| name.contains(&format!("-{id}-")))
}

/// One thing a sweep removed.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Swept {
    /// The work folder.
    pub path: PathBuf,
    /// Its branch.
    pub branch: Option<String>,
    /// A folder git no longer knows.
    pub orphan: bool,
    /// Only its packages went.
    pub deps: bool,
    /// Only its build output went.
    pub outputs: bool,
    /// The rest of a removal cut off earlier.
    pub resumed: bool,
}

/// What a sweep asks about folders.
pub struct Sweep<'a> {
    /// A task still uses the folder: never touched.
    pub is_busy: &'a dyn Fn(&Path) -> bool,
    /// A task works in it right now (used instead of `is_busy` for packages on a low drive).
    pub is_active: &'a dyn Fn(&Path) -> bool,
    /// The folder's task (or a slot's branch) is closed: no day's wait.
    pub is_closed: &'a dyn Fn(&str) -> bool,
    /// Whether a folder is named as a try of a listed task (`isTaskFolder`).
    pub is_task_folder: &'a dyn Fn(&Path) -> bool,
    /// The free bytes of the drive holding a folder.
    pub free_bytes: &'a dyn Fn(&Path) -> Option<u64>,
    /// Told of each removal that failed.
    pub on_fail: &'a dyn Fn(&Path, &str),
    /// The time, milliseconds.
    pub now: u64,
    /// Below this much free space (GB) every idle folder loses its packages.
    pub min_free_gb: u64,
}

/// Why the cleanup removes a worktree.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    /// Its commits are in main or the work branch.
    Merged,
    /// A run with no commit of its own.
    Empty,
    /// Another run of the task holds the very same commit.
    Duplicate,
}

/// One worktree the cleanup removes, or would.
#[derive(Debug, Clone, PartialEq)]
pub struct Cleaned {
    /// The folder.
    pub path: PathBuf,
    /// Its branch.
    pub branch: Option<String>,
    /// Why.
    pub reason: Reason,
}

/// A rejected task whose kept days are over, as the caller read it from the queue.
pub struct Rejected {
    /// The task.
    pub task: String,
    /// Its branch.
    pub branch: String,
}

impl Folders<'_> {
    fn has(&self, repo: &Path, reference: &str) -> bool {
        !self.git.line(repo, &["rev-parse", "--verify", "-q", reference]).is_empty()
    }

    fn status(&self, path: &Path, extra: &[&str]) -> Option<String> {
        let mut args = vec!["-c", "core.longpaths=true", "status", "--porcelain"];
        args.extend(extra);
        self.git.out(path, &args).ok()
    }

    /// Folders git lists as one line (nothing in them is tracked); empty when git cannot answer.
    fn untracked_dirs(&self, checkout: &Path, extra: &[&str]) -> Vec<String> {
        let mut args = vec!["-c", "core.longpaths=true", "ls-files", "-z", "--others", "--directory"];
        args.extend(extra);
        self.git.out(checkout, &args).unwrap_or_default().split('\0').filter_map(|e| e.strip_suffix('/')).map(str::to_string).collect()
    }

    /// The full path of a checkout-relative folder that lies just where it says (no link on the way) and is not a
    /// repository of its own.
    fn own_folder(checkout: &Path, relative: &str) -> Option<PathBuf> {
        if !Path::new(relative).components().all(|c| matches!(c, Component::Normal(_))) {
            return None;
        }
        let dir = relative.split('/').fold(checkout.to_path_buf(), |p, part| p.join(part));
        let parent = dir.parent()?;
        let expected = fs::canonicalize(checkout).ok()?.join(parent.strip_prefix(checkout).ok()?);
        (crate::worktrees::plain_path(fs::canonicalize(parent).ok()?) == real(&expected) && !dir.join(".git").exists()).then_some(dir)
    }

    fn remove_own(&self, repo: &Path, dir: &Path, on_fail: &dyn Fn(&Path, &str)) -> bool {
        self.remove_folder(repo, dir).map_err(|e| on_fail(dir, &e)).is_ok()
    }

    /// Removes a checkout's build output, which the next build makes again (`dropOutputs`).
    pub fn drop_outputs(&self, repo: &Path, checkout: &Path, on_fail: &dyn Fn(&Path, &str)) -> bool {
        if gitdir_of(checkout).is_none() {
            return false;
        }
        let ignored = self.untracked_dirs(checkout, &["--ignored", "--exclude-standard"]);
        let mut found: BTreeSet<String> = ignored.into_iter().filter(|d| d.rsplit('/').next().is_some_and(|n| OUTPUT_DIRS.contains(&n))).collect();
        found.extend(self.untracked_dirs(checkout, &[]).into_iter().filter(|d| d.rsplit('/').next() == Some("target") && checkout.join(d).join("CACHEDIR.TAG").exists()));
        let mut any = false;
        for dir in found.iter().filter_map(|d| Self::own_folder(checkout, d)) {
            any |= drive_stopped().is_none() && self.remove_own(repo, &dir, on_fail);
        }
        any
    }

    /// Removes a checkout's packages (every ignored `node_modules`), installed again at the next run (`dropDeps`).
    pub fn drop_deps(&self, repo: &Path, checkout: &Path, on_fail: &dyn Fn(&Path, &str)) -> bool {
        if gitdir_of(checkout).is_none() {
            return false;
        }
        let ignored = self.untracked_dirs(checkout, &["--ignored", "--exclude-standard"]);
        let mut any = false;
        for dir in ignored.iter().filter(|d| d.rsplit('/').next() == Some("node_modules")).filter_map(|d| Self::own_folder(checkout, d)) {
            if drive_stopped().is_some() {
                break;
            }
            // The install stamp goes first, so a removal cut off half way does not read as "installed".
            if fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) && self.deletable(repo, &dir).is_ok() {
                let _ = fs::remove_file(dir.join(".kesher-lock"));
            }
            any |= self.remove_own(repo, &dir, on_fail);
        }
        any
    }

    /// For an ended task whose folder stays: only what the next run makes again (`dropRebuildable`).
    pub fn drop_rebuildable(&self, repo: &Path, path: &Path, on_fail: &dyn Fn(&Path, &str)) -> bool {
        if self.deletable(repo, path).is_err() || gitdir_of(path).is_none() {
            return false;
        }
        let outputs = self.drop_outputs(repo, path, on_fail);
        self.drop_deps(repo, path, on_fail) || outputs
    }

    /// Empty folders left under the configured worktrees folder, best effort.
    pub fn tidy_root(&self) {
        let Some(root) = &self.root else { return };
        for entry in fs::read_dir(root).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                // `remove_dir` removes only an empty folder.
                let _ = fs::remove_dir(entry.path());
            }
        }
    }

    /// Whether work appeared in a half-removed worktree after its removal began.
    fn work_since(&self, path: &Path, at: u64) -> bool {
        if !path.join(".git").exists() {
            return false;
        }
        let Some(status) = self.status(path, &["-z", "-uall"]) else { return true };
        status.split('\0').filter(|l| !l.is_empty()).any(|line| {
            if line.starts_with(" D ") || line.starts_with("D  ") {
                return false;
            }
            let Some(name) = line.strip_prefix("?? ") else { return true };
            millis(fs::metadata(path.join(name)).and_then(|m| m.modified())).unwrap_or(0) > at
        })
    }

    fn resume_removals(&self, repo: &Path, root: &Path, o: &Sweep<'_>, done: &mut Vec<Swept>) {
        for name in names(root) {
            if drive_stopped().is_some() {
                return;
            }
            let Some(folder) = name.strip_suffix(DELETING).filter(|f| !f.is_empty()) else { continue };
            let path = root.join(folder);
            let note = note_of(&path);
            let was = fs::read_to_string(&note).ok().and_then(|t| Value::parse(&t));
            let number = |key: &str| was.as_ref().and_then(|v| v.get(key)).and_then(Value::as_f64).unwrap_or(0.0) as u64;
            let meta = fs::symlink_metadata(&path).ok().filter(|m| m.is_dir());
            // Gone, or another folder under the same name, made after the note was written.
            let same = meta.as_ref().is_some_and(|m| was.is_some() && (identity(m) == 0 || identity(m) == number("ino")) && millis(m.created()).map_or(identity(m) != 0, |born| born <= number("at") + 2000));
            if !same {
                let _ = fs::remove_file(&note);
                continue;
            }
            if (o.is_busy)(&path) {
                continue;
            }
            let force = matches!(was.as_ref().and_then(|v| v.get("force")), Some(Value::Bool(true)));
            if !force && self.work_since(&path, number("at")) {
                let _ = fs::remove_file(&note);
                continue;
            }
            if self.remove_own(repo, &path, o.on_fail) {
                let _ = fs::remove_file(&note);
                done.push(Swept { path, resumed: true, ..Swept::default() });
            }
        }
    }

    /// The sweep of every few hours (`sweepWorktrees`): finished, clean and pushed (or closed) worktrees, folders git
    /// forgot, then the packages and build output of idle folders.
    pub fn sweep(&self, repo: &Path, o: &Sweep<'_>) -> Vec<Swept> {
        let mut done = Vec::new();
        if drive_stopped().is_some() {
            return done;
        }
        let roots = self.dirs(repo);
        for root in &roots {
            self.resume_removals(repo, root, o, &mut done);
        }
        if !done.is_empty() {
            self.git.git(repo, &["worktree", "prune"]);
        }
        // No list, no sweep: without it every folder would look forgotten.
        let Ok(list) = self.git.out(repo, &["worktree", "list", "--porcelain"]) else { return done };
        let low_cwd = std::env::current_dir().map(|c| lower(&c)).unwrap_or_default();
        let holds_cwd = |p: &Path| Path::new(&low_cwd).starts_with(lower(p));
        // How long a safe task leftover waits: a day, or minutes when its drive is nearly full.
        let wait_for = |folder: &Path| {
            let near = run_task_id(&name_of(folder)).is_some() && folder.parent().and_then(|d| (o.free_bytes)(d)).is_some_and(|f| f < 30 * GB);
            if near { NEARLY_FULL_AGE } else { DAY }
        };
        let age = |p: &Path| fs::metadata(p).ok().and_then(|m| millis(m.modified())).map(|t| o.now.saturating_sub(t));
        let mut known = BTreeSet::new();
        for w in parse_list(&list) {
            if drive_stopped().is_some() {
                return done;
            }
            let path = w.path;
            known.insert(lower(&path));
            if !roots.iter().any(|r| under(Path::new(&lower(&path)), Path::new(&lower(r)))) || (o.is_busy)(&path) {
                continue;
            }
            // Without its own `.git`, git would answer for a parent checkout: left to the leftover step.
            if path.exists() && !path.join(".git").exists() {
                continue;
            }
            if let Some(age) = age(&path) {
                let on_remote = self.git.out(&path, &["branch", "-r", "--contains", "HEAD"]).is_ok_and(|s| !s.trim().is_empty());
                let closed = !name_of(&path).starts_with("pool-") && (o.is_closed)(&path.to_string_lossy());
                if !closed && age < wait_for(&path) {
                    continue;
                }
                // Uncommitted work keeps the folder, closed or not; deletions alone (a half-removed folder) hold nothing.
                let status = self.status(&path, &["--untracked-files=normal"]).unwrap_or_else(|| "x".to_string());
                if status.lines().any(|l| !l.trim().is_empty() && !l.starts_with(" D ") && !l.starts_with("D  ")) {
                    continue;
                }
                // So does a HEAD that nothing else holds.
                if !on_remote && !(closed && w.branch.is_some()) {
                    continue;
                }
                if holds_cwd(&path) || w.locked {
                    continue;
                }
                if let Err(e) = self.remove_task_folder(repo, &path, false) {
                    (o.on_fail)(&path, &e);
                    continue;
                }
            }
            done.push(Swept { path, branch: w.branch, ..Swept::default() });
        }
        self.git.git(repo, &["worktree", "prune"]);
        // Orphans: folders directly under a worktrees folder that git has forgotten.
        for root in &roots {
            for name in names(root) {
                if drive_stopped().is_some() {
                    return done;
                }
                let path = root.join(&name);
                if known.contains(&lower(&path)) || (o.is_busy)(&path) || self.deletable(repo, &path).is_err() {
                    continue;
                }
                // A live worktree of another repository (two projects with one folder name) is not forgotten.
                if gitdir_of(&path).is_some_and(|to| to.exists()) {
                    continue;
                }
                // Provably a task folder by its name, and never a clone of its own.
                if (run_task_id(&name).is_none() && !pool_folder(&name)) || path.join(".git").is_dir() {
                    continue;
                }
                if !path.is_dir() || age(&path).is_none_or(|a| a < wait_for(&path)) {
                    continue;
                }
                match self.remove_task_folder(repo, &path, false) {
                    Ok(()) => done.push(Swept { path, orphan: true, ..Swept::default() }),
                    Err(e) => (o.on_fail)(&path, &e),
                }
            }
        }
        self.sweep_packages(repo, &roots, o, &mut done);
        done
    }

    /// Packages of idle folders: after a day, beyond the newest five, or all when the drive runs low.
    fn sweep_packages(&self, repo: &Path, roots: &[PathBuf], o: &Sweep<'_>, done: &mut Vec<Swept>) {
        for root in roots {
            let low = (o.free_bytes)(root).is_some_and(|f| f < o.min_free_gb * GB);
            let mut with_deps: Vec<(PathBuf, u64)> = Vec::new();
            for name in names(root) {
                if drive_stopped().is_some() {
                    return;
                }
                let path = root.join(&name);
                let pool = pool_folder(&name);
                // A code chat's worktree may be in use without a task knowing: only run folders and slots.
                if (run_task_id(&name).is_none() && !pool && !(o.is_task_folder)(&path)) || self.deletable(repo, &path).is_err() {
                    continue;
                }
                // Build output goes from every folder nothing runs in, also of a task that waits for its next try.
                let idle = !pool && !(o.is_active)(&path);
                if if low { (o.is_active)(&path) } else { (o.is_busy)(&path) } {
                    if idle && self.drop_outputs(repo, &path, o.on_fail) {
                        done.push(Swept { path, outputs: true, ..Swept::default() });
                    }
                    continue;
                }
                // With room, a slot loses only the build output a closed task left in it.
                if pool && !low {
                    let branch = if path.join(".git").exists() { self.git.line(&path, &["branch", "--show-current"]) } else { String::new() };
                    if !branch.is_empty() && (o.is_closed)(&branch) && self.drop_outputs(repo, &path, o.on_fail) {
                        done.push(Swept { path, outputs: true, ..Swept::default() });
                    }
                    continue;
                }
                if self.drop_outputs(repo, &path, o.on_fail) {
                    done.push(Swept { path: path.clone(), outputs: true, ..Swept::default() });
                }
                if path.join("node_modules").exists() {
                    if let Some(touched) = fs::metadata(&path).ok().filter(|m| m.is_dir()).and_then(|m| millis(m.modified())) {
                        with_deps.push((path, touched));
                    }
                }
            }
            with_deps.sort_by_key(|w| std::cmp::Reverse(w.1));
            for (i, (path, touched)) in with_deps.into_iter().enumerate() {
                if drive_stopped().is_some() {
                    return;
                }
                if !low && i < 5 && o.now.saturating_sub(touched) < DAY {
                    continue;
                }
                if self.drop_deps(repo, &path, o.on_fail) {
                    done.push(Swept { path, deps: true, ..Swept::default() });
                }
            }
        }
    }

    fn main_ref(&self, repo: &Path) -> Option<&'static str> {
        ["main", "master"].into_iter().find(|b| self.has(repo, &format!("refs/heads/{b}")))
    }

    /// Makes the worktree of a branch again (`recoverWorktree` of worktree-cleanup.ts): its folder, and whether the
    /// branch was here (else it came from origin).
    pub fn recover(&self, repo: &Path, branch: &str, is_busy: &dyn Fn(&Path) -> bool) -> Result<(PathBuf, bool), String> {
        let named = branch.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_') && branch.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c));
        if !named || branch.contains("..") || branch.ends_with('/') || branch.ends_with(".lock") {
            return Err("not a valid branch name".into());
        }
        if self.main_ref(repo) == Some(branch) || branch == "main" || branch == "master" {
            return Err("that is the main branch".into());
        }
        let local = self.has(repo, &format!("refs/heads/{branch}"));
        if !local && !self.has(repo, &format!("refs/remotes/origin/{branch}")) {
            return Err("the branch no longer exists (locally or on origin)".into());
        }
        let head = format!("branch refs/heads/{branch}");
        if self.git.line(repo, &["worktree", "list", "--porcelain"]).lines().any(|l| l.trim() == head) {
            return Err("the branch already has a worktree".into());
        }
        let Some(dir) = self.dirs(repo).into_iter().next() else { return Err("there is no worktrees folder".into()) };
        let path = dir.join(format!("recovered-{}", branch.split(['/', '\\']).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-")));
        if is_busy(&path) {
            return Err("a task is using that folder".into());
        }
        if path.exists() {
            return Err("the folder already exists".into());
        }
        let (at, from) = (path.to_string_lossy().into_owned(), format!("origin/{branch}"));
        let args: Vec<&str> = if local { vec!["worktree", "add", &at, branch] } else { vec!["worktree", "add", "-b", branch, &at, &from] };
        match self.git_retry(repo, &args) {
            Ok(_) => Ok((path, local)),
            Err(why) => Err(why.lines().next().unwrap_or_default().to_string()),
        }
    }

    /// Removes (or with `dry_run` only lists) the worktrees under the worktrees folders that are merged, empty or
    /// exact duplicates (`cleanupWorktrees`). Answers them and how many were kept.
    pub fn cleanup(&self, repo: &Path, dry_run: bool, is_busy: &dyn Fn(&Path) -> bool, on_fail: &dyn Fn(&Path, &str)) -> (Vec<Cleaned>, usize) {
        let mut removed = Vec::new();
        let mut kept = 0;
        let Some(main) = self.main_ref(repo) else { return (removed, kept) };
        // "main" is origin's as last fetched: the local branch can be far behind.
        let target = ["main", "master"].iter().map(|b| format!("refs/remotes/origin/{b}")).find(|r| self.has(repo, r)).unwrap_or_else(|| main.to_string());
        // The work branch the checkout is on counts too.
        let on = self.git.line(repo, &["symbolic-ref", "-q", "HEAD"]);
        let on = on.strip_prefix("refs/heads/").unwrap_or(&on);
        let work: Vec<String> = [format!("refs/heads/{on}"), format!("refs/remotes/origin/{on}")].into_iter().filter(|r| !on.is_empty() && on != main && self.has(repo, r)).collect();
        // A branch exactly on one of these has not started.
        let tips: BTreeSet<String> = [main, target.as_str(), "HEAD"].into_iter().chain(work.iter().map(String::as_str)).map(|r| self.git.line(repo, &["rev-parse", r])).collect();
        let roots: Vec<String> = self.dirs(repo).iter().map(|d| lower(d)).collect();
        let here = std::env::current_dir().map(|c| lower(&c)).unwrap_or_default();
        let holds = |into: &str, head: &str| self.git.git(repo, &["merge-base", "--is-ancestor", head, into]).ok();
        let mut safe = Vec::new();
        let mut gone = BTreeSet::new();
        let mut mark = |path: &Path, branch: Option<&str>, reason: Reason, keep_branch: bool, removed: &mut Vec<Cleaned>| {
            if !dry_run {
                // Drive trouble: the rest waits for a later run.
                if drive_stopped().is_some() {
                    return;
                }
                if path.exists() {
                    if let Err(e) = self.remove_task_folder(repo, path, false) {
                        return on_fail(path, &e);
                    }
                }
                self.git.git(repo, &["worktree", "prune"]);
                if let Some(branch) = branch.filter(|b| *b != main && !keep_branch) {
                    self.git.git(repo, &["branch", "-D", branch]);
                }
            }
            gone.insert(path.to_path_buf());
            removed.push(Cleaned { path: path.to_path_buf(), branch: branch.map(str::to_string), reason });
        };
        for w in parse_list(&self.git.out(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default()) {
            let low = lower(&w.path);
            // Pool slots are the pool's; a locked worktree is left alone.
            if !is_sha(&w.head) || !roots.iter().any(|r| under(Path::new(&low), Path::new(r))) || name_of(&w.path).starts_with("pool-") || w.locked {
                continue;
            }
            // Without its own `.git`, git would answer for a parent checkout: such a folder is not known to be clean.
            let clean = !w.path.exists()
                || (w.path.join(".git").exists() && self.status(&w.path, &["--untracked-files=normal"]).is_some_and(|s| s.trim().is_empty()));
            if Path::new(&here).starts_with(&low) || is_busy(&w.path) || !clean {
                kept += 1;
                continue;
            }
            let run = run_task_id(&name_of(&w.path));
            let branch = w.branch.as_deref();
            let in_main = holds(&target, &w.head);
            // A code chat's folder (`kesher/…`) with no commit yet is "in" the work branch while the chat uses it.
            let chat = run.is_none() && branch.is_some_and(|b| b.starts_with("kesher/"));
            let into = if in_main { Some(target.as_str()) } else if chat { None } else { work.iter().map(String::as_str).find(|r| holds(r, &w.head)) };
            let Some(into) = into else {
                safe.push((w, run));
                continue;
            };
            let own: u64 = self.git.out(repo, &["rev-list", "--count", &format!("{into}..{}", w.head)]).map_or(1, |n| n.trim().parse().unwrap_or(0));
            let at_main = tips.contains(&w.head);
            if own == 0 && at_main && run.is_none() {
                kept += 1;
                continue;
            }
            // The branch goes only when main or a remote branch also holds its commits.
            let keep_branch = !in_main && self.git.line(repo, &["branch", "-r", "--contains", &w.head]).is_empty();
            mark(&w.path, branch, if at_main || branch.is_none() { Reason::Empty } else { Reason::Merged }, keep_branch, &mut removed);
        }
        // Duplicates: runs of one task on the very same commit; the highest try stays.
        let mut groups: BTreeMap<(String, String), Vec<&super::Listed>> = BTreeMap::new();
        for (w, run) in &safe {
            if let Some(id) = run {
                groups.entry((id.clone(), w.head.clone())).or_default().push(w);
            }
        }
        for list in groups.values_mut().filter(|l| l.len() > 1) {
            list.sort_by_key(|w| std::cmp::Reverse(name_of(&w.path).rsplit('-').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0)));
            for w in &list[1..] {
                mark(&w.path, w.branch.as_deref(), Reason::Duplicate, false, &mut removed);
            }
        }
        kept += safe.iter().filter(|(w, _)| !gone.contains(&w.path)).count();
        (removed, kept)
    }

    /// Deletes the local branches of rejected tasks whose kept days are over (`deleteExpiredRejected`; the caller gives
    /// only those, and none that an open task shares). Answers each deleted branch with its commit.
    pub fn delete_rejected(&self, repo: &Path, rejected: &[Rejected], before: &dyn Fn(&Rejected, &str)) -> Vec<(String, String)> {
        let lanes = ["agy/", "ocgo/", "gcli/", "claude/", "codex/", "gem/", "task/", "kesher/"];
        let on = self.git.line(repo, &["symbolic-ref", "-q", "HEAD"]);
        let on = on.strip_prefix("refs/heads/").unwrap_or(&on);
        let list = parse_list(&self.git.out(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default());
        let mut out = Vec::new();
        for r in rejected {
            let branch = r.branch.as_str();
            if !lanes.iter().any(|l| branch.starts_with(l)) || !valid_branch(branch) || !valid_rev(branch) || branch == on {
                continue;
            }
            let commit = self.git.line(repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{branch}")]);
            // A worktree that has it checked out must be clean (git itself refuses to delete a checked-out branch).
            let dirty = list.iter().filter(|w| w.branch.as_deref() == Some(branch)).any(|w| self.status(&w.path, &["--untracked-files=normal"]).is_none_or(|s| !s.trim().is_empty()));
            if !is_sha(&commit) || dirty {
                continue;
            }
            before(r, &commit);
            if self.git.git(repo, &["branch", "-D", branch]).ok() {
                out.push((branch.to_string(), commit));
            }
        }
        out
    }
}

/// The names in a folder; empty when it cannot be read.
fn names(dir: &Path) -> Vec<String> {
    let mut list: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    list.sort();
    list
}
