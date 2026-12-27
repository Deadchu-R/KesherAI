//! `POST /api/engine-plugins/converted/revert`, `GET /api/lsp/dotnet` and `POST /api/lsp/csharp/install` (K71), as `revertConvertedCopy` of
//! packages/core/src/engine-conversion.ts and the `dotnet --list-sdks` check of packages/core/src/routes/lsp.ts do them.
//! Change both sides together. The app has already checked the caller, that the project is one it found and that Unreal is
//! closed; it names the project in `x-kesher-folder` and the engine in the body. Only a 200 is an answer: "no converted
//! copy here", a link in the way or any odd request is left to the app. Installing the .NET SDK or csharp-ls stays there (D5).

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/engine-plugins/converted/revert", handle: |req, host| revert(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/lsp/dotnet", handle: |_, _| dotnet_check("dotnet", CHECK_TIME) },
    // Fixed command line, nothing from the request; asked only for a request of this computer (the app's `isLocalRequest`).
    Route { method: "POST", pattern: "/api/lsp/csharp/install", handle: |req, _| if req.head.header("x-kesher-local") == Some("1") { install("dotnet") } else { Response::declined() } },
];

/// The file beside an installed AI-converted copy (`MARKER_FILE` of engine-conversion.ts).
const MARKER_FILE: &str = ".kesher-converted.json";
/// How long `dotnet --list-sdks` may take (the app's 20 s).
const CHECK_TIME: Duration = Duration::from_secs(20);
/// Installing may download.
const INSTALL_TIME: Duration = Duration::from_secs(600);
/// How much of a program's output is kept: the end of it.
const KEEP_CHARS: usize = 4000;

/// Where an engine's plugin lives inside a project (`pluginFolder`).
fn plugin_folder(engine: &str, project: &Path) -> Option<PathBuf> {
    match engine {
        "unity" => Some(project.join("Packages").join("com.kesherai.bridge")),
        "unreal" => Some(project.join("Plugins").join("KesherAIBridge")),
        _ => None,
    }
}

/// Whether the folder holds a readable marker with a `taskId` and a `version` (`readConvertedMarker`).
fn has_marker(folder: &Path) -> bool {
    let Ok(text) = fs::read_to_string(folder.join(MARKER_FILE)) else { return false };
    let Some(marker) = Json::parse(text.trim_start_matches('\u{feff}')) else { return false };
    marker.get("taskId").and_then(Json::as_str).is_some() && marker.get("version").and_then(Json::as_str).is_some()
}

/// Whether any part of `path` below `project` is a link: a link is not followed to remove what is behind it.
fn through_link(project: &Path, path: &Path) -> bool {
    let Ok(rest) = path.strip_prefix(project) else { return true };
    let mut at = project.to_path_buf();
    rest.components().any(|part| {
        at.push(part);
        fs::symlink_metadata(&at).is_ok_and(|m| m.file_type().is_symlink())
    })
}

fn revert(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let project = super::folder(req)?;
    let body = req.json()?;
    let engine = body.get("engine")?.as_str()?;
    let folder = plugin_folder(engine, &project)?;
    if through_link(&project, &folder) || !has_marker(&folder) {
        return None;
    }
    fs::remove_dir_all(&folder).ok()?;
    if engine == "unity" {
        // `rm(…, { force: true })`: a missing file is fine, any other failure is the app's to report.
        match fs::remove_file(project.join("Temp").join("KesherBridge.ok")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }
    }
    Some(Response::ok(&Json::Obj(vec![("reverted".into(), Json::Bool(true))])))
}

/// `[0-9]+\.[0-9]+` somewhere in the text.
fn has_version(text: &str) -> bool {
    let b = text.as_bytes();
    b.windows(3).any(|w| w[0].is_ascii_digit() && w[1] == b'.' && w[2].is_ascii_digit())
}

/// What a program ran by [`run_program`] ended with: its exit code (-1 for none) and the end of its output.
struct Ran {
    code: i32,
    out: String,
}

