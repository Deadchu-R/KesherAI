//! ComfyUI's status and settings (K76), as packages/core/src/routes/comfy.ts has them: change both sides together.
//! The app owns ComfyUI's install, start and stop (they run programs), so those three stay with it. kesherd only
//! words what it is told: `GET /api/comfy` answers the view the app sends in `x-kesher-comfy-view` (percent-encoded
//! JSON), and `PUT /api/comfy` checks the body the way the app does and answers a patch of the `comfyui` settings,
//! which the app applies and saves. It reads nothing but whether `main.py` is in a folder, and starts nothing.

use std::path::Path;

use crate::api::{Json, Request, Response};
use crate::net::loopback::Loopback;

use super::settings::{body_of, object};
use super::settings_changes::members;
use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/comfy", handle: |req, _| status(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/comfy", handle: |req, _| save(req).unwrap_or_else(Response::declined) },
];

/// The header the app sends the whole view in.
const VIEW_HEADER: &str = "x-kesher-comfy-view";

/// The view's flags, then text, in the app's order (`view()` in routes/comfy.ts).
fn status(req: &Request<'_>) -> Option<Response> {
    let view = Json::parse(&header_text(req.head, VIEW_HEADER)?)?;
    let flag = |key: &str| match view.get(key) {
        Some(Json::Bool(b)) => Some(Json::Bool(*b)),
        _ => None,
    };
    let text = |key: &str| view.get(key).and_then(|v| v.as_str()).map(Json::text);
    // Only ComfyUI on this computer is named.
    Loopback::parse(view.get("url")?.as_str()?).ok()?;
    let mut out = vec![("installed".to_string(), flag("installed")?)];
    if let Some(folder) = view.get("folder") {
        out.push(("folder".into(), Json::text(folder.as_str()?)));
    }
    out.push(("managed".into(), flag("managed")?));
    out.push(("running".into(), flag("running")?));
    out.push(("url".into(), text("url")?));
    if let Some(phase) = view.get("phase") {
        out.push(("phase".into(), Json::text(phase.as_str().filter(|p| matches!(*p, "installing" | "starting" | "error"))?)));
    }
    if let Some(message) = view.get("message") {
        out.push(("message".into(), Json::text(message.as_str()?)));
    }
    let Some(Json::Arr(lines)) = view.get("log") else { return None };
    let log: Option<Vec<Json>> = lines.iter().map(|l| l.as_str().map(Json::text)).collect();
    out.push(("log".into(), Json::Arr(log?)));
    out.push(("autoStart".into(), flag("autoStart")?));
    let port = view.get("port")?.as_f64().filter(|p| p.fract() == 0.0 && (1.0..=65535.0).contains(p))?;
    out.push(("port".into(), Json::number(port)));
    out.push(("ownFolder".into(), match view.get("ownFolder")? {
        Json::Null => Json::Null,
        other => Json::text(other.as_str()?),
    }));
    Some(Response::ok(&Json::Obj(out)))
}

/// Whether a ComfyUI is in the folder: `main.py`, or `ComfyUI/main.py` in a portable copy.
fn has_comfy(folder: &str) -> bool {
    let dir = Path::new(folder);
    dir.join("main.py").exists() || dir.join("ComfyUI").join("main.py").exists()
}

/// The patch for a save, or the 400 the app would answer. `None` (left to the app) for what it reads otherwise.
fn save(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    members(&body)?;
    let mut fields: Vec<(&str, Json)> = Vec::new();
    match body.get("folder") {
        None => {}
        Some(Json::Null) => fields.push(("folder", Json::Null)),
        Some(Json::Str(folder)) if folder.is_empty() => fields.push(("folder", Json::Null)),
        Some(Json::Str(folder)) => {
            if !has_comfy(folder) {
                return Some(Response::error(400, "That folder has no ComfyUI (main.py, or ComfyUI\\main.py in a portable copy)."));
            }
            fields.push(("folder", Json::text(folder.as_str())));
        }
        Some(_) => return None,
    }
    if let Some(port) = body.get("port") {
        match port.as_f64() {
            Some(p) if p.fract() == 0.0 && (1024.0..=65535.0).contains(&p) => fields.push(("port", Json::number(p))),
            _ => return Some(Response::error(400, "Port: 1024 to 65535.")),
        }
    }
    match body.get("autoStart") {
        None => {}
        Some(v @ Json::Bool(_)) => fields.push(("autoStart", v.clone())),
        Some(_) => return None,
    }
    if fields.is_empty() {
        return None;
    }
    Some(Response::ok(&object(vec![("patch", object(vec![("comfyui", object(fields))]))])))
}

#[cfg(test)]
mod tests {
    use super::super::civitai::test_head;
    use super::*;
    use std::fs;

    fn encoded(text: &str) -> String {
        text.bytes().map(|b| format!("%{b:02X}")).collect()
    }

    fn view(json: &str) -> Response {
        let head = test_head("/api/comfy", &format!("{VIEW_HEADER}: {}\r\n", encoded(json)));
        status(&Request { head: &head, params: Vec::new(), body: Vec::new() }).unwrap_or_else(Response::declined)
    }

