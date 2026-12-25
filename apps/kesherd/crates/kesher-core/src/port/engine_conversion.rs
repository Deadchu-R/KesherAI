//! What is left of K71 that kesherd can answer without the app's state, as `routes/engine-conversion.ts` and the dotnet
//! check of `routes/lsp.ts` answer it. Change both sides together.
//!
//! - `GET /api/lsp/dotnet`: the `dotnet` half of `GET /api/lsp/csharp` (`{dotnet, sdks}`); the app adds what only it knows
//!   (`installed`, the active project, whether it has a solution). Same argv (`--list-sdks`), same environment
//!   (`DOTNET_CLI_TELEMETRY_OPTOUT=1`), same 20 s limit, same last 4000 characters of output. Nothing is installed: the
//!   install (`POST /api/lsp/csharp/install`) stays in the app.
//! - `POST /api/engine-plugins/converted/revert` (`{engine, project}`): "Revert to none". The app has already found the
//!   project among those on this computer and checked that Unreal is closed, and names the project in `x-kesher-folder`;
//!   kesherd reads the marker and removes the plugin folder. Same statuses and bodies as the app: 400 for an unknown
//!   engine, 404 when no AI-converted copy is installed, 200 `{reverted: true}`. Whatever the app decides itself (403,
//!   409) it never asks kesherd for. Anything unusual (no folder, a link in place of the plugin folder, a failed
//!   removal whose text would differ) declines, and the app does the request.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::api::{Host, Json, Request, Response};
use crate::engines::run::run;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/lsp/dotnet", handle: |_, _| dotnet_reply(&mut dotnet_command()) },
    Route { method: "POST", pattern: "/api/engine-plugins/converted/revert", handle: revert },
];

/// How long `dotnet --list-sdks` may take (lsp.ts: `dotnet(["--list-sdks"], 20_000)`).
const DOTNET_LIMIT: Duration = Duration::from_secs(20);
/// The most characters of output kept (lsp.ts: `out.slice(-4000)`).
const OUT_TAIL: usize = 4000;
/// The most SDK lines answered.
const MAX_SDKS: usize = 6;
/// The file beside an installed copy that says it is an AI-converted one (engine-conversion.ts `MARKER_FILE`).
const MARKER_FILE: &str = ".kesher-converted.json";

