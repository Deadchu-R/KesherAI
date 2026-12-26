//! `GET /api/updates/progress` (K42), for a copy that runs from a git checkout: the file the detached update script
//! writes, as `Updater.status()` of packages/core/src/updates.ts answers it; read-only. Change both sides together.
//! The app names the file in `x-kesher-update-status` (kesherd reads it only inside the folders the app allows) and says
//! in `x-kesher-from-source` (`1` or `0`) what its own `fromSource` is. Anything the app would answer another way is
//! declined: a missing, half-written or odd file, a packaged install (its progress lives in the app's memory).
//! `GET /api/version` is answered here only for a folder without `.git` (a packaged install); with `.git` the app asks git.
//! Left to the app: `/api/version` of a git checkout (the commit), `/api/updates` (git fetch or the release check),
//! `/api/updates/history` (the network), `/api/jobs` (live job state, D5), and quick-install, apply and every start.

use std::fs;

use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/updates/progress", handle: |req, host| progress(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/version", handle: |req, host| version(req, host).unwrap_or_else(Response::declined) },
];

/// `GET /api/version` for a copy that is not a git checkout: `Updater.version()` reads `package.json` in the app's root
/// (named in `x-kesher-root`) and falls back to the packaged version (`x-kesher-packaged-version`). A folder with `.git`
/// needs `git rev-parse`, so it is declined (kesherd starts no program).
fn version(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = super::header_path(req.head, "x-kesher-root")?;
    if root.join(".git").exists() {
        return None;
    }
    let fallback = super::header_text(req.head, "x-kesher-packaged-version").unwrap_or_else(|| "0.0.0".into());
    let found = fs::metadata(root.join("package.json")).ok().filter(|m| m.len() <= MAX_STATUS).and_then(|_| fs::read(root.join("package.json")).ok());
    let version = match found {
        None => fallback,
        Some(raw) => match Json::parse(&String::from_utf8(raw).ok()?)? {
            Json::Obj(fields) => fields.iter().find(|(k, _)| k == "version").map(|(_, v)| v)?.as_str()?.to_string(),
            _ => return None,
        },
    };
    Some(Response::ok(&Json::Obj(vec![("version".into(), Json::Str(version)), ("install".into(), Json::Str("package".into()))])))
}

/// `p.log.slice(-200)`.
const LOG_LINES: usize = 200;
/// A bigger file is left to the app.
const MAX_STATUS: u64 = 1024 * 1024;

fn progress(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let file = super::header_path(req.head, "x-kesher-update-status")?;
    let from_source = match super::header_text(req.head, "x-kesher-from-source")?.as_str() {
        "1" => true,
        "0" => false,
        _ => return None,
    };
    if fs::metadata(&file).ok()?.len() > MAX_STATUS {
        return None;
    }
    let raw = fs::read(&file).ok()?;
    shape(&String::from_utf8(raw).ok()?, from_source).map(|v| Response::ok(&v))
}

