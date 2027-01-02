//! The answers of the Godot editor's routes (routes/godot.ts) and of a checkpoint's restore and diff
//! (`POST /api/games/checkpoints/:id/restore` and `GET .../:id/diff` of routes/games.ts), GE5.1: status and body as the
//! app gives them, for
//! kesherd to serve. Change it with the TypeScript. Stricter than it: a project is added only by its full path.
//! [`super::editor_host`] calls [`godot`] for the routes kesherd has; restore, diff and connect have none yet.

use std::path::Path;

use kesher_core::agent::diff::make_diff;
use kesher_core::engines::js::head;
use kesher_core::json::Value;

use super::checkpoints::Checkpoints;
use super::godot::Editor;
use super::godot_link::{picture, play_command, GodotLink, SCREENSHOT_TIMEOUT, TIMEOUT};
use super::unity_link::project_key;

/// What a route answers.
#[derive(Debug, PartialEq)]
pub enum Answer {
    /// A status and a JSON body.
    Json(u16, Value),
    /// A PNG picture.
    Png(Vec<u8>),
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, message: &str) -> Answer {
    Answer::Json(status, object(vec![("error", Value::text(message))]))
}

/// Fastify's body for a thrown error.
fn thrown(status: u16, message: &str) -> Answer {
    let name = if status == 400 { "Bad Request" } else { "Internal Server Error" };
    Answer::Json(status, object(vec![("statusCode", Value::number(f64::from(status))), ("error", Value::text(name)), ("message", Value::text(message))]))
}

/// What the Godot routes reach.
pub struct GodotHost<'a> {
    /// The link to the editor.
    pub link: &'a mut GodotLink,
    /// The editors installed here.
    pub editors: &'a [Editor],
    /// Starts a program and leaves it running ([`super::editor_start::start`]).
    pub spawn: &'a mut dyn FnMut(&Path, &[String], &Path),
    /// Whether the request is from this computer (`isLocalRequest`).
    pub local: bool,
}

/// The rest of a route that waits for the editor; it does not borrow the link.
pub type Asked = Box<dyn FnOnce() -> Answer + Send>;

fn result(answer: Result<Value, String>) -> Answer {
    answer.map_or_else(|e| error(409, &e), |v| Answer::Json(200, v))
}

/// One of the routes that ask the connected editor, with its command made; `None` for another method or path.
pub fn ask(method: &str, path: &str, body: &Value, link: &mut GodotLink) -> Option<Asked> {
    let none = Value::Obj(Vec::new());
    Some(match (method, path) {
        ("GET", "/api/godot/tree") => {
            let asked = link.ask("tree", &none, TIMEOUT);
            Box::new(move || result(asked()))
        }
        ("GET", "/api/godot/log") => {
            let asked = link.ask("log", &none, TIMEOUT);
            Box::new(move || result(asked()))
        }
        ("GET", "/api/godot/screenshot") => {
            let asked = link.ask("screenshot", &none, SCREENSHOT_TIMEOUT);
            Box::new(move || asked().and_then(|a| picture(&a)).map_or_else(|e| error(409, &e), Answer::Png))
        }
        ("POST", "/api/godot/play") => {
            let action = body.get("action").and_then(Value::as_str).unwrap_or("");
            let asked = link.ask(play_command(action), &none, TIMEOUT);
            Box::new(move || result(asked().map(|_| object(vec![("ok", Value::Bool(true))]))))
        }
        _ => return None,
    })
}

/// One of the Godot routes; `None` for another method or path. The socket is [`super::editor_upgrade`]'s.
pub fn godot(method: &str, path: &str, body: &Value, host: &mut GodotHost<'_>) -> Option<Answer> {
    if let Some(asked) = ask(method, path, body, host.link) {
        return Some(asked());
    }
    Some(match (method, path) {
        ("GET", "/api/godot") => {
            let Value::Obj(mut status) = host.link.status() else { return None };
            let editors = host.editors.iter().map(|e| object(vec![("path", Value::text(e.path.to_string_lossy())), ("csharp", Value::Bool(e.csharp)), ("version", Value::text(&e.version))]));
            status.push(("editors".to_string(), Value::Arr(editors.collect())));
            Answer::Json(200, Value::Obj(status))
        }
        ("POST", "/api/godot/connect") => {
            if !host.local {
                return Some(error(403, "Connect a project on the computer that runs KesherAI."));
            }
            let project = body.get("project").and_then(Value::as_str).unwrap_or("");
            if !Path::new(project).is_absolute() {
                return Some(thrown(400, "That folder has no project.godot."));
            }
            let csharp = body.get("csharp") == Some(&Value::Bool(true));
            match host.link.open_project(project, csharp, host.editors, host.spawn) {
                Ok(opened) => Answer::Json(200, opened),
                Err(e) => thrown(if e == "That folder has no project.godot." { 400 } else { 500 }, &e),
            }
        }
        _ => return None,
    })
}

/// A checkpoint restore. `unreal_open` is the `.uproject` of the Unreal Editor that is connected now, if one is.
pub fn restore(store: &Checkpoints<'_>, id: &str, unreal_open: Option<&str>) -> Answer {
    let Some(checkpoint) = store.get(id) else { return error(404, "No such checkpoint.") };
    let project = checkpoint.get("project").and_then(Value::as_str).unwrap_or("");
    let assets = matches!(checkpoint.get("files"), Some(Value::Arr(files)) if files.iter().any(|f| {
        let rel = f.get("rel").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
        rel.ends_with(".uasset") || rel.ends_with(".umap")
    }));
    // Unreal holds its packages while open and would save its own copy over them.
    let open_here = unreal_open.and_then(|file| Path::new(file).parent()).is_some_and(|dir| project_key(&dir.to_string_lossy()) == project_key(project));
    if assets && open_here {
        return error(409, "Close Unreal first: it keeps these assets open and would save over them.");
    }
    match store.restore(id) {
        Ok((restored, skipped, before)) => {
            let mut out = vec![("restored", Value::number(restored as f64)), ("skipped", Value::number(skipped as f64))];
            if let Some(id) = before.as_ref().and_then(|b| b.get("id")) {
                out.push(("before", id.clone()));
            }
            Answer::Json(200, object(out))
        }
        Err(e) => error(400, &e),
    }
}

/// One file of a checkpoint against the file now; `rel` is the `path` of the query.
pub fn diff(store: &Checkpoints<'_>, id: &str, rel: &str) -> Answer {
    let compared = match store.compare(id, rel) {
        Ok(compared) => compared,
        Err(e) => return error(404, &e),
    };
    let binary = compared.get("binary") == Some(&Value::Bool(true));
    // The route's own order of members: not the library's.
    let mut members: Vec<(&str, Value)> = ["rel", "binary", "sizeBefore", "sizeNow"].into_iter().filter_map(|k| Some((k, compared.get(k)?.clone()))).collect();
    if !binary {
        // From the kept file to the file now: what changed since the checkpoint.
        let text = |key: &str| compared.get(key).and_then(Value::as_str);
        let diff = make_diff(rel, text("before"), text("now").unwrap_or(""));
        members.push(("diff", Value::text(head(&diff, 200_000))));
    }
    Answer::Json(200, object(members))
}
