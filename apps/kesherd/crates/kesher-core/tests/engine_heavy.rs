//! K129: the program watch and the words of heavy-route are the TypeScript's (tools/identity/fixtures/engine-heavy.ts
//! writes the fixture); the job queue and the folder move are tried on made-up data.

mod golden;

use std::collections::HashMap;

use kesher_core::engines::heavy_app::*;
use kesher_core::engines::heavy_route::*;
#[cfg(unix)]
use kesher_core::engines::heavy_folder;
use kesher_core::engines::heavy_jobs;
use kesher_core::json::{Value, Wire};

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn thresholds(t: &Thresholds) -> Value {
    let n = |k: &str, v: f64| (k.to_string(), Value::number(v));
    Value::Obj(vec![n("vramMb", t.vram_mb), n("gpuPct", t.gpu_pct), n("gpuPctAlone", t.gpu_pct_alone), ("cpuOn".into(), Value::Bool(t.cpu_on)), n("cpuPct", t.cpu_pct), n("cpuSeconds", t.cpu_seconds), ("ramOn".into(), Value::Bool(t.ram_on)), n("ramGb", t.ram_gb)])
}

fn reason(r: &Reason) -> Value {
    let mut out = vec![("app".to_string(), Value::text(&r.app)), ("kind".to_string(), Value::text(r.kind))];
    for (k, v) in [("value", r.value), ("limit", r.limit), ("vramMb", r.vram_mb), ("seconds", r.seconds)] {
        if let Some(v) = v {
            out.push((k.to_string(), Value::number(v)));
        }
    }
    Value::Obj(out)
}

