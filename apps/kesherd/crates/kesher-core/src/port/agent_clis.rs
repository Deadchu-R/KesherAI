//! `GET /api/pc/agent-clis` (K85): which of the terminal page's coding tools are on the `PATH`, without starting `where`
//! or `which` once for each. The names are fixed here and nothing comes from the request; no program is run. The `PATH`
//! is the one kesherd got from the app that started it.

use std::ffi::OsStr;
use std::path::PathBuf;

use crate::api::{Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/pc/agent-clis",
    handle: |_, _| {
        let Some(on_path) = on_path() else { return Response::declined() };
        Response::ok(&Json::Obj(["agy", "claude", "freebuff", "npm"].iter().map(|name| (name.to_string(), Json::Bool(on_path(name)))).collect()))
    },
}];

/// Whether a program of a name is on this computer's `PATH`; `None` with no `PATH`.
pub(super) fn on_path() -> Option<impl Fn(&str) -> bool> {
    let path = std::env::var_os("PATH")?;
    let folders: Vec<PathBuf> = std::env::split_paths(&path).collect();
    let endings = endings(cfg!(windows).then(|| std::env::var_os("PATHEXT")).flatten().as_deref());
    Some(move |name: &str| found(&folders, &endings, name))
}

/// What may follow a program's name: nothing, and on Windows each ending of `PATHEXT` (as `where` looks).
fn endings(pathext: Option<&OsStr>) -> Vec<String> {
    let mut out = vec![String::new()];
    out.extend(pathext.and_then(OsStr::to_str).unwrap_or_default().split(';').filter(|e| !e.is_empty()).map(str::to_string));
    out
}

fn found(folders: &[PathBuf], endings: &[String], name: &str) -> bool {
    folders.iter().filter(|f| f.is_absolute()).any(|folder| endings.iter().any(|end| runnable(&folder.join(format!("{name}{end}")))))
}

#[cfg(unix)]
fn runnable(file: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(file).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn runnable(file: &std::path::Path) -> bool {
    file.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_is_found_by_its_name_and_on_windows_by_its_ending() {
        assert_eq!(endings(Some(OsStr::new(".EXE;.CMD;"))), ["", ".EXE", ".CMD"]);
        let folder = std::env::temp_dir().join(format!("kesher-clis-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("claude")).unwrap();
        std::fs::write(folder.join("npm.CMD"), "x").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(folder.join("npm.CMD"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let folders = [folder.clone()];
        assert!(found(&folders, &endings(Some(OsStr::new(".CMD"))), "npm"));
        assert!(!found(&folders, &endings(None), "npm"));
        // A folder of that name is not the program.
        assert!(!found(&folders, &endings(None), "claude"));
        std::fs::remove_dir_all(folder).unwrap();
    }
}
