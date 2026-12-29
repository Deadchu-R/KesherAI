//! The earlier tries of one task, as packages/core/src/task-tries.ts: change them together. When a new try starts the
//! earlier work folders go. Work that exists only in such a folder is committed to a branch first; when that save fails
//! the folder stays and only what a build makes again is removed. No branch is deleted.

use std::fs;
use std::path::{Path, PathBuf};

use super::{gitdir_of, lower, name_of, parse_list, under, Folders};

/// The lane prefixes of a task run's folder and branch (`branchFor`).
const LANES: [&str; 10] = ["agy", "ocgo", "gcli", "gcode", "gem", "claude", "codex", "local", "gemini", "helper"];

/// Whether a folder is named as a try of this task: `<lane>-<task id>-<try>`.
pub fn is_try_folder(name: &str, id: &str) -> bool {
    LANES.iter().any(|lane| {
        let rest = name.strip_prefix(lane).and_then(|r| r.strip_prefix('-')).and_then(|r| r.strip_prefix(id)).and_then(|r| r.strip_prefix('-'));
        rest.is_some_and(|tries| tries.split('-').all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())))
    })
}

/// Whether git's own records (`.git/worktrees`) name a folder that may be a try of this task. Read from the disk, so a
/// task with no earlier try costs no git run. True when the records cannot be read this way.
fn may_have_tries(repo: &Path, id: &str) -> bool {
    if !repo.join(".git").is_dir() {
        return true;
    }
    let records = repo.join(".git").join("worktrees");
    fs::read_dir(records).into_iter().flatten().flatten().any(|record| {
        let read = |file: &str| fs::read_to_string(record.path().join(file)).map(|t| t.trim().to_string()).unwrap_or_default();
        let folder = Path::new(&read("gitdir")).parent().map(name_of).unwrap_or_default();
        is_try_folder(&folder, id) || (folder.starts_with("pool-") && read("HEAD").contains(&format!("/{id}-")))
    })
}

/// A work folder of an earlier try.
#[derive(Debug, Clone, PartialEq)]
pub struct TryFolder {
    /// The folder.
    pub path: PathBuf,
    /// Its branch.
    pub branch: Option<String>,
    /// Git was told to keep it.
    pub locked: bool,
}

/// What happened to one earlier try.
#[derive(Debug, Clone, PartialEq)]
pub struct Retired {
    /// The folder.
    pub path: PathBuf,
    /// The branch its unsaved work was committed to, when it had any.
    pub saved_to: Option<String>,
    /// Why the folder stays (its build output and packages still went); `None`: it is gone.
    pub kept: Option<String>,
}

/// What [`Folders::retire_tries`] asks about a task and its folders.
pub struct Retire<'a> {
    /// The task.
    pub id: &'a str,
    /// Every task: with ids `h-x` and `h-x-2`, a folder of the longer one is not the shorter one's.
    pub other_ids: &'a [String],
    /// The ref the new try starts from.
    pub continues_from: &'a str,
    /// Something works in the folder right now: it is not touched at all.
    pub is_held: &'a dyn Fn(&Path) -> bool,
    /// Told of each removal that failed.
    pub on_fail: &'a dyn Fn(&Path, &str),
}

