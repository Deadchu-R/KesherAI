//! What the commits a push would add hold, as packages/core/src/inbox-history.ts: change them together. The checks of
//! [`super::finish`] hold every such commit to the secrets scan and the path rules.

use std::path::Path;

use super::{Git, MAX_OUTPUT};
use crate::tasks::api::ScanFinding;
use crate::tasks::policy::{changes_version, scan_diff};

/// A run with more commits than this is not read one by one.
const MAX_COMMITS: usize = 500;
const SHOW: [&str; 10] = ["-c", "core.quotepath=false", "show", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-show-signature", "--src-prefix=a/", "--dst-prefix=b/"];

/// What the commits of a run hold.
#[derive(Debug, Default)]
pub struct RunHistory {
    /// Findings of the secrets and privacy scan, in the added lines and the messages.
    pub found: Vec<ScanFinding>,
    /// Every path a commit touches, also one a later commit put back.
    pub files: Vec<String>,
    /// A commit changed a package.json version field.
    pub version: bool,
}

/// The text without the `<noreply@…>` addresses of commit trailers: they are not a person's.
fn without_noreply(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.to_ascii_lowercase().find("<noreply@") {
        let end = rest[at..].find('>').filter(|end| !rest[at..at + end].contains(char::is_whitespace));
        let (keep, next) = end.map_or((at + 1, at + 1), |end| (at, at + end + 1));
        out.push_str(&rest[..keep]);
        rest = &rest[next..];
    }
    out.push_str(rest);
    out
}

/// Reads every commit a push of `head` would add on top of `base`: the ones already on `origin` (the remote base, an
/// earlier push) are left out. A merge is read for what it changes beyond the automatic merge of its parents. An error
/// means git could not say what the commits hold: nothing may be pushed.
pub fn run_history(git: &dyn Git, dir: &Path, base: &str, head: &str, username: Option<&str>, home: Option<&str>) -> Result<RunHistory, String> {
    let read = |args: &[&str]| git.out(dir, args).ok().filter(|out| out.len() < MAX_OUTPUT);
    let list = read(&["rev-list", "--parents", head, "--not", base, "--remotes=origin"]).ok_or("the run's commits could not be listed")?;
    let commits: Vec<&str> = list.lines().filter(|l| !l.trim().is_empty()).collect();
    if commits.len() > MAX_COMMITS {
        return Err(format!("the run has more than {MAX_COMMITS} commits"));
    }
    let mut done = RunHistory::default();
    let add = |done: &mut RunHistory, found: Vec<ScanFinding>| {
        for f in found {
            if !done.found.iter().any(|x| x.file == f.file && x.kind == f.kind) {
                done.found.push(f);
            }
        }
    };
    for line in commits {
        let mut ids = line.split_whitespace();
        let Some(sha) = ids.next() else { continue };
        let merge = ids.count() > 1;
        let unread = || format!("commit {} could not be read", sha.get(..12).unwrap_or(sha));
        let show = |more: &[&str]| {
            let mut args = SHOW.to_vec();
            if merge {
                args.push("--diff-merges=remerge");
            }
            args.push("--format=");
            args.extend(more);
            args.push(sha);
            read(&args).ok_or_else(unread)
        };
        let message = read(&["show", "-s", "--no-show-signature", "--format=%B", sha]).ok_or_else(unread)?;
        let names = show(&["--name-only"])?;
        let patch = show(&[])?;
        for name in names.lines().filter(|n| !n.is_empty()) {
            if !done.files.iter().any(|f| f == name) {
                done.files.push(name.to_string());
            }
        }
        add(&mut done, scan_diff(&patch, username, home));
        let said: Vec<String> = std::iter::once("+++ commit message".to_string()).chain(without_noreply(&message).split('\n').map(|l| format!("+ {l}"))).collect();
        add(&mut done, scan_diff(&said.join("\n"), username, home));
        done.version |= changes_version(&patch);
    }
    Ok(done)
}
