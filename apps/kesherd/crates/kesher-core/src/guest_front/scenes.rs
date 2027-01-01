//! A scene together (routes/guests.ts, routes/rooms.ts) and its soft locks (routes/collab-locks.ts). The guest names an
//! engine project by its path inside the shared folder; it is checked here and the host's reader gets the real folder.

use std::fs;
use std::path::{Component, Path, PathBuf};

use kesher_base::js;

use crate::hash::sha256;
use crate::json::Value;
use crate::port::{guest_engine_projects, guest_project_folder, guest_secret, lock_command, LockStore};
use crate::protocol::form_decode;

use super::{bare, error, json, member, obj, ok, public_error, refuse_guest, s, text_of, Asked, Body, Guest, GuestFront, Host, Notice, ReadError, Reply, GUEST_ERROR};

const OUTSIDE_FOLDER: &str = "That is not inside the shared project.";
/// The label of the owner's locks, and who holds them.
const OWNER_LABEL: &str = "Owner";
const OWNER_HOLDER: &str = "owner";

/// A status and the words for it.
type Failed = (u16, &'static str);

fn failed(status: Option<u16>, message: &str, home: &str) -> Reply {
    match status {
        Some(status) => error(status, public_error(message, home)),
        None => error(500, GUEST_ERROR),
    }
}

/// The query's values, as an object; a value given twice becomes a list.
fn query(url: &str) -> Value {
    let mut out: Vec<(String, Value)> = Vec::new();
    for pair in url.split_once('?').map_or("", |(_, q)| q).split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let decode = |t: &str| form_decode(t).unwrap_or_else(|| t.to_string());
        let (key, value) = (decode(k), Value::Str(decode(v)));
        match out.iter_mut().find(|(k, _)| *k == key) {
            Some((_, old)) => *old = Value::Arr(vec![old.clone(), value]),
            None => out.push((key, value)),
        }
    }
    Value::Obj(out)
}

/// Each value is read once: one given twice is refused.
fn once(asked: &Value, keys: &[&str]) -> Result<(), Failed> {
    if keys.iter().any(|k| matches!(asked.get(k), Some(Value::Arr(_)))) {
        return Err((400, "Say each thing once."));
    }
    Ok(())
}

fn scene_shaped(engine: &str, scene: &str) -> bool {
    let (prefix, suffix) = if engine == "godot" { ("res://", ".tscn") } else { ("assets/", ".unity") };
    let low = scene.to_ascii_lowercase();
    let middle = low.strip_prefix(prefix).and_then(|r| r.strip_suffix(suffix));
    middle.is_some_and(|m| (1..=300).contains(&js::len(m))) && !scene.contains(['\0', '|'])
}

/// A guest never asks for a private file or a `..`.
fn path_private(path: &str) -> bool {
    let rel = path.strip_prefix("res://").unwrap_or(path).replace('\\', "/");
    guest_secret(&rel) || rel.split('/').any(|p| p == "..")
}

/// Whether a path, after following links, is a private file or outside the folder. A missing file is neither.
fn real_private(root: &Path, path: &str) -> bool {
    let rel = path.strip_prefix("res://").unwrap_or(path);
    let Ok(file) = fs::canonicalize(root.join(rel)) else { return false };
    let Ok(root) = fs::canonicalize(root) else { return true };
    match file.strip_prefix(root) {
        Ok(inside) => inside.to_str().is_none_or(guest_secret) || inside.components().any(|c| c == Component::ParentDir),
        Err(_) => true,
    }
}

/// One spelling of the scene, as the Scenes list writes it: `posix.normalize` without a leading `/`.
fn one_spelling(scene: &str) -> String {
    let rel = if scene.to_ascii_lowercase().starts_with("res://") { &scene[6..] } else { scene };
    let mut parts: Vec<&str> = Vec::new();
    let unified = rel.replace('\\', "/");
    for part in unified.split('/').filter(|p| !p.is_empty() && *p != ".") {
        if part == ".." {
            parts.pop();
        } else {
            parts.push(part);
        }
    }
    parts.join("/")
}

