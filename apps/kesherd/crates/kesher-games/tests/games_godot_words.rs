//! The Godot words against their TypeScript (packages/core/src/godot-tools.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::path::PathBuf;

use kesher_games::godot::{Diagnostic, Editor, GodotRun};
use kesher_games::godot_words::*;

struct Fake {
    status: Status,
    editors: Vec<Editor>,
    connect_err: Option<String>,
    exists: bool,
}

impl GodotWordsBridge for Fake {
    fn status(&self) -> Status {
        self.status.clone()
    }
    fn find_godot(&self) -> Vec<Editor> {
        self.editors.clone()
    }
    fn connect_project(&self, dir: &str) -> Result<(), String> {
        assert_eq!(dir, "/p");
        self.connect_err.clone().map_or(Ok(()), Err)
    }
    fn exists(&self, _path: &str) -> bool {
        self.exists
    }
}

fn editor(path: &str, csharp: bool, version: &str) -> Editor {
    Editor { path: PathBuf::from(path), csharp, version: version.to_string() }
}

fn fake() -> Fake {
    Fake {
        status: Status { connected: false, editor: None },
        editors: vec![editor("/g/Godot_v4.3-stable_win64.exe", false, "4.3")],
        connect_err: None,
        exists: true,
    }
}

fn run(ok: bool, code: i32, timed_out: bool, errors: Vec<Diagnostic>, output: &str) -> GodotRun {
    GodotRun { ok, code, timed_out, errors, output: output.to_string() }
}

fn diag(file: &str, line: f64, message: &str) -> Diagnostic {
    Diagnostic { file: file.to_string(), line, message: message.to_string(), kind: "script" }
}

#[test]
fn status_words() {
    let mut f = fake();
    f.status = Status {
        connected: true,
        editor: Some(ConnectedEditor {
            project: "/p".into(),
            engine: "4.3".into(),
            csharp: true,
            project_file: Some("/p/project.godot".into()),
        }),
    };
    f.editors = vec![
        editor("/g/Godot_v4.3-stable_win64.exe", false, "4.3"),
        editor("/g/Godot_v4.3-stable_mono_win64.exe", true, "4.3"),
    ];
    assert_eq!(
        godot_status(&f).output,
        "Connected: /p · Godot 4.3 · C# · /p/project.godot\nGodot editors here: /g/Godot_v4.3-stable_win64.exe; /g/Godot_v4.3-stable_mono_win64.exe (C#/.NET)"
    );
    f.status = Status { connected: false, editor: None };
    f.editors = Vec::new();
    assert_eq!(godot_status(&f).output, "No Godot editor is connected.\nGodot editors here: none found");
    f.status = Status { connected: true, editor: None };
    assert_eq!(godot_status(&f).output, "No Godot editor is connected.\nGodot editors here: none found");
}

#[test]
fn connect_words() {
    let f = fake();
    assert_eq!(
        godot_connect(&f, "/p", false).output,
        "The addon is in the project and Godot 4.3 is opening it. Wait a few seconds, then godot_status."
    );
    assert_eq!(
        godot_connect(&f, "/p\\project.godot", false).output,
        "The addon is in the project and Godot 4.3 is opening it. Wait a few seconds, then godot_status."
    );
    let mut f = fake();
    f.editors = Vec::new();
    assert_eq!(
        godot_connect(&f, "/p", false).output,
        "The addon is in the project. No Godot editor was found here: tell the user to open the project in Godot (Godot 4.2 or newer)."
    );
    let mut f = fake();
    f.exists = false;
    assert_eq!(godot_connect(&f, "/p", false).output, "The addon is in the project; the Godot editor file is missing.");
    let mut f = fake();
    f.connect_err = Some("That folder has no project.godot.".into());
    let a = godot_connect(&f, "/p", false);
    assert!(a.is_error);
    assert_eq!(a.output, "That folder has no project.godot.");
    let mut f = fake();
    f.editors = vec![editor("/g/mono.exe", true, "4.4")];
    assert_eq!(
        godot_connect(&f, "/p", true).output,
        "The addon is in the project and Godot 4.4 (.NET) is opening it. Wait a few seconds, then godot_status."
    );
    assert_eq!(godot_connect_preview("/p"), "Add the KesherAI Bridge addon to /p and open it in Godot.");
    assert_eq!(godot_capture_preview("/p", "res://a.tscn"), "Draw res://a.tscn once in /p (a Godot window opens briefly).");
}

