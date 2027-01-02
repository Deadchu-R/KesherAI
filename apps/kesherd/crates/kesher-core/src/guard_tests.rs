use super::*;
use std::collections::{BTreeMap, BTreeSet};

/// An app data folder, an allowed project in it and beside it, and a folder that is not allowed.
struct Setup {
    top: PathBuf,
    app: PathBuf,
    project: PathBuf,
    outside: PathBuf,
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// A link to a folder: a symbolic link, or on Windows a junction (which needs no rights).
fn link(to: &Path, at: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, at).unwrap();
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(at).arg(to).status().unwrap().success());
}

fn text(path: &Path) -> String {
    Json::text(path.to_str().unwrap()).write()
}

fn list_of(paths: &[&Path]) -> String {
    format!("[{}]", paths.iter().map(|p| text(p)).collect::<Vec<_>>().join(","))
}

impl Setup {
    fn new(name: &str) -> Setup {
        let top = std::env::temp_dir().join(format!("kesherd-guard-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(&top).unwrap();
        // A plain path, as the app sends it (on Windows without the `\\?\` of a resolved one).
        let real = fs::canonicalize(&top).unwrap();
        let top = PathBuf::from(real.to_str().unwrap().strip_prefix(r"\\?\").unwrap_or(real.to_str().unwrap()));
        let (app, project, outside) = (top.join("app"), top.join("project"), top.join("outside"));
        for folder in [app.join("kesherd"), app.join("outputs"), project.join("Assets"), project.join(".ssh"), outside.join("Assets")] {
            fs::create_dir_all(folder).unwrap();
        }
        for folder in [&project, &outside] {
            write(&folder.join("a.txt"), "needle in a file");
            write(&folder.join("Assets/a.unity"), "x");
        }
        write(&project.join(".ssh/id_rsa"), "needle KEY");
        write(&project.join(".env"), "needle=TOKEN");
        write(&app.join("config.json"), "{}");
        link(&outside, &project.join("out"));
        link(&project.join(".ssh"), &project.join("hidden"));
        let setup = Setup { top, app, project, outside };
        setup.roots(&list_of(&[&setup.project, &setup.app.join("outputs")]), &list_of(&[&setup.project.join("claude")]));
        setup
    }

    fn roots(&self, roots: &str, sessions: &str) {
        write(&self.app.join(ROOTS_FILE), &format!("{{\"roots\":{roots},\"sessions\":{sessions}}}"));
    }

    fn permits(&self, method: &str, target: &str, headers: &[(&str, &Path)], body: &str) -> bool {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let headers = headers.iter().map(|(n, v)| (n.to_string(), encode(v.to_str().unwrap()))).collect();
        let head = Request { method: method.into(), path: path.into(), query: query.into(), headers };
        permits(&head, body.as_bytes(), Some(&self.app))
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.top);
    }
}

fn encode(value: &str) -> String {
    value.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The body that names `path` at `at` (`folders.*.folder`).
fn body_with(at: &str, path: &Path) -> String {
    let parts: Vec<&str> = at.split('.').collect();
    parts.iter().rev().fold(text(path), |inner, key| if *key == "*" { format!("[{inner}]") } else { format!("{{\"{key}\":{inner}}}") })
}

/// A request of a rule whose every path is `path`; `Inside` gets the project `path` is in and its relative part.
fn ask(setup: &Setup, method: &str, pattern: &str, sources: &[Src], path: &Path) -> bool {
    let route = pattern.replace(":id", "x").replace(":kind", "x").replace(":name", "x").replace(":key", "x");
    let mut query = Vec::new();
    let mut headers: Vec<(&str, PathBuf)> = Vec::new();
    let mut body = String::new();
    for src in sources {
        match *src {
            Query(name) | Lines(name) | Repo(name) => query.push(format!("{name}={}", encode(path.to_str().unwrap()))),
            Sessions(name) => query.push(format!("{name}={}", encode(path.to_str().unwrap()))),
            Header(name) => headers.push((name, path.to_path_buf())),
            Body(at) => body = body_with(at, path),
            Data => headers.push((crate::api::DATA_HEADER, setup.app.clone())),
            Inside(..) | Found | Run => unreachable!("tested on their own"),
        }
    }
    let headers: Vec<(&str, &Path)> = headers.iter().map(|(n, p)| (*n, p.as_path())).collect();
    setup.permits(method, &format!("{route}?{}", query.join("&")), &headers, &body)
}

/// Each route family refuses what is outside, a link out, `..` and secrets, and takes what is inside.
#[test]
fn every_route_with_a_path_refuses_what_is_not_allowed() {
    let s = Setup::new("families");
    write(&s.project.join("claude/projects/p/s.jsonl"), "{}");
    write(&s.outside.join("projects/p/s.jsonl"), "{}");
    let bad = [
        s.outside.clone(),
        s.outside.join("a.txt"),
        s.top.clone(),
        s.project.join("..").join("outside"),
        s.project.join("out"),
        s.project.join("out/a.txt"),
        s.project.join("out/not-there-yet"),
        s.project.join(".ssh"),
        s.project.join(".ssh/id_rsa"),
        s.project.join(".env"),
        s.project.join("hidden/id_rsa"),
        s.app.clone(),
        s.app.join("config.json"),
        s.app.join(ROOTS_FILE),
        s.app.join("kesherd"),
    ];
    let mut families = 0;
    for (method, pattern, sources) in rules() {
        // `Data` names no path.
        if sources.iter().all(|x| matches!(x, Data)) || sources.iter().any(|x| matches!(x, Inside(..) | Found | Run)) {
            continue;
        }
        families += 1;
        let sessions = sources.iter().any(|x| matches!(x, Sessions(_)));
        let good = if sessions { s.project.join("claude") } else { s.project.clone() };
        assert!(ask(&s, method, pattern, sources, &good), "{method} {pattern} takes {good:?}");
        for path in &bad {
            assert!(!ask(&s, method, pattern, sources, path), "{method} {pattern} must refuse {path:?}");
        }
        assert!(!ask(&s, method, pattern, sources, Path::new("relative")), "{pattern}");
    }
    assert!(families >= 30, "{families}");
}

#[test]
fn relative_paths_stay_inside_their_project() {
    let s = Setup::new("inside");
    let project = encode(s.project.to_str().unwrap());
    let unity = |rel: &str| s.permits("GET", &format!("/api/unity/scene?project={project}&scene={}", encode(rel)), &[], "");
    let prefab = |rel: &str| s.permits("GET", &format!("/api/project-assets/prefab?path={}", encode(rel)), &[("x-kesher-folder", &s.project)], "");
    assert!(unity("Assets/a.unity") && prefab("Assets/a.unity"));
    for bad in ["Assets/../../outside/Assets/a.unity", "out/Assets/a.unity", "hidden/id_rsa", ".env", "../outside/a.txt", "/etc/passwd"] {
        assert!(!unity(bad) && !prefab(bad), "{bad}");
    }
    // The inspector's read: the project in the header, which is checked as a folder too.
    let inspect = |folder: &Path, rel: &str| s.permits("GET", &format!("/api/games/inspect?engine=unity&path={}", encode(rel)), &[("x-kesher-folder", folder)], "");
    assert!(inspect(&s.project, "Assets/a.unity"));
    for bad in ["Assets/../Assets/a.unity", "out/Assets/a.unity", "hidden/id_rsa", ".env", "../outside/a.txt", "/etc/passwd", "Assets\\..\\..\\outside\\a.txt", "C:/a.unity", "Assets//a.unity"] {
        assert!(!inspect(&s.project, bad), "{bad}");
    }
    assert!(!inspect(&s.outside, "Assets/a.unity") && !inspect(&s.project.join("out"), "Assets/a.unity"));
    assert!(!s.permits("GET", "/api/games/inspect?engine=unity&path=Assets%2Fa.unity", &[], ""));
}

#[test]
fn every_run_kind_refuses_what_is_not_allowed() {
    let s = Setup::new("runs");
    for (kind, folders) in runs() {
        for at in folders.iter() {
            let body = |path: &Path| format!("{{\"kind\":\"{kind}\",{}", &body_with(at, path)[1..]);
            assert!(s.permits("POST", "/v1/runs", &[], &body(&s.project)), "{kind}");
            for path in [s.outside.clone(), s.project.join("out"), s.project.join("../outside"), s.project.join(".ssh")] {
                assert!(!s.permits("POST", "/v1/runs", &[], &body(&path)), "{kind} {path:?}");
            }
        }
    }
    assert!(!s.permits("POST", "/v1/runs", &[], r#"{"kind":"a-new-one","root":"/"}"#));
}

/// A game build writes into the project's `Builds/Web` or a `night-builds` folder of the app, nowhere else.
#[test]
fn a_game_build_writes_only_where_builds_go() {
    let s = Setup::new("build-out");
    let heavy = s.app.with_file_name("heavy");
    fs::create_dir_all(heavy.join("night-builds")).unwrap();
    write(&s.app.join("config.json"), &format!("{{\"heavyDir\":{}}}", Json::text(heavy.to_string_lossy()).write()));
    let body = |out: &Path| format!("{{\"kind\":\"game-build\",\"project\":{},\"out\":{}}}", Json::text(s.project.to_string_lossy()).write(), Json::text(out.to_string_lossy()).write());
    for good in [s.project.join("Builds").join("Web"), s.app.join("night-builds/g/1/g.exe"), heavy.join("night-builds/g/1/g.apk")] {
        assert!(s.permits("POST", "/v1/runs", &[], &body(&good)), "{good:?}");
    }
    for bad in [s.outside.join("g.exe"), s.app.join("g.exe"), heavy.join("g.exe"), s.project.join("g.exe"), s.app.join("night-builds/../config.json")] {
        assert!(!s.permits("POST", "/v1/runs", &[], &body(&bad)), "{bad:?}");
    }
}

/// The voice runs take no path; the one that sets an engine up writes under `engines`, so the app does it itself.
#[test]
fn the_voice_runs_are_listed_and_the_setup_is_declined() {
    let s = Setup::new("voice");
    for kind in ["whisper", "voice-say", "system-voice", "chat-train", "part-seg"] {
        assert!(s.permits("POST", "/v1/runs", &[], &format!("{{\"kind\":\"{kind}\"}}")), "{kind}");
    }
    for body in [r#"{"kind":"voice-install"}"#, r#"{"kind":"voice-install","engine":"f5","nvidia":true}"#] {
        assert!(!s.permits("POST", "/v1/runs", &[], body), "{body}");
    }
}

#[test]
fn a_derived_path_stays_in_its_folder() {
    let s = Setup::new("derived");
    let folder = s.app.join("kesherd");
    write(&folder.join("in.wav"), "x");
    write(&s.app.join("secret"), "x");
    link(&s.outside, &folder.join("link"));
    assert!(derived(&folder, &folder.join("in.wav")));
    for bad in [s.app.join("secret"), folder.join("link/a.txt"), folder.join("../secret"), folder.join("none")] {
        assert!(!derived(&folder, &bad), "{bad:?}");
    }
}

/// What the media prep, the bench and the closed chat open is asked of the same check as a route's paths.
#[test]
fn a_runs_own_code_reads_only_what_a_request_may_name() {
    let s = Setup::new("readable");
    assert!(readable(Some(&s.app), &s.project.join("a.txt")));
    for bad in [s.outside.join("a.txt"), s.project.join("out/a.txt"), s.project.join(".env"), s.app.join("config.json"), s.app.join("kesherd/x")] {
        assert!(!readable(Some(&s.app), &bad), "{bad:?}");
    }
    assert!(!readable(None, &s.project.join("a.txt")));
}

#[test]
fn the_projects_search_takes_only_the_real_home() {
    let s = Setup::new("found");
    let home = home().unwrap();
    let home = home.to_str().unwrap();
    let home = Path::new(home.strip_prefix(r"\\?\").unwrap_or(home));
    let found = |json: String| s.permits("GET", "/api/games/found", &[("x-kesher-projects", Path::new(&json))], "");
    assert!(found(format!("{{\"home\":{}}}", text(home))));
    assert!(found(format!("{{\"home\":{},\"unity\":{}}}", text(home), list_of(&[&s.project]))));
    assert!(!found(format!("{{\"home\":{}}}", text(&s.outside))));
    assert!(!found(format!("{{\"home\":{},\"unity\":{}}}", text(home), list_of(&[&s.outside]))));
    assert!(!found(format!("{{\"home\":{},\"unrealFile\":{}}}", text(home), text(&s.outside.join("a.txt")))));
}

#[test]
fn the_data_folder_is_only_the_apps() {
    let s = Setup::new("data");
    for (method, pattern, _) in rules().filter(|r| r.1.starts_with("/store/") || r.1 == "/api/settings") {
        let route = pattern.replace(":id", "x").replace(":name", "memory");
        assert!(s.permits(method, &route, &[("x-kesher-data", &s.app)], ""), "{route}");
        for bad in [&s.outside, &s.project, &s.app.join("outputs")] {
            assert!(!s.permits(method, &route, &[("x-kesher-data", bad)], ""), "{route} {bad:?}");
        }
    }
    let head = Request { method: "GET".into(), path: "/api/docs".into(), query: String::new(), headers: vec![("x-kesher-data".into(), encode(s.app.to_str().unwrap()))] };
    assert!(!permits(&head, b"", None), "no data folder of its own: nothing");
}

#[test]
fn nothing_is_allowed_without_good_roots() {
    let s = Setup::new("closed");
    let search = |path: &Path| s.permits("GET", &format!("/v1/folder-search?root={}", encode(path.to_str().unwrap())), &[], "");
    assert!(search(&s.project));
    fs::remove_file(s.app.join(ROOTS_FILE)).unwrap();
    assert!(!search(&s.project), "no file");
    write(&s.app.join(ROOTS_FILE), "{\"roots\":");
    assert!(!search(&s.project), "damaged");
    // A drive's root, the home folder, one above it, and one that holds the app's data are not roots.
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap();
    for bad in [s.top.ancestors().last().unwrap(), &home, home.parent().unwrap(), &s.top, &s.app] {
        s.roots(&list_of(&[bad]), "[]");
        assert!(!search(&s.project) && !search(&home) && !search(&s.app.join("outputs")), "{bad:?}");
    }
    assert!(!permits(&Request { method: "GET".into(), path: "/api/new-route".into(), query: String::new(), headers: Vec::new() }, b"", Some(&s.app)));
}

#[test]
fn no_write_route_can_write_the_roots_file() {
    let s = Setup::new("write");
    let before = fs::read_to_string(s.app.join(ROOTS_FILE)).unwrap();
    let host = crate::api::FakeHost { data: Some(s.app.clone()), ..Default::default() };
    for route in crate::port::ROUTES.iter().flat_map(|m| m.iter()).filter(|r| r.pattern.starts_with("/store/") && r.method != "GET") {
        for name in ["kesherd-roots", "kesherd-roots.json", "../kesherd-roots", "..", ""] {
            let head = crate::protocol::parse_request(b"POST /x HTTP/1.1").unwrap();
            let body = br#"{"was":null,"text":"{}","id":"../kesherd-roots","command":"c"}"#.to_vec();
            let request = crate::api::Request { head: &head, params: vec![("id", name.to_string()), ("name", name.to_string())], body };
            (route.handle)(&request, &host);
            assert_eq!(fs::read_to_string(s.app.join(ROOTS_FILE)).unwrap(), before, "{} {name}", route.pattern);
        }
    }
    let download = |path: &str| format!("{{\"kind\":\"download\",\"url\":\"https://huggingface.co/a/b/resolve/main/f\",\"root\":\"models\",\"path\":\"{path}\"}}");
    assert!(s.permits("POST", "/v1/runs", &[], &download("m.gguf")));
    for path in [ROOTS_FILE, "a/kesherd-ROOTS.json", "KESHER~1.JSO"] {
        assert!(!s.permits("POST", "/v1/runs", &[], &download(path)), "{path}");
    }
    // A models folder set to the app's own: kesherd's folder in it stays its own.
    write(&s.app.join("config.json"), &format!("{{\"modelsDir\":{}}}", text(&s.app)));
    for path in ["kesherd/voice/a.json", "Kesherd/scripts/json.json"] {
        assert!(!s.permits("POST", "/v1/runs", &[], &download(path)), "{path}");
    }
}

#[test]
fn no_route_writes_into_engines_or_changes_the_config() {
    let s = Setup::new("engines");
    write(&s.app.join("engines/run.py"), "print()");
    let before = fs::read_to_string(s.app.join("config.json")).unwrap();
    let download = |root: &str, path: &str| {
        let body = format!("{{\"kind\":\"download\",\"url\":\"https://huggingface.co/a/b/resolve/main/f\",\"root\":\"{root}\",\"path\":\"{path}\"}}");
        s.permits("POST", "/v1/runs", &[], &body)
    };
    assert!(download("models", "org/config.json"), "a model's own config.json");
    assert!(!download("engines", "sd/sd.exe"));
    // A models folder set to the app's folder, or into engines.
    write(&s.app.join("config.json"), &format!("{{\"modelsDir\":{}}}", text(&s.app)));
    for path in ["config.json", "CONFIG.json", "last-good/config.json", "engines/run.py", "Engines/new.py"] {
        assert!(!download("models", path), "{path}");
    }
    assert!(download("models", "m.gguf"));
    write(&s.app.join("config.json"), &format!("{{\"modelsDir\":{}}}", text(&s.app.join("engines"))));
    assert!(!download("models", "run.py"));
    // `engines` moved to another drive: a link, and the models folder is where it goes.
    fs::remove_dir_all(s.app.join("engines")).unwrap();
    link(&s.outside, &s.app.join("engines"));
    write(&s.app.join("config.json"), &format!("{{\"modelsDir\":{}}}", text(&s.outside)));
    assert!(!download("models", "run.py"));
    write(&s.app.join("config.json"), &before);

    // The stores write their own fixed files only.
    let host = crate::api::FakeHost { data: Some(s.app.clone()), ..Default::default() };
    for route in crate::port::ROUTES.iter().flat_map(|m| m.iter()).filter(|r| r.pattern.starts_with("/store/") && r.method != "GET") {
        for name in ["config", "config.json", "../config", "engines", "engines/run.py", "../engines/run"] {
            let head = crate::protocol::parse_request(b"POST /x HTTP/1.1").unwrap();
            let body = br#"{"was":null,"text":"{}","id":"../config","command":"c"}"#.to_vec();
            let request = crate::api::Request { head: &head, params: vec![("id", name.to_string()), ("name", name.to_string())], body };
            (route.handle)(&request, &host);
            assert_eq!(fs::read_to_string(s.app.join("config.json")).unwrap(), before, "{} {name}", route.pattern);
            assert!(!s.outside.join("run.json").exists() && !s.outside.join("run.py.json").exists(), "{} {name}", route.pattern);
        }
    }
}

#[test]
fn secrets_are_known_by_name() {
    for bad in [
        "/h/.ssh/config", "/p/.ENV", "/p/.env.local", "/p/prod.env", "/p/server.PEM", "/h/.aws/credentials", "/h/.config/gh/hosts.yml",
        "/h/AppData/Local/Google/Chrome/User Data/Default/x", "/h/.mozilla/firefox/p/x", "/p/.git/config", "/d/mcp-auth.json", "/d/server-key.sealed",
    ] {
        assert!(secret(Path::new(bad)), "{bad}");
    }
    for good in ["/p/src/config.json", "/p/environment.ts", "/p/.github/x.yml", "/p/keys.ts", "/p/google/maps.ts"] {
        assert!(!secret(Path::new(good)), "{good}");
    }
}

#[test]
fn a_new_route_or_endpoint_needs_a_rule() {
    let served: Vec<(&str, &str)> = crate::port::ROUTES
        .iter()
        .flat_map(|m| m.iter().map(|r| (r.method, r.pattern)))
        .chain(crate::endpoints::ENDPOINTS.iter().map(|e| (e.method, e.path)))
        .collect();
    for (method, path) in &served {
        assert_eq!(rules().filter(|r| (r.0, r.1) == (*method, *path)).count(), 1, "{method} {path}: say in its group's file of guard_rules/ which paths its request names");
    }
    assert_eq!(rules().count(), served.len(), "guard_rules/ names a route that is gone");
    // Every run kind the endpoint starts has its folders named too.
    let endpoint = include_str!("endpoints/runs_start.rs");
    // The kinds named in one list (the voice runs).
    let listed = endpoint.split("let Some(kind) = [").nth(1).and_then(|l| l.split(']').next()).expect("the voice kinds");
    for kind in listed.split(',').map(|k| k.trim().trim_matches('"')) {
        assert!(kind == "voice-install" || runs().any(|(name, _)| *name == kind), "{kind}: add it to the runs of its group in guard_rules/");
    }
    for line in endpoint.lines() {
        if let Some(kind) = line.trim().strip_prefix("Some(\"").and_then(|l| l.split_once("\") =>")) {
            assert!(runs().any(|(name, _)| *name == kind.0), "{}: add it to the runs of its group in guard_rules/", kind.0);
        }
    }
}

/// A route that starts taking a path does so with one of these: the count per file is fixed, so a new one stops here
/// until its rule is in `guard_rules/`.
#[test]
fn a_new_path_from_a_request_is_noticed() {
    const TAKES: [&str; 6] = ["PathBuf::from(", "header_path(", "super::folder(", "folder(req)", "full_path(", "Path::new("];
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut counts = BTreeMap::new();
    for entry in fs::read_dir(src.join("port")).unwrap().chain(fs::read_dir(src.join("endpoints")).unwrap()) {
        let file = entry.unwrap().path();
        let code = fs::read_to_string(&file).unwrap().replace('\r', "");
        let code = code.split("#[cfg(test)]").next().unwrap();
        let lines = code.lines().filter(|l| !l.trim_start().starts_with("//") && TAKES.iter().any(|t| l.contains(t))).count();
        if lines > 0 {
            counts.insert(file.file_name().unwrap().to_str().unwrap().to_string(), lines);
        }
    }
    let expected: BTreeMap<String, usize> = EXPECTED.iter().map(|(f, n)| (f.to_string(), *n)).collect();
    assert_eq!(counts, expected, "a path is taken somewhere new: check guard_rules/ covers it, then update EXPECTED");
}

// library_updates.rs: the status file has its rule; a job log is opened only beside its record in the data folder.
// guests.rs takes no path from a request: it only drops Windows' prefix from a canonical one.
// library_history_ops.rs mounts no route yet (K39's `access`): its rule comes with the route.
// library_readers.rs mounts no route either: the session file it reads must lie under the home it is given; a route needs a
// rule for that home.
// library_projects.rs: the folder check of the projects library only looks whether a folder is there; its route, when
// mounted, needs a rule.
const EXPECTED: &[(&str, usize)] = &[
    ("asset_records.rs", 1), ("bank.rs", 2), ("chat_owner.rs", 1), ("design_proposals.rs", 1), ("engine_conversion.rs", 1),
    ("files.rs", 5), ("folder_size.rs", 1), ("folder_sizes.rs", 4), ("game_checkpoints.rs", 1), ("game_inspect.rs", 1), ("game_source.rs", 3), ("guest_scenes.rs", 1),
    ("games.rs", 1), ("godot_scene.rs", 1), ("guests.rs", 2), ("idea_list.rs", 1), ("image_edit.rs", 1), ("library_history_ops.rs", 1), ("library_import.rs", 1),
    ("library_projects.rs", 1),
    ("library_readers.rs", 1), ("library_updates.rs", 3), ("lsp_open.rs", 1), ("mod.rs", 3), ("models.rs", 1), ("night_builds.rs", 1), ("project_assets.rs", 1),
    ("routines.rs", 1), ("run_changes.rs", 4), ("scenes.rs", 1), ("session_worktree.rs", 1), ("sessions.rs", 1), ("skills_list.rs", 1), ("smi.rs", 2), ("turn_chats.rs", 1), ("turn_routes.rs", 3), ("unity_projects.rs", 2), ("unity_scene.rs", 2),
    ("unreal_files.rs", 2),
];

/// The tables as one file had them, before each group got its own: `rule <method> <pattern> <paths>` and `run <kind>
/// <paths>`. Written from the compiled tables of that code. A rule changed on purpose changes its line here too.
const BEFORE_SPLIT: &str = include_str!("../tests/fixtures/guard-rules-before-split.txt");

/// Whether two patterns can fit the same path, as far as the shorter one goes.
fn may_meet(a: &str, b: &str) -> bool {
    a.split('/').zip(b.split('/')).all(|(a, b)| a == b || a.starts_with(':') || b.starts_with(':'))
}

fn under(pattern: &str, prefix: &str) -> bool {
    pattern.strip_prefix(prefix).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// What is wrong with the groups' tables for these served routes: nothing when every route has exactly one rule, in the
/// one group that owns its path, and no two rules could be picked for the same request by the order of the files.
fn faults(groups: &[(&str, &Group)], served: &[(&str, &str)]) -> Vec<String> {
    let mut out = Vec::new();
    let all: Vec<(&str, &Rule)> = groups.iter().flat_map(|(name, g)| g.rules.iter().map(|r| (*name, r))).collect();
    for (method, path) in served {
        let count = all.iter().filter(|(_, r)| (r.0, r.1) == (*method, *path)).count();
        if count != 1 {
            out.push(format!("{method} {path}: {count} rules"));
        }
    }
    for (i, (name, rule)) in all.iter().enumerate() {
        let (method, pattern, _) = **rule;
        if !served.contains(&(method, pattern)) {
            out.push(format!("{name}: {method} {pattern} is not served"));
        }
        for (other, second) in &all[i + 1..] {
            let same_rank = pattern.split('/').count() == second.1.split('/').count() && pattern.matches(':').count() == second.1.matches(':').count();
            if method == second.0 && same_rank && may_meet(pattern, second.1) {
                out.push(format!("{method} {pattern} ({name}) and {} ({other}) fit one request", second.1));
            }
        }
    }
    let mut kinds = BTreeSet::new();
    for (i, (name, group)) in groups.iter().enumerate() {
        for (method, pattern, _) in group.rules {
            if !group.owns.iter().any(|p| under(pattern, p)) {
                out.push(format!("{name}: {method} {pattern} is not one of its paths"));
            }
        }
        for prefix in group.owns {
            if !group.rules.iter().any(|r| under(r.1, prefix)) {
                out.push(format!("{name}: owns {prefix} and has no rule there"));
            }
            for (other, second) in &groups[i + 1..] {
                for theirs in second.owns.iter().filter(|theirs| may_meet(prefix, theirs)) {
                    out.push(format!("{name} {prefix} and {other} {theirs} overlap"));
                }
            }
        }
        for (kind, _) in group.runs {
            if !kinds.insert(*kind) {
                out.push(format!("{name}: run kind {kind} is listed twice"));
            }
        }
    }
    out
}

fn served() -> Vec<(&'static str, &'static str)> {
    crate::port::ROUTES
        .iter()
        .flat_map(|m| m.iter().map(|r| (r.method, r.pattern)))
        .chain(crate::endpoints::ENDPOINTS.iter().map(|e| (e.method, e.path)))
        .collect()
}

#[test]
fn every_group_names_only_its_own_paths() {
    let names: Vec<&str> = groups::GROUPS.iter().map(|(name, _)| *name).collect();
    assert_eq!(names, ["agents", "chats", "connectors", "data", "devices", "games", "helpers", "machine", "models", "settings", "tasks", "tools", "turns"]);
    assert_eq!(faults(groups::GROUPS, &served()), Vec::<String>::new());
}

#[test]
fn a_route_with_no_rule_or_two_fails() {
    static A: Group = Group { owns: &["/api/a"], rules: &[("GET", "/api/a/:id", &[])], runs: &[("k", &[])] };
    static TWICE: Group = Group { owns: &["/api/a"], rules: &[("GET", "/api/a/:id", &[])], runs: &[] };
    static OUTSIDE: Group = Group { owns: &["/api/b"], rules: &[("GET", "/api/a/x", &[])], runs: &[("k", &[])] };
    static WIDE: Group = Group { owns: &["/api"], rules: &[("GET", "/api/c", &[])], runs: &[] };
    static TIE: Group = Group { owns: &["/api/t"], rules: &[("GET", "/api/t/:id/y", &[]), ("GET", "/api/t/x/:name", &[])], runs: &[] };
    let route = [("GET", "/api/a/:id")];
    assert_eq!(faults(&[("a", &A)], &route), Vec::<String>::new());
    let has = |groups: &[(&str, &Group)], served: &[(&str, &str)], what: &str| {
        let found = faults(groups, served);
        assert!(found.iter().any(|f| f.contains(what)), "{what}: {found:?}");
    };
    has(&[("a", &A)], &[("GET", "/api/a/:id"), ("GET", "/api/new")], "GET /api/new: 0 rules");
    has(&[("a", &A), ("b", &TWICE)], &route, "2 rules");
    has(&[("a", &A), ("b", &TWICE)], &route, "overlap");
    has(&[("a", &A), ("b", &OUTSIDE)], &route, "not one of its paths");
    has(&[("a", &A), ("b", &OUTSIDE)], &route, "listed twice");
    has(&[("a", &A), ("w", &WIDE)], &route, "overlap");
    has(&[("t", &TIE)], &[("GET", "/api/t/:id/y"), ("GET", "/api/t/x/:name")], "fit one request");
}

/// The split changed no access rule: each old line is there as it was, and a request still gets the same one.
#[test]
fn every_rule_from_before_the_split_is_unchanged() {
    let now: BTreeSet<String> = rules()
        .map(|(method, pattern, sources)| format!("rule {method} {pattern} {sources:?}"))
        .chain(runs().map(|(kind, folders)| format!("run {kind} {folders:?}")))
        .collect();
    let (mut old_rules, mut old_runs) = (0, 0);
    for line in BEFORE_SPLIT.lines() {
        assert!(now.contains(line), "changed or gone: {line}");
        let mut parts = line.splitn(4, ' ');
        if parts.next() == Some("rule") {
            old_rules += 1;
            let (method, pattern, sources) = (parts.next().unwrap(), parts.next().unwrap(), parts.next().unwrap());
            let path: Vec<&str> = pattern.split('/').map(|s| if s.starts_with(':') { "x" } else { s }).collect();
            assert_eq!(rule(method, &path.join("/")).map(|s| format!("{s:?}")).as_deref(), Some(sources), "{line}");
        } else {
            old_runs += 1;
        }
    }
    assert!(old_rules > 300 && old_runs > 20, "{old_rules} {old_runs}");
}
