//! `read_file` and `list_files` answer as the TypeScript does: builds the project of `fixtures/agent-files.tsv` (which
//! packages/agent/src/kesherd-files-parity.test.ts writes and checks) and replays its calls. The stricter rules about
//! links are tested on their own.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use kesher_core::agent_files::*;
use kesher_core::agent_rules::Risk;

/// A fresh folder for one test, removed when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kesherd-agent-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        TempDir(fs::canonicalize(dir).unwrap())
    }

    fn write(&self, path: &str, text: &str) {
        let full = self.0.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, text).unwrap();
    }

    fn link(&self, path: &str, to: &str) {
        let full = self.0.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        symlink(to, full).unwrap();
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fields(line: &str) -> Vec<String> {
    line.split('\t')
        .map(|f| {
            let mut out = String::new();
            let mut chars = f.chars();
            while let Some(c) = chars.next() {
                out.push(if c != '\\' {
                    c
                } else {
                    match chars.next() {
                        Some('t') => '\t',
                        Some('n') => '\n',
                        Some('r') => '\r',
                        other => other.expect("an escape"),
                    }
                });
            }
            out
        })
        .collect()
}

#[test]
fn matches_the_typescript() {
    let t = TempDir::new("parity");
    let base = t.0.to_str().unwrap().to_string();
    let roots = Roots { workspace: Some(t.0.join("ws")), extra: vec![t.0.join("given")] };
    let here = |p: &str| p.replace("$B", &base);
    let (mut wrong, mut seen) = (Vec::new(), 0);
    for line in include_str!("fixtures/agent-files.tsv").lines() {
        let f = fields(line);
        let (got, want): (Result<String, String>, &[String]) = match f[0].as_str() {
            "file" => {
                t.write(&f[1], &f[2].repeat(f[3].parse().unwrap()));
                continue;
            }
            "link" => {
                t.link(&f[1], &f[2]);
                continue;
            }
            "list" => (list_files(&roots, &here(&f[1]), &f[2], &AtomicBool::new(false)), &f[3..]),
            "read" => (read_file(&roots, &here(&f[1]), f[2].parse().ok(), f[3].parse().ok()).map(|r| r.body), &f[4..]),
            other => panic!("unknown line kind {other}"),
        };
        seen += 1;
        let ok = got.is_ok();
        let got = got.unwrap_or_else(|e| e).replace(&base, "$B");
        // Where the system refused the call for the TypeScript, the words only have to be a refusal here too.
        let same = (want[0] == "ok") == ok && (want[1] == "system" || want[1] == got);
        if !same {
            let short = |s: &str| s.chars().take(300).collect::<String>();
            wrong.push(format!("{} {:?} {:?}\n  rust {ok} {:?}\n  ts {} {:?}", f[0], f[1], f[2], short(&got), want[0], short(&want[1])));
        }
    }
    assert!(seen > 40, "the fixture was read");
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn links_are_followed_to_their_end() {
    let (t, out) = (TempDir::new("links"), TempDir::new("links-out"));
    out.write("secret.txt", "secret");
    t.write("keep/a.txt", "a");
    let outside = out.0.to_str().unwrap();
    // A link to a link that points out and has no target yet: each alone looks inside.
    t.link("chain", "second");
    t.link("second", &format!("{outside}/new.txt"));
    // A dangling link whose target goes through a folder link that points out.
    t.link("door", outside);
    t.link("through", "door/new.txt");
    // `..` after a folder link is the link target's parent, not the link's.
    t.link("up", "door/../x");
    t.link("loop", "loop");
    let roots = Roots { workspace: Some(t.0.clone()), extra: Vec::new() };
    for path in ["chain", "second", "door", "through", "up", "loop", "door/secret.txt", "door/new.txt", "keep/a.txt\0"] {
        assert!(roots.resolve(path).is_err(), "{path}");
    }
    assert!(roots.resolve("keep/a.txt").is_ok());
    assert!(roots.resolve("keep/new.txt").is_ok());
}

#[test]
fn only_regular_files_are_read() {
    let t = TempDir::new("special");
    let _socket = std::os::unix::net::UnixListener::bind(t.0.join("s")).unwrap();
    let roots = Roots { workspace: Some(t.0.clone()), extra: Vec::new() };
    assert!(read_file(&roots, "s", None, None).unwrap_err().contains("not a regular file"));
    assert!(list_files(&roots, "", "", &AtomicBool::new(true)).is_err());
}

#[test]
fn a_link_to_a_policy_file_asks() {
    let t = TempDir::new("policy");
    t.write("AGENTS.md", "rules");
    t.link("notes.txt", "AGENTS.md");
    t.write("plain.txt", "x");
    let ask = |name: &str| policy_file_ask_resolved(Risk::Write, name, &t.0.join(name));
    assert!(ask("notes.txt").is_some());
    assert!(ask("plain.txt").is_none());
}
