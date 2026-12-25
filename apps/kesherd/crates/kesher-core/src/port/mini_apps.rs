//! `GET /api/mini-apps` and `/api/mini-apps/:id/versions` (K99), as packages/core/src/routes/mini-apps.ts answers them
//! from `mini-apps.db`; read-only. Change both sides together. The JSON store (`mini-apps.json`), a missing database,
//! an unknown app and anything unexpected are declined, so the app answers itself.

use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/mini-apps", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/mini-apps/:id/versions", handle: |req, host| versions(req, host).unwrap_or_else(Response::declined) },
];

struct App {
    id: String,
    current: i64,
    created: i64,
    updated: i64,
}

struct Version {
    version: i64,
    manifest: Json,
    created: i64,
}

fn open(host: &dyn Host) -> Option<Connection> {
    let dir = host.data_dir()?;
    if dir.join("mini-apps.json").exists() {
        return None;
    }
    let db = Connection::open_with_flags(dir.join("mini-apps.db"), OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    db.busy_timeout(Duration::from_secs(5)).ok()?;
    Some(db)
}

fn apps(db: &Connection) -> Option<Vec<App>> {
    let mut statement = db.prepare("SELECT id, current_version, created_at, updated_at FROM mini_apps ORDER BY updated_at DESC, id").ok()?;
    let rows = statement.query_map([], |r| Ok(App { id: r.get(0)?, current: r.get(1)?, created: r.get(2)?, updated: r.get(3)? })).ok()?;
    rows.collect::<Result<_, _>>().ok()
}

fn versions_of(db: &Connection, id: &str) -> Option<Vec<Version>> {
    let mut statement = db.prepare("SELECT version, manifest, created_at FROM mini_app_versions WHERE app_id = ?1 ORDER BY version").ok()?;
    let rows = statement.query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))).ok()?;
    let mut out = Vec::new();
    for row in rows {
        let (version, manifest, created) = row.ok()?;
        out.push(Version { version, manifest: Json::parse(&manifest)?, created });
    }
    Some(out)
}

/// `MINI_APP_PERMISSIONS`' place; an unknown tier is left to the app.
fn tier(permission: &str) -> Option<usize> {
    ["sandboxed", "files", "network", "system"].iter().position(|p| *p == permission)
}

fn permission(manifest: &Json) -> Option<&str> {
    manifest.get("permission").and_then(Json::as_str)
}

fn tools(manifest: &Json) -> Option<Vec<(&str, &str)>> {
    let Some(Json::Arr(tools)) = manifest.get("tools") else { return None };
    tools.iter().map(|t| Some((t.get("name")?.as_str()?, permission(t)?))).collect()
}

/// `miniAppPermissionChanges`: what `next` asks for beyond `approved`.
fn changes(approved: &Json, next: &Json) -> Option<Vec<Json>> {
    let text = |name: &str, value: &str| (name.to_string(), Json::text(value));
    let mut out = Vec::new();
    let (from, to) = (permission(approved)?, permission(next)?);
    if tier(to)? > tier(from)? {
        out.push(Json::Obj(vec![text("scope", "app"), text("from", from), text("to", to)]));
    }
    let before = tools(approved)?;
    for (name, asks) in tools(next)? {
        match before.iter().rev().find(|(n, _)| *n == name) {
            None if asks != "sandboxed" => out.push(Json::Obj(vec![text("scope", "tool"), text("name", name), text("to", asks)])),
            Some((_, was)) if tier(asks)? > tier(was)? => out.push(Json::Obj(vec![text("scope", "tool"), text("name", name), text("from", was), text("to", asks)])),
            _ => {}
        }
    }
    Some(out)
}

fn number(name: &str, n: i64) -> (String, Json) {
    (name.to_string(), Json::number(n as f64))
}

/// `miniAppView` of one row.
fn view(app: &App, versions: &[Version]) -> Option<Json> {
    let current = versions.iter().find(|v| v.version == app.current)?;
    let latest = versions.last()?;
    let mut members = vec![
        ("id".to_string(), Json::text(app.id.as_str())),
        number("currentVersion", app.current),
        number("latestVersion", latest.version),
        ("manifest".to_string(), current.manifest.clone()),
        number("createdAt", app.created),
        number("updatedAt", app.updated),
    ];
    if latest.version > app.current {
        let pending = vec![number("version", latest.version), ("changes".to_string(), Json::Arr(changes(&current.manifest, &latest.manifest)?))];
        members.push(("pending".to_string(), Json::Obj(pending)));
    }
    Some(Json::Obj(members))
}

