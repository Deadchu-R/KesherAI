//! [`KesherGames`]: these game tools as the core's [`Games`]; the binary passes it to the server.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::index::{definitions_of, game_files, search, Asset, HIT_KINDS};
use super::unity_hub::Editor;
use super::unreal_assets::{asset_info, with_unreal_kinds};
use super::{build_run, checkpoints, engine_find, engine_run, graph_page, projects};
use kesher_tools::code_intel::list_assets;
use kesher_core::games_api::{EngineTools, GameProject, Games, Known, ProjectContent, ProjectFinder, RunWork};
use kesher_core::json::Value;

/// KesherAI's game tools.
#[derive(Debug, Default, Clone, Copy)]
pub struct KesherGames;

impl Games for KesherGames {}

fn object(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
}

/// One editor as `unity-hub.ts` `findUnityEditors` gives it: a template without a version has no member for it.
fn unity_editor(e: &Editor) -> Value {
    let templates = e.templates.iter().map(|t| {
        let mut members = vec![("id", Value::text(&t.id))];
        if !t.version.is_empty() {
            members.push(("version", Value::text(&t.version)));
        }
        members.extend([("file", Value::text(&t.file)), ("kind", Value::text(t.kind))]);
        object(&members)
    });
    object(&[("version", Value::text(&e.version)), ("exePath", Value::text(&e.exe)), ("templates", Value::Arr(templates.collect()))])
}

impl ProjectFinder for KesherGames {
    fn unusual_lists(&self, home: &Path, app_data: Option<&Path>) -> bool {
        projects::unusual_lists(home, app_data)
    }
    fn find_projects(&self, known: &Known, home: &Path, app_data: Option<&Path>) -> Vec<GameProject> {
        projects::find_game_projects(known, home, app_data)
    }
    fn unity_scripts(&self, project: &Path, deadline: Instant) -> Option<(Vec<String>, usize, bool)> {
        projects::list_unity_scripts(project, deadline)
    }
}

impl ProjectContent for KesherGames {
    fn asset_class(&self, path: &Path) -> Option<String> {
        asset_info(path).and_then(|info| info.class_name)
    }
    fn search(&self, root: &Path, query: &str, kind: Option<&str>, limit: usize, headers: Duration) -> Option<Value> {
        let files = game_files(root);
        let mut assets: Vec<Asset> = list_assets(root).into_iter().map(|(path, kind)| Asset { path, kind, parent: None }).collect();
        if !with_unreal_kinds(root, &mut assets, headers).0 {
            return None;
    }
    let found = search(&files, &assets, query, kind, limit);
    let n = |x: usize| Value::number(x as f64);
    let hits = found.hits.into_iter().map(|h| {
        let mut out = vec![("kind".into(), Value::text(h.kind)), ("name".into(), Value::text(h.name)), ("path".into(), Value::text(h.path))];
        out.extend(h.line.map(|line| ("line".into(), n(line))));
        out.push(("detail".into(), Value::text(h.detail)));
        out.push(("score".into(), n(h.score as usize)));
        Value::Obj(out)
    });
    let counts = HIT_KINDS.iter().zip(found.counts).map(|(kind, count)| (kind.to_string(), n(count))).collect();
    Some(Value::Obj(vec![("hits".into(), Value::Arr(hits.collect())), ("counts".into(), Value::Obj(counts)), ("files".into(), n(found.files)), ("assets".into(), n(found.assets))]))
    }
    fn definitions(&self, root: &Path, name: &str) -> Vec<(String, usize, String)> {
        let files = game_files(root);
        definitions_of(&files, name).into_iter().map(|(path, line, symbol)| (path.into(), line, symbol.into())).collect()
    }
    fn checkpoint_bytes(&self, list: &[Value]) -> f64 {
        checkpoints::blob_bytes(list)
    }
}

impl EngineTools for KesherGames {
    fn editors(&self, engine: &str, app: &Path) -> Value {
        let (mut godot, mut unity, mut unreal) = (Vec::new(), Vec::new(), Vec::new());
        match engine {
            "godot" => godot.extend(engine_find::godot(app).iter().map(|e| {
                object(&[("path", Value::text(&*e.path.to_string_lossy())), ("csharp", Value::Bool(e.csharp)), ("version", Value::text(&e.version))])
            })),
            "unity" => unity.extend(engine_find::unity().iter().map(unity_editor)),
            _ => unreal.extend(engine_find::unreal_here().iter().map(|e| e.to_value())),
    }
    object(&[("godot", Value::Arr(godot)), ("unity", Value::Arr(unity)), ("unreal", Value::Arr(unreal))])
    }
    fn engine_run(&self, kind: &'static str, body: &Value, app: PathBuf) -> Result<RunWork, &'static str> {
        let job = engine_run::parse(kind, body)?;
        Ok(Box::new(move |cancelled: &dyn Fn() -> bool| engine_run::run(&job, &app, cancelled)))
    }
    fn game_build(&self, body: &Value, app: PathBuf) -> Result<Option<RunWork>, &'static str> {
        let job = build_run::parse(body)?;
        let Some(turn) = build_run::claim(&job) else { return Ok(None) };
        Ok(Some(Box::new(move |cancelled: &dyn Fn() -> bool| {
            let _turn = turn;
            build_run::run(&job, &app, cancelled)
        })))
    }
    fn graph_page(&self, unity_dir: &Path, request: &Value) -> (u16, String) {
        graph_page::answer(unity_dir, request)
    }
    fn unreal_editor(&self, engine: &Path) -> Option<PathBuf> {
        let platform = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };
        Some(super::unreal_install::editor_exe(engine, false, platform))
    }
}