/// The command of the check: no shell, no window, no telemetry.
fn dotnet_command() -> Command {
    let mut command = Command::new("dotnet");
    command.arg("--list-sdks").env("DOTNET_CLI_TELEMETRY_OPTOUT", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// The last `max` characters of `text`.
fn tail(text: &str, max: usize) -> &str {
    let skip = text.chars().count().saturating_sub(max);
    text.char_indices().nth(skip).map_or("", |(at, _)| &text[at..])
}

/// Whether the text holds `digits.digits` (the app's `/\d+\.\d+/`).
fn has_version(text: &str) -> bool {
    text.as_bytes().windows(3).any(|w| w[1] == b'.' && w[0].is_ascii_digit() && w[2].is_ascii_digit())
}

/// Runs the check and answers `{dotnet, sdks}`. A program that cannot start, or ends with anything but 0, is "no .NET"
/// (the app's `code -1`); only a clean end lists the SDKs.
fn dotnet_reply(command: &mut Command) -> Response {
    let (code, out) = match run(command, Some(DOTNET_LIMIT), &AtomicBool::new(false), &mut |_| {}) {
        Ok(ended) => (ended.code.unwrap_or(-1), format!("{}{}", ended.stdout, ended.stderr)),
        Err(why) => (-1, why),
    };
    let out = tail(&out, OUT_TAIL);
    let clean = code == 0;
    let sdks: Vec<Json> = if clean { out.trim().lines().take(MAX_SDKS).map(Json::text).collect() } else { Vec::new() };
    Response::ok(&Json::Obj(vec![("dotnet".into(), Json::Bool(clean && has_version(out))), ("sdks".into(), Json::Arr(sdks))]))
}

/// The folder of the engine's plugin inside a project (engine-conversion.ts `pluginFolder`); `None` for another engine.
fn plugin_folder(engine: &str, project: &Path) -> Option<PathBuf> {
    match engine {
        "unity" => Some(project.join("Packages").join("com.kesherai.bridge")),
        "unreal" => Some(project.join("Plugins").join("KesherAIBridge")),
        _ => None,
    }
}

/// Whether the folder holds a marker the app would accept: JSON (a BOM is skipped) with a string `taskId` and `version`.
fn has_marker(folder: &Path) -> bool {
    let Ok(text) = fs::read_to_string(folder.join(MARKER_FILE)) else { return false };
    Json::parse(text.trim_start_matches('\u{feff}')).is_some_and(|m| m.get("taskId").and_then(Json::as_str).is_some() && m.get("version").and_then(Json::as_str).is_some())
}

/// "Revert to none". `None` means "decline": the app does it.
fn revert_in(engine: &str, project: &Path) -> Option<Response> {
    let Some(folder) = plugin_folder(engine, project) else { return Some(Response::error(400, "Choose Unity or Unreal.")) };
    // A link is not followed and not removed here: the app's own removal decides what that means.
    match fs::symlink_metadata(&folder) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
        Ok(_) => return None,
        Err(_) => return Some(Response::error(404, "There is no AI-converted copy installed in that project.")),
    }
    if !has_marker(&folder) {
        return Some(Response::error(404, "There is no AI-converted copy installed in that project."));
    }
    fs::remove_dir_all(&folder).ok()?;
    if engine == "unity" {
        // "force": a missing file is fine, anything else is left to the app.
        match fs::remove_file(project.join("Temp").join("KesherBridge.ok")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }
    }
    Some(Response::ok(&Json::Obj(vec![("reverted".into(), Json::Bool(true))])))
}

fn revert(req: &Request<'_>, _: &dyn Host) -> Response {
    let Some(body) = req.json() else { return Response::declined() };
    // The app's order: the engine is checked before the project.
    let engine = match body.get("engine").and_then(Json::as_str) {
        Some(e @ ("unity" | "unreal")) => e.to_string(),
        _ => return Response::error(400, "Choose Unity or Unreal."),
    };
    let Some(project) = super::folder(req) else { return Response::declined() };
    revert_in(&engine, &project).unwrap_or_else(Response::declined)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesherd-conv-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn installed(project: &Path, engine: &str, marker: &str) -> PathBuf {
        let folder = plugin_folder(engine, project).unwrap();
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("Plugin.cs"), "x").unwrap();
        fs::write(folder.join(MARKER_FILE), marker).unwrap();
        folder
    }

    const MARKER: &str = r#"{"taskId":"t1","version":"2020.3.48f1","sha":"abc","at":1}"#;

    #[test]
    fn the_check_runs_the_same_argv_and_environment_as_the_app() {
        let command = dotnet_command();
        assert_eq!(command.get_program(), "dotnet");
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["--list-sdks"]);
        assert!(command.get_envs().any(|(k, v)| k == "DOTNET_CLI_TELEMETRY_OPTOUT" && v == Some("1".as_ref())));
    }

    #[test]
    fn a_version_needs_digits_around_a_dot() {
        assert!(has_version("8.0.100 [C:\\dotnet]"));
        assert!(!has_version("no sdk 8.x"));
        assert!(!has_version(""));
    }

    #[test]
    fn the_tail_keeps_the_last_characters() {
        assert_eq!(tail("abcdef", 3), "def");
        assert_eq!(tail("ab", 3), "ab");
        assert_eq!(tail("ééé", 2), "éé");
    }

    #[cfg(unix)]
    fn script(body: &str) -> Command {
        let mut command = Command::new("sh");
        command.arg("-c").arg(body);
        command
    }

    #[cfg(unix)]
    #[test]
    fn a_clean_end_lists_at_most_six_sdks() {
        let r = dotnet_reply(&mut script("for i in 1 2 3 4 5 6 7 8; do echo \"8.0.$i [/x]\"; done"));
        assert_eq!(r.status, 200);
        assert_eq!(r.body, r#"{"dotnet":true,"sdks":["8.0.1 [/x]","8.0.2 [/x]","8.0.3 [/x]","8.0.4 [/x]","8.0.5 [/x]","8.0.6 [/x]"]}"#);
    }

    #[cfg(unix)]
    #[test]
    fn a_failure_or_a_program_that_is_missing_is_no_dotnet() {
        assert_eq!(dotnet_reply(&mut script("echo 8.0.1; exit 3")).body, r#"{"dotnet":false,"sdks":[]}"#);
        assert_eq!(dotnet_reply(&mut Command::new("/no/such/dotnet")).body, r#"{"dotnet":false,"sdks":[]}"#);
        assert_eq!(dotnet_reply(&mut script("echo none")).body, r#"{"dotnet":false,"sdks":["none"]}"#);
    }

    #[test]
    fn a_converted_copy_is_removed_with_its_unity_leftover() {
        let project = scratch("unity");
        let folder = installed(&project, "unity", MARKER);
        fs::create_dir_all(project.join("Temp")).unwrap();
        fs::write(project.join("Temp").join("KesherBridge.ok"), "").unwrap();
        let r = revert_in("unity", &project).unwrap();
        assert_eq!((r.status, r.body.as_str()), (200, r#"{"reverted":true}"#));
        assert!(!folder.exists() && !project.join("Temp").join("KesherBridge.ok").exists());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn a_marker_with_a_bom_counts_and_unreal_is_removed_too() {
        let project = scratch("unreal");
        let folder = installed(&project, "unreal", &format!("\u{feff}{MARKER}"));
        assert_eq!(revert_in("unreal", &project).unwrap().status, 200);
        assert!(!folder.exists());
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn kesherai_own_plugin_and_a_missing_one_are_never_removed() {
        let project = scratch("own");
        let folder = installed(&project, "unity", r#"{"taskId":1,"version":"x"}"#);
        for _ in 0..2 {
            let r = revert_in("unity", &project).unwrap();
            assert_eq!((r.status, r.body.as_str()), (404, r#"{"error":"There is no AI-converted copy installed in that project."}"#));
            assert!(folder.exists());
            let _ = fs::remove_file(folder.join(MARKER_FILE));
        }
        assert_eq!(revert_in("unreal", &project).unwrap().status, 404);
        let _ = fs::remove_dir_all(&project);
    }

    #[test]
    fn another_engine_is_a_400_before_the_project_is_looked_at() {
        let head = crate::protocol::parse_request(b"POST /api/engine-plugins/converted/revert HTTP/1.1\r\nContent-Length: 17").unwrap();
        let req = Request { head: &head, params: vec![], body: br#"{"engine":"godot"}"#.to_vec() };
        let r = revert(&req, &crate::api::FakeHost::default());
        assert_eq!((r.status, r.body.as_str()), (400, r#"{"error":"Choose Unity or Unreal."}"#));
        let req = Request { head: &head, params: vec![], body: br#"{"engine":"unity"}"#.to_vec() };
        assert_eq!(revert(&req, &crate::api::FakeHost::default()), Response::declined(), "no folder named: the app answers");
    }
}