/// Runs the program with arguments (no shell, `DOTNET_CLI_TELEMETRY_OPTOUT=1` added to the environment), stdout and
/// stderr together as they arrive; killed after `limit`. A program that cannot start gives code -1 and the reason.
fn run_program(program: &str, args: &[&str], limit: Duration) -> Ran {
    let mut command = Command::new(program);
    command.args(args).env("DOTNET_CLI_TELEMETRY_OPTOUT", "1").env_remove("KESHERD_TOKEN").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => return Ran { code: -1, out: e.to_string() },
    };
    let out = Arc::new(Mutex::new(Vec::<u8>::new()));
    let readers: Vec<_> = [child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)]
        .into_iter()
        .flatten()
        .map(|mut pipe| {
            let out = Arc::clone(&out);
            std::thread::spawn(move || {
                let mut chunk = [0u8; 4096];
                while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                    if let Ok(mut all) = out.lock() {
                        all.extend_from_slice(&chunk[..n]);
                    }
                }
            })
        })
        .collect();
    let end = Instant::now() + limit;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break -1;
            }
        }
    };
    for reader in readers {
        let _ = reader.join();
    }
    let bytes = out.lock().map(|all| all.clone()).unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    let skip = text.chars().count().saturating_sub(KEEP_CHARS);
    Ran { code, out: text.chars().skip(skip).collect() }
}

/// `{dotnet, sdks}` of `GET /api/lsp/csharp`: whether `program --list-sdks` lists a version, and its first six lines.
fn dotnet_check(program: &str, limit: Duration) -> Response {
    let ran = run_program(program, &["--list-sdks"], limit);
    let listed = ran.code == 0;
    let sdks = if listed { ran.out.trim().split('\n').take(6).map(|l| Json::text(l.strip_suffix('\r').unwrap_or(l))).collect() } else { Vec::new() };
    Response::ok(&Json::Obj(vec![("dotnet".into(), Json::Bool(listed && has_version(&ran.out))), ("sdks".into(), Json::Arr(sdks))]))
}

/// `dotnet tool install --global csharp-ls`, for this user: `{ok, out}`, or 400 when the .NET SDK was not found.
fn install(program: &str) -> Response {
    let ran = run_program(program, &["tool", "install", "--global", "csharp-ls"], INSTALL_TIME);
    installed(ran.code, &ran.out)
}

