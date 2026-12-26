//! `POST /api/lsp/csharp/install` (K71): installs the C# language server for this user, `dotnet tool install --global
//! csharp-ls`. The command line is fixed here and nothing comes from the request. The app asks only for a request of
//! this computer (`x-kesher-local: 1`, set after its own `isLocalRequest`); any other asks it to answer itself. What is
//! left of K71 in the app: the check route (live state of the servers) and the plugin conversion routes.

use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::api::{Json, Response};
use crate::engines::run::run;

use super::Route;

/// The most of the output given back.
const KEEP: usize = 4000;
/// The installing may download.
const LIMIT: Duration = Duration::from_secs(600);

pub(super) static ROUTES: &[Route] = &[Route {
    method: "POST",
    pattern: "/api/lsp/csharp/install",
    handle: |req, _| {
        if req.head.header("x-kesher-local") != Some("1") {
            return Response::declined();
        }
        let (code, out) = dotnet("dotnet", &["tool", "install", "--global", "csharp-ls"]);
        answer(code, &out)
    },
}];

/// Runs `program` with arguments (no shell) and the telemetry switch: its exit code (-1 when it could not start) and the
/// last of its output.
fn dotnet(program: &str, args: &[&str]) -> (i32, String) {
    let mut command = Command::new(program);
    command.args(args).env("DOTNET_CLI_TELEMETRY_OPTOUT", "1");
    match run(&mut command, Some(LIMIT), &AtomicBool::new(false), &mut |_| {}) {
        Ok(ended) => {
            let all = format!("{}{}", ended.stdout, ended.stderr);
            let from = all.char_indices().rev().nth(KEEP - 1).map_or(0, |(i, _)| i);
            (ended.code.unwrap_or(-1), all[from..].to_string())
        }
        Err(e) => (-1, e),
    }
}

/// The app's answer: `{ok, out}`, or 400 when the .NET SDK was not found.
fn answer(code: i32, out: &str) -> Response {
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
    fn a_missing_program_is_the_not_found_answer() {
        let (code, out) = dotnet("kesher-no-such-program-k71", &[]);
        assert_eq!(code, -1);
        let r = answer(code, &out);
        assert_eq!(r.status, 400);
        assert!(r.body.contains("dot.net"));
    }

    #[test]
    fn already_installed_counts_as_done_and_failure_is_not() {
        assert!(answer(1, "Tool 'csharp-ls' is Already Installed.").body.starts_with(r#"{"ok":true"#));
        assert!(answer(1, "boom").body.starts_with(r#"{"ok":false"#));
        assert_eq!(answer(0, "ok").status, 200);
    }

    /// A fake program writes its arguments and the telemetry switch, as the real one would be given them.
    #[cfg(unix)]
    #[test]
    fn the_program_gets_the_fixed_arguments_and_env() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("kesher-k71-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("fake-dotnet");
        std::fs::write(&fake, "#!/bin/sh\necho \"$@ telemetry=$DOTNET_CLI_TELEMETRY_OPTOUT\"\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (code, out) = dotnet(fake.to_str().unwrap(), &["tool", "install", "--global", "csharp-ls"]);
        assert_eq!((code, out.trim()), (0, "tool install --global csharp-ls telemetry=1"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
