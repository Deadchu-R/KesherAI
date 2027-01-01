//! Replays fixtures/tools_search.jsonl (written by packages/agent/src/tool-search.identity.test.ts) against `tools_search`.
//! Where it differs on purpose is tested on its own, as are `js_pattern` and `tool_set`.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::agent::api::{ToolCall, ToolRunner};
use kesher_core::agent_files::Roots;
use kesher_tools::js_pattern::{js_refuses, rust_pattern};
use kesher_tools::tool_set::ToolSet;
use kesher_tools::tools_files_rest::FileTools;
use kesher_tools::tools_search::{SearchTool, APP_PATTERN};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/tools_search.jsonl");

/// A fresh folder for one test, removed when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kesherd-tools-search-{}-{name}", std::process::id()));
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

    fn roots(&self) -> Roots {
        Roots { workspace: Some(self.0.join("ws")), extra: vec![self.0.join("given")] }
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

fn with(key: &str, value: &str) -> Value {
    Value::Obj(vec![(key.into(), Value::text(value))])
}

/// `<base>` and what follows it, with `/` on every system.
fn plain(text: &str, base: &str) -> String {
    let mut parts = text.replace(base, "<base>").split("<base>").map(str::to_string).collect::<Vec<_>>();
    for part in parts.iter_mut().skip(1) {
        let end = part.find(|c: char| c.is_whitespace() || ":,)".contains(c)).unwrap_or(part.len());
        *part = part[..end].replace('\\', "/") + &part[end..];
    }
    parts.join("<base>")
}

#[test]
fn replays_the_typescript() {
    let dir = TempDir::new("replay");
    let base = dir.0.to_string_lossy().into_owned();
    let mut tools = SearchTool::new(dir.roots());
    let stop = AtomicBool::new(false);
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).unwrap();
        let text = |k: &str| case.get(k).and_then(Value::as_str).unwrap_or_default();
        if text("op") == "files" {
            let Some(Value::Arr(files)) = case.get("files") else { panic!("files") };
            for file in files {
                let Value::Arr(f) = file else { panic!("a file") };
                dir.write(f[0].as_str().unwrap(), &f[1].as_str().unwrap().repeat(f[2].as_f64().unwrap() as usize));
            }
            continue;
        }
        let Some(Value::Obj(input)) = case.get("input") else { panic!("input") };
        let input = input.iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.clone(), |s| Value::Str(s.replace("<base>", &base))))).collect();
        match tools.run(&call(text("tool"), Value::Obj(input)), &stop) {
            Ok(out) => assert_eq!(plain(&out.output, &base), text("output"), "{line}"),
            Err(why) => assert_eq!(plain(&why, &base), text("error"), "{line}"),
        }
        seen += 1;
    }
    assert!(seen > 10);
}

#[test]
fn what_only_the_app_searches_is_left_to_it() {
    let dir = TempDir::new("left");
    let tools = SearchTool::new(dir.roots());
    let stop = AtomicBool::new(false);
    for pattern in ["(?=a)b", "(a)\\1", "x*", "a{,2}"] {
        assert_eq!(tools.call(&call("search", with("pattern", pattern)), &stop), Err(APP_PATTERN.into()), "{pattern}");
    }
    assert_eq!(tools.call(&call("search", with("pattern", "(")), &stop), Err("Invalid regular expression: /(/i".into()));
    assert!(tools.call(&call("search", Value::Obj(vec![("pattern".into(), Value::text("a")), ("path".into(), Value::text("../out"))])), &stop).is_err());
    assert_eq!(tools.call(&call("search", with("pattern", "a")), &AtomicBool::new(true)), Err("Stopped.".into()));
    let none = SearchTool::new(Roots::default()).call(&call("search", with("pattern", "a")), &stop).unwrap_err();
    assert!(none.starts_with("This conversation has no project folder."), "{none}");
}

#[test]
fn patterns_are_read_as_javascript_reads_them() {
    let same = [("a\\d+\\w", "a[0-9]+[0-9A-Za-z_]"), ("[\\d\\w]\\D", "[0-90-9A-Za-z_][^0-9]"), ("\\bx\\.", "(?-u:\\b)x\\."), ("a.b", "a[^\\r\\n\\x{2028}\\x{2029}]b"), ("[^a-z](?:b){2,}", "[^a-z](?:b){2,}")];
    for (js, rust) in same {
        assert_eq!(rust_pattern(js).as_deref(), Some(rust), "{js}");
    }
    for unsupported in ["(?<n>a)", "(?!a)", "a\\1", "a{x}", "[[a]", "[a&&b]", "[]a]", "\\B", "\\u0041", "😀"] {
        assert_eq!(rust_pattern(unsupported), None, "{unsupported}");
    }
    for refused in ["foo(", "a)", "[a", "a\\", "*a", "(+a)", "a|?", "a**", "a{2}{3}", "a{3,2}", "^*", "a??+", "\\b+"] {
        assert!(js_refuses(refused), "{refused}");
    }
    for accepted in ["a*?", "a{2}?", "(?:a)+", "(?=a)", "a{", "a{,2}", "[(*]", "\\(+", "()*", "]", "[]"] {
        assert!(!js_refuses(accepted), "{accepted}");
    }
}

#[test]
fn a_set_runs_each_call_with_its_runner() {
    let dir = TempDir::new("set");
    dir.write("ws/a.txt", "a");
    let mut set = ToolSet::default().with(SearchTool::new(dir.roots())).with(FileTools::new(dir.roots()));
    let stop = AtomicBool::new(false);
    let names: Vec<String> = set.specs().into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["search", "view_image", "send_file", "open_in_chat"]);
    assert_eq!(set.run(&call("search", with("pattern", "a")), &stop).unwrap().output, "a.txt:1: a");
    assert!(set.run(&call("open_in_chat", with("path", "a.txt")), &stop).is_ok());
    assert_eq!(set.run(&call("run_command", Value::Obj(Vec::new())), &stop), Err("There is no tool called \"run_command\".".into()));
}