    fn put(body: &str) -> Response {
        let head = test_head("/api/comfy", "");
        save(&Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() }).unwrap_or_else(Response::declined)
    }

    /// A hand-made folder with (or without) a `main.py`.
    fn folder(name: &str, with: Option<&str>) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-comfy-state-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        if let Some(file) = with {
            fs::create_dir_all(dir.join(file).parent().unwrap()).unwrap();
            fs::write(dir.join(file), "").unwrap();
        }
        dir
    }

    #[test]
    fn the_status_is_the_view_the_app_gave_in_its_own_order() {
        let sent = r#"{"autoStart":true,"log":["> python","ready"],"url":"http://127.0.0.1:8188","running":true,"managed":false,"folder":"D:\\Comfy","installed":true,"message":"ok","phase":"starting","port":8188,"ownFolder":null}"#;
        let answer = view(sent);
        assert_eq!(answer.status, 200);
        assert_eq!(answer.body, r#"{"installed":true,"folder":"D:\\Comfy","managed":false,"running":true,"url":"http://127.0.0.1:8188","phase":"starting","message":"ok","log":["> python","ready"],"autoStart":true,"port":8188,"ownFolder":null}"#);
        let bare = view(r#"{"installed":false,"managed":false,"running":false,"url":"http://127.0.0.1:9000","log":[],"autoStart":false,"port":9000,"ownFolder":"C:\\own"}"#);
        assert_eq!(bare.body, r#"{"installed":false,"managed":false,"running":false,"url":"http://127.0.0.1:9000","log":[],"autoStart":false,"port":9000,"ownFolder":"C:\\own"}"#);
    }

    #[test]
    fn a_view_that_is_not_whole_or_not_local_is_left_to_the_app() {
        for bad in [
            "not json",
            r#"{"installed":true}"#,
            r#"{"installed":true,"managed":false,"running":false,"url":"http://example.com","log":[],"autoStart":false,"port":8188,"ownFolder":null}"#,
            r#"{"installed":true,"managed":false,"running":false,"url":"http://127.0.0.1:8188","log":[1],"autoStart":false,"port":8188,"ownFolder":null}"#,
            r#"{"installed":true,"managed":false,"running":false,"url":"http://127.0.0.1:8188","phase":"x","log":[],"autoStart":false,"port":8188,"ownFolder":null}"#,
        ] {
            assert_eq!(view(bad).status, 503, "{bad}");
        }
        assert_eq!(status(&Request { head: &test_head("/api/comfy", ""), params: Vec::new(), body: Vec::new() }).map(|r| r.status), None);
    }

    #[test]
    fn a_save_is_a_patch_of_what_was_asked() {
        let own = folder("plain", Some("main.py"));
        let portable = folder("portable", Some("ComfyUI/main.py"));
        let path = |p: &std::path::Path| p.to_string_lossy().replace('\\', "\\\\");
        assert_eq!(put(r#"{"port":9000,"autoStart":true}"#).body, r#"{"patch":{"comfyui":{"port":9000,"autoStart":true}}}"#);
        assert_eq!(put(&format!(r#"{{"folder":"{}"}}"#, path(&own))).body, format!(r#"{{"patch":{{"comfyui":{{"folder":"{}"}}}}}}"#, path(&own)));
        assert_eq!(put(&format!(r#"{{"folder":"{}"}}"#, path(&portable))).status, 200);
        assert_eq!(put(r#"{"folder":""}"#).body, r#"{"patch":{"comfyui":{"folder":null}}}"#);
        assert_eq!(put(r#"{"folder":null,"port":65535}"#).body, r#"{"patch":{"comfyui":{"folder":null,"port":65535}}}"#);
        let _ = (fs::remove_dir_all(own), fs::remove_dir_all(portable));
    }

    #[test]
    fn the_refusals_are_the_apps_own() {
        let empty = folder("empty", None);
        let answer = put(&format!(r#"{{"folder":"{}"}}"#, empty.to_string_lossy().replace('\\', "\\\\")));
        assert_eq!((answer.status, answer.body.as_str()), (400, r#"{"error":"That folder has no ComfyUI (main.py, or ComfyUI\\main.py in a portable copy)."}"#));
        for port in ["1023", "65536", "8188.5", r#""8188""#, "null"] {
            let answer = put(&format!(r#"{{"port":{port}}}"#));
            assert_eq!((answer.status, answer.body.as_str()), (400, r#"{"error":"Port: 1024 to 65535."}"#), "{port}");
        }
        // The folder is checked before the port.
        assert!(put(&format!(r#"{{"port":1,"folder":"{}"}}"#, empty.to_string_lossy().replace('\\', "\\\\"))).body.contains("no ComfyUI"));
        // What the app would read otherwise, or nothing to change, is left to it.
        for body in ["{}", r#"{"autoStart":1}"#, r#"{"folder":5}"#, r#"{"port":9000,"port":9001}"#, "[]"] {
            assert_eq!(put(body).status, 503, "{body}");
        }
        let _ = fs::remove_dir_all(empty);
    }
}