/// One scene's room key: `engine|real folder|scene`, hashed, the same for the owner's page and a guest's route.
fn room_key(raw: &str) -> String {
    let text = js::head(raw, 2000);
    let mut parts = text.splitn(4, '|');
    let canonical = match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(engine @ ("godot" | "unity")), Some(dir), Some(scene), None) if !dir.is_empty() && !scene.is_empty() => {
            let dir = dir.strip_suffix("/project.godot").or_else(|| dir.strip_suffix("\\project.godot")).unwrap_or(dir);
            let real = fs::canonicalize(dir).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| dir.to_string());
            let real = real.strip_prefix(r"\\?\").unwrap_or(&real);
            let real = if cfg!(windows) { real.to_lowercase() } else { real.to_string() };
            format!("{engine}|{real}|{scene}")
        }
        _ => text.to_string(),
    };
    sha256(canonical.as_bytes()).chars().take(32).collect()
}

/// A guest's scene, checked.
struct Scene {
    engine: &'static str,
    scene: String,
    dir: PathBuf,
    project: String,
    room: String,
}

/// A known engine, a scene of its kind that is not private, and the engine project's real folder inside the shared one.
fn scene_of(host: &dyn Host, g: &Guest, asked: &Value) -> Result<Scene, Failed> {
    once(asked, &["engine", "project", "scene"])?;
    let engine = match member(asked, "engine") {
        Some("godot") => Some("godot"),
        Some("unity") => Some("unity"),
        _ => None,
    };
    let named = text_of(asked, "scene");
    let Some(engine) = engine.filter(|e| scene_shaped(e, &named)) else { return Err((400, "Say which engine and which scene.")) };
    if path_private(&named) {
        return Err((403, OUTSIDE_FOLDER));
    }
    let Some(workspace) = host.project(&g.project_id).and_then(|p| p.workspace) else { return Err((404, "This project has no folder to share scenes from.")) };
    let dir = guest_project_folder(&workspace, &text_of(asked, "project"))?;
    let root = fs::canonicalize(&workspace).map_err(|_| (404, "The shared project's folder is not there."))?;
    let inside = fs::canonicalize(&dir).ok().and_then(|d| Some(d.strip_prefix(&root).ok()?.to_str()?.replace('\\', "/"))).ok_or((403, OUTSIDE_FOLDER))?;
    let project = if inside.is_empty() { ".".to_string() } else { inside };
    let path = one_spelling(&named);
    let scene = if engine == "godot" { format!("res://{path}") } else { path };
    if real_private(&dir, &scene) {
        return Err((403, OUTSIDE_FOLDER));
    }
    let room = room_key(&format!("{engine}|{}|{scene}", dir.display()));
    Ok(Scene { engine, scene, dir, project, room })
}

fn tab_of(body: &Value) -> String {
    text_of(body, "tab").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(40).collect()
}

/// The lock without its holder's id.
fn without_holder(lock: Value) -> Value {
    match lock {
        Value::Obj(m) => Value::Obj(m.into_iter().filter(|(k, _)| k != "holder").collect()),
        other => other,
    }
}

