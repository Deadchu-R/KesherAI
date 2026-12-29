//! SH2.3 (part): which build folders the cleaner may offer (packages/core/src/disk-dev-projects.ts): only next to a
//! project, and never while that project has uncommitted work. A library: it deletes nothing and nothing calls it.
//! Listing a folder and asking git are the caller's ([`Probe`]).

use std::collections::HashMap;

/// What git says about a folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitState {
    Clean,
    Dirty,
    None,
    Unknown,
}

impl GitState {
    pub fn name(self) -> &'static str {
        match self {
            GitState::Clean => "clean",
            GitState::Dirty => "dirty",
            GitState::None => "none",
            GitState::Unknown => "unknown",
        }
    }
}

/// The state from a run of `git -C <dir> status --porcelain --ignore-submodules -- .`: its output, or how it failed
/// (`Ok(code)` for an exit code, `Err` for Node's name of the failure, `None` when there is neither). `outside` is
/// true only when the caller saw that there is surely no `.git` in the folder or above it.
pub fn git_state(run: Result<&str, Option<Result<i32, &str>>>, outside: bool) -> GitState {
    match run {
        Ok(out) if kesher_base::js::trim(out).is_empty() => GitState::Clean,
        Ok(_) => GitState::Dirty,
        Err(Some(Err(name))) if name.contains("MAXBUFFER") => GitState::Dirty,
        // git exits 128 for "no repository" and for errors inside one alike, so the exit code is not enough.
        Err(_) if outside => GitState::None,
        Err(_) => GitState::Unknown,
    }
}

/// How the folder is read; a folder that cannot be listed is empty, a git that cannot run is [`GitState::Unknown`].
pub trait Probe {
    fn list(&mut self, dir: &str) -> Vec<String>;
    fn git(&mut self, dir: &str) -> GitState;
}

/// One finding of the cleaner, as far as this check reads it.
pub struct Found<'a> {
    pub rule: &'a str,
    pub path: &'a str,
    /// Only advice: nothing is deleted, so nothing is checked.
    pub advice: bool,
}

/// What becomes of a finding.
#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Offered as it is (not a build folder, or advice only).
    Kept,
    /// Offered, with the project found next to it.
    Project { marker: String, git: GitState },
    /// Not offered, and the report says the project has uncommitted work.
    Dirty { project: String },
    /// Not offered: git could not tell.
    Unknown,
    /// Not offered: no project next to it.
    NoProject,
}

/// Levels above the folder where its project sits, what names it, and another name that must be there too.
fn kind(rule: &str) -> Option<(u32, &'static [&'static str], Option<&'static str>)> {
    Some(match rule {
        "unreal-intermediate" => (1, &[".uproject", ".uplugin"], None),
        "unreal-saved-junk" => (2, &[".uproject"], None),
        "node-modules" => (1, &["package.json"], None),
        "cargo-target" => (1, &["cargo.toml"], None),
        "unity-library" => (1, &["projectsettings"], Some("assets")),
        _ => return None,
    })
}

/// `checkDevArtifacts`: one verdict per finding, in order.
pub fn check(found: &[Found], windows: bool, probe: &mut dyn Probe) -> Vec<Verdict> {
    let mut lists: HashMap<String, Vec<String>> = HashMap::new();
    let mut states: HashMap<String, GitState> = HashMap::new();
    found
        .iter()
        .map(|f| {
            let Some((up, markers, also)) = kind(f.rule).filter(|_| !f.advice) else { return Verdict::Kept };
            let mut dir = f.path;
            for _ in 0..up {
                dir = dirname(dir, windows);
            }
            let names = lists.entry(dir.to_string()).or_insert_with(|| probe.list(dir).iter().map(|n| n.to_lowercase()).collect());
            let marker = names.iter().find(|n| markers.iter().any(|k| if k.starts_with('.') { n.ends_with(k) && n.len() > k.len() } else { n == k }));
            let Some(marker) = marker.filter(|_| also.is_none_or(|a| names.iter().any(|n| n == a))).cloned() else {
                return Verdict::NoProject;
            };
            match *states.entry(dir.to_string()).or_insert_with(|| probe.git(dir)) {
                GitState::Dirty => Verdict::Dirty { project: dir.to_string() },
                GitState::Unknown => Verdict::Unknown,
                git => Verdict::Project { marker, git },
            }
        })
        .collect()
}

/// Node's `path.dirname`, posix or win32.
pub fn dirname(path: &str, windows: bool) -> &str {
    let b = path.as_bytes();
    let sep = |c: u8| c == b'/' || (windows && c == b'\\');
    if b.is_empty() {
        return ".";
    }
    // Where the root ends (`None`: a relative path) and where the search for the last separator stops.
    let mut root = None;
    let mut offset = 1;
    if windows {
        offset = 0;
        if b.len() == 1 {
            return if sep(b[0]) { path } else { "." };
        }
        if sep(b[0]) {
            (root, offset) = (Some(1), 1);
            if sep(b[1]) {
                // `\\server\share`: all of it is the root.
                let skip = |from: usize, want: bool| from + b[from..].iter().take_while(|&&c| sep(c) == want).count();
                let server = skip(2, false);
                if server < b.len() && server != 2 {
                    let share = skip(server, true);
                    if share < b.len() && share != server {
                        let end = skip(share, false);
                        if end == b.len() {
                            return path;
                        }
                        if end != share {
                            (root, offset) = (Some(end + 1), end + 1);
                        }
                    }
                }
            }
        } else if b[0].is_ascii_alphabetic() && b[1] == b':' {
            let end = if b.len() > 2 && sep(b[2]) { 3 } else { 2 };
            (root, offset) = (Some(end), end);
        }
    } else if sep(b[0]) {
        root = Some(1);
    }
    let mut trailing = true;
    let mut end = None;
    for i in (offset..b.len()).rev() {
        if !sep(b[i]) {
            trailing = false;
        } else if !trailing {
            end = Some(i);
            break;
        }
    }
    match (end, root) {
        (Some(1), Some(_)) if !windows => "//",
        (Some(end), _) | (None, Some(end)) => &path[..end],
        (None, None) => ".",
    }
}
