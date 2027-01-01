//! Replays fixtures/tools_files_rest.jsonl (written by packages/agent/src/tool-files-rest.identity.test.ts) against
//! `tools_files_rest`. The stricter rules are tested on their own.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolRunner};
use kesher_core::agent_files::Roots;
use kesher_tools::tools_files_rest::FileTools;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/tools_files_rest.jsonl");

/// A fresh folder for one test, removed when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kesherd-files-rest-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("ws")).unwrap();
        fs::create_dir_all(dir.join("given")).unwrap();
        TempDir(fs::canonicalize(dir).unwrap())
    }

    fn write(&self, path: &str, text: &str) {
        let full = self.0.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, text).unwrap();
    }

    fn tools(&self) -> FileTools {
        FileTools::new(Roots { workspace: Some(self.0.join("ws")), extra: vec![self.0.join("given")] })
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call(tool: &str, arguments: Value) -> ToolCall {
    ToolCall { id: "1".into(), name: tool.into(), arguments }
}

fn path(value: &str) -> Value {
    Value::Obj(vec![("path".into(), Value::text(value))])
}

#[test]
fn replays_the_typescript() {
    let dir = TempDir::new("replay");
    let base = dir.0.to_string_lossy().into_owned();
    let mut tools = dir.tools();
    let stop = AtomicBool::new(false);
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).unwrap();
        let text = |k: &str| case.get(k).and_then(Value::as_str).unwrap_or_default();
        match text("op") {
            "files" => {
                let Some(Value::Arr(files)) = case.get("files") else { panic!("files") };
                for file in files {
                    let Value::Arr(f) = file else { panic!("a file") };
                    let times = f[2].as_f64().unwrap() as usize;
                    dir.write(f[0].as_str().unwrap(), &f[1].as_str().unwrap().repeat(times));
                }
            }
            "call" => {
                let Some(Value::Obj(input)) = case.get("input") else { panic!("input") };
                let input = input.iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.clone(), |s| Value::Str(s.replace("<base>", &base))))).collect();
                let plain = |s: &str| s.replace(&base, "<base>").replace('\\', "/");
                match tools.run(&call(text("tool"), Value::Obj(input)), &stop) {
                    Ok(mut out) => {
                        out.output = plain(&out.output);
                        assert_eq!(out.to_value().write(), case.get("result").map(Value::write).unwrap_or_default(), "{line}");
                    }
                    Err(why) => assert_eq!(plain(&why), text("error"), "{line}"),
                }
                seen += 1;
            }
            _ => {
                let Some(Value::Arr(copies)) = case.get("copies") else { panic!("copies") };
                for (name, want) in ["..dots", "report.pdf", "report (2).pdf", "report (3).pdf", ".env", ".env (2)", "noext (2)"].iter().zip(copies) {
                    assert_eq!(fs::read_to_string(dir.0.join("ws/sent").join(name)).ok().as_deref(), want.as_str(), "{name}");
                }
            }
        }
    }
    assert!(seen > 60);
}

#[test]
fn a_picture_of_exactly_the_limit_is_shown() {
    let dir = TempDir::new("limit");
    dir.write("ws/limit.png", &"0".repeat(8 * 1024 * 1024));
    let out = dir.tools().call(&call("view_image", path("limit.png"))).unwrap();
    assert_eq!(out.output, "Looking at limit.png (8192 KB).");
}

#[cfg(unix)]
#[test]
fn links_that_lead_outside_are_not_followed() {
    use std::os::unix::fs::symlink;
    let dir = TempDir::new("links");
    dir.write("out/secret.png", "secret");
    dir.write("given/a.txt", "a");
    symlink("../out/secret.png", dir.0.join("ws/pic.png")).unwrap();
    assert!(dir.tools().call(&call("view_image", path("pic.png"))).is_err());
    assert!(dir.tools().call(&call("send_file", path("pic.png"))).is_err());
    // A `sent` folder that is a link out takes no copy.
    symlink("../out", dir.0.join("ws/sent")).unwrap();
    let from = dir.0.join("given/a.txt");
    assert!(dir.tools().call(&call("send_file", path(from.to_str().unwrap()))).is_err());
    assert!(!dir.0.join("out/a.txt").exists());
    // A link with no target under the copy's name is not written through.
    fs::remove_file(dir.0.join("ws/sent")).unwrap();
    fs::create_dir(dir.0.join("ws/sent")).unwrap();
    symlink("../../out/new.txt", dir.0.join("ws/sent/a.txt")).unwrap();
    let out = dir.tools().call(&call("send_file", path(from.to_str().unwrap()))).unwrap();
    assert_eq!(out.files, Some(vec!["sent/a (2).txt".to_string()]));
    assert!(!dir.0.join("out/new.txt").exists());
}

#[test]
fn specs_are_the_apps_own() {
    let dir = TempDir::new("specs");
    let names: Vec<String> = dir.tools().specs().into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["view_image", "send_file", "open_in_chat"]);
}
