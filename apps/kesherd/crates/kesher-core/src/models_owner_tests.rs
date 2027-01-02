//! The routes of `port/models_owner.rs` behind their guard rules: what is refused, on made-up folders.

use std::fs::{self, File};
use std::path::{Path, PathBuf};

use super::*;
use crate::guard::{permits, ROOTS_FILE};
use crate::json::Value;
use crate::protocol;

struct Setup {
    top: PathBuf,
    app: PathBuf,
}

fn text(path: &Path) -> String {
    Value::text(path.to_str().unwrap()).write()
}

fn encode(value: &str) -> String {
    value.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

impl Setup {
    /// `app/models` and `added` are model folders, `project` is a root that is not one, `outside` is no root.
    fn new(name: &str) -> Setup {
        let top = std::env::temp_dir().join(format!("kesher-models-owner-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        for folder in ["app/models", "added", "project", "outside"] {
            fs::create_dir_all(top.join(folder)).unwrap();
            fs::write(top.join(folder).join("m.gguf"), "made up").unwrap();
        }
        let real = fs::canonicalize(&top).unwrap();
        let top = PathBuf::from(real.to_str().unwrap().strip_prefix(r"\\?\").unwrap_or(real.to_str().unwrap()));
        let setup = Setup { app: top.join("app"), top };
        setup.config(true);
        let roots: Vec<String> = ["app/models", "added", "project"].iter().map(|f| text(&setup.top.join(f))).collect();
        fs::write(setup.app.join(ROOTS_FILE), format!("{{\"roots\":[{}]}}", roots.join(","))).unwrap();
        setup
    }

    fn config(&self, on: bool) {
        let owner = if on { "kesherd" } else { "app" };
        let config = format!(r#"{{"kesherd":{{"enabled":true,"owners":{{"models":"{owner}"}}}},"modelFolders":[{{"folder":{}}}]}}"#, text(&self.top.join("added")));
        fs::write(self.app.join("config.json"), config).unwrap();
    }

    /// The guard's answer and then, when it lets the request through, the route's status.
    fn ask(&self, route: &Route, path: &str, data: &Path) -> Option<u16> {
        let (query, body) = if route.method == "GET" {
            (format!("path={}", encode(path)), String::new())
        } else {
            let path = Value::text(path).write();
            (String::new(), format!(r#"{{"modelPath":{path},"path":{path}}}"#))
        };
        let head = protocol::Request {
            method: route.method.into(),
            path: route.pattern.into(),
            query,
            headers: vec![(crate::api::DATA_HEADER.to_ascii_lowercase(), encode(data.to_str().unwrap()))],
        };
        permits(&head, body.as_bytes(), Some(&self.app)).then(|| {
            let host = crate::api::FakeHost { data: Some(self.app.clone()), ..Default::default() };
            (route.handle)(&Request { head: &head, params: Vec::new(), body: body.into_bytes() }, &host).status
        })
    }
}

/// The routes whose request names the model file.
fn naming_a_model() -> impl Iterator<Item = &'static Route> {
    ROUTES.iter().filter(|r| !matches!(r.pattern, "/api/engines/llamacpp/settings" | "/api/models/setup" | "/api/models/jobs"))
}

impl Setup {
    /// [`Setup::ask`] with a body of its own.
    fn send(&self, method: &str, pattern: &str, body: &str) -> Option<u16> {
        let route = ROUTES.iter().find(|r| (r.method, r.pattern) == (method, pattern)).unwrap();
        let head = protocol::Request { method: method.into(), path: pattern.into(), query: String::new(), headers: Vec::new() };
        permits(&head, body.as_bytes(), Some(&self.app)).then(|| {
            let host = crate::api::FakeHost { data: Some(self.app.clone()), ..Default::default() };
            (route.handle)(&Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() }, &host).status
        })
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.top);
    }
}

#[test]
fn every_path_route_takes_only_model_folders() {
    let s = Setup::new("folders");
    let at = |p: &str| s.top.join(p).to_str().unwrap().to_string();
    assert_eq!(naming_a_model().count(), 8);
    assert_eq!(ROUTES.len(), 11);
    for route in naming_a_model() {
        let ask = |path: &str| s.ask(route, path, &s.app);
        let name = format!("{} {}", route.method, route.pattern);
        for good in ["app/models/m.gguf", "added/m.gguf"] {
            assert_eq!(ask(&at(good)), Some(501), "{name} {good}");
        }
        // A folder of the app's that holds no models.
        assert_eq!(ask(&at("project/m.gguf")), Some(400), "{name}");
        for bad in [at("outside/m.gguf"), at("app/models/../../outside/m.gguf"), at("app/models/../config.json"), at("app/config.json"), "m.gguf".into()] {
            assert_eq!(ask(&bad), None, "{name} {bad}");
        }
        // Another computer's or app's data folder.
        assert_eq!(s.ask(route, &at("app/models/m.gguf"), &s.top.join("project")), None, "{name}");
    }
}

#[cfg(unix)]
#[test]
fn a_link_out_of_a_model_folder_is_refused() {
    let s = Setup::new("links");
    std::os::unix::fs::symlink(s.top.join("outside"), s.app.join("models/out")).unwrap();
    for route in naming_a_model() {
        assert_eq!(s.ask(route, s.app.join("models/out/m.gguf").to_str().unwrap(), &s.app), None, "{}", route.pattern);
    }
}

#[test]
fn without_a_roots_file_nothing_passes() {
    let s = Setup::new("roots");
    fs::remove_file(s.app.join(ROOTS_FILE)).unwrap();
    for route in naming_a_model() {
        assert_eq!(s.ask(route, s.app.join("models/m.gguf").to_str().unwrap(), &s.app), None, "{}", route.pattern);
    }
}

#[test]
fn the_switch_and_the_lock_decide_who_owns_the_models() {
    let s = Setup::new("lock");
    let owner = ModelsOwner::new();
    let lock = s.app.join("kesherd").join(crate::models_owner::LOCK_FILE);
    let other = || File::options().create(true).truncate(false).write(true).open(&lock).unwrap();
    s.config(false);
    assert_eq!(owner.hold(&s.app), Err(NotOwner::Apps));
    assert!(!lock.exists(), "nothing is made while the switch is off");
    s.config(true);
    assert_eq!(owner.hold(&s.app), Ok(()));
    assert!(other().try_lock().is_err());
    assert_eq!(ModelsOwner::new().hold(&s.app), Err(NotOwner::Held));
    s.config(false);
    assert_eq!(owner.hold(&s.app), Err(NotOwner::Apps));
    assert!(other().try_lock().is_ok(), "let go with the switch off");
}

#[test]
fn engine_arguments_and_the_draft_model_are_checked() {
    let s = Setup::new("arguments");
    let at = |p: &str| text(&s.top.join(p));
    let save = |extra: &str| s.send("PUT", "/api/models/load-settings", &format!(r#"{{"path":{},"settings":{{"extra":{extra}}}}}"#, at("added/m.gguf")));
    assert_eq!(save(r#"["--temp","0.5","--mlock"]"#), Some(501));
    for bad in [r#"["--host","0.0.0.0"]"#, r#"["--mmproj","x.gguf"]"#, r#"["--log-file","x"]"#, r#"[1]"#, r#""--mlock""#] {
        assert_eq!(save(bad), Some(400), "{bad}");
    }
    let draft = |value: &str| s.send("PUT", "/api/engines/llamacpp/settings", &format!(r#"{{"draftModel":{value}}}"#));
    assert_eq!(draft(&at("app/models/m.gguf")), Some(501));
    assert_eq!(draft(&at("project/m.gguf")), Some(400));
    assert_eq!(draft(&at("outside/m.gguf")), None);
    assert_eq!(draft("5"), None);
    assert_eq!(s.send("PUT", "/api/engines/llamacpp/settings", r#"{"parallel":2}"#), Some(501));
    assert_eq!(s.send("POST", "/api/models/setup", r#"{"ids":["a"]}"#), Some(501));
    assert_eq!(s.send("GET", "/api/models/jobs", ""), Some(501));
    s.config(false);
    assert_eq!(save(r#"["--host","x"]"#), Some(501));
}

/// The mounted routes (`port/models_engines.rs`): nothing without the app's data folder named, and nothing passed on.
#[test]
fn the_mounted_engine_routes_need_the_data_folder_and_come_from_the_app() {
    let s = Setup::new("mounted");
    let routes = crate::port::ROUTES.iter().flat_map(|m| m.iter()).filter(|r| r.pattern.starts_with("/api/engines/app") || r.pattern.starts_with("/api/engines/llamacpp") || r.pattern.starts_with("/api/engines/beside"));
    let model = text(&s.top.join("app/models/m.gguf"));
    let body = format!(r#"{{"modelPath":{model},"kind":"chosen","key":"{}"}}"#, "k".repeat(40));
    let named = |data: &Path| (crate::api::DATA_HEADER.to_ascii_lowercase(), encode(data.to_str().unwrap()));
    let mut seen = 0;
    for route in routes.filter(|r| r.pattern != "/api/engines/llamacpp/settings" && r.pattern != "/api/engines/beside/load") {
        seen += 1;
        let mut head = protocol::Request { method: route.method.into(), path: route.pattern.into(), query: String::new(), headers: Vec::new() };
        let may = |head: &protocol::Request| permits(head, body.as_bytes(), Some(&s.app));
        assert!(!may(&head), "{} {} without the data folder", route.method, route.pattern);
        head.headers = vec![named(&s.top)];
        assert!(!may(&head), "{} {} with another folder", route.method, route.pattern);
        head.headers = vec![named(&s.app)];
        assert!(may(&head), "{} {}", route.method, route.pattern);
        let host = crate::api::FakeHost { data: Some(s.app.clone()), ..Default::default() };
        let status = |head: &protocol::Request| (route.handle)(&Request { head, params: Vec::new(), body: body.clone().into_bytes() }, &host).status;
        for passed in ["forwarded", "x-forwarded-for", "x-real-ip", "x-kesher-front", "x-kesher-front-peer"] {
            let mut head = head.clone();
            head.headers.push((passed.into(), "192.0.2.1".into()));
            assert_eq!(status(&head), 403, "{} {passed}", route.pattern);
        }
        // With the models the app's, every one is left to the app.
        s.config(false);
        assert_eq!(status(&head), 501, "{} {}", route.method, route.pattern);
        s.config(true);
    }
    assert_eq!(seen, 12);
}