/// The app's `{ ...p, log: p.log.slice(-200), fromSource, ...(done ? { restartRequired: !fromSource } : {}) }`.
/// `None` when the app's own `try` would fail or the shape is not the plain one the script writes.
fn shape(raw: &str, from_source: bool) -> Option<Json> {
    // The app reads a half-written file a second time; a file that still does not end in `}` is its fallback.
    if !raw.trim().ends_with('}') {
        return None;
    }
    let Json::Obj(fields) = Json::parse(raw)? else { return None };
    let mut seen: Vec<&str> = Vec::new();
    for (key, value) in &fields {
        if seen.contains(&key.as_str()) || matches!(value, Json::Num(_)) {
            return None;
        }
        seen.push(key);
    }
    let get = |name: &str| fields.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    let Some(Json::Bool(running)) = get("running") else { return None };
    let Some(Json::Arr(log)) = get("log") else { return None };
    if !log.iter().all(|l| l.as_str().is_some()) {
        return None;
    }
    let failed = match get("error") {
        None => false,
        Some(e) => !e.as_str()?.is_empty(),
    };
    let done = !running && !failed && get("step").and_then(Json::as_str) == Some("Done");
    let kept = Json::Arr(log[log.len().saturating_sub(LOG_LINES)..].to_vec());
    let mut out: Vec<(String, Json)> = Vec::new();
    for (key, value) in &fields {
        out.push(match key.as_str() {
            "log" => (key.clone(), kept.clone()),
            "fromSource" => (key.clone(), Json::Bool(from_source)),
            // The script never writes it; the place it would keep in the app's spread is not reproduced.
            "restartRequired" => return None,
            _ => (key.clone(), value.clone()),
        });
    }
    if get("fromSource").is_none() {
        out.push(("fromSource".into(), Json::Bool(from_source)));
    }
    if done {
        out.push(("restartRequired".into(), Json::Bool(!from_source)));
    }
    Some(Json::Obj(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(raw: &str, from_source: bool) -> Option<String> {
        shape(raw, from_source).map(|v| v.write())
    }

    #[test]
    fn a_finished_update_asks_for_a_restart_unless_it_runs_from_source() {
        let raw = r#"{"running":false,"step":"Done","log":["a","b"]}"#;
        assert_eq!(said(raw, false).unwrap(), r#"{"running":false,"step":"Done","log":["a","b"],"fromSource":false,"restartRequired":true}"#);
        assert_eq!(said(raw, true).unwrap(), r#"{"running":false,"step":"Done","log":["a","b"],"fromSource":true,"restartRequired":false}"#);
    }

    #[test]
    fn a_running_or_failed_update_has_no_restart_flag_and_the_log_keeps_its_last_200() {
        let log: Vec<String> = (0..250).map(|n| format!("\"l{n}\"")).collect();
        let raw = format!(r#"{{"running":true,"step":"Done","log":[{}]}}"#, log.join(","));
        let out = Json::parse(&said(&raw, true).unwrap()).unwrap();
        let Some(Json::Arr(kept)) = out.get("log") else { panic!("log") };
        assert!(kept.len() == 200 && kept[0].as_str() == Some("l50") && out.get("restartRequired").is_none());
        assert!(said(r#"{"running":false,"step":"Done","error":"x","log":[]}"#, false).unwrap().find("restartRequired").is_none());
        assert!(said(r#"{"running":false,"step":"Done","error":"","log":[]}"#, false).unwrap().ends_with(r#""restartRequired":true}"#));
    }

    #[test]
    fn an_odd_file_is_the_apps_to_answer() {
        for odd in [r#"{"running":false,"step":"Done","log":[]"#, "[]", r#"{"running":false}"#, r#"{"running":"no","log":[]}"#, r#"{"running":false,"log":[1]}"#, r#"{"running":false,"log":[],"log":[]}"#, r#"{"running":false,"log":[],"n":1}"#] {
            assert!(said(odd, false).is_none(), "{odd}");
        }
    }

    #[test]
    fn the_version_of_a_package_install_is_read_from_package_json() {
        let dir = std::env::temp_dir().join(format!("kesher-updver-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let enc = |s: &str| -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect() };
        let ask = |extra: &str| {
            let head = crate::protocol::parse_request(format!("GET /api/version HTTP/1.1\r\nx-kesher-root: {}\r\n{extra}", enc(&dir.to_string_lossy())).as_bytes()).unwrap();
            let req = Request { head: &head, params: Vec::new(), body: Vec::new() };
            version(&req, &crate::api::FakeHost::default()).map(|r| r.body)
        };
        assert_eq!(ask("x-kesher-packaged-version: 1.2.3").unwrap(), r#"{"version":"1.2.3","install":"package"}"#);
        assert_eq!(ask("").unwrap(), r#"{"version":"0.0.0","install":"package"}"#);
        fs::write(dir.join("package.json"), r#"{"name":"x","version":"0.6.690"}"#).unwrap();
        assert_eq!(ask("x-kesher-packaged-version: 1.2.3").unwrap(), r#"{"version":"0.6.690","install":"package"}"#);
        fs::write(dir.join("package.json"), r#"{"name":"x"}"#).unwrap();
        assert!(ask("").is_none());
        fs::create_dir_all(dir.join(".git")).unwrap();
        assert!(ask("").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_route_reads_the_named_file() {
        let dir = std::env::temp_dir().join(format!("kesher-updprog-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("status.json");
        fs::write(&file, r#"{"running":false,"step":"Done","log":["x"],"finishedAt":"t"}"#).unwrap();
        let ask = |path: &std::path::Path, source: &str| {
            let enc: String = path.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
            let head = crate::protocol::parse_request(format!("GET /api/updates/progress HTTP/1.1\r\nx-kesher-update-status: {enc}\r\nx-kesher-from-source: {source}").as_bytes()).unwrap();
            let req = Request { head: &head, params: Vec::new(), body: Vec::new() };
            progress(&req, &crate::api::FakeHost::default()).map(|r| r.body)
        };
        assert_eq!(ask(&file, "0").unwrap(), r#"{"running":false,"step":"Done","log":["x"],"finishedAt":"t","fromSource":false,"restartRequired":true}"#);
        assert!(ask(&dir.join("gone.json"), "0").is_none() && ask(&file, "2").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