fn installed(code: i32, out: &str) -> Response {
    let ok = code == 0 || out.to_lowercase().contains("already installed");
    if !ok && code == -1 {
        let body = Json::Obj(vec![("error".into(), Json::text(".NET SDK was not found. Install the .NET SDK (8 or newer) from dot.net first.")), ("out".into(), Json::text(out))]);
        return Response { status: 400, body: body.write(), file: None, bytes: None };
    }
    Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(ok)), ("out".into(), Json::text(out))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_install_already_there_counts_and_a_missing_sdk_is_told() {
        let missing = install("kesher-no-such-program-k71");
        assert_eq!(missing.status, 400);
        assert!(missing.body.contains("dot.net"));
        assert!(installed(1, "Tool 'csharp-ls' is Already Installed.").body.starts_with(r#"{"ok":true"#));
        assert!(installed(1, "boom").body.starts_with(r#"{"ok":false"#));
    }

    #[test]
    fn a_version_is_digits_a_dot_digits() {
        assert!(has_version("8.0.100 [C:\\dotnet]"));
        assert!(!has_version("no sdk 8. 0 .x"));
        assert!(!has_version(""));
    }

    #[test]
    fn engines_have_their_own_folders() {
        let project = Path::new("p");
        assert_eq!(plugin_folder("unity", project), Some(project.join("Packages").join("com.kesherai.bridge")));
        assert_eq!(plugin_folder("unreal", project), Some(project.join("Plugins").join("KesherAIBridge")));
        assert_eq!(plugin_folder("godot", project), None);
    }

    #[test]
    fn a_program_that_cannot_start_is_code_minus_one() {
        let ran = run_program("kesher-no-such-program", &["--list-sdks"], Duration::from_secs(2));
        assert_eq!(ran.code, -1);
        assert!(!ran.out.is_empty());
    }

    /// On Windows the stand-in is a batch file (the program path has a space, as on a real machine).
    #[cfg(windows)]
    fn fake_cmd(dir: &Path, lines: &[&str]) -> String {
        let path = dir.join("dotnet.cmd");
        fs::write(&path, format!("@echo off\r\n{}\r\n", lines.join("\r\n"))).unwrap();
        path.display().to_string()
    }

    #[cfg(windows)]
    #[test]
    fn the_check_runs_the_batch_program_with_the_app_argv_and_env() {
        let dir = std::env::temp_dir().join(format!("kesher dotnet fake {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let program = fake_cmd(&dir, &["echo args:%*", "echo 8.0.100 [/x]", "echo telemetry:%DOTNET_CLI_TELEMETRY_OPTOUT%", "echo line 1", "echo line 2"]);
        let answer = dotnet_check(&program, Duration::from_secs(10));
        assert_eq!(answer.status, 200);
        let body = Json::parse(&answer.body).unwrap();
        assert_eq!(body.get("dotnet"), Some(&Json::Bool(true)));
        assert!(answer.body.contains("args:--list-sdks"), "{}", answer.body);
        assert!(answer.body.contains("telemetry:1"), "{}", answer.body);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_failing_batch_program_has_no_sdks() {
        let dir = std::env::temp_dir().join(format!("kesher dotnet fail {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let failing = fake_cmd(&dir, &["echo 9.9.9", "exit /b 3"]);
        assert_eq!(dotnet_check(&failing, Duration::from_secs(10)).body, r#"{"dotnet":false,"sdks":[]}"#);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    fn fake(dir: &Path, script: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("dotnet");
        fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path.display().to_string()
    }

    #[cfg(unix)]
    #[test]
    fn the_check_runs_the_program_with_the_app_argv_and_env() {
        let dir = std::env::temp_dir().join(format!("kesher dotnet fake {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let program = fake(&dir, "echo \"args:$*\"; echo \"8.0.100 [/x]\"; echo \"telemetry:$DOTNET_CLI_TELEMETRY_OPTOUT\"; for i in 1 2 3 4 5 6 7; do echo \"line $i\"; done");
        let answer = dotnet_check(&program, Duration::from_secs(5));
        assert_eq!(answer.status, 200);
        let body = Json::parse(&answer.body).unwrap();
        assert_eq!(body.get("dotnet"), Some(&Json::Bool(true)));
        let Some(Json::Arr(sdks)) = body.get("sdks") else { panic!("sdks") };
        assert_eq!(sdks.len(), 6);
        assert!(answer.body.contains("args:--list-sdks"), "{}", answer.body);
        assert!(answer.body.contains("telemetry:1"), "{}", answer.body);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_failing_or_slow_program_has_no_sdks() {
        let dir = std::env::temp_dir().join(format!("kesher dotnet fail {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let failing = fake(&dir, "echo \"9.9.9\"; exit 3");
        assert_eq!(dotnet_check(&failing, Duration::from_secs(5)).body, r#"{"dotnet":false,"sdks":[]}"#);
        let slow = fake(&dir, "echo \"9.9.9\"; exec sleep 30");
        let started = Instant::now();
        assert_eq!(dotnet_check(&slow, Duration::from_millis(300)).body, r#"{"dotnet":false,"sdks":[]}"#);
        assert!(started.elapsed() < Duration::from_secs(10));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_marked_folder_is_removed_and_never_through_a_link() {
        let project = std::env::temp_dir().join(format!("kesher revert fixture {}", std::process::id()));
        let plugin = project.join("Packages").join("com.kesherai.bridge");
        fs::create_dir_all(&plugin).unwrap();
        fs::write(plugin.join("a.cs"), "x").unwrap();
        assert!(!has_marker(&plugin), "KesherAI's own plugin has no marker");
        fs::write(plugin.join(MARKER_FILE), "\u{feff}{\"taskId\":\"t1\",\"version\":\"2020.3.48f1\",\"sha\":\"abc\",\"at\":1}").unwrap();
        assert!(has_marker(&plugin));
        assert!(!through_link(&project, &plugin));
        fs::write(plugin.join(MARKER_FILE), "{\"taskId\":1}").unwrap();
        assert!(!has_marker(&plugin), "a marker needs a task and a version");
        let _ = fs::remove_dir_all(&project);
    }
}
