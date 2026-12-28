//! CX2.3: the plugin and component updaters give what the TypeScript gives (tools/identity/fixtures/plugin-updates.ts).

mod golden;

use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::Arc;
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::plugin_updates as u;

struct Store(bool, Arc<AtomicUsize>);

impl u::UpdaterStore for Store {
    fn marketplaces(&self) -> Result<Vec<u::Market>, String> {
        let p = |name: &str, installed, update| u::Listed { name: name.into(), installed, update };
        let markets = vec![
            u::Market { name: "one".into(), plugins: vec![p("a", true, true), p("b", false, true), p("c", true, false)] },
            u::Market { name: "broken".into(), plugins: vec![p("a", true, true), p("pinned", true, true), p("bad", true, true)] },
        ];
        if self.0 { Ok(markets) } else { Err("made up".into()) }
    }
    fn refresh(&self, name: &str) -> Result<(), String> {
        self.1.fetch_add(1, SeqCst);
        if name == "broken" { Err("x".repeat(300)) } else { Ok(()) }
    }
    fn update(&self, name: &str) -> Result<bool, String> {
        if name == "bad" { Err("no".into()) } else { Ok(name != "pinned") }
    }
}

struct Source(&'static str, Option<Vec<u::PluginProject>>, bool);

impl u::PluginSource for Source {
    fn engine(&self) -> &str {
        self.0
    }
    fn list(&self) -> Result<Vec<u::PluginProject>, String> {
        self.1.clone().ok_or_else(|| "made up".into())
    }
    fn update(&self, _: &[u::PluginProject]) -> Result<(), String> {
        if self.2 { Ok(()) } else { Err("made up".into()) }
    }
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn project(v: &Value) -> u::PluginProject {
    let t = |k| v.get(k).and_then(Value::as_str).map(str::to_string);
    let open = match v.get("open") {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    };
    u::PluginProject { engine: t("engine").unwrap(), name: t("name").unwrap(), path: t("path").unwrap(), have: t("have"), latest: t("latest").unwrap(), open }
}

#[test]
fn the_updaters_match_the_typescript() {
    let cases = golden::cases("plugin-updates");
    let projects: Vec<u::PluginProject> = list(cases.iter().find(|(_, c)| c.get("fn").and_then(Value::as_str) == Some("plan")).unwrap().1.get("in").unwrap()).iter().map(project).collect();
    let other = |name: &str, open| u::PluginProject { engine: "unreal".into(), name: name.into(), path: format!("/example/{name}"), have: Some("1.0.0".into()), latest: "1.2.0".into(), open: Some(open) };
    let mut components = u::ComponentUpdates::default();
    components.register(Box::new(Source("unity", Some(projects), true)));
    components.register(Box::new(Source("unreal", Some(vec![other("u", false), other("w", true)]), false)));
    components.register(Box::new(Source("godot", None, true)));

    let mut checked = 0;
    for (line, case) in &cases {
        let input = case.get("in").expect("in");
        let pair = || (list(input)[0].as_str(), list(input)[1].as_str().unwrap());
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "compare" => {
                let (a, b) = pair();
                Value::number(f64::from(u::compare_versions(a.unwrap(), b) as i8))
            }
            "needs" => {
                let (have, latest) = pair();
                Value::Bool(u::plugin_needs_update(have, latest))
            }
            "hours" => Value::number(u::clamp_hours(input.as_f64())),
            "auto" => u::run_auto_update(&Store(*input == Value::Bool(true), Arc::default()), &|| 1000.0).to_value(),
            "last" => {
                let settings = || u::AutoUpdateSettings { auto_update: true, hours: 1.0 };
                let updater = u::PluginAutoUpdater::new(Box::new(Store(true, Arc::default())), Box::new(settings), Box::new(|| 7.0));
                updater.run_now().unwrap();
                updater.last_result().unwrap().to_value()
            }
            "plan" => {
                let all: Vec<u::PluginProject> = list(input).iter().map(project).collect();
                let (update, waiting) = u::plan_plugin_updates(&all);
                let names = |p: Vec<u::PluginProject>| Value::Arr(p.iter().map(|p| Value::text(&p.name)).collect());
                Value::Obj(vec![("update".into(), names(update)), ("waiting".into(), names(waiting))])
            }
            "view" => components.view(),
            "idle" => components.run_idle(input.as_f64().unwrap()).to_value(),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 200, "{checked}");
}

#[test]
fn the_timer_runs_only_when_on_and_due_and_stops() {
    let refreshed = Arc::new(AtomicUsize::new(0));
    let off = u::PluginAutoUpdater::new(Box::new(Store(true, refreshed.clone())), Box::new(|| u::AutoUpdateSettings { auto_update: false, hours: 1.0 }), Box::new(|| 0.0));
    assert_eq!(off.tick(), None);
    let on = Arc::new(u::PluginAutoUpdater::new(Box::new(Store(true, refreshed.clone())), Box::new(|| u::AutoUpdateSettings { auto_update: true, hours: 1.0 }), Box::new(|| 5.0)));
    let timer = on.start(Duration::from_millis(5));
    let until = Instant::now() + Duration::from_secs(20);
    while on.last_result().is_none() {
        assert!(Instant::now() < until);
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(timer);
    assert_eq!(on.tick(), None, "not due again");
    assert_eq!(refreshed.load(SeqCst), 2);
}
