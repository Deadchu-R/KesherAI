//! `GET /api/unreal/projects` (K66, part), as the route of packages/core/src/routes/unreal.ts answers it
//! (`projectsWithPlugin`): the Unreal projects found on this computer, each with the KesherAI Bridge version in it,
//! whether the editor has it open, and whether the plugin supports its engine (`unrealSupport` of engine-support.ts).
//! Read-only. Change both sides together.
//!
//! The app sends what [`super::unity_projects::known_projects`] reads (`x-kesher-projects`, which also names the open
//! editor's `.uproject` as `unrealFile`) and the plugin version it ships as `x-kesher-bridge`. Declined: a header in a
//! form the walk does not answer, no bridge version, a `.uplugin` whose `VersionName` is not text, a file that is not
//! UTF-8. Left in the app: the install queue, `open-editor`, `install`, `install-all` (they start programs).

use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::games::projects::GameProject;

use super::unity_projects::known_projects;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/unreal/projects", handle: |req, host| projects(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/unity/cli", handle: |req, host| cli_info(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/unity/cli/update", handle: |_, host| cli_update(host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/unity/cli/platform", handle: |req, host| cli_platform(req, host).unwrap_or_else(Response::declined) },
];

/// `POST /api/unity/cli/update` (`UnityCli.selfUpdate`): `unity self-update --format json`; `{message}` when it ends
/// with code 0. Declined: every failure (the app words the error from the program's stderr, which kesherd does not
/// see), a host that runs no programs. The app clears its own editor-list cache and checks that the caller is local.
fn cli_update(host: &dyn Host) -> Option<Response> {
    let (code, _) = host.run("unity", &cli_args(&["self-update", "--format", "json"])).ok()?;
    (code == 0).then(|| message("Unity's CLI is up to date."))
}

/// What the app's `installPlatform` accepts: the platform's name and the module it adds.
const PLATFORMS: [(&str, &str); 5] = [("android", "android"), ("ios", "ios"), ("webgl", "webgl"), ("linux", "linux-mono"), ("mac", "mac-mono")];

/// `POST /api/unity/cli/platform` (`UnityCli.installPlatform`, not on Windows): adds a build platform to the editor of
/// the project in `x-kesher-folder`, read from `ProjectSettings/ProjectVersion.txt`. `{message}` on code 0. Declined:
/// Windows (the app opens a PowerShell window there), a platform not on the list, a body that is not JSON, no folder,
/// no version, every failure (as [`cli_update`]).
fn cli_platform(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    if cfg!(windows) {
        return None;
    }
    let body = Json::parse(std::str::from_utf8(&req.body).ok()?)?;
    let Some(Json::Str(platform)) = body.get("platform") else { return None };
    let module = PLATFORMS.iter().find(|(name, _)| name == platform)?.1;
    let text = std::fs::read_to_string(super::folder(req)?.join("ProjectSettings").join("ProjectVersion.txt")).ok()?;
    let version = editor_version(&text)?;
    let args = ["install-modules", "--editor-version", &version, "--module", module, "--child-modules", "--yes", "--accept-eula"];
    let (code, _) = host.run("unity", &cli_args(&args)).ok()?;
    (code == 0).then(|| message(&format!("Added {module} to Unity {version}.")))
}

/// `m_EditorVersion:\s*([\w.]+)`: the first such version, `None` without one.
fn editor_version(text: &str) -> Option<String> {
    let rest = text.split("m_EditorVersion:").nth(1)?.trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.')).unwrap_or(rest.len());
    (end > 0).then(|| rest[..end].to_string())
}

fn message(text: &str) -> Response {
    Response::ok(&Json::Obj(vec![("message".into(), Json::text(text))]))
}

/// The header the app names the running create-project job in.
const JOB_HEADER: &str = "x-kesher-job";
/// What the app puts in front of every Unity CLI call.
const CLI_BASE: [&str; 2] = ["--no-banner", "--non-interactive"];