#[test]
fn capture_words() {
    let f = fake();
    let cap = |_: &str, _: &str, _: &str| -> Result<Capture, String> {
        Ok(Capture { png: true, ok: true, run: run(true, 0, false, vec![], "done") })
    };
    assert_eq!(godot_capture(&f, "/p", "res://a.tscn", &cap).output, "The scene's picture is shown to the user.");
    let mut f = fake();
    f.editors = Vec::new();
    let a = godot_capture(&f, "/p", "res://a.tscn", &cap);
    assert!(a.is_error);
    assert_eq!(a.output, "No Godot 4 editor was found here.");
    let cap = |_: &str, _: &str, _: &str| -> Result<Capture, String> {
        Ok(Capture { png: false, ok: false, run: run(false, 1, false, vec![diag("res://a.gd", 2.0, "oops")], "") })
    };
    let a = godot_capture(&fake(), "/p", "res://a.tscn", &cap);
    assert!(a.is_error);
    assert_eq!(a.output, "Godot wrote no picture.\nres://a.gd:2: oops");
    let cap = |_: &str, _: &str, _: &str| -> Result<Capture, String> {
        Ok(Capture { png: true, ok: false, run: run(false, 1, false, vec![diag("res://a.gd", 2.0, "oops")], "") })
    };
    let a = godot_capture(&fake(), "/p", "res://a.tscn", &cap);
    assert!(!a.is_error);
    assert_eq!(a.output, "The scene's picture is shown to the user.\nres://a.gd:2: oops");
}

#[test]
fn format_run_words() {
    assert_eq!(format_godot_run(&run(true, 0, false, vec![], "tail")), "OK\ntail");
    assert_eq!(format_godot_run(&run(false, 3, false, vec![], "tail")), "Exit 3\ntail");
    assert_eq!(format_godot_run(&run(false, 0, true, vec![], "tail")), "Godot did not finish in time (stopped).\ntail");
    assert_eq!(
        format_godot_run(&run(false, 1, false, vec![diag("res://a.gd", 2.0, "oops"), diag("", 0.0, "plain")], "")),
        "res://a.gd:2: oops\nplain"
    );
    assert_eq!(format_godot_run(&run(false, 1, false, vec![diag("res://a.gd", 0.0, "no line")], "")), "res://a.gd: no line");
    assert_eq!(format_godot_run(&run(true, 0, false, vec![], "שלום עולם")), "OK\nשלום עולם");
}

#[test]
fn specs() {
    assert_eq!(godot_status_spec().0, "godot_status");
    assert_eq!(godot_connect_spec().0, "godot_connect");
    assert_eq!(godot_capture_spec().0, "godot_capture");
    assert!(godot_capture_spec().1.contains("res://….tscn"));
}

#[test]
fn golden_cases() {
    let text = include_str!("../../kesher-core/tests/fixtures/godot_words.jsonl");
    let mut lines = 0;
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let value: kesher_core::json::Value = kesher_core::json::Value::parse(line).expect("a golden line");
        assert_eq!(value.write(), line);
        let get = |v: &kesher_core::json::Value, k: &str| v.get(k).cloned().expect("a key");
        let str_of = |v: &kesher_core::json::Value, k: &str| get(v, k).as_str().expect("a text").to_string();
        let (input, out) = (get(&value, "in"), get(&value, "out"));
        let answer = match str_of(&value, "fn").as_str() {
            "status" => {
                let mut f = fake();
                f.editors = Vec::new();
                if get(&input, "connected").write() == "true" {
                    f.status = Status {
                        connected: true,
                        editor: Some(ConnectedEditor {
                            project: "שלום".into(),
                            engine: "4.3".into(),
                            csharp: true,
                            project_file: Some("/p/project.godot".into()),
                        }),
                    };
                    f.editors = vec![
                        editor("/g/Godot_v4.3-stable_win64.exe", false, "4.3"),
                        editor("/g/Godot_v4.3-stable_mono_win64.exe", true, "4.3"),
                    ];
                }
                godot_status(&f)
            }
            "connect" => {
                let mut f = fake();
                f.editors = Vec::new();
                godot_connect(&f, &str_of(&input, "project"), get(&input, "csharp").write() == "true")
            }
            "capture" => {
                let mut f = fake();
                f.editors = Vec::new();
                let none = |_: &str, _: &str, _: &str| -> Result<Capture, String> { Err("not called".into()) };
                godot_capture(&f, &str_of(&input, "project"), &str_of(&input, "scene"), &none)
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(answer.output, str_of(&out, "output"), "{line}");
        assert_eq!(answer.is_error.to_string(), get(&out, "isError").write(), "{line}");
        lines += 1;
    }
    assert!(lines > 0);
}
