//! `GET /api/unity/scripts` (K66) and `GET /api/games/found` (K146, not a route of the app), as `listUnityScripts` and
//! `findGameProjects` of packages/core/src/game-projects.ts answer them; read-only. Change both sides together. The app
//! names the project it works on in `x-kesher-folder`, and what it knows (with the user's home) in `x-kesher-projects`.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::games_api::{GameProject, Known};
use crate::protocol;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/unity/scripts", handle: |req, host| scripts(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/games/found", handle: |req, host| found(req, host).unwrap_or_else(Response::declined) },
];

/// Less than the app waits, so a walk the app gave up on does not go on.
const MAX_TIME: Duration = Duration::from_secs(4);

fn scripts(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let project = super::folder(req)?;
    let (scripts, folders, partial) = host.games()?.unity_scripts(&project, Instant::now() + MAX_TIME)?;
    Some(Response::ok(&Json::Obj(vec![
        ("scripts".into(), Json::Arr(scripts.into_iter().map(Json::text).collect())),
        ("folders".into(), Json::number(folders as f64)),
        ("partial".into(), Json::Bool(partial)),
    ])))
}

/// The header of what the app knows: `{home, appData?, unity?, unrealFile?, godot?}`, percent-encoded JSON.
const KNOWN_HEADER: &str = "x-kesher-projects";

/// A full path, as a JSON string.
fn full(value: &Json) -> Option<PathBuf> {
    Some(PathBuf::from(value.as_str()?)).filter(|p| p.is_absolute())
}

/// The full paths of a list; none when the key is absent. A relative one declines: Node resolves it from the app's folder.
fn fulls(known: &Json, key: &str) -> Option<Vec<PathBuf>> {
    match known.get(key) {
        None => Some(Vec::new()),
        Some(Json::Arr(list)) => list.iter().map(full).collect(),
        Some(_) => None,
    }
}

fn found(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (list, _) = known_projects(req, host)?;
    let projects = list.into_iter().map(|p| {
        let mut out = vec![("kind".to_string(), Json::text(p.kind)), ("name".to_string(), Json::text(p.name)), ("path".to_string(), Json::text(p.path.to_str()?))];
        if let Some(engine) = p.engine {
            out.push(("engine".into(), Json::text(engine)));
        }
        Some(Json::Obj(out))
    });
    Some(Response::ok(&Json::Obj(vec![("projects".into(), Json::Arr(projects.collect::<Option<_>>()?))])))
}

/// The projects of the app's search as `x-kesher-projects` asks for it, with what the app already knew. `None` when the
/// header is not in a form kesherd answers.
pub(super) fn known_projects(req: &Request<'_>, host: &dyn Host) -> Option<(Vec<GameProject>, Known)> {
    let text = protocol::form_decode(&req.head.header(KNOWN_HEADER)?.replace('+', "%2B"))?;
    let sent = Json::parse(&text)?;
    let home = full(sent.get("home")?)?;
    let app_data = match sent.get("appData") {
        None => None,
        Some(value) => Some(full(value)?),
    };
    let games = host.games()?;
    if games.unusual_lists(&home, app_data.as_deref()) {
        return None;
    }
    let unreal_file = match sent.get("unrealFile") {
        None => None,
        Some(value) => Some(full(value)?),
    };
    let known = Known { unity: fulls(&sent, "unity")?, unreal_file, godot: fulls(&sent, "godot")? };
    let list = games.find_projects(&known, &home, app_data.as_deref());
    Some((list, known))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An absolute path as a JSON string, built from the current folder so it is absolute on any platform.
    fn absolute_json(name: &str) -> Json {
        let path = std::env::current_dir().unwrap().join(name);
        Json::text(path.to_str().unwrap().to_string())
    }

    #[test]
    fn full_string_becomes_path() {
        let path = std::env::current_dir().unwrap().join("Game");
        assert_eq!(full(&absolute_json("Game")), Some(path));
    }

    #[test]
    fn full_non_string_is_none() {
        assert_eq!(full(&Json::number(1.0)), None);
        assert_eq!(full(&Json::Bool(true)), None);
    }

    #[test]
    fn fulls_missing_key_is_empty() {
        let known = Json::Obj(vec![]);
        assert_eq!(fulls(&known, "unity"), Some(Vec::new()));
    }

    #[test]
    fn fulls_array_of_strings() {
        let known = Json::Obj(vec![("unity".into(), Json::Arr(vec![absolute_json("A"), absolute_json("B")]))]);
        let expected = vec![
            std::env::current_dir().unwrap().join("A"),
            std::env::current_dir().unwrap().join("B"),
        ];
        assert_eq!(fulls(&known, "unity"), Some(expected));
    }

    #[test]
    fn fulls_array_with_non_string_item_is_none() {
        let known = Json::Obj(vec![("unity".into(), Json::Arr(vec![absolute_json("A"), Json::number(1.0)]))]);
        assert_eq!(fulls(&known, "unity"), None);
    }
}
