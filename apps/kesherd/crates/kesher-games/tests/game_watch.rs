//! The game watch, the Godot addon text and the `.kesher3d` rules against their TypeScript (R213).

use std::cell::RefCell;
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_games::game_watch::*;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/game_watch.jsonl");
/// The addon's text since it sends the editors' token; the first fixture's `addon` line is the text before that.
const ADDON: &str = include_str!("../../kesher-core/tests/fixtures/game_watch_addon.jsonl");

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn program(v: &Value) -> Program {
    Program { name: text(v, "name"), path: v.get("path").and_then(Value::as_str).map(String::from), pid: v.get("pid").and_then(Value::as_f64).map(|n| n as u64), cpu_sec: v.get("cpuSec").and_then(Value::as_f64), ram_mb: v.get("ramMb").and_then(Value::as_f64) }
}

fn program_value(p: &Program) -> Value {
    let mut m = vec![("name", Value::text(p.name.clone()))];
    if let Some(path) = &p.path {
        m.push(("path", Value::text(path.clone())));
    }
    if let Some(pid) = p.pid {
        m.push(("pid", Value::number(pid as f64)));
    }
    if let Some(c) = p.cpu_sec {
        m.push(("cpuSec", Value::number(c)));
    }
    if let Some(r) = p.ram_mb {
        m.push(("ramMb", Value::number(r)));
    }
    obj(m)
}

struct Fake {
    games: Option<Vec<Game>>,
    programs: Rc<RefCell<Option<Vec<Program>>>>,
    now: Rc<RefCell<u64>>,
    reads: Rc<RefCell<u32>>,
    scans: Rc<RefCell<u32>>,
}

impl GameSource for Fake {
    fn games(&mut self) -> Option<Vec<Game>> {
        *self.scans.borrow_mut() += 1;
        self.games.clone()
    }
    fn programs(&mut self) -> Option<Vec<Program>> {
        *self.reads.borrow_mut() += 1;
        self.programs.borrow().clone()
    }
    fn now(&mut self) -> u64 {
        *self.now.borrow()
    }
}

/// A program counts for a game when its path starts with the game's folder (case folded), as the real matcher does.
fn by_folder() -> BusyFn {
    Box::new(|programs, games| {
        let mut out: Vec<String> = Vec::new();
        for p in programs {
            let Some(path) = p.path.as_ref().map(|s| s.to_lowercase()) else { continue };
            for g in games.iter().filter(|g| !g.folder.is_empty()) {
                if path.starts_with(&format!("{}/", g.folder.to_lowercase())) && !out.contains(&g.name) {
                    out.push(g.name.clone());
                }
            }
        }
        out
    })
}

type Handles = (Fake, Rc<RefCell<Option<Vec<Program>>>>, Rc<RefCell<u64>>, Rc<RefCell<u32>>, Rc<RefCell<u32>>);

fn fake(games: Option<Vec<Game>>) -> Handles {
    let (programs, now, reads, scans) = (Rc::new(RefCell::new(Some(Vec::new()))), Rc::new(RefCell::new(0)), Rc::new(RefCell::new(0)), Rc::new(RefCell::new(0)));
    (Fake { games, programs: programs.clone(), now: now.clone(), reads: reads.clone(), scans: scans.clone() }, programs, now, reads, scans)
}

