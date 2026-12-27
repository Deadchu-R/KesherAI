//! `POST /api/unreal/open-editor` (K66, part), as the route of packages/core/src/routes/unreal.ts answers it: opens a
//! project from the found list in the Unreal Editor of its engine version, and says `{ok: true, engine}`.
//!
//! The app has already checked that the caller is on this computer (it never asks otherwise) and sends the body
//! (`{project}`) with `x-kesher-projects` and `x-kesher-bridge`-less headers like `GET /api/unreal/projects`. The
//! argv is the app's: the editor program, then `<project folder>/<name>.uproject`. Declined (the app answers its
//! 400s itself): a body that is not `{project: text}`, a project that is not in the list, no engine of its version in
//! kesherd's list (the app also knows folders the user pointed to), an editor program that is missing, a start that
//! failed. Nothing is started before every one of these passed.

use std::path::PathBuf;

use crate::api::{Host, Json, Request, Response};
use crate::games_api::GameProject;

use super::unity_projects::known_projects;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/unreal/open-editor", handle: |req, host| open(req, host).unwrap_or_else(Response::declined) },
];

fn open(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let project = body.get("project")?.as_str()?;
    let (found, _) = known_projects(req, host)?;
    let games = host.games()?;
    let engines = games.editors("unreal", host.data_dir()?);
    let (project, version, engine) = choose(&found, project, &engines)?;
    start(host, games.unreal_editor(&engine)?, project, &version)
}

/// The project of the list (the same path text) and the engine the app picks for it: the one of its version, or the
/// first when the project names none.
fn choose<'a>(found: &'a [GameProject], project: &str, engines: &Json) -> Option<(&'a GameProject, String, PathBuf)> {
    let project = found.iter().find(|p| p.kind == "unreal" && p.path.to_str() == Some(project))?;
    let Some(Json::Arr(list)) = engines.get("unreal") else { return None };
    let engine = match &project.engine {
        Some(want) => list.iter().find(|e| e.get("version").and_then(Json::as_str) == Some(want))?,
        None => list.first()?,
    };
    let version = engine.get("version")?.as_str()?.to_string();
    Some((project, version, PathBuf::from(engine.get("path")?.as_str()?)))
}

/// Starts the editor on the project's `.uproject`; declines when the program is not there or does not start.
fn start(host: &dyn Host, exe: PathBuf, project: &GameProject, version: &str) -> Option<Response> {
    if !exe.exists() {
        return None;
    }
    let file = project.path.join(format!("{}.uproject", project.name));
    host.launch(&exe, &[file.to_str()?.to_string()]).ok()?;
    Some(Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true)), ("engine".into(), Json::text(version))])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::sync::Mutex;

    /// Records what it was asked to start; starts nothing.
    #[derive(Default)]
    struct Recorder {
        launched: Mutex<Vec<(PathBuf, Vec<String>)>>,
        fail: bool,
    }

    impl Host for Recorder {
        fn data_dir(&self) -> Option<&Path> {
            None
        }
        fn launch(&self, program: &Path, args: &[String]) -> Result<(), String> {
            if self.fail {
                return Err("no".into());
            }
            self.launched.lock().unwrap().push((program.to_path_buf(), args.to_vec()));
            Ok(())
        }
    }

    fn project(name: &str, engine: Option<&str>) -> GameProject {
        GameProject { kind: "unreal", name: name.into(), path: std::env::temp_dir().join(name), engine: engine.map(String::from) }
    }

    fn engines(list: &[(&str, &str)]) -> Json {
        let one = |(version, path): &(&str, &str)| Json::Obj(vec![("version".into(), Json::text(*version)), ("path".into(), Json::text(*path)), ("kind".into(), Json::text("installed"))]);
        Json::Obj(vec![("unreal".into(), Json::Arr(list.iter().map(one).collect()))])
    }

    #[test]
    fn the_engine_is_the_version_of_the_project_or_the_first_when_it_names_none() {
        let list = [project("A", Some("5.4")), project("B", None), project("C", Some("5.1"))];
        let all = engines(&[("5.6", "/ue/5.6"), ("5.4", "/ue/5.4")]);
        let path = |name: &str| list.iter().find(|p| p.name == name).unwrap().path.to_str().unwrap().to_string();
        let (p, version, engine) = choose(&list, &path("A"), &all).unwrap();
        assert_eq!((p.name.as_str(), version.as_str(), engine), ("A", "5.4", PathBuf::from("/ue/5.4")));
        assert_eq!(choose(&list, &path("B"), &all).unwrap().1, "5.6");
        assert!(choose(&list, &path("C"), &all).is_none(), "no engine of its version: the app answers");
        assert!(choose(&list, "/not/in/the/list", &all).is_none());
        assert!(choose(&list, &path("B"), &engines(&[])).is_none());
    }

    #[test]
    fn the_editor_gets_the_uproject_and_the_answer_is_the_apps() {
        let dir = std::env::temp_dir().join(format!("kesherd-open-editor-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("FakeEditor");
        std::fs::write(&fake, "").unwrap();
        let host = Recorder::default();
        let p = project("Game", Some("5.4"));
        let answer = start(&host, fake.clone(), &p, "5.4").unwrap();
        assert_eq!((answer.status, answer.body.as_str()), (200, r#"{"ok":true,"engine":"5.4"}"#));
        let launched = host.launched.lock().unwrap();
        assert_eq!(launched.as_slice(), &[(fake.clone(), vec![p.path.join("Game.uproject").to_str().unwrap().to_string()])]);
        drop(launched);
        let missing = start(&host, dir.join("Nope"), &p, "5.4");
        assert!(missing.is_none() && host.launched.lock().unwrap().len() == 1, "a missing program starts nothing");
        assert!(start(&Recorder { fail: true, ..Recorder::default() }, fake, &p, "5.4").is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
