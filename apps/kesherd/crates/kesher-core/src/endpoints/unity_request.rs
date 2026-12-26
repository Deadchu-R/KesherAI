//! `POST /v1/unity-request`: one KesherAI Bridge command asked of Unity (K137, [`crate::games::unity_cli`]), the same
//! argv and result as `UnityCli.request` in `unity-cli.ts`: in the open editor (`unity command`), else in a batch editor
//! (`unity run`). The body is JSON, `{"folder": project, "cmd": name, "args": {..}, "timeoutMs": number}`. The answer is
//! `{"value": result}`; a failure is a 409 with `{"error": text}`, as the app throws it. The queue's sync stays in the app.

use std::path::Path;

use crate::games::unity_cli::{run_unity, Runner, UnityCli};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-request", accept);

const MAX_BODY: usize = 4 * 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, answer),
        _ => error_json(400, "a Content-Length of at most 4 MiB is required"),
    }
}

fn answer(body: &[u8], _status: &ServiceStatus) -> (u16, String) {
    let Some(request) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is not JSON")) };
    run(&request, &mut run_unity)
}

fn name_ok(s: &str, extra: &[char]) -> bool {
    !s.starts_with('-') && !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || extra.contains(&c))
}

/// Does one request with `runner` standing for the CLI: the status and the body.
fn run(request: &Value, runner: &mut Runner<'_>) -> (u16, String) {
    let text = |k: &str| request.get(k).and_then(Value::as_str).unwrap_or_default();
    let (folder, cmd) = (text("folder"), text("cmd"));
    if folder.is_empty() || !Path::new(folder).join("ProjectSettings").is_dir() {
        return (400, error_body("folder is not a Unity project"));
    }
    if !name_ok(cmd, &[]) {
        return (400, error_body("cmd is letters, digits and _"));
    }
    let args: Vec<(&str, Value)> = match request.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Obj(members)) => members.iter().filter(|(_, v)| !matches!(v, Value::Null)).map(|(k, v)| (k.as_str(), v.clone())).collect(),
        Some(_) => return (400, error_body("args is an object")),
    };
    if args.iter().any(|(k, _)| !name_ok(k, &['-'])) {
        return (400, error_body("an argument name is letters, digits, _ and -"));
    }
    let timeout_ms = request.get("timeoutMs").and_then(Value::as_f64).filter(|t| t.is_finite() && *t > 0.0).map_or(60_000, |t| t.min(3_600_000.0) as u64);
    let mut sleep = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));
    let mut cli = UnityCli { run: runner, sleep: &mut sleep, project: Some(folder.to_string()) };
    match cli.request(cmd, &args, timeout_ms) {
        Ok(value) => (200, Value::Obj(vec![("value".to_string(), value)]).write()),
        Err(message) => (409, Value::Obj(vec![("error".to_string(), Value::text(message))]).write()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::games::unity_cli::CliRun;

    fn project() -> (String, String) {
        let dir = std::env::temp_dir().join(format!("kesher-ur-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("ProjectSettings")).unwrap();
        let path = dir.to_string_lossy().into_owned();
        let escaped = path.replace('\\', "\\\\");
        (path, escaped)
    }

    fn ask(json: &str, replies: Vec<CliRun>) -> (u16, String, Vec<Vec<String>>) {
        let mut left = replies.into_iter();
        let mut seen = Vec::new();
        let (code, body) = {
            let mut fake = |args: &[String], _t: u64| {
                seen.push(args.to_vec());
                left.next().unwrap_or_default()
            };
            run(&Value::parse(json).unwrap(), &mut fake)
        };
        (code, body, seen)
    }

    fn reply(code: i32, stdout: &str) -> CliRun {
        CliRun { code, stdout: stdout.to_string(), stderr: String::new() }
    }

    fn strings(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn asks_the_open_editor_with_the_same_argv_as_the_app() {
        let (path, at) = project();
        let json = format!(r#"{{"folder":"{at}","cmd":"compile","args":{{"a":"x","n":3,"skip":"","nope":null}},"timeoutMs":20000}}"#);
        let (code, body, seen) = ask(&json, vec![reply(0, r#"{"success":true}"#), reply(0, r#"{"ok":true}"#)]);
        assert_eq!((code, body.as_str()), (200, r#"{"value":{"ok":true}}"#));
        assert_eq!(seen[1], strings(&["command", "kesher_check", "--a", "x", "--n", "3", "--project-path", &path, "--result-only", "--timeout", "20"]));
    }

    #[test]
    fn runs_a_batch_editor_when_none_is_open_and_reports_errors_as_409() {
        let (path, at) = project();
        let json = format!(r#"{{"folder":"{at}","cmd":"list"}}"#);
        let (code, body, seen) = ask(&json, vec![reply(1, ""), reply(0, r#"{"error":"boom"}"#)]);
        assert_eq!((code, body.as_str()), (409, r#"{"error":"boom"}"#));
        assert_eq!(seen[1], strings(&["run", &path, "--command", "kesher_list", "--format", "ndjson", "--"]));
    }

    #[test]
    fn declines_a_bad_request_without_running_anything() {
        let (_, at) = project();
        for json in [
            r#"{"cmd":"list"}"#.to_string(),
            r#"{"folder":"/no/such/folder","cmd":"list"}"#.to_string(),
            format!(r#"{{"folder":"{at}","cmd":"a b"}}"#),
            format!(r#"{{"folder":"{at}","cmd":"list","args":[1]}}"#),
            format!(r#"{{"folder":"{at}","cmd":"list","args":{{"--x":1}}}}"#),
        ] {
            let (code, _, seen) = ask(&json, Vec::new());
            assert_eq!(code, 400, "{json}");
            assert!(seen.is_empty());
        }
    }
}