impl GuestFront {
    pub(super) fn scenes(&mut self, host: &mut dyn Host, a: &Asked<'_>) -> Option<Reply> {
        let guest = |run: &mut dyn FnMut(&Guest) -> Reply| a.guest.as_ref().map_or_else(refuse_guest, run);
        Some(match (a.method, a.parts.as_slice()) {
            ("GET", ["api", "guest", "scenes"]) => guest(&mut |g| self.list_scenes(host, g)),
            ("GET", ["api", "guest", "scene"]) => guest(&mut |g| read_scene(host, g, &query(a.url))),
            ("GET", ["api", "guest", "scene", "asset"]) => guest(&mut |g| read_asset(host, g, &query(a.url))),
            ("POST", ["api", "guest", "rooms", "beat"]) => guest(&mut |g| self.guest_beat(host, g, &a.body)),
            ("POST", ["api", "guest", "rooms", "leave"]) => guest(&mut |g| {
                if let Ok(sc) = scene_of(host, g, &a.body) {
                    let member = format!("{}:{}", g.id, tab_of(&a.body));
                    self.rooms.command(&obj(vec![("op", s("leave")), ("room", s(sc.room)), ("member", s(member))]), host.now());
                }
                ok(vec![("ok", Value::Bool(true))])
            }),
            ("POST", ["api", "rooms", what @ ("beat" | "edit" | "leave")]) => self.owner_room(host, what, a),
            ("GET", ["api", "guest", "locks"]) => guest(&mut |g| {
                ok(vec![("locks", locks(host, &g.project_id)), ("you", s(label(&g.name))), ("canEdit", Value::Bool(g.edit))])
            }),
            ("POST", ["api", "guest", "locks", what @ ("take" | "release")]) => guest(&mut |g| {
                if *what == "release" {
                    release(host, &g.project_id, &g.id, &a.body, false)
                } else if !g.edit {
                    error(403, "This invite can only watch.")
                } else {
                    take(host, &g.project_id, &label(&g.name), &g.id, &a.body, false)
                }
            }),
            ("GET", ["api", "projects", id, "locks"]) => known(host, id, |host| ok(vec![("locks", locks(host, id))])),
            ("POST", ["api", "projects", id, "locks", "take"]) => known(host, id, |host| take(host, id, OWNER_LABEL, OWNER_HOLDER, &a.body, true)),
            ("POST", ["api", "projects", id, "locks", "release"]) => known(host, id, |host| release(host, id, OWNER_HOLDER, &a.body, true)),
            _ => return None,
        })
    }

    /// The scenes in the project's folder, and which of them the owner has open now.
    fn list_scenes(&mut self, host: &mut dyn Host, g: &Guest) -> Reply {
        let workspace = host.project(&g.project_id).and_then(|p| p.workspace);
        let editor = host.editor(&g.id);
        let Some(workspace) = workspace else { return ok(vec![("scenes", Value::Arr(Vec::new())), ("editor", editor)]) };
        let mut found = Vec::new();
        let mut keys = Vec::new();
        for (engine, project) in guest_engine_projects(&workspace) {
            let Ok(dir) = guest_project_folder(&workspace, &project) else { continue };
            for scene in host.scene_list(engine, &dir) {
                if found.len() >= 300 || path_private(&scene) || scene.contains('|') {
                    continue;
                }
                keys.push(Value::Str(room_key(&format!("{engine}|{}|{scene}", dir.display()))));
                found.push((engine, project.clone(), scene));
            }
        }
        let open = self.rooms.command(&obj(vec![("op", s("open")), ("rooms", Value::Arr(keys))]), host.now());
        let open = match open.as_ref().and_then(|o| o.get("open")) {
            Some(Value::Arr(list)) => list.clone(),
            _ => Vec::new(),
        };
        let mut scenes: Vec<(bool, Value)> = found
            .into_iter()
            .enumerate()
            .map(|(i, (engine, project, scene))| {
                let is_open = open.get(i) == Some(&Value::Bool(true));
                (is_open, obj(vec![("engine", s(engine)), ("project", s(project)), ("scene", s(scene)), ("open", Value::Bool(is_open))]))
            })
            .collect();
        // The open ones first: where the owner is now.
        scenes.sort_by_key(|(is_open, _)| !is_open);
        ok(vec![("scenes", Value::Arr(scenes.into_iter().map(|(_, v)| v).collect())), ("editor", editor)])
    }