/// `GET /api/unity/cli` (`UnityCli.cliInfo`): `{cli, version?, editors, job?}` from `unity --version` and
/// `unity editors --installed --format json`, run through [`Host::run`]. The create-project job lives in the app, so
/// the app sends it as `x-kesher-job` (a JSON object) and it is written back as `job`. Declined: a host that runs no
/// programs, a version that is not ASCII, a job that is not an object. Not ported: the app's one-minute cache of the
/// editor list and the PATH it adds.
fn cli_info(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let job = match super::header_text(req.head, JOB_HEADER) {
        None => None,
        Some(text) => Some(Json::parse(&text).filter(|j| matches!(j, Json::Obj(_)))?),
    };
    let (code, out) = host.run("unity", &cli_args(&["--version"])).ok()?;
    let mut fields = Vec::new();
    if code != 0 {
        fields.push(("cli".to_string(), Json::Bool(false)));
        fields.push(("editors".into(), Json::Arr(Vec::new())));
    } else {
        let version = out.split_whitespace().last().unwrap_or("");
        if !version.is_ascii() {
            return None;
        }
        let (_, listed) = host.run("unity", &cli_args(&["editors", "--installed", "--format", "json"])).ok()?;
        fields.push(("cli".to_string(), Json::Bool(true)));
        fields.push(("version".into(), Json::text(&version[..version.len().min(40)])));
        fields.push(("editors".into(), Json::Arr(editor_versions(&listed)?.into_iter().map(Json::text).collect())));
    }
    if let Some(job) = job {
        fields.push(("job".into(), job));
    }
    Some(Response::ok(&Json::Obj(fields)))
}

fn cli_args(rest: &[&str]) -> Vec<String> {
    CLI_BASE.iter().chain(rest).map(|a| a.to_string()).collect()
}

/// `^\d{4}\.\d+\.\d+[abfp]\d+$` as its numbers: `(year, minor, patch, letter, build)`.
fn editor_key(v: &str) -> Option<(u64, u64, u64, u8, u64)> {
    let (year, rest) = v.split_once('.')?;
    let (minor, rest) = rest.split_once('.')?;
    let at = rest.find(|c: char| !c.is_ascii_digit())?;
    let (patch, tail) = rest.split_at(at);
    let letter = *tail.as_bytes().first().filter(|b| b"abfp".contains(b))?;
    let build = &tail[1..];
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if year.len() != 4 || ![year, minor, patch, build].iter().all(|s| digits(s)) {
        return None;
    }
    Some((year.parse().ok()?, minor.parse().ok()?, patch.parse().ok()?, letter, build.parse().ok()?))
}