fn watch(input: &Value) -> Value {
    let games = match input.get("games") {
        Some(Value::Arr(a)) => Some(a.iter().map(|g| Game { name: text(g, "name"), folder: text(g, "folder") }).collect()),
        _ => None,
    };
    let (source, programs, now, reads, scans) = fake(games);
    let mut w = GameWatch::new(source, by_folder());
    let mut out = Vec::new();
    for step in items(input.get("steps")) {
        *now.borrow_mut() = step.get("now").and_then(Value::as_f64).unwrap() as u64;
        *programs.borrow_mut() = match step.get("programs") {
            Some(Value::Arr(a)) => Some(a.iter().map(program).collect()),
            _ => None,
        };
        let running = w.running();
        let sample = w.program_sample();
        out.push(obj(vec![
            ("running", Value::Arr(running.into_iter().map(Value::text).collect())),
            ("reads", Value::number(f64::from(*reads.borrow()))),
            ("scans", Value::number(f64::from(*scans.borrow()))),
            ("installed", Value::number(w.installed_count() as f64)),
            ("names", Value::Arr(w.program_names().into_iter().map(Value::text).collect())),
            ("pids", Value::Arr(w.program_pids().into_iter().map(|(id, n)| Value::Arr(vec![Value::number(id as f64), Value::text(n)])).collect())),
            ("sample", obj(vec![("at", Value::number(sample.at as f64)), ("list", Value::Arr(sample.list.iter().map(program_value).collect()))])),
        ]));
    }
    Value::Arr(out)
}

/// Byte length and FNV-1a hash of a long text, as the TypeScript side writes it.
fn digest(text: &str) -> String {
    let hash = text.bytes().fold(0x811c_9dc5_u32, |h, b| (h ^ u32::from(b)).wrapping_mul(0x0100_0193));
    format!("{}:{hash}", text.len())
}

#[test]
fn matches_typescript() {
    let mut seen = 0;
    for line in FIXTURE.lines().filter(|l| !l.starts_with(r#"{"in":{"kind":"addon"}"#)).chain(ADDON.lines()) {
        let case = Value::parse(line).expect("a JSON line");
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match input.get("kind").and_then(Value::as_str).unwrap() {
            "watch" => watch(input),
            "addon" => obj(GODOT_ADDON.iter().map(|(name, body)| (*name, Value::text(digest(body)))).collect()),
            "max_unzipped" => Value::number(KESHER3D_MAX_UNZIPPED as f64),
            other => panic!("unknown kind {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line:.80}");
        seen += 1;
    }
    assert_eq!(seen, 8);
}

#[test]
fn a_program_in_a_game_folder_names_the_game_and_the_cache_holds() {
    let (source, programs, now, reads, _) = fake(Some(vec![Game { name: "Slay the Spire 2".into(), folder: "/games/SlayTheSpire2".into() }]));
    let mut w = GameWatch::new(source, by_folder());
    *now.borrow_mut() = 1_000_000;
    *programs.borrow_mut() = Some(vec![Program { name: "SlayTheSpire2".into(), path: Some("/games/SlayTheSpire2/SlayTheSpire2".into()), pid: None, cpu_sec: None, ram_mb: None }]);
    assert_eq!(w.running(), vec!["Slay the Spire 2".to_string()]);
    *programs.borrow_mut() = Some(Vec::new());
    *now.borrow_mut() += 10_000;
    assert_eq!(w.running(), vec!["Slay the Spire 2".to_string()], "cached for 30 s");
    assert_eq!(*reads.borrow(), 1);
    *now.borrow_mut() += 30_001;
    assert!(w.running().is_empty());
}

#[test]
fn the_kesher3d_parts_and_limit() {
    for ok in ["manifest.json", "ops.jsonl", "preview.glb", "meshes/m1.bin", "meshes/a-b_C9.bin"] {
        assert!(kesher3d_wanted(ok), "{ok}");
    }
    let long = format!("meshes/{}.bin", "a".repeat(65));
    for no in ["../../evil.exe", "manifest.json\n", "meshes/.bin", "meshes/a/b.bin", "meshes/é.bin", "מניפסט.json", "", "Manifest.json", long.as_str()] {
        assert!(!kesher3d_wanted(no), "{no}");
    }
    let mut b = Kesher3dBudget::default();
    assert_eq!(b.take("evil.exe", u64::MAX), Ok(false));
    assert_eq!(b.take("manifest.json", KESHER3D_MAX_UNZIPPED), Ok(true));
    assert_eq!(b.take("ops.jsonl", 1), Err(KESHER3D_TOO_BIG));
}

#[test]
fn the_godot_addon_has_both_files() {
    assert_eq!(GODOT_ADDON.map(|(n, _)| n), ["plugin.cfg", "kesher_bridge.gd"]);
}