fn snapshot(v: &Value) -> Snapshot {
    let text = |x: &Value, k: &str| x.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let num = |x: &Value, k: &str| x.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let names = |k: &str| list(v.get(k)).iter().filter_map(Value::as_str).map(str::to_string).collect();
    Snapshot {
        games: names("games"),
        programs: names("programs"),
        fullscreen: v.get("fullscreen").and_then(Value::as_str).map(str::to_string),
        gpu: list(v.get("gpu")).iter().map(|g| GpuProcess { name: text(g, "name"), vram_mb: num(g, "vramMb"), gpu_pct: num(g, "gpuPct") }).collect(),
        usage: list(v.get("usage")).iter().map(|u| ProgramUsage { name: text(u, "name"), cpu_pct: num(u, "cpuPct"), cpu_for_s: num(u, "cpuForS"), ram_mb: num(u, "ramMb") }).collect(),
    }
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    let need = |k: &str| text(k).expect("text");
    let he = i.get("he") == Some(&Value::Bool(true));
    match function {
        "key" => Value::Str(program_key(need("name"))),
        "thresholds" => thresholds(&resolve_thresholds(i.get("saved").unwrap())),
        "reasons" => {
            let Some(Value::Obj(rules)) = i.get("rules") else { panic!("rules") };
            let rules: HashMap<String, String> = rules.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
            let t = resolve_thresholds(i.get("thresholds").unwrap());
            Value::Arr(heavy_reasons(&snapshot(i.get("snapshot").unwrap()), &rules, &t).iter().map(reason).collect())
        }
        "migrate" => {
            let mut saved = i.get("saved").unwrap().clone();
            let changed = migrate_game_mode(&mut saved);
            Value::Obj(vec![("changed".into(), Value::Bool(changed)), ("saved".into(), saved)])
        }
        "merge" => merge_settings(i.get("current").unwrap(), i.get("body").unwrap()),
        "counters" => {
            let lines = |k: &str| list(i.get(k)).iter().filter_map(Value::as_str).collect::<Vec<_>>();
            let names = HashMap::from([(12, "game.exe".to_string())]);
            let found = parse_gpu_counters(&lines("mem"), &lines("util"), &names);
            Value::Arr(found.into_iter().map(|g| Value::Obj(vec![("name".into(), Value::Str(g.name)), ("vramMb".into(), Value::number(g.vram_mb)), ("gpuPct".into(), Value::number(g.gpu_pct))])).collect())
        }
        "logLine" => {
            let why: Vec<Reason> = list(i.get("why"))
                .iter()
                .map(|r| Reason {
                    app: r.get("app").and_then(Value::as_str).unwrap().to_string(),
                    kind: if r.get("kind").and_then(Value::as_str) == Some("gpu") { "gpu" } else { "game" },
                    value: r.get("value").and_then(Value::as_f64),
                    limit: None,
                    vram_mb: r.get("vramMb").and_then(Value::as_f64),
                    seconds: None,
                })
                .collect();
            let unloaded: Vec<String> = list(i.get("unloaded")).iter().filter_map(Value::as_str).map(str::to_string).collect();
            Value::Str(game_log_line(&why, &unloaded, i.get("unloadOn") == Some(&Value::Bool(true))))
        }
        "detector" => {
            let mut detector = Detector::default();
            let steps = list(i.get("looks")).iter().enumerate().map(|(n, games)| {
                let games = Vec::<String>::from_value(games).unwrap();
                let why = heavy_reasons(&Snapshot { games, ..Snapshot::default() }, &HashMap::new(), &Thresholds::default());
                let (heavy, why, changed) = detector.feed(why, n as u64 * 30_000, 60_000);
                let apps = why.iter().map(|r| Value::text(&r.app)).collect();
                let changed = changed.map_or(Value::Null, |on| Value::text(if on { "on" } else { "off" }));
                Value::Arr(vec![Value::Bool(heavy), Value::Arr(apps), changed])
            });
            Value::Arr(steps.collect())
        }
        "why" => Value::Str(why_not_here(need("reason"), he)),
        "refusal" => Value::Str(heavy_refusal(need("target"), need("reason"), text("name"), need("kind"), he)),
        "mayRun" => Value::Bool(may_run_here(need("target"), need("reason"))),
        "note" => Value::Str(choice_note(need("target"), text("refused"), text("asked"), text("name"), he)),
        "forward" => {
            let Some(Value::Obj(input)) = i.get("input") else { panic!("input") };
            Value::Obj(forward_input(input))
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-heavy") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(6).cloned().collect::<Vec<_>>().join("\n"));
    assert_eq!(safe_rel("./out\\a (1).PNG"), Some("out/a (1).PNG".to_string()));
    for bad in ["/a.png", "a/../b.png", "a//b.png", "a.exe", "é.png", ""] {
        assert_eq!(safe_rel(bad), None, "{bad}");
    }
}

#[test]
fn one_job_of_a_kind_waits_and_an_urgent_one_goes_first() {
    let mut q = heavy_jobs::JobQueue::default();
    assert!(q.add("dupes", false));
    assert_eq!(q.start_next().as_deref(), Some("dupes"));
    assert!(!q.add("dupes", false));
    assert!(q.add("diskIndex", false));
    assert!(q.add("sweepTemp", true));
    assert_eq!((q.start_next(), q.len()), (None, 2));
    q.done();
    assert_eq!(q.start_next().as_deref(), Some("sweepTemp"));
    assert_eq!(heavy_jobs::priority("storage"), heavy_jobs::Priority::Normal);
}

#[cfg(unix)]
#[test]
fn a_folder_moves_and_its_links_follow() {
    use std::fs;
    let dir = std::env::temp_dir().join(format!("kesherd-heavy-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let (root, to) = (dir.join("data"), dir.join("other/engines"));
    fs::create_dir_all(root.join("engines/bin")).unwrap();
    fs::write(root.join("engines/bin/python3"), "x").unwrap();
    std::os::unix::fs::symlink(root.join("engines/bin/python3"), root.join("engines/bin/python")).unwrap();
    assert_eq!(heavy_folder::sync_folder(&root.join("engines"), &to, &|| false), Ok(2));
    assert_eq!(heavy_folder::sync_folder(&root.join("engines"), &to, &|| false), Ok(0));
    assert_eq!(fs::read_link(to.join("bin/python")).unwrap(), to.join("bin/python3"));
    let mut log = Vec::new();
    let left = heavy_folder::finish_pending(&root, &[("engines".to_string(), to.clone())], &mut |l| log.push(l));
    assert!(left.is_empty(), "{log:?}");
    assert!(heavy_folder::is_link(&root.join("engines")));
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    assert_eq!(heavy_folder::suggest_heavy_dir(&dir.join("other/models"), &root), Some(dir.join("other")));
    assert_eq!(heavy_folder::suggest_heavy_dir(&root.join("models"), &root), None);
    fs::remove_dir_all(&dir).unwrap();
}

#[cfg(unix)]
#[test]
fn a_socket_is_left_behind_and_a_relative_folder_keeps_the_files() {
    use std::fs;
    let dir = std::env::temp_dir().join(format!("kesherd-hv2-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let (root, to) = (dir.join("data"), dir.join("moved"));
    fs::create_dir_all(root.join("engines")).unwrap();
    fs::write(root.join("engines/a"), "x").unwrap();
    let _socket = std::os::unix::net::UnixListener::bind(root.join("engines/s")).unwrap();
    // The same folder, written from the current one.
    let mut relative: std::path::PathBuf = std::env::current_dir().unwrap().components().skip(1).map(|_| "..").collect();
    relative.push(to.strip_prefix("/").unwrap());
    let mut log = Vec::new();
    let left = heavy_folder::finish_pending(&root, &[("engines".to_string(), relative)], &mut |l| log.push(l));
    assert!(left.is_empty(), "{log:?}");
    assert_eq!(fs::read_to_string(root.join("engines/a")).unwrap(), "x");
    assert!(!root.join("engines/s").exists());
    fs::remove_dir_all(&dir).unwrap();
}

#[cfg(unix)]
#[test]
fn a_folder_copied_into_itself_is_copied_once() {
    use std::fs;
    let dir = std::env::temp_dir().join(format!("kesherd-hv3-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let from = dir.join("engines");
    fs::create_dir_all(from.join("moved")).unwrap();
    fs::write(from.join("a"), "x").unwrap();
    assert_eq!(heavy_folder::sync_folder(&from, &from.join("moved"), &|| false), Ok(1));
    assert!(!from.join("moved/moved").exists());
    fs::remove_dir_all(&dir).unwrap();
}