/// `editorVersions`: every editor version in the answer (anywhere in the JSON but under `errors`/`warnings`; in the
/// whole text when it is not JSON), newest first. `None` for a number too long to compare.
fn editor_versions(stdout: &str) -> Option<Vec<String>> {
    fn walk(v: &Json, depth: u32, out: &mut Vec<String>) {
        if depth > 6 {
            return;
        }
        match v {
            Json::Str(s) if editor_key(s).is_some() => out.push(s.clone()),
            Json::Arr(items) => items.iter().for_each(|x| walk(x, depth + 1, out)),
            Json::Obj(members) => members.iter().filter(|(k, _)| k != "errors" && k != "warnings").for_each(|(_, x)| walk(x, depth + 1, out)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    match Json::parse(stdout.strip_prefix('\u{feff}').unwrap_or(stdout)) {
        Some(json) => walk(&json, 0, &mut found),
        None => {
            // `\b(\d{4}\.\d+\.\d+[abfp]\d+)\b` over the text.
            let b = stdout.as_bytes();
            let word = |i: usize| b.get(i).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_');
            for start in (0..b.len()).filter(|&i| b[i].is_ascii_digit() && (i == 0 || !word(i - 1))) {
                let end = start + b[start..].iter().take_while(|c| c.is_ascii_digit() || **c == b'.' || b"abfp".contains(c)).count();
                if let Some(e) = (start + 1..=end).rev().find(|&e| !word(e) && editor_key(&stdout[start..e]).is_some()) {
                    found.push(stdout[start..e].to_string());
                }
            }
        }
    }
    let mut keyed = Vec::new();
    for v in found {
        keyed.push((editor_key(&v)?, v));
    }
    keyed.sort_by_key(|k| std::cmp::Reverse(k.0));
    keyed.dedup_by(|a, b| a.1 == b.1);
    Some(keyed.into_iter().map(|(_, v)| v).collect())
}

/// The header the app names the plugin version it ships in.
const BRIDGE_HEADER: &str = "x-kesher-bridge";
/// The oldest Unreal the plugin builds on (`UNREAL_MIN`), and the first with the engine's own MCP server.
const UNREAL_MIN: (u64, u64) = (5, 1);
const UNREAL_FULL: (u64, u64) = (5, 8);
/// A `.uplugin` is a few lines; more than this is not one.
const MAX_PLUGIN: u64 = 256 * 1024;

fn projects(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let latest = super::header_text(req.head, BRIDGE_HEADER).filter(|v| !v.is_empty() && v.len() <= 40)?;
    let (found, known) = known_projects(req)?;
    let mut list = Vec::new();
    for p in found.iter().filter(|p| p.kind == "unreal") {
        list.push(project_json(p, known.unreal_file.as_deref())?);
    }
    Some(Response::ok(&Json::Obj(vec![("latest".into(), Json::text(latest)), ("projects".into(), Json::Arr(list))])))
}

/// One project as the app writes it: `{kind, name, path, engine?, plugin, open, support}`.
fn project_json(p: &GameProject, open_file: Option<&Path>) -> Option<Json> {
    let mut out = vec![("kind".to_string(), Json::text(p.kind)), ("name".to_string(), Json::text(p.name.clone())), ("path".to_string(), Json::text(p.path.to_str()?))];
    if let Some(engine) = &p.engine {
        out.push(("engine".into(), Json::text(engine.clone())));
    }
    out.push(("plugin".into(), plugin_version(&p.path)?.map_or(Json::Null, Json::text)));
    out.push(("open".into(), Json::Bool(open_file.is_some_and(|file| file.parent().is_some_and(|dir| same_place(dir, &p.path))))));
    let (supported, known, full) = support(p.engine.as_deref())?;
    out.push(("support".into(), Json::Obj(vec![("supported".into(), Json::Bool(supported)), ("known".into(), Json::Bool(known)), ("full".into(), Json::Bool(full))])));
    Some(Json::Obj(out))
}

/// The plugin's `VersionName`: `Some(None)` when the project has no plugin file (or it cannot be read), `"?"` when the
/// file is not JSON or has no name; `None` (decline) for a name that is not text or a file that is not UTF-8.
fn plugin_version(project: &Path) -> Option<Option<String>> {
    let file = project.join("Plugins").join("KesherAIBridge").join("KesherAIBridge.uplugin");
    let bytes = match std::fs::read(&file) {
        Ok(bytes) if bytes.len() as u64 <= MAX_PLUGIN => bytes,
        Ok(_) => return None,
        Err(_) => return Some(None),
    };
    let text = String::from_utf8(bytes).ok()?;
    if text.is_empty() {
        return Some(None);
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    Some(Some(match Json::parse(text) {
        None => "?".to_string(),
        Some(json) => match json.get("VersionName") {
            None | Some(Json::Null) => "?".to_string(),
            Some(name) => name.as_str()?.to_string(),
        },
    }))
}

/// `majorMinor`: the first `digits.digits` in the text.
fn major_minor(text: &str) -> Option<(u64, u64)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let end = i + bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
        let minor = bytes.get(end + 1..).map_or(0, |rest| rest.iter().take_while(|b| b.is_ascii_digit()).count());
        if bytes.get(end) == Some(&b'.') && minor > 0 {
            // Numbers of more than 9 digits are not versions; the app's floating point would round them.
            if end - i > 9 || minor > 9 {
                return None;
            }
            return Some((text[i..end].parse().ok()?, text[end + 1..end + 1 + minor].parse().ok()?));
        }
        i = end;
    }
    None
}

/// `unrealSupport`: `(supported, known, full)`. `None` for a version number too long to compare the same way.
fn support(engine: Option<&str>) -> Option<(bool, bool, bool)> {
    let Some(engine) = engine else { return Some((true, false, false)) };
    if !engine.bytes().any(|b| b.is_ascii_digit()) {
        return Some((true, false, false));
    }
    match major_minor(engine) {
        None if engine.contains('.') => None,
        None => Some((true, false, false)),
        Some(v) => Some((v >= UNREAL_MIN, true, v >= UNREAL_FULL)),
    }
}

/// `samePath` for two folders: the same names whatever the slash style (and, on Windows, letter case), or the same
/// place through links.
fn same_place(a: &Path, b: &Path) -> bool {
    let plain = |p: &Path| {
        let text = p.to_string_lossy().replace('\\', "/");
        let text = text.trim_end_matches('/').to_string();
        if cfg!(windows) {
            text.to_lowercase()
        } else {
            text
        }
    };
    if plain(a) == plain(b) {
        return true;
    }
    matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Hand-made from `unrealSupport`/`majorMinor` in packages/core/src/engine-support.ts (not generated).
    #[test]
    fn support_follows_unreal_support() {
        assert_eq!(support(None), Some((true, false, false)));
        assert_eq!(support(Some("5.4")), Some((true, true, false)));
        assert_eq!(support(Some("5.8")), Some((true, true, true)));
        assert_eq!(support(Some("5.0")), Some((false, true, false)));
        assert_eq!(support(Some("4.27")), Some((false, true, false)));
        assert_eq!(support(Some("UE_5.10")), Some((true, true, true)));
        assert_eq!(support(Some("{8F1D-3A}")), Some((true, false, false)));
        assert_eq!(major_minor("a1.b2.3"), Some((2, 3)));
    }

    fn project(dir: &Path, engine: Option<&str>) -> GameProject {
        GameProject { kind: "unreal", name: "Game".into(), path: dir.to_path_buf(), engine: engine.map(String::from) }
    }

    #[test]
    fn a_project_is_written_as_the_app_writes_it() {
        let dir = std::env::temp_dir().join(format!("kesherd-unreal-projects-{}", std::process::id()));
        let plugin = dir.join("Plugins").join("KesherAIBridge");
        std::fs::create_dir_all(&plugin).unwrap();
        let none = project_json(&project(&dir, Some("5.4")), None).unwrap().write();
        let path = Json::text(dir.to_str().unwrap()).write();
        assert_eq!(none, format!(r#"{{"kind":"unreal","name":"Game","path":{path},"engine":"5.4","plugin":null,"open":false,"support":{{"supported":true,"known":true,"full":false}}}}"#));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), "\u{feff}{\"VersionName\":\"0.1.33\"}").unwrap();
        let open = dir.join("Game.uproject");
        let with = project_json(&project(&dir, None), Some(&open)).unwrap().write();
        assert_eq!(with, format!(r#"{{"kind":"unreal","name":"Game","path":{path},"plugin":"0.1.33","open":true,"support":{{"supported":true,"known":false,"full":false}}}}"#));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), "{").unwrap();
        assert_eq!(plugin_version(&dir), Some(Some("?".into())));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), "{}").unwrap();
        assert_eq!(plugin_version(&dir), Some(Some("?".into())));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), r#"{"VersionName":5}"#).unwrap();
        assert_eq!(plugin_version(&dir), None, "a name that is not text is the app's");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A host with a fake `unity`: one (exit code, output) per call, and the argv it was called with.
    struct Fake(Vec<(i32, &'static str)>, std::sync::Mutex<Vec<Vec<String>>>);
    impl Host for Fake {
        fn data_dir(&self) -> Option<&Path> {
            None
        }
        fn run(&self, program: &str, args: &[String]) -> Result<(i32, String), String> {
            assert_eq!(program, "unity");
            let mut seen = self.1.lock().unwrap();
            seen.push(args.to_vec());
            self.0.get(seen.len() - 1).map(|(code, out)| (*code, out.to_string())).ok_or_else(|| "no".to_string())
        }
    }

    fn ask(host: &Fake, head: &str) -> Option<String> {
        let head = crate::protocol::parse_request(format!("GET /api/unity/cli HTTP/1.1\r\n{head}\r\n").as_bytes()).unwrap();
        let req = Request { head: &head, params: Vec::new(), body: Vec::new() };
        cli_info(&req, host).map(|r| r.body)
    }

    // Hand-made from `cliInfo`/`editorVersions` in packages/core/src/unity-cli.ts (not generated by the CLI).
    #[test]
    fn the_cli_answers_with_the_apps_argv_and_order() {
        let listed = r#"{"editors":[{"version":"2022.3.9f1"},{"version":"6000.0.23f1"},"2022.3.10f1"],"errors":["2019.4.1f1"]}"#;
        let fake = Fake(vec![(0, "unity 1.2.3\n"), (0, listed)], Default::default());
        let body = ask(&fake, "x-kesher-job: %7B%22state%22%3A%22running%22%7D\r\n").unwrap();
        assert_eq!(body, r#"{"cli":true,"version":"1.2.3","editors":["6000.0.23f1","2022.3.10f1","2022.3.9f1"],"job":{"state":"running"}}"#);
        let seen = fake.1.lock().unwrap().clone();
        assert_eq!(seen[0], ["--no-banner", "--non-interactive", "--version"]);
        assert_eq!(seen[1], ["--no-banner", "--non-interactive", "editors", "--installed", "--format", "json"]);
        let none = Fake(vec![(1, "")], Default::default());
        assert_eq!(ask(&none, "").unwrap(), r#"{"cli":false,"editors":[]}"#);
        assert_eq!(ask(&Fake(vec![], Default::default()), ""), None, "a host that runs nothing declines");
        assert_eq!(editor_versions("a 2022.3.9f1, 2021.2.1b4 x 2022.3.9f1.").unwrap(), ["2022.3.9f1", "2021.2.1b4"]);
    }

    fn post(host: &Fake, path: &str, body: &str, head: &str) -> Option<Response> {
        let raw = format!("POST {path} HTTP/1.1\r\n{head}\r\n");
        let head = crate::protocol::parse_request(raw.as_bytes()).unwrap();
        let req = Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() };
        match path {
            "/api/unity/cli/update" => cli_update(host),
            _ => cli_platform(&req, host),
        }
    }

    // Hand-made from `selfUpdate` in packages/core/src/unity-cli.ts (not generated by the CLI).
    #[test]
    fn update_runs_self_update_and_answers_only_a_success() {
        let ok = Fake(vec![(0, "{}")], Default::default());
        assert_eq!(post(&ok, "/api/unity/cli/update", "", "").unwrap().body, r#"{"message":"Unity's CLI is up to date."}"#);
        assert_eq!(ok.1.lock().unwrap()[0], ["--no-banner", "--non-interactive", "self-update", "--format", "json"]);
        assert!(post(&Fake(vec![(2, "{}")], Default::default()), "/api/unity/cli/update", "", "").is_none(), "an error is the app's");
    }

    // Hand-made from `installPlatform` (the non-Windows branch) in packages/core/src/unity-cli.ts.
    #[cfg(not(windows))]
    #[test]
    fn a_platform_is_added_with_the_apps_argv() {
        let dir = std::env::temp_dir().join(format!("kesherd-unity-platform-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("ProjectSettings")).unwrap();
        std::fs::write(dir.join("ProjectSettings").join("ProjectVersion.txt"), "m_EditorVersion: 2022.3.9f1\nm_EditorVersionWithRevision: 2022.3.9f1 (abc)\n").unwrap();
        let head = format!("x-kesher-folder: {}\r\n", dir.to_str().unwrap());
        let fake = Fake(vec![(0, "")], Default::default());
        let r = post(&fake, "/api/unity/cli/platform", r#"{"platform":"linux"}"#, &head).unwrap();
        assert_eq!(r.body, r#"{"message":"Added linux-mono to Unity 2022.3.9f1."}"#);
        let want = ["--no-banner", "--non-interactive", "install-modules", "--editor-version", "2022.3.9f1", "--module", "linux-mono", "--child-modules", "--yes", "--accept-eula"];
        assert_eq!(fake.1.lock().unwrap()[0], want);
        assert!(post(&fake, "/api/unity/cli/platform", r#"{"platform":"ps5"}"#, &head).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_editor_version_is_the_first_one_named() {
        assert_eq!(editor_version("m_EditorVersion: 6000.0.23f1\n").as_deref(), Some("6000.0.23f1"));
        assert_eq!(editor_version("m_EditorVersion:\n"), None);
        assert_eq!(editor_version("nothing"), None);
    }

    #[test]
    fn the_open_mark_ignores_slash_style_and_trailing_slash() {
        let a = Path::new("/work/Game");
        assert!(same_place(a, Path::new("/work/Game/")));
        assert!(same_place(Path::new("\\work\\Game"), a));
        assert!(!same_place(a, Path::new("/work/Other")));
    }
}