fn list(host: &dyn Host) -> Option<Response> {
    let db = open(host)?;
    let views = apps(&db)?.iter().map(|app| view(app, &versions_of(&db, &app.id)?)).collect::<Option<Vec<_>>>()?;
    Some(Response::ok(&Json::Obj(vec![("apps".into(), Json::Arr(views))])))
}

fn versions(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let db = open(host)?;
    let app = apps(&db)?.into_iter().find(|a| Some(a.id.as_str()) == req.param("id"))?;
    let all = versions_of(&db, &app.id)?;
    let approved = &all.iter().find(|v| v.version == app.current)?.manifest;
    let rows = all
        .iter()
        .map(|v| {
            Some(Json::Obj(vec![
                number("version", v.version),
                number("createdAt", v.created),
                ("permission".to_string(), Json::text(permission(&v.manifest)?)),
                ("changes".to_string(), Json::Arr(changes(approved, &v.manifest)?)),
            ]))
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Response::ok(&Json::Obj(vec![number("currentVersion", app.current), ("versions".into(), Json::Arr(rows))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(text: &str) -> Json {
        Json::parse(text).expect("test manifest is valid JSON")
    }

    #[test]
    fn tier_known_names() {
        assert_eq!(tier("sandboxed"), Some(0));
        assert_eq!(tier("files"), Some(1));
        assert_eq!(tier("network"), Some(2));
        assert_eq!(tier("system"), Some(3));
    }

    #[test]
    fn tier_unknown_name() {
        assert_eq!(tier("admin"), None);
        assert_eq!(tier(""), None);
        assert_eq!(tier("Files"), None);
    }

    #[test]
    fn tools_with_list() {
        let m = manifest(r#"{"permission":"files","tools":[{"name":"read","permission":"files"},{"name":"net","permission":"network"}]}"#);
        assert_eq!(tools(&m), Some(vec![("read", "files"), ("net", "network")]));
    }

    #[test]
    fn tools_without_list() {
        let m = manifest(r#"{"permission":"files"}"#);
        assert_eq!(tools(&m), None);
    }

    #[test]
    fn tools_missing_permission() {
        let m = manifest(r#"{"tools":[{"name":"read"}]}"#);
        assert_eq!(tools(&m), None);
    }

    #[test]
    fn changes_app_permission_raised() {
        let approved = manifest(r#"{"permission":"sandboxed","tools":[]}"#);
        let next = manifest(r#"{"permission":"files","tools":[]}"#);
        let out = changes(&approved, &next).expect("both manifests have a permission");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].get("scope").and_then(Json::as_str), Some("app"));
        assert_eq!(out[0].get("from").and_then(Json::as_str), Some("sandboxed"));
        assert_eq!(out[0].get("to").and_then(Json::as_str), Some("files"));
    }

    #[test]
    fn changes_tool_permission_raised() {
        let approved = manifest(r#"{"permission":"files","tools":[{"name":"read","permission":"files"}]}"#);
        let next = manifest(r#"{"permission":"files","tools":[{"name":"read","permission":"network"}]}"#);
        let out = changes(&approved, &next).expect("both manifests have a permission");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].get("scope").and_then(Json::as_str), Some("tool"));
        assert_eq!(out[0].get("name").and_then(Json::as_str), Some("read"));
        assert_eq!(out[0].get("from").and_then(Json::as_str), Some("files"));
        assert_eq!(out[0].get("to").and_then(Json::as_str), Some("network"));
    }

    #[test]
    fn changes_equal_manifests() {
        let approved = manifest(r#"{"permission":"files","tools":[{"name":"read","permission":"files"}]}"#);
        let next = manifest(r#"{"permission":"files","tools":[{"name":"read","permission":"files"}]}"#);
        assert_eq!(changes(&approved, &next), Some(vec![]));
    }

    #[test]
    fn number_writes_name_and_value() {
        let (name, value) = number("currentVersion", 42);
        assert_eq!(name, "currentVersion");
        assert_eq!(value.as_f64(), Some(42.0));
    }
}
