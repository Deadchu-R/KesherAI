//! Moving the heavy folders to another drive (K129), as packages/core/src/heavy-folder.ts does it: copy what differs,
//! make links again, and at the next start swap the old folder for a link. Listing and closing the running programs
//! (Windows) and the background copy's progress are not ported. A Windows junction needs more than std, so there a
//! folder link is a directory symlink.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The folders that may move.
pub const HEAVY_FOLDERS: [&str; 4] = ["engines", "worker", "unreal", "outputs"];

/// The path with `.` and `..` resolved by their names, like Node's `resolve` of an absolute path.
fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Where to suggest moving to: beside the models folder, when that is not inside the data folder.
pub fn suggest_heavy_dir(models_dir: &Path, root: &Path) -> Option<PathBuf> {
    let models = normal(models_dir);
    if models.starts_with(normal(root)) {
        return None;
    }
    models.parent().map(Path::to_path_buf)
}

/// Whether `path` is a link.
pub fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

/// `old` is where the link leads now, `to` what the new link says, `at` where it is made.
#[cfg(unix)]
fn link(_old: &Path, to: &Path, at: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(to, at)
}

#[cfg(windows)]
fn link(old: &Path, to: &Path, at: &Path) -> io::Result<()> {
    if old.is_dir() {
        std::os::windows::fs::symlink_dir(to, at)
    } else if old.is_file() {
        fs::copy(old, at).map(|_| ())
    } else {
        Ok(())
    }
}

/// For a link in `dir` that reads `named`, in a folder moving from `from` to `to`: where it leads now, and what the new
/// link says. A target inside the old folder follows into the new one. A relative link stays as written, except on
/// Windows (`absolute_only`), where the app's junctions and file copies need the whole path.
fn link_target(named: &Path, dir: &Path, from: &Path, to: &Path, absolute_only: bool) -> (PathBuf, PathBuf) {
    let old = normal(&if named.is_absolute() { named.to_path_buf() } else { dir.join(named) });
    let new = if named.is_absolute() || absolute_only {
        old.strip_prefix(normal(from)).map_or_else(|_| old.clone(), |inside| to.join(inside))
    } else {
        named.to_path_buf()
    };
    (old, new)
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(_) => Ok(()),
    }
}

/// Copies what differs (by size, or a time more than 2 s apart) from `from` to `to`, and makes links inside again,
/// pointing into the new folder when they pointed into the old one. Answers how many were written.
pub fn sync_folder(from: &Path, to: &Path, stop: &dyn Fn() -> bool) -> Result<u64, String> {
    // Everything is listed before anything is written, as in the app: a `to` inside `from` is not copied into itself.
    let mut found = Vec::new();
    let mut dirs = vec![from.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if meta.is_dir() {
                dirs.push(path);
            } else {
                found.push((path, meta));
            }
        }
    }
    let mut copied = 0;
    for (path, meta) in found {
        if stop() {
            return Err("Stopped.".to_string());
        }
        let Ok(rel) = path.strip_prefix(from) else { continue };
        let target = to.join(rel);
        let fail = |e: io::Error| format!("{}: {e}", rel.display());
        let parent = |t: &Path| t.parent().map_or(Ok(()), fs::create_dir_all);
        if meta.file_type().is_symlink() {
            if !is_link(&target) {
                parent(&target).and_then(|()| remove(&target)).map_err(fail)?;
                let named = fs::read_link(&path).map_err(fail)?;
                let (old, new) = link_target(&named, path.parent().unwrap_or(from), from, to, cfg!(windows));
                link(&old, &new, &target).map_err(fail)?;
                copied += 1;
            }
            continue;
        }
        // A socket or a pipe is not copied (the app copies files and links only); opening a pipe would hang.
        if !meta.is_file() {
            continue;
        }
        let time = meta.modified().map_err(fail)?;
        let same = fs::metadata(&target).is_ok_and(|there| {
            let apart = there.modified().ok().map(|m| m.duration_since(time).unwrap_or_else(|e| e.duration()));
            there.len() == meta.len() && apart.is_some_and(|d| d <= Duration::from_secs(2))
        });
        if !same {
            parent(&target).map_err(fail)?;
            let written = fs::copy(&path, &target).map_err(fail)?;
            if written != meta.len() {
                return Err(format!("The copy of {} is not the same size.", rel.display()));
            }
            if let Ok(file) = fs::File::options().write(true).open(&target) {
                let _ = file.set_modified(time);
            }
            copied += 1;
        }
    }
    Ok(copied)
}

/// At start-up, before any engine runs: finishes the `(name, to)` folders that were copied. Answers those still
/// pending; `log` says what happened.
pub fn finish_pending(root: &Path, pending: &[(String, PathBuf)], log: &mut dyn FnMut(String)) -> Vec<(String, PathBuf)> {
    let mut left = Vec::new();
    for (name, to) in pending {
        if !HEAVY_FOLDERS.contains(&name.as_str()) {
            continue;
        }
        let source = root.join(name);
        // As Node's `resolve`: a relative folder would otherwise be copied to one place and linked to another.
        let to = &std::path::absolute(to).map_or_else(|_| to.clone(), |full| normal(&full));
        if is_link(&source) {
            continue;
        }
        let finish = || -> Result<Option<PathBuf>, String> {
            let fail = |e: io::Error| e.to_string();
            let here = fs::metadata(&source).ok();
            fs::create_dir_all(to).map_err(fail)?;
            if here.as_ref().is_some_and(fs::Metadata::is_dir) {
                sync_folder(&source, to, &|| false)?;
            }
            let Some(_) = here else {
                link(to, to, &source).map_err(fail)?;
                return Ok(None);
            };
            let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
            let aside = root.join(format!("{name}.moved-{now}"));
            fs::rename(&source, &aside).map_err(fail)?;
            if let Err(e) = link(to, to, &source) {
                fs::rename(&aside, &source).map_err(fail)?;
                return Err(e.to_string());
            }
            Ok(Some(aside))
        };
        match finish() {
            Ok(aside) => match aside.map_or(Ok(()), |a| remove(&a)) {
                Ok(()) => log(format!("Heavy folder: {name} now lives in {}.", to.display())),
                Err(e) => log(format!("Heavy folder: the old {name} could not be removed ({e}).")),
            },
            Err(e) => {
                log(format!("Heavy folder: {name} stays for now ({e})."));
                left.push((name.clone(), to.clone()));
            }
        }
    }
    left
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_lead_where_the_app_would_make_them_lead() {
        let top = std::env::temp_dir();
        let (from, to) = (top.join("data/engines"), top.join("other/engines"));
        let dir = from.join("bin");
        let relative = Path::new("../py/python");
        assert_eq!(link_target(relative, &dir, &from, &to, false), (from.join("py/python"), relative.to_path_buf()));
        assert_eq!(link_target(relative, &dir, &from, &to, true), (from.join("py/python"), to.join("py/python")));
        assert_eq!(link_target(&from.join("py"), &dir, &from, &to, false), (from.join("py"), to.join("py")));
        let outside = top.join("elsewhere");
        assert_eq!(link_target(&outside, &dir, &from, &to, true), (outside.clone(), outside));
    }
}
