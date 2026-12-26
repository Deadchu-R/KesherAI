//! `POST /v1/unity-changed`: when something last changed in the open Unity editor (K137, [`crate::games::unity_cli`]),
//! the same argv and answer as `UnityCli.changedAt` in `unity-cli.ts`: one `unity command kesher_changed`, never a batch
//! editor. The body is JSON, `{"folder": project}`; the answer is `{"changedAt": number}`, 0 when it cannot say.

use std::path::Path;

use crate::games::unity_cli::{run_unity, Runner, UnityCli};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-changed", accept);

const MAX_BODY: usize = 64 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, answer),
        _ => error_json(400, "a Content-Length of at most 64 KiB is required"),
    }
}

fn answer(body: &[u8], _status: &ServiceStatus) -> (u16, String) {
    let Some(request) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is not JSON")) };
    run(&request, &mut run_unity)
}

/// Does one request with `runner` standing for the CLI: the status and the body.
fn run(request: &Value, runner: &mut Runner<'_>) -> (u16, String) {
    let folder = request.get("folder").and_then(Value::as_str).unwrap_or_default();
    if folder.is_empty() || !Path::new(folder).join("ProjectSettings").is_dir() {
        return (400, error_body("folder is not a Unity project"));
    }
    let mut sleep = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));
    let mut cli = UnityCli { run: runner, sleep: &mut sleep, project: Some(folder.to_string()) };
    let at = cli.changed_at();
    (200, Value::Obj(vec![("changedAt".to_string(), Value::number(at))]).write())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::games::unity_cli::CliRun;

    fn project() -> (String, String) {
        let dir = std::env::temp_dir().join(format!("kesher-uc-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("ProjectSettings")).unwrap();
        let path = dir.to_string_lossy().into_owned();
        let escaped = path.replace('\\', "\\\\");
        (path, escaped)
    }

    fn ask(json: &str, reply: CliRun) -> (u16, String, Vec<Vec<String>>) {
        let mut seen = Vec::new();
        let (code, body) = {
            let mut fake = |args: &[String], _t: u64| {
                seen.push(args.to_vec());
                CliRun { code: reply.code, stdout: reply.stdout.clone(), stderr: String::new() }
            };
            run(&Value::parse(json).unwrap(), &mut fake)
        };
        (code, body, seen)
    }

    fn reply(code: i32, stdout: &str) -> CliRun {
        CliRun { code, stdout: stdout.to_string(), stderr: String::new() }
    }

    #[test]
    fn asks_the_open_editor_once_with_the_same_argv_as_the_app() {
        let (path, at) = project();
        let (code, body, seen) = ask(&format!(r#"{{"folder":"{at}"}}"#), reply(0, r#"{"changedAt":42}"#));
        assert_eq!((code, body.as_str()), (200, r#"{"changedAt":42}"#));
        let want: Vec<String> = ["command", "kesher_changed", "--project-path", &path, "--result-only", "--timeout", "8"].iter().map(|s| s.to_string()).collect();
        assert_eq!(seen, vec![want]);
    }

    #[test]
    fn says_zero_when_the_editor_is_closed() {
        let (_, at) = project();
        let (code, body, _) = ask(&format!(r#"{{"folder":"{at}"}}"#), reply(1, ""));
        assert_eq!((code, body.as_str()), (200, r#"{"changedAt":0}"#));
    }

    #[test]
    fn declines_a_bad_request_without_running_anything() {
        for json in [r#"{}"#, r#"{"folder":"/no/such/folder"}"#] {
            let (code, _, seen) = ask(json, reply(0, ""));
            assert_eq!(code, 400, "{json}");
            assert!(seen.is_empty());
        }
    }
}
