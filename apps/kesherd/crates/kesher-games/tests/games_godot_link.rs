//! GE3.2: the Godot link sends a fake editor the same messages and gives the same pictures as the TypeScript
//! (tools/identity/fixtures/godot-link.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

mod fake_editor;

use std::fs;
use std::path::Path;
use std::thread;
use std::time::Duration;

use fake_editor::{pause, Fake, Log, Reply};
use kesher_core::hash::sha256;
use kesher_core::json::Value;
use kesher_games::godot::{capture_godot_frame, Editor, Ran};
use kesher_games::godot_link::GodotLink;

fn word(s: &str) -> Value {
    Value::text(s)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn refused(e: String) -> Value {
    obj(vec![("refused", word(&e))])
}

struct Recording {
    root: String,
    log: Log,
    lines: Vec<Value>,
    line: usize,
}

impl Recording {
    /// Holds what was said and logged since the last step to the recorded step.
    fn step(&mut self, name: &str, said: Value) {
        pause();
        let log: Vec<Value> = self.log.lock().unwrap().drain(..).collect();
        let got = obj(vec![("said", said), ("log", Value::Arr(log))]).write().replace(&self.root, "ROOT");
        let want = self.lines[self.line].get(name).unwrap_or_else(|| panic!("no step {name}")).write();
        assert_eq!(got, want, "{name}");
    }
}

fn usual(_: &str, _: &Value) -> String {
    "{}".to_string()
}

fn hello(project: &str, name: &str, extra: &str) -> String {
    let file = Value::text(format!("{project}/project.godot")).write();
    format!(r#"{{"event":"hello","project":"{name}","engine":"4.4.1","bridge":"0.1.4","projectFile":{file}{extra}}}"#)
}

fn said(r: Result<Value, String>) -> Value {
    r.unwrap_or_else(refused)
}

#[test]
fn the_messages_and_pictures_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-godot-link-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("Example")).unwrap();
    let project = root.join("Example");
    let p = project.to_string_lossy().into_owned();
    let file = project.join("project.godot");
    fs::write(&file, "config_version=5\n\n[application]\n\nconfig/name=\"Example\"\n").unwrap();
    // The recording holds the hash of the addon's script from before it sent the editors' token; only that differs.
    let addon = Value::parse(include_str!("../../kesher-core/tests/fixtures/godot-link-addon.jsonl")).unwrap();
    let hash = |key: &str| addon.get(key).and_then(Value::as_str).unwrap().to_string();
    let fixture = include_str!("../../kesher-core/tests/fixtures/godot-link.jsonl").replace(&hash("before"), &hash("now"));
    let log: Log = Log::default();
    let mut rec = Recording { root: root.to_string_lossy().into_owned(), log: log.clone(), lines: fixture.lines().map(|l| Value::parse(l).unwrap()).collect(), line: 0 };
    let next = std::sync::atomic::AtomicUsize::new(1);
    let id = move || format!("ID{}", next.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let mut bridge = GodotLink::new(Box::new(id), Box::new(|| "NOW".to_string()));
    let link = bridge.link();
    let none = Value::Obj(Vec::new());
    let get = |b: &mut GodotLink| b.request("get", &Value::Obj(Vec::new()));

    // --- the link ---
    let a = said(bridge.request("tree", &none));
    rec.step("notConnected", a);
    let first = Fake::connect(&link, "first", log.clone(), usual);
    first.say("not json");
    first.say(r#"{"id":"nobody","ok":true}"#);
    let request = bridge.request("tree", &none).unwrap_err();
    let status = bridge.status();
    rec.step("attachedWithoutHello", obj(vec![("status", status), ("request", word(&request))]));
    let bad = format!(r#"{{"event":"hello","project":"{}","engine":"{}","projectFile":{},"pid":1.5,"csharp":"yes"}}"#, "p".repeat(130), "e".repeat(70), Value::text(root.join("no/project.godot").to_string_lossy()).write());
    first.say(&bad);
    let a = bridge.status();
    rec.step("helloWithBadParts", a);
    first.say(&hello(&p, "Example", r#","pid":42,"csharp":true"#));
    let a = bridge.status();
    rec.step("hello", a);
    first.answer("get", Reply::Result(r#"{"value":1}"#));
    let a = said(bridge.request("get", &obj(vec![("path", word("A"))])));
    rec.step("answer", a);
    first.answer("get", Reply::Refuse("no node"));
    let a = said(get(&mut bridge));
    rec.step("refusedWithWords", a);
    first.answer("get", Reply::Refuse(""));
    let a = said(get(&mut bridge));
    rec.step("refusedWithout", a);
    first.answer("get", Reply::Silent);
    let a = said(bridge.request_within("get", &none, Duration::from_millis(100)));
    rec.step("noAnswerInTime", a);

    // A second editor comes while the first is asked: the question is rejected at once.
    let other = {
        let (link, log) = (link.clone(), log.clone());
        thread::spawn(move || {
            pause();
            Fake::connect(&link, "second", log, usual)
        })
    };
    let waiting = get(&mut bridge).unwrap_err();
    let second = other.join().unwrap();
    let before = bridge.status();
    second.say(&hello(&p, "Other", ""));
    let after = bridge.status();
    rec.step("secondEditorReplaces", obj(vec![("before", before), ("after", after), ("waiting", word(&waiting))]));
    second.answer("get", Reply::Close);
    let a = said(get(&mut bridge));
    rec.step("disconnectWhileWaiting", a);
    let a = bridge.status();
    rec.step("afterDisconnect", a);

    // --- adding the addon ---
    rec.line = 1;
    let read = || word(&fs::read_to_string(&file).unwrap());
    let connect = |bridge: &GodotLink| bridge.connect(&project).unwrap();
    let result = connect(&bridge);
    let dir = project.join("addons/kesher_bridge");
    let mut names: Vec<String> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    let addon = Value::Obj(names.into_iter().map(|n| (n.clone(), word(&sha256(&fs::read(dir.join(&n)).unwrap())))).collect());
    rec.step("first", obj(vec![("result", result), ("project", read()), ("addon", addon)]));
    let result = connect(&bridge);
    rec.step("again", obj(vec![("result", result), ("project", read())]));
    fs::write(&file, "[editor_plugins]\n\nenabled=PackedStringArray(\"res://addons/other/plugin.cfg\")\n").unwrap();
    let result = connect(&bridge);
    rec.step("besideAnotherPlugin", obj(vec![("result", result), ("project", read())]));
    let a = said(bridge.connect(&root));
    rec.step("noProject", a);

    // --- pictures ---
    rec.line = 2;
    let mut kept: Vec<Value> = Vec::new();
    let tool = |bridge: &mut GodotLink, input: Value, kept: &mut Vec<Value>| {
        let result = bridge.screenshot_tool(&input, &mut |png| {
            kept.push(word(&base64(png)));
            Ok(format!("asset-{}", kept.len()))
        });
        match result {
            Ok(result) => obj(vec![("result", result), ("kept", Value::Arr(std::mem::take(kept)))]),
            Err(e) => refused(e),
        }
    };
    let route = |bridge: &mut GodotLink| match bridge.screenshot(None) {
        Ok(png) => obj(vec![("status", Value::number(200.0)), ("type", word("image/png")), ("base64", word(&base64(&png)))]),
        Err(e) => obj(vec![("status", Value::number(409.0)), ("type", word("application/json; charset=utf-8")), ("body", obj(vec![("error", word(&e))]))]),
    };
    let a = tool(&mut bridge, none.clone(), &mut kept);
    rec.step("toolNotConnected", a);
    let a = route(&mut bridge);
    rec.step("routeNotConnected", a);
    let editor = Fake::connect(&link, "editor", log.clone(), usual);
    editor.say(&hello(&p, "Example", r#","pid":42"#));
    editor.answer("screenshot", Reply::Result(r#"{"png":"bWFkZS11cCBwaWN0dXJl"}"#));
    let a = tool(&mut bridge, none.clone(), &mut kept);
    rec.step("tool", a);
    let a = tool(&mut bridge, obj(vec![("view", word("3d"))]), &mut kept);
    rec.step("tool3d", a);
    let a = tool(&mut bridge, obj(vec![("view", word("side"))]), &mut kept);
    rec.step("toolOtherView", a);
    let a = route(&mut bridge);
    rec.step("route", a);
    editor.answer("screenshot", Reply::Refuse("no view"));
    let a = tool(&mut bridge, none.clone(), &mut kept);
    rec.step("toolRefused", a);
    let a = route(&mut bridge);
    rec.step("routeRefused", a);

    // --- run, stop and opening a project (not in the recording) ---
    bridge.play("run").unwrap();
    bridge.play("stop").unwrap();
    pause();
    let commands: Vec<String> = log.lock().unwrap().drain(..).map(|l| l.get("to editor").and_then(|m| m.get("cmd")).and_then(Value::as_str).unwrap().to_string()).collect();
    assert_eq!(commands, ["run", "stop"]);
    let editors = [false, true].map(|csharp| Editor { path: Path::new("/made-up").join(if csharp { "mono" } else { "plain" }), csharp, version: "4.4".to_string() });
    let mut started = Vec::new();
    let answer = bridge.open_project(&format!("{p}/project.godot"), true, &editors, &mut |exe, args, cwd| started.push((exe.to_path_buf(), args.to_vec(), cwd.to_path_buf()))).unwrap();
    assert_eq!(answer.write(), r#"{"ok":true,"opened":"/made-up/mono"}"#);
    assert_eq!(started, [(Path::new("/made-up/mono").to_path_buf(), ["--editor", "--path", &p].map(str::to_string).to_vec(), Path::new("/made-up").to_path_buf())]);
    assert!(bridge.open_project(&rec.root, false, &editors, &mut |_, _, _| panic!("nothing to open")).is_err());
    editor.close();
    log.lock().unwrap().clear();

    // --- pictures drawn with no editor ---
    let mut shot = 0;
    let mut draw = |rec: &mut Recording, name: &str, scene: &str, frames: &[u32], code: i32, out: &str, timed_out: bool, png: Option<&str>, dir: &Path| {
        shot += 1;
        let tmp = root.join(format!("shot-{shot}"));
        fs::create_dir_all(&tmp).unwrap();
        let tmp_text = tmp.to_string_lossy().into_owned();
        let target = png.map_or_else(|| format!("{tmp_text}/shot.png"), str::to_string);
        let mut exec = |exe: &str, args: &[String], timeout: u64| {
            let args = args.iter().map(|a| word(&a.replace(&tmp_text, "<out>"))).collect();
            log.lock().unwrap().push(obj(vec![("run", word(exe)), ("args", Value::Arr(args)), ("timeoutMs", Value::number(timeout as f64))]));
            for n in frames {
                fs::write(tmp.join(format!("shot{n:08}.png")), format!("frame {n}")).unwrap();
            }
            Ran { code, out: out.to_string(), timed_out }
        };
        let said = match capture_godot_frame("godot", dir, scene, &target, &mut exec) {
            Ok((frame, run)) => {
                let mut said = vec![("ok", Value::Bool(run.to_value().get("ok") == Some(&Value::Bool(true)) && frame.is_some()))];
                if let Some(frame) = frame {
                    said.push(("frame", word(&fs::read_to_string(frame).unwrap())));
                }
                said.push(("run", run.to_value()));
                obj(said)
            }
            Err(e) => refused(e),
        };
        rec.step(name, said);
    };
    let at = project.as_path();
    draw(&mut rec, "drawn", "res://a.tscn", &[0, 1], 0, "", false, None, at);
    draw(&mut rec, "oneFrame", "res://scenes/a b.tscn", &[0], 0, "", false, None, at);
    draw(&mut rec, "noFrame", "res://a.tscn", &[], 1, "ERROR: made-up", false, None, at);
    draw(&mut rec, "drawnWithErrors", "res://a.tscn", &[1], 0, "SCRIPT ERROR: Parse Error: made-up", false, None, at);
    draw(&mut rec, "tooSlow", "res://a.tscn", &[], 1, "", true, None, at);
    draw(&mut rec, "outsideScene", "res://../a.tscn", &[0], 0, "", false, None, at);
    draw(&mut rec, "notAScene", "res://a.gd", &[0], 0, "", false, None, at);
    draw(&mut rec, "relativeOut", "res://a.tscn", &[0], 0, "", false, Some("shot.png"), at);
    draw(&mut rec, "noProject", "res://a.tscn", &[0], 0, "", false, None, &root);
    let _ = fs::remove_dir_all(&root);
}

fn base64(data: &[u8]) -> String {
    const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { char::from(SET[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' });
        }
    }
    out
}