    fn guest_beat(&mut self, host: &mut dyn Host, g: &Guest, body: &Value) -> Reply {
        if !self.beats.allow(&g.id, 2, 1000.0, host.now()) {
            return json(429, obj(vec![("error", s("Too many beats: at most two a second.")), ("code", s("slow"))]));
        }
        let tab = tab_of(body);
        if tab.is_empty() {
            return error(400, "Say which tab.");
        }
        let sc = match scene_of(host, g, body) {
            Ok(sc) => sc,
            Err((status, message)) => return failed(Some(status), message, &host.home()),
        };
        let who = bare(&g.name);
        // Editors obey locks: an object (or a scene) someone else holds cannot be selected from here.
        let path = sc.scene.strip_prefix("res://").unwrap_or(&sc.scene);
        let key = if sc.project == "." { path.to_string() } else { format!("{}/{path}", sc.project) };
        let now = host.now();
        let mut store = LockStore::load(&host.data_dir().join("collab-locks.json"), now);
        let book = store.book(&g.project_id);
        let (mut allowed, mut refused) = (Vec::new(), Vec::new());
        if let Some(Value::Arr(asked)) = body.get("selection") {
            for id in asked.iter().filter_map(Value::as_str).take(50) {
                match book.held_by_another(&format!("{key}#{}", id.replace('#', "_")), &g.id, now) {
                    Some(held) => refused.push(obj(vec![("id", s(id)), ("heldBy", s(held))])),
                    None => allowed.push(s(id)),
                }
            }
        }
        let mut command = vec![("op", s("beat")), ("room", s(&sc.room)), ("member", s(format!("{}:{tab}", g.id))), ("name", s(who)), ("guest", s(g.role())), ("selection", Value::Arr(allowed))];
        if let Some(camera) = body.get("camera") {
            command.push(("camera", camera.clone()));
        }
        let Some(answer) = self.rooms.command(&obj(command), now) else { return error(500, GUEST_ERROR) };
        if answer.get("error").is_some() {
            return json(409, answer);
        }
        if answer.get("joined") == Some(&Value::Bool(true)) && self.entered.get(&g.id).is_none_or(|at| now - at > 600_000.0) {
            self.entered.insert(g.id.clone(), now);
            let project = host.project(&g.project_id).map_or_else(String::new, |p| p.name);
            let file = sc.scene.rsplit('/').next().unwrap_or("");
            let (he, en) = if g.edit { ("יכול לבחור", "can select") } else { ("צופה", "watching") };
            let title = host.words("KesherAI: אורח".into(), "KesherAI: a guest".into());
            let body = host.words(format!("{who} פתח איתך את הסצנה {file} בפרויקט \"{project}\" ({he})."), format!("{who} opened the scene {file} in \"{project}\" with you ({en})."));
            host.notify(Notice { title, body, tag: "busts_in_silhouette", priority: None });
        }
        let of = |k: &str| answer.get(k).cloned().unwrap_or(Value::Null);
        let mut out = vec![("others", of("others")), ("drags", of("drags"))];
        if !refused.is_empty() {
            out.push(("refused", Value::Arr(refused)));
        }
        ok(out)
    }

    /// The owner's and paired devices' own routes of the same rooms.
    fn owner_room(&mut self, host: &mut dyn Host, what: &str, a: &Asked<'_>) -> Reply {
        // A guest's key never gets here (the auth hook); refused again all the same.
        if a.guest.is_some() {
            return error(403, "Guests look and follow only.");
        }
        let body = &a.body;
        let tab = text_of(body, "tab");
        if what != "leave" && (text_of(body, "room").is_empty() || tab.is_empty()) {
            return error(400, "Say which scene and which tab.");
        }
        let device = a.device.as_ref();
        let member_id = format!("{}:{}", device.map_or("this-computer", |d| d.0.as_str()), tab_of(body));
        let mut command = match body {
            Value::Obj(m) => m.iter().filter(|(k, _)| matches!(k.as_str(), "camera" | "selection" | "since" | "ops" | "drag" | "grab" | "release")).cloned().collect(),
            _ => Vec::new(),
        };
        for (k, v) in [("op", s(what)), ("room", s(room_key(&text_of(body, "room")))), ("member", s(member_id)), ("name", s(device.map_or("This computer", |d| d.1.as_str())))] {
            command.push((k.to_string(), v));
        }
        let Some(answer) = self.rooms.command(&Value::Obj(command), host.now()) else { return error(400, "Say which scene and which tab.") };
        match what {
            "leave" => ok(vec![("ok", Value::Bool(true))]),
            "edit" => {
                let status = answer.get("status").and_then(Value::as_f64).unwrap_or(500.0) as u16;
                json(status, answer.get("body").cloned().unwrap_or(Value::Null))
            }
            _ if answer.get("error").is_some() => json(409, answer),
            _ => match answer {
                Value::Obj(m) => json(200, Value::Obj(m.into_iter().filter(|(k, _)| k != "joined").collect())),
                other => json(200, other),
            },
        }
    }
}