impl Folders<'_> {
    /// The work folders of a task's tries, wherever they are: folders named for it, and pool slots still on its branch.
    pub fn try_folders(&self, repo: &Path, id: &str, other_ids: &[String]) -> Result<Vec<TryFolder>, String> {
        if !may_have_tries(repo, id) {
            return Ok(Vec::new());
        }
        let list = self.git.out(repo, &["worktree", "list", "--porcelain"])?;
        let longer: Vec<&String> = other_ids.iter().filter(|o| *o != id && o.starts_with(&format!("{id}-"))).collect();
        let roots: Vec<String> = self.dirs(repo).iter().map(|d| lower(d)).collect();
        let on_its_branch = |branch: &str| LANES.iter().any(|l| branch.strip_prefix(l).and_then(|r| r.strip_prefix('/')).is_some_and(|r| r.starts_with(&format!("{id}-"))));
        Ok(parse_list(&list)
            .into_iter()
            .filter(|w| {
                let name = name_of(&w.path);
                let named = is_try_folder(&name, id) && !longer.iter().any(|o| is_try_folder(&name, o));
                let pool = name.strip_prefix("pool-").and_then(|r| r.rsplit_once('-')).is_some_and(|(lane, n)| !lane.is_empty() && n.parse::<u32>().is_ok());
                let slot = pool
                    && w.branch.as_deref().is_some_and(|b| on_its_branch(b) && !longer.iter().any(|o| b.contains(&format!("/{o}-"))))
                    && roots.iter().any(|r| under(Path::new(&lower(&w.path)), Path::new(r)));
                named || slot
            })
            .map(|w| TryFolder { path: w.path, branch: w.branch, locked: w.locked })
            .collect())
    }

    /// The changes of a checkout, without lines that are only deletions (a half-removed folder holds nothing).
    fn try_changes(&self, path: &Path) -> Result<bool, String> {
        let out = self.git.out(path, &["-c", "core.longpaths=true", "status", "--porcelain", "--untracked-files=normal"])?;
        Ok(out.lines().any(|l| !l.trim().is_empty() && !l.starts_with(" D ") && !l.starts_with("D  ")))
    }

    fn free_branch(&self, path: &Path, wanted: &str) -> Result<String, String> {
        (1..=20)
            .map(|n| if n == 1 { wanted.to_string() } else { format!("{wanted}-{n}") })
            .find(|name| !self.git.git(path, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{name}")]).ok())
            .ok_or_else(|| "no free branch name to save the work to".to_string())
    }

    /// Makes sure everything in a checkout is also on a branch (`saveTryWork`): uncommitted files are committed, and a
    /// HEAD no ref holds gets a branch. Fails when that cannot be done in full. Answers the branch saved to.
    pub fn save_try_work(&self, t: &TryFolder, continues_from: &str) -> Result<Option<String>, String> {
        // A repository inside the checkout would be committed as a mere pointer: its files would be lost.
        let untracked = self.git.out(&t.path, &["ls-files", "-z", "--others", "--exclude-standard", "--directory"])?;
        if untracked.split('\0').filter(|e| e.ends_with('/')).any(|d| t.path.join(d).join(".git").exists()) {
            return Err("it holds a git repository of its own".to_string());
        }
        let wanted = format!("{}-saved", t.branch.clone().unwrap_or_else(|| format!("kesher/{}", name_of(&t.path))));
        if self.try_changes(&t.path)? {
            let branch = match &t.branch {
                Some(b) if continues_from == format!("refs/heads/{b}") => b.clone(),
                _ => {
                    let branch = self.free_branch(&t.path, &wanted)?;
                    self.git.out(&t.path, &["checkout", "--quiet", "-b", &branch])?;
                    branch
                }
            };
            self.git.out(&t.path, &["-c", "core.longpaths=true", "add", "-A"])?;
            let message = format!("wip: unsaved work of {}, saved before the folder was removed", name_of(&t.path));
            let author = ["-c", "user.name=KesherAI", "-c", "user.email=kesherai@noreply.invalid", "-c", "commit.gpgsign=false", "-c", "core.longpaths=true"];
            self.git.out(&t.path, &[&author[..], &["commit", "--quiet", "--no-verify", "-m", &message]].concat())?;
            if self.try_changes(&t.path)? {
                return Err("some changes could not be committed".to_string());
            }
            return Ok(Some(branch));
        }
        if !self.git.out(&t.path, &["for-each-ref", "--count=1", "--contains", "HEAD", "refs/heads", "refs/remotes"])?.trim().is_empty() {
            return Ok(None);
        }
        let branch = self.free_branch(&t.path, &wanted)?;
        self.git.out(&t.path, &["branch", &branch, "HEAD"])?;
        Ok(Some(branch))
    }

    /// Removes the work folders of a task's earlier tries, before its new try gets one (`retireTries`).
    ///
    /// # Errors
    /// Git could not list the worktrees: nothing was touched.
    pub fn retire_tries(&self, repo: &Path, o: &Retire<'_>) -> Result<Vec<Retired>, String> {
        let mut out = Vec::new();
        let cwd = std::env::current_dir().map(|c| lower(&c)).unwrap_or_default();
        for t in self.try_folders(repo, o.id, o.other_ids)? {
            // Without its own `.git` git would answer for a parent checkout: the sweep's matter.
            if t.locked || (o.is_held)(&t.path) || gitdir_of(&t.path).is_none() || Path::new(&cwd).starts_with(lower(&t.path)) {
                continue;
            }
            // Build output and packages first: most of the size, and never part of the saved work.
            self.drop_outputs(repo, &t.path, o.on_fail);
            self.drop_deps(repo, &t.path, o.on_fail);
            out.push(match self.save_try_work(&t, o.continues_from) {
                Ok(saved_to) => Retired { kept: self.remove_worktree(repo, &t.path, false).err(), path: t.path, saved_to },
                Err(why) => Retired { kept: Some(format!("its work could not be saved ({})", super::cut(&why, 200))), path: t.path, saved_to: None },
            });
        }
        Ok(out)
    }
}
