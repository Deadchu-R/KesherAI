//! The host of [`crate::claim_list`] (UA-03): git on the inbox's project, the claim branch and who is asking. A push goes
//! only to the inbox branch, never by force.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::shared::{project, run_git, settings, word};
use super::{now_ms, AppPort};
use crate::claim_list::{ClaimList, Deps};
use crate::hash::sha256;
use crate::tasks::worktree::finish::push_allowed;
use crate::tasks::worktree::{Git, AUTHOR, GIT_LIMIT};

/// Who holds this computer's claims: the app's own name for itself (`pc-…` of the host name and the queue file), so that
/// a claim taken by the app is still this computer's after the switch.
pub fn holder_of(hostname: &str, data: &Path) -> String {
    let file = data.join("task-inbox.json");
    format!("pc-{}", &sha256(format!("{hostname}\n{}", file.display()).as_bytes())[..8])
}

pub struct ClaimHost {
    app: Arc<dyn AppPort>,
    git: Arc<dyn Git + Send + Sync>,
    holder: String,
}

impl ClaimHost {
    fn inbox_branch(&self) -> String {
        Some(word(&settings(self.app.as_ref()), "branch")).filter(|b| !b.is_empty()).unwrap_or("kesher-inbox").to_string()
    }
}

impl Deps for ClaimHost {
    fn git(&self, cwd: &Path, args: &[&str]) -> (i32, String) {
        run_git(self.git.as_ref(), cwd, args, GIT_LIMIT)
    }

    fn repo(&self) -> PathBuf {
        // A folder that is not there: git fails, and nothing is claimed in whatever folder kesherd started in.
        project(&settings(self.app.as_ref())).unwrap_or_else(|| PathBuf::from("no-project-chosen"))
    }

    fn branch(&self) -> String {
        self.inbox_branch()
    }

    /// `pushInboxHead`: only an inbox branch.
    fn push(&self, worktree: &Path, branch: &str) -> Result<(), String> {
        if branch.contains('/') || !push_allowed(branch, branch) {
            return Err(format!("Not an inbox branch; refused: {}", branch.chars().take(80).collect::<String>()));
        }
        let (code, out) = self.git(worktree, &["push", "--no-verify", "origin", &format!("HEAD:refs/heads/{branch}")]);
        if code == 0 { Ok(()) } else { Err(format!("git push failed: {}", out.chars().take(300).collect::<String>())) }
    }

    fn author(&self) -> Vec<String> {
        AUTHOR.iter().map(|s| (*s).to_string()).collect()
    }

    fn holder(&self) -> String {
        self.holder.clone()
    }

    fn now_ms(&self) -> f64 {
        now_ms()
    }
}

/// The claim list of the inbox's project; `holder` from [`holder_of`].
pub fn claim_list(app: Arc<dyn AppPort>, git: Arc<dyn Git + Send + Sync>, holder: String) -> ClaimList<ClaimHost> {
    ClaimList::new(ClaimHost { app, git, holder })
}

#[cfg(test)]
mod tests {
    use super::super::fakes;
    use super::super::shared::AppGit;
    use super::*;
    use crate::claim_list::{Answer, Info};

    #[test]
    fn a_claim_is_pushed_to_the_inbox_branch_and_holds_others_off() {
        let root = fakes::temp("claims");
        let (work, origin) = fakes::project(&root, &[("claims/.keep", "")]);
        fakes::git(&work, &["push", "--quiet", "origin", "main:kesher-inbox"]);
        let app = fakes::App::with(&fakes::copy_for(&work, ""));
        let make = |holder: &str| claim_list(app.clone(), Arc::new(AppGit(app.clone())), holder.to_string());
        let (mine, other) = (make(&holder_of("desk", &root)), make("cloud-1"));
        assert_eq!(mine.claim("t26", Info::default()).unwrap(), Answer::Ok);
        assert_eq!(other.claim("t26", Info::default()).unwrap(), Answer::Taken { by: mine.holder(), item: "t26".into(), state: "held".into(), branch: None });
        assert!(fakes::git(&origin, &["ls-tree", "--name-only", "kesher-inbox", "claims/"]).contains("t26"));
        assert_eq!(fakes::git(&origin, &["ls-tree", "--name-only", "main", "claims/"]), "claims/.keep");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_push_to_main_or_a_work_branch_is_refused() {
        let app = fakes::App::with("{}");
        let host = ClaimHost { app: app.clone(), git: Arc::new(AppGit(app.clone())), holder: "pc-1".into() };
        for branch in ["main", "master", "release", "agy/x", "-f", "a b"] {
            assert!(host.push(Path::new("."), branch).unwrap_err().starts_with("Not an inbox branch"), "{branch}");
        }
        assert_eq!(host.repo(), PathBuf::from("no-project-chosen"));
        assert!(holder_of("desk", Path::new("d")).starts_with("pc-") && holder_of("desk", Path::new("d")).len() == 11);
    }
}
