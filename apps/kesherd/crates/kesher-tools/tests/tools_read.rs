//! Replays fixtures/tools_read.jsonl (written by packages/agent/src/tool-read.identity.test.ts) against `tools_read`.
//! The differences from the TypeScript are tested on their own.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::agent::api::{ToolCall, ToolRunner};
use kesher_core::agent_files::Roots;
use kesher_tools::tools_read::ReadTools;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/tools_read.jsonl");

/// A fresh folder for one test, removed when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kesherd-tools-read-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("ws")).unwrap();
        fs::create_dir_all(dir.join("given")).unwrap();
        TempDir(fs::canonicalize(dir).unwrap())
    }

    fn write(&self, path: &str, data: &[u8]) {
        let full = self.0.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, data).unwrap();
    }

    fn tools(&self) -> ReadTools {
        ReadTools::new(Roots { workspace: Some(self.0.join("ws")), extra: vec![self.0.join("given")] })
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run(tools: &mut ReadTools, tool: &str, arguments: Value) -> Result<String, String> {
    tools.run(&ToolCall { id: "1".into(), name: tool.into(), arguments }, &AtomicBool::new(false)).map(|o| o.output)
}

fn object(members: &[(&str, &str)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| ((*k).into(), Value::text(*v))).collect())
}

#[test]
fn replays_the_typescript() {
    let dir = TempDir::new("replay");
    let base = dir.0.to_string_lossy().into_owned();
    let mut tools = dir.tools();
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).unwrap();
        let text = |k: &str| case.get(k).and_then(Value::as_str);
        match text("op").unwrap() {
            "files" => {
                let Some(Value::Arr(files)) = case.get("files") else { panic!("files") };
                for file in files {
                    let Value::Arr(f) = file else { panic!("a file") };
                    let times = f[2].as_f64().unwrap() as usize;
                    dir.write(f[0].as_str().unwrap(), f[1].as_str().unwrap().repeat(times).as_bytes());
                }
            }
            "call" => {
                let Some(Value::Obj(input)) = case.get("input") else { panic!("input") };
                let input = input.iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.clone(), |s| Value::Str(s.replace("<base>", &base))))).collect();
                let plain = |s: String| s.replace(&base, "<base>").replace('\\', "/");
                match run(&mut tools, text("tool").unwrap(), Value::Obj(input)) {
                    Ok(out) => assert_eq!(Some(plain(out).as_str()), text("output"), "{line}"),
                    Err(why) => assert_eq!(Some(plain(why).as_str()), text("error"), "{line}"),
                }
                seen += 1;
            }
            other => panic!("unknown op {other}"),
        }
    }
    assert!(seen > 30);
}

#[test]
fn refuses_what_only_the_app_reads_and_what_is_outside() {
    let dir = TempDir::new("refuses");
    dir.write("ws/a.pdf", b"%PDF-1.4");
    dir.write("ws/a.docx", b"PK");
    dir.write("out/secret.txt", b"secret");
    let mut tools = dir.tools();
    for name in ["a.pdf", "a.docx"] {
        let why = run(&mut tools, "read_document", object(&[("path", name)])).unwrap_err();
        assert!(why.starts_with("PDF and Word"), "{why}");
    }
    assert_eq!(run(&mut tools, "read_document", object(&[("path", "no.txt")])).unwrap_err(), "no.txt does not exist.");
    assert_eq!(run(&mut tools, "read_document", object(&[("path", ".")])).unwrap_err(), ". is not a file.");
    for tool in ["list_files", "read_file", "read_document", "code_map"] {
        let why = run(&mut tools, tool, object(&[("path", "../out")])).unwrap_err();
        assert!(why.contains("outside the project"), "{tool}: {why}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.0.join("out/secret.txt"), dir.0.join("ws/link.txt")).unwrap();
        for tool in ["read_file", "read_document"] {
            assert!(run(&mut tools, tool, object(&[("path", "link.txt")])).unwrap_err().contains("outside the project"));
        }
    }
    assert!(run(&mut tools, "write_file", object(&[])).unwrap_err().starts_with("There is no tool"));
}

#[test]
fn needs_a_project_folder_and_offers_six_tools() {
    let mut tools = ReadTools::new(Roots { workspace: None, extra: Vec::new() });
    for tool in ["code_map", "find_symbol", "find_assets"] {
        assert_eq!(run(&mut tools, tool, object(&[])).unwrap_err(), "This conversation has no project folder.");
    }
    assert!(run(&mut tools, "list_files", object(&[])).is_err());
    assert_eq!(tools.specs().len(), 6);
    assert!(tools.specs().iter().all(|s| !s.description.is_empty()));
}