/// A guest's label on a lock.
fn label(name: &str) -> String {
    js::head(bare(name), 60).to_string()
}

fn known(host: &mut dyn Host, project: &str, run: impl FnOnce(&mut dyn Host) -> Reply) -> Reply {
    if host.project(project).is_none() {
        return error(404, "No such project.");
    }
    run(host)
}

fn locks(host: &mut dyn Host, project: &str) -> Value {
    let now = host.now();
    let mut store = LockStore::load(&host.data_dir().join("collab-locks.json"), now);
    Value::Arr(store.book(project).list(now).iter().map(|l| l.shown()).collect())
}

fn lock_change(host: &mut dyn Host, op: &str, project: &str, holder: &str, body: &Value, more: Vec<(&str, Value)>) -> Option<Value> {
    let now = host.now();
    let mut command = vec![("op", s(op)), ("project", s(project)), ("key", s(text_of(body, "key"))), ("holder", s(holder))];
    command.extend(more);
    lock_command(&host.data_dir(), &obj(command), &|| now)
}

fn take(host: &mut dyn Host, project: &str, owner: &str, holder: &str, body: &Value, takeover: bool) -> Reply {
    let mut more = vec![("owner", s(owner)), ("override", Value::Bool(takeover))];
    if let Some(seconds) = body.get("ttlSeconds").and_then(Value::as_f64) {
        more.push(("ttlMs", Value::number(seconds * 1000.0)));
    }
    let Some(r) = lock_change(host, "take", project, holder, body, more) else { return error(503, "The locks could not be saved.") };
    let of = |k: &str| r.get(k).cloned().unwrap_or(Value::Null);
    if r.get("ok") == Some(&Value::Bool(true)) {
        return ok(vec![("lock", without_holder(of("lock"))), ("renewed", of("renewed"))]);
    }
    match member(&r, "reason") {
        Some("taken") => {
            let message = format!("Held by {}.", member(&r, "heldBy").unwrap_or(""));
            json(409, obj(vec![("error", s(message)), ("code", s("taken")), ("heldBy", of("heldBy")), ("expiresAt", of("expiresAt"))]))
        }
        _ => error(400, member(&r, "problem").unwrap_or("")),
    }
}

fn release(host: &mut dyn Host, project: &str, holder: &str, body: &Value, takeover: bool) -> Reply {
    match lock_change(host, "release", project, holder, body, vec![("override", Value::Bool(takeover))]) {
        Some(answer) => json(200, answer),
        None => error(503, "The locks could not be saved."),
    }
}

fn read_scene(host: &mut dyn Host, g: &Guest, asked: &Value) -> Reply {
    let home = host.home();
    let sc = match scene_of(host, g, asked) {
        Ok(sc) => sc,
        Err((status, message)) => return failed(Some(status), message, &home),
    };
    match host.scene(sc.engine, &sc.dir, &sc.scene) {
        Ok(scene) => json(200, scene),
        Err(ReadError { status, message }) => failed(status, &message, &home),
    }
}

/// A model file or picture the scene shows; never a private file.
fn read_asset(host: &mut dyn Host, g: &Guest, asked: &Value) -> Reply {
    let home = host.home();
    let sc = match scene_of(host, g, asked).and_then(|sc| once(asked, &["path"]).map(|()| sc)) {
        Ok(sc) => sc,
        Err((status, message)) => return failed(Some(status), message, &home),
    };
    let path = text_of(asked, "path");
    if path_private(&path) || real_private(&sc.dir, &path) {
        return error(403, OUTSIDE_FOLDER);
    }
    match host.asset(sc.engine, &sc.dir, &path) {
        Ok((content_type, bytes)) => Reply { status: 200, body: Body::File { content_type, bytes }, retry_after: None },
        Err(ReadError { status, message }) => failed(status, &message, &home),
    }
}
