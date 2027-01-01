//! GE-11: the recorded restores and diffs of the TypeScript (tools/identity/fixtures/game-checkpoint-restore.ts), played
//! again on made-up projects: the same answers and the same files, inside the project and in the folder beside it.

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_games::checkpoints::*;
use kesher_games::editor_routes::{diff, restore, Answer};

const NOW: &str = "2026-01-30T00:00:00.000Z";

fn word(s: impl Into<String>) -> Value {
    Value::Str(s.into())
}

fn number(n: usize) -> Value {
    Value::number(n as f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no {key}"))
}

fn put(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
}

/// The recorded case of this name.
fn recorded(name: &str) -> Value {
    let found = golden::cases("game-checkpoint-restore").into_iter().find(|(_, c)| text(c, "case") == name);
    found.unwrap_or_else(|| panic!("no case {name}")).1
}

/// A project, a folder beside it and a store, as the recording's `world()` makes them.
struct World {
    base: PathBuf,
    next: Cell<u32>,
}

impl World {
    fn new(name: &str) -> World {
        let base = std::env::temp_dir().join(format!("kesher-replay-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let base = fs::canonicalize(base).unwrap();
        put(&base.join("example/Assets/Player.cs"), "before");
        put(&base.join("outside/keep.txt"), "outside");
        World { base, next: Cell::new(0) }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.base.join(rel)
    }

    fn project(&self) -> String {
        self.path("example").to_string_lossy().into_owned()
    }

    fn with<T>(&self, work: impl FnOnce(&Checkpoints<'_>) -> T) -> T {
        let id = || {
            self.next.set(self.next.get() + 1);
            format!("id-{}", self.next.get())
        };
        let now = || (NOW.to_string(), 1_769_731_200_000.0);
        work(&Checkpoints { dir: self.path("store"), limits: DEFAULT_LIMITS, id: &id, now: &now })
    }

    /// The checkpoint's id and its files; `None` when nothing was to be kept.
    fn capture(&self, engine: &str, group: &str, files: &[&str]) -> Option<(String, Value)> {
        let project = self.project();
        let files: Vec<String> = files.iter().map(ToString::to_string).collect();
        let meta = Meta { engine, project: &project, name: "example", source: "chat", label: "change the player", group, chat_id: None };
        let (cp, _) = self.with(|s| s.capture(&meta, &files)).unwrap()?;
        Some((text(&cp, "id").to_string(), listed(Some(&cp))))
    }

    /// What is in the project and beside it.
    fn state(&self) -> Value {
        object(vec![("project", Value::Obj(tree(&self.path("example"), ""))), ("outside", Value::Obj(tree(&self.path("outside"), "")))])
    }

    /// The restore as the recording writes it, and the id of the checkpoint taken before.
    fn restore(&self, id: &str) -> (Value, Option<String>) {
        match self.with(|s| s.restore(id)) {
            Ok((restored, skipped, before)) => {
                let id = before.as_ref().map(|b| text(b, "id").to_string());
                let out = object(vec![("restored", number(restored)), ("skipped", number(skipped)), ("before", listed(before.as_ref()))]);
                (out, id)
            }
            Err(e) => (object(vec![("refused", word(e))]), None),
        }
    }

    fn edit(&self, files: Vec<Value>) {
        let file = self.path("store/index.json");
        let Some(Value::Arr(mut list)) = Value::parse(&fs::read_to_string(&file).unwrap()) else { panic!("no index") };
        let Value::Obj(first) = &mut list[0] else { panic!("no checkpoint") };
        first.iter_mut().find(|m| m.0 == "files").unwrap().1 = Value::Arr(files);
        fs::write(file, Value::Arr(list).write()).unwrap();
    }

    /// The line with this world's own folder written as the recording writes it.
    fn mask(&self, value: &Value) -> String {
        value.write().replace(&*self.base.to_string_lossy(), "ROOT")
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn tree(dir: &Path, at: &str) -> Vec<(String, Value)> {
    let mut names: Vec<String> = fs::read_dir(dir.join(at)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    let mut out = Vec::new();
    for name in names {
        let rel = if at.is_empty() { name } else { format!("{at}/{name}") };
        let meta = fs::symlink_metadata(dir.join(&rel)).unwrap();
        if meta.is_symlink() {
            out.push((rel, word("(link)")));
        } else if meta.is_dir() {
            out.extend(tree(dir, &rel));
        } else {
            let body = fs::read_to_string(dir.join(&rel)).unwrap();
            out.push((rel, word(body)));
        }
    }
    out
}

/// A checkpoint's files as the recording lists them.
fn listed(cp: Option<&Value>) -> Value {
    let Some(cp) = cp else { return Value::Null };
    let files = items(cp.get("files")).iter().map(|f| {
        let mut out = vec![("rel", f.get("rel").unwrap().clone()), ("size", f.get("size").unwrap().clone()), ("kept", Value::Bool(f.get("blob").is_some()))];
        if f.get("skipped") == Some(&Value::Bool(true)) {
            out.push(("skipped", Value::Bool(true)));
        }
        object(out)
    });
    Value::Arr(files.collect())
}

#[test]
fn the_same_places_are_inside_the_project() {
    let world = World::new("places");
    let case = recorded("which places are inside the project");
    for asked in items(case.get("asked")) {
        // The one full path of the recording is a folder beside the project.
        let file = text(asked, "file").replace("ROOT/1", &world.base.to_string_lossy());
        let got = inside_project(&world.project(), &file).map(|p| p.1);
        let want = match asked.get("rel") {
            Some(rel) => Ok(rel.as_str().unwrap().to_string()),
            None => Err(text(asked, "refused").to_string()),
        };
        assert_eq!(got, want, "{file}");
    }
}

#[test]
fn a_restore_and_its_undo_are_those_of_the_typescript() {
    let w = World::new("plain");
    let outside = w.path("outside/keep.txt").to_string_lossy().into_owned();
    let (id, taken) = w.capture("unity", "turn-1", &["Assets/Player.cs", "Assets/New.cs", "../outside/keep.txt", &outside]).unwrap();
    let none = w.capture("unity", "turn-2", &["../outside/keep.txt"]).map_or(Value::Null, |c| c.1);
    put(&w.path("example/Assets/Player.cs"), "after");
    put(&w.path("example/Assets/New.cs"), "made");
    put(&w.path("example/Assets/Other.cs"), "not touched by the chat");
    let changed = w.state();
    let (first, before) = w.restore(&id);
    let after = w.state();
    let (undo, _) = w.restore(&before.unwrap());
    let got = object(vec![
        ("case", word("a restore puts back and removes only the checkpoint's own files, and can be undone")),
        ("taken", taken),
        ("onlyOutsideFiles", none),
        ("changed", changed),
        ("restore", first),
        ("after", after),
        ("undo", object(vec![("out", undo)])),
        ("afterUndo", w.state()),
        ("unknown", w.restore("none").0),
    ]);
    assert_eq!(w.mask(&got), recorded("a restore puts back and removes only the checkpoint's own files, and can be undone").write());
}

/// The recording wraps an answer as `{ out }` and a refusal as `{ refused }`.
fn attempt(restore: Value) -> Value {
    if restore.get("refused").is_some() {
        restore
    } else {
        object(vec![("out", restore)])
    }
}

#[cfg(unix)]
fn link(world: &World, rel: &str) {
    let at = world.path("example").join(rel);
    let _ = fs::remove_dir_all(&at);
    let _ = fs::remove_file(&at);
    std::os::unix::fs::symlink(world.path("outside"), at).unwrap();
}

#[cfg(unix)]
fn refused(result: Result<Value, String>) -> Value {
    match result {
        Ok(out) => object(vec![("out", out)]),
        Err(e) => object(vec![("refused", word(e))]),
    }
}

// The recording's links are made as the TypeScript makes them; on Windows they need a junction, which std has none of.
#[cfg(unix)]
#[test]
fn links_are_met_as_the_typescript_meets_them() {
    let w = World::new("linked-folder");
    put(&w.path("example/Assets/Sub/keep.txt"), "inside");
    let (id, _) = w.capture("unity", "turn-1", &["Assets/Sub/keep.txt", "Assets/Sub/made.txt", "Assets/Player.cs"]).unwrap();
    put(&w.path("outside/made.txt"), "outside too");
    put(&w.path("example/Assets/Player.cs"), "after");
    link(&w, "Assets/Sub");
    let compare = refused(w.with(|s| s.compare(&id, "Assets/Sub/keep.txt")));
    let result = attempt(w.restore(&id).0);
    let through = w.capture("unity", "turn-2", &["Assets/Sub/keep.txt"]).unwrap().1;
    let name = "a folder became a link out of the project after the checkpoint";
    let got = object(vec![("case", word(name)), ("compare", compare), ("restore", result), ("after", w.state()), ("captureThroughTheLink", through)]);
    assert_eq!(w.mask(&got), recorded(name).write());

    let w = World::new("linked-file");
    let (id, _) = w.capture("unity", "turn-1", &["Assets/Player.cs"]).unwrap();
    link(&w, "Assets/Player.cs");
    let name = "the file's own place became a link";
    let compare = refused(w.with(|s| s.compare(&id, "Assets/Player.cs")));
    let result = attempt(w.restore(&id).0);
    let got = object(vec![("case", word(name)), ("compare", compare), ("restore", result), ("after", w.state())]);
    assert_eq!(w.mask(&got), recorded(name).write());
}

/// The one known difference: the TypeScript stops with `ERR_FS_EISDIR` at a folder where a file was; kesherd skips it
/// and restores the rest. The files are left the same way.
#[test]
fn a_folder_where_no_file_was_is_not_removed() {
    let w = World::new("folder-there");
    let (id, _) = w.capture("unity", "turn-1", &["Assets/New"]).unwrap();
    put(&w.path("example/Assets/New/work.txt"), "work");
    let case = recorded("a folder now stands where no file was: not removed");
    assert_eq!(text(case.get("restore").unwrap(), "refused"), "ERR_FS_EISDIR");
    let (out, _) = w.restore(&id);
    assert_eq!((out.get("restored"), out.get("skipped")), (Some(&number(0)), Some(&number(1))));
    assert_eq!(w.state().write(), case.get("after").unwrap().write());
}

#[test]
fn an_edited_index_is_met_as_the_typescript_meets_it() {
    let recorded = recorded("an index that was edited");
    let zeros = "0".repeat(64);
    let file = |rel: &str, size: usize, blob: Option<&str>| {
        let mut out = vec![("rel", word(rel)), ("size", number(size))];
        out.extend(blob.map(|b| ("blob", word(b))));
        object(out)
    };
    for (n, case) in items(recorded.get("cases")).iter().enumerate() {
        let why = text(case, "why");
        let w = World::new(&format!("edited-{n}"));
        let (id, _) = w.capture("unity", "turn-1", &["Assets/Player.cs"]).unwrap();
        put(&w.path("example/Assets/Made.cs"), "made");
        w.edit(match why {
            "a path that climbs out, to be removed" => vec![file("../outside/keep.txt", 0, None)],
            "a full path elsewhere, to be removed" => vec![file(&w.path("outside/keep.txt").to_string_lossy(), 0, None)],
            "a good file, then a path that climbs out" => vec![file("Assets/Player.cs", 6, Some(&zeros)), file("Assets/Made.cs", 0, None), file("../outside/keep.txt", 0, None)],
            "a content id that is a path" => vec![file("Assets/Player.cs", 7, Some("../../../outside/keep.txt"))],
            "a content that is gone" => vec![file("Assets/Player.cs", 7, Some(&zeros))],
            "a file marked too big" => vec![object(vec![("rel", word("Assets/Player.cs")), ("size", number(7)), ("skipped", Value::Bool(true))])],
            other => panic!("unknown case {other}"),
        });
        let result = attempt(w.restore(&id).0);
        let got = object(vec![("why", word(why)), ("restore", result), ("after", w.state())]);
        assert_eq!(w.mask(&got), case.write(), "{why}");
    }
}

/// The status and body of a route, with the id of the checkpoint taken before masked as the recording masks it.
fn reply(answer: Answer) -> (Value, Value) {
    let Answer::Json(status, mut body) = answer else { panic!("not JSON") };
    if let Value::Obj(members) = &mut body {
        for member in members.iter_mut().filter(|m| m.0 == "before") {
            member.1 = word("ID");
        }
    }
    (Value::number(f64::from(status)), body)
}

#[test]
fn the_restore_route_answers_as_the_app() {
    let w = World::new("routes");
    put(&w.path("example/Content/a.uasset"), "asset");
    let (id, _) = w.capture("unreal", "turn-1", &["Content/a.uasset", "Assets/Player.cs"]).unwrap();
    put(&w.path("example/Assets/Player.cs"), "after");
    let uproject = w.path("example/example.uproject").to_string_lossy().into_owned();
    let case = recorded("the restore routes");
    for step in items(case.get("steps")) {
        let why = text(step, "why");
        let answer = match why {
            "an unknown checkpoint" => w.with(|s| restore(s, "none", None)),
            "Unreal has this project open" => w.with(|s| restore(s, &id, Some(&uproject))),
            "a diff of a file it does not hold" => w.with(|s| diff(s, &id, "../outside/keep.txt")),
            "restored" => w.with(|s| restore(s, &id, None)),
            // The limits are a setting of the app: kesherd has no such route.
            "limits out of range" => continue,
            other => panic!("unknown step {other}"),
        };
        let (status, body) = reply(answer);
        assert_eq!((&status, body.write()), (step.get("status").unwrap(), step.get("reply").unwrap().write()), "{why}");
        assert_eq!(fs::read_to_string(w.path("example/Assets/Player.cs")).unwrap(), text(step, "player"), "{why}");
    }
}

#[test]
fn the_diff_route_answers_as_the_app() {
    let w = World::new("diffs");
    let case = recorded("the diff route");
    let asked = items(case.get("asked"));
    // The long contents are not in the recording: made here as the generator makes them.
    let long = |rel: &str, now: bool| match (rel, now) {
        ("Assets/big.txt", false) => Some("small\n".to_string()),
        ("Assets/big.txt", true) => Some("x".repeat(1024 * 1024 + 1)),
        ("Assets/long.txt", false) => Some(String::new()),
        ("Assets/long.txt", true) => Some("line\n".repeat(50_000)),
        _ => None,
    };
    let content = |a: &Value, key: &str| long(text(a, "rel"), key == "now").or_else(|| a.get(key).and_then(Value::as_str).map(str::to_string));
    for a in asked {
        if let Some(before) = content(a, "before") {
            put(&w.path("example").join(text(a, "rel")), &before);
        }
    }
    let rels: Vec<&str> = asked.iter().map(|a| text(a, "rel")).filter(|r| *r != "Assets/none.cs").collect();
    let (id, _) = w.capture("unity", "turn-1", &rels).unwrap();
    for a in asked {
        let path = w.path("example").join(text(a, "rel"));
        match content(a, "now") {
            Some(now) => put(&path, &now),
            None => {
                let _ = fs::remove_file(path);
            }
        }
    }
    for a in asked {
        let rel = text(a, "rel");
        let (status, mut body) = reply(w.with(|s| diff(s, &id, rel)));
        // The recording keeps a cut-off diff's length and end only.
        if let Value::Obj(members) = &mut body {
            for member in members.iter_mut().filter(|m| m.0 == "diff") {
                let Some(long) = member.1.as_str().filter(|d| d.len() > 2000) else { continue };
                member.1 = object(vec![("length", number(long.len())), ("end", word(&long[long.len() - 40..]))]);
            }
        }
        assert_eq!((&status, body.write()), (a.get("status").unwrap(), a.get("reply").unwrap().write()), "{rel}");
    }
}
