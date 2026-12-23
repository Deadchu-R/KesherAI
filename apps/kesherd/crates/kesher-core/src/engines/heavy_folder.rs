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

#[cfg(unix)]
fn link(to: &Path, at: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(to, at)
}

#[cfg(windows)]
fn link(to: &Path, at: &Path) -> io::Result<()> {
    if to.is_dir() {
        std::os::windows::fs::symlink_dir(to, at)
    } else {
        fs::copy(to, at).map(|_| ())
    }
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
    let mut copied = 0;
    let mut dirs = vec![from.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if meta.is_dir() {
                dirs.push(path);
                continue;
            }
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
                    let absolute = normal(&if named.is_absolute() { named.clone() } else { dir.join(&named) });
                    let inside = absolute.strip_prefix(normal(from)).ok().map(|r| to.join(r));
                    let at = if named.is_absolute() { inside.unwrap_or(absolute) } else { named };
                    link(&at, &target).map_err(fail)?;
                    copied += 1;
                }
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
                link(to, &source).map_err(fail)?;
                return Ok(None);
            };
            let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis());
            let aside = root.join(format!("{name}.moved-{now}"));
            fs::rename(&source, &aside).map_err(fail)?;
            if let Err(e) = link(to, &source) {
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
