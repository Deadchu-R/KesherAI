//! `POST /v1/unity-read`: Unity's read tools that need only the project's files (K139, [`crate::games::unity_read`]):
//! `unity_list_scripts`, `unity_read_script` and `unity_vfx_read`. The body is JSON, `{"tool": "list_scripts" |
//! "read_script" | "vfx_read", "project": folder, "input": the tool's input}`. The answer is `{"output": text}`; a
//! refused path is a 409 with `{"error": text}`, as the app throws it. The tools that ask the open Editor stay in the
//! app (D5).

use std::path::Path;

use crate::games::unity_read::{list_scripts, read_script, vfx_read};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-read", accept);

const MAX_BODY: usize = 1024 * 1024;
/// The longest answer of `unity_read_script` (the app's `MAX_OUT`).
const MAX_OUT: usize = 8000;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, answer),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}

fn answer(body: &[u8], _status: &ServiceStatus) -> (u16, String) {
    match std::str::from_utf8(body).ok().and_then(Value::parse) {
        Some(request) => run(&request),
        None => (400, error_body("the body is not JSON")),
    }
}

fn object(key: &str, text: String) -> String {
    Value::Obj(vec![(key.to_string(), Value::text(text))]).write()
}

fn run(request: &Value) -> (u16, String) {
    let project = request.get("project").and_then(Value::as_str).unwrap_or_default();
    if project.is_empty() {
        return (400, error_body("project is needed"));
    }
    let empty = Value::Obj(Vec::new());
    let input = request.get("input").filter(|v| matches!(v, Value::Obj(_))).unwrap_or(&empty);
    let project = Path::new(project);
    let done = match request.get("tool").and_then(Value::as_str).unwrap_or_default() {
        "list_scripts" => list_scripts(project, input),
        "read_script" => read_script(project, input, MAX_OUT),
        "vfx_read" => vfx_read(project, input),
        _ => return (400, error_body("tool is list_scripts, read_script or vfx_read")),
    };
    match done {
        Ok(output) => (200, object("output", output)),
        Err(message) => (409, object("error", message)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(json: &str) -> (u16, String) {
        run(&Value::parse(json).unwrap())
    }

    #[test]
    fn answers_the_three_tools_and_refuses_a_bad_path() {
        let dir = std::env::temp_dir().join(format!("kesher-ur-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("Assets/Scripts")).unwrap();
        std::fs::write(dir.join("Assets/Scripts/Player.cs"), "class Player {}").unwrap();
        let project = dir.to_string_lossy().replace('\\', "/");
        let with = |tool: &str, input: &str| ask(&format!(r#"{{"tool":"{tool}","project":"{project}","input":{input}}}"#));
        let (code, body) = with("list_scripts", "{}");
        assert_eq!(code, 200);
        assert!(body.contains("Assets/Scripts/Player.cs (15 bytes)"), "{body}");
        let (code, body) = with("read_script", r#"{"path":"Assets/Scripts/Player.cs"}"#);
        assert_eq!((code, body.as_str()), (200, r#"{"output":"class Player {}"}"#));
        let (code, body) = with("vfx_read", "{}");
        assert_eq!((code, body.as_str()), (200, r#"{"output":"No .vfx files under Assets/."}"#));
        let (code, body) = with("read_script", r#"{"path":"../x.cs"}"#);
        assert_eq!(code, 409, "{body}");
        assert_eq!(ask(r#"{"tool":"nope","project":"/p"}"#).0, 400);
        assert_eq!(ask(r#"{"tool":"list_scripts"}"#).0, 400);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
