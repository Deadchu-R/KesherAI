//! GE2.3: the Unity link, the queued moves and the asset files go as the TypeScript recorded them
//! (tools/identity/fixtures/unity-link.ts writes the fixture). A fake editor on 127.0.0.1 and made-up projects.
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_games::unity_edit::write_unity_asset;
use kesher_games::unity_link::{is_loopback, read_ready_file, token_matches, UnityLink, MAX_LINE};
use kesher_games::unity_moves::queue_unity_moves;

fn word(s: &str) -> Value {
    Value::text(s)
}

fn num(n: f64) -> Value {
    Value::number(n)
}

fn flag(b: bool) -> Value {
    Value::Bool(b)
}

fn list(items: impl IntoIterator<Item = Value>) -> Value {
    Value::Arr(items.into_iter().collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn attempt(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("refused", word(&e))]),
    }
}

fn pause(ms: u64) {
    thread::sleep(Duration::from_millis(ms));
}

/// A folder of its own, removed when dropped.
struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(dir.canonicalize().unwrap())
    }
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A fake editor: what it was sent, and whether it was closed.
struct Editor {
    socket: TcpStream,
    lines: Receiver<Option<Value>>,
    closed: bool,
    got: Vec<Value>,
}

impl Editor {
    fn connect(port: u16) -> Editor {
        let socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut reader = socket.try_clone().unwrap();
        let (tx, lines) = channel();
        thread::spawn(move || {
            let mut pending = Vec::new();
            let mut chunk = [0; 4096];
            while let Ok(n @ 1..) = reader.read(&mut chunk) {
                pending.extend_from_slice(&chunk[..n]);
                while let Some(at) = pending.iter().position(|&b| b == b'\n') {
                    let line: Vec<u8> = pending.drain(..=at).collect();
                    let _ = tx.send(Value::parse(String::from_utf8_lossy(&line).trim()));
                }
            }
            let _ = tx.send(None);
        });
        Editor { socket, lines, closed: false, got: Vec::new() }
    }

    fn take(&mut self) {
        while let Ok(line) = self.lines.try_recv() {
            match line {
                Some(v) => self.got.push(v),
                None => self.closed = true,
            }
        }
    }

    fn say(&mut self, text: &str) {
        // A refused line may close the socket while it is still being written.
        let _ = self.socket.write_all(text.as_bytes());
        pause(80);
    }

    fn line(&mut self, v: &Value) {
        self.say(&format!("{}\n", v.write()));
    }

    fn closed(&mut self) -> bool {
        self.take();
        self.closed
    }

    fn close_within(&mut self, tries: u32) {
        for _ in 0..tries {
            if self.closed() {
                return;
            }
            pause(10);
        }
    }

    fn leave(&self) {
        let _ = self.socket.shutdown(std::net::Shutdown::Both);
    }
}

fn link(root: &Path) -> Value {
    let project = root.join("Example");
    fs::create_dir_all(project.join("Temp")).unwrap();
    let project = project.to_str().unwrap();
    let unity = UnityLink::new().unwrap();
    let port = unity.start().unwrap();
    let hello = |token: &str, name: &str| obj(vec![("type", word("hello")), ("token", word(token)), ("project", word(name)), ("version", word("0.2.9"))]);
    let good = hello(unity.token(), project);
    let state = |s: &str, errors: Option<Value>| {
        let mut m = vec![("type", word("state")), ("state", word(s))];
        m.extend(errors.map(|e| ("errors", e)));
        obj(m)
    };
    let now = || unity.status(project);
    let second = Duration::from_millis;

    let mut out: Vec<(&str, Value)> = vec![("t", word("link"))];
    let hex = unity.token().len() == 48 && unity.token().bytes().all(|b| b"0123456789abcdef".contains(&b));
    out.push(("token", word(if hex { "(24 random bytes, hex)" } else { "(another shape)" })));
    out.push(("sameOnSecondStart", flag(unity.start().unwrap() == port)));
    let addresses = ["127.0.0.1", "127.8.8.8", "::1", "::ffff:127.0.0.1", "192.0.2.1", "::ffff:192.0.2.1", ""];
    out.push(("loopback", list(addresses.map(|a| list([word(a), flag(is_loopback(a))])))));
    out.push(("tokens", list([word("abc"), word("abd"), word("ab"), num(3.0)].map(|g| flag(token_matches("abc", Some(&g)))))));
    let mut refused = Vec::new();
    for (name, text) in [
        ("wrongToken", format!("{}\n", hello(&"0".repeat(48), project).write())),
        ("noProject", format!("{}\n", hello(unity.token(), "").write())),
        ("stateFirst", format!("{}\n", state("ready", None).write())),
        ("notJson", "nonsense\n".to_string()),
        ("tooLong", "x".repeat(MAX_LINE + 1)),
    ] {
        let mut e = Editor::connect(port);
        e.say(&text);
        e.close_within(300);
        refused.push((name, obj(vec![("closed", flag(e.closed())), ("connected", flag(unity.connected(project)))])));
    }
    let mut e = Editor::connect(port);
    pause(4000);
    let still_open = !e.closed();
    e.close_within(500);
    refused.push(("silentForFiveSeconds", obj(vec![("openAfterFour", flag(still_open)), ("closed", flag(e.closed()))])));
    out.push(("refused", obj(refused)));
    out.push(("notConnected", attempt(unity.send(project, "eval", &[], second(2000)))));
    let mut first = Editor::connect(port);
    first.say("\r\n");
    first.line(&good);
    out.push(("connected", obj(vec![("closed", flag(first.closed())), ("status", now()), ("busy", num(unity.busy_count() as f64))])));
    first.line(&state("compiling", None));
    out.push(("compiling", obj(vec![("status", now()), ("busy", num(unity.busy_count() as f64))])));
    let many = list((0..51).map(|i| obj(vec![("message", word(&format!("made-up {i}")))])));
    first.line(&state("compiling", Some(many)));
    let Some(Value::Arr(kept)) = now().get("errors").cloned() else { panic!("no errors") };
    out.push(("errorsKept", num(kept.len() as f64)));
    first.line(&state("unknown", None));
    let waited = thread::scope(|s| {
        let ready = s.spawn(|| unity.wait_ready(project, second(3000), None, 0.0));
        first.line(&state("ready", Some(list([]))));
        ready.join().unwrap()
    });
    out.push(("waited", attempt(Ok(waited))));
    out.push(("alreadyReady", attempt(Ok(unity.wait_ready(project, second(1000), None, 0.0)))));
    out.push(("waitForTheNextOne", attempt(Ok(unity.wait_ready(project, second(100), Some(1), 0.0)))));

    let mut command = |timeout: u64, answer: &dyn Fn(f64, &mut Editor)| {
        thread::scope(|s| {
            let args = [("code".to_string(), word("1")), ("id".to_string(), num(99.0)), ("type".to_string(), word("other"))];
            let unity = &unity;
            let result = s.spawn(move || unity.send(project, "eval", &args, Duration::from_millis(timeout)));
            pause(80);
            first.take();
            let sent: Vec<Value> = std::mem::take(&mut first.got);
            let Some(Value::Num(id)) = sent[0].get("id") else { panic!("no id") };
            answer(id.parse().unwrap(), &mut first);
            let result = attempt(result.join().unwrap());
            obj(vec![("sent", list(sent)), ("result", result)])
        })
    };
    let result = |id: f64, ok: bool, more: Option<(&str, Value)>| {
        let mut m = vec![("type", word("result")), ("id", num(id)), ("ok", flag(ok))];
        m.extend(more);
        obj(m)
    };
    out.push((
        "answer",
        command(2000, &|id, e| {
            e.line(&result(id + 100.0, true, None));
            e.line(&result(id, true, Some(("result", obj(vec![("n", num(1.0))])))));
        }),
    ));
    out.push(("refusal", command(2000, &|id, e| e.line(&result(id, false, Some(("error", word("made-up"))))))));
    out.push(("refusalWithoutWords", command(2000, &|id, e| e.line(&result(id, false, None)))));
    out.push(("noAnswer", command(200, &|_, _| {})));
    out.push(("closedBeforeAnswer", command(2000, &|_, e| e.leave())));
    pause(80);
    out.push(("afterClose", obj(vec![("status", now()), ("connected", flag(unity.connected(project)))])));

    let mut older = Editor::connect(port);
    older.line(&good);
    let mut newer = Editor::connect(port);
    newer.line(&good);
    out.push(("newerReplaces", obj(vec![("olderClosed", flag(older.closed())), ("newerClosed", flag(newer.closed())), ("connected", flag(unity.connected(project)))])));
    newer.leave();
    pause(80);

    // With no socket the editor's own file answers.
    let ready_file = Path::new(project).join("Temp").join("kesher_ready.json");
    let mut file = Vec::new();
    for (name, text) in [
        ("ready", r#"{"state":"ready","errors":[{"message":"made-up"}],"at":50}"#),
        ("compiling", r#"{"state":"compiling"}"#),
        ("otherState", r#"{"state":"busy"}"#),
        ("notJson", "{"),
    ] {
        fs::write(&ready_file, text).unwrap();
        file.push((name, read_ready_file(project).unwrap_or(Value::Null)));
    }
    fs::write(&ready_file, r#"{"state":"ready","at":50}"#).unwrap();
    let other = UnityLink::new().unwrap();
    file.push(("fromFile", attempt(Ok(other.wait_ready(project, second(3000), None, 10.0)))));
    file.push(("tooOld", attempt(Ok(other.wait_ready(project, second(1500), None, 100.0)))));
    out.push(("readyFile", obj(file)));
    unity.stop();
    let end = Instant::now() + Duration::from_secs(5);
    while TcpStream::connect(("127.0.0.1", port)).is_ok() {
        assert!(Instant::now() < end, "still listening");
        pause(20);
    }
    obj(out)
}

fn place(x: f64) -> Value {
    obj(vec![("position", list([x, 0.0, 0.0].map(num))), ("rotation", list([0.0, 0.0, 0.0, 1.0].map(num))), ("scale", list([1.0, 1.0, 1.0].map(num)))])
}

fn moved(id: Value, from: f64, to: f64, name: &str) -> Value {
    obj(vec![("id", id), ("name", word(name)), ("from", place(from)), ("to", place(to))])
}

fn game_project(root: &Path) -> PathBuf {
    let game = root.join("Game");
    fs::create_dir_all(game.join("Assets").join("Scenes")).unwrap();
    fs::create_dir_all(game.join("ProjectSettings")).unwrap();
    fs::write(game.join("ProjectSettings").join("ProjectVersion.txt"), "m_EditorVersion: 6000.0.0f1\n").unwrap();
    for s in ["A", "B"] {
        fs::write(game.join("Assets").join("Scenes").join(format!("{s}.unity")), "%YAML 1.1\n").unwrap();
    }
    game
}

fn moves(root: &Path, game: &Path) -> Value {
    let game_text = game.to_str().unwrap();
    let mut out = vec![("t", word("moves"))];
    let a = "Assets/Scenes/A.unity";
    let text = |s: &str| word(s);
    let cube = |id: &str, from: f64, to: f64| moved(word(id), from, to, "Cube");
    let short = |v: Value| list([num(1.0), v, num(1.0)]);
    let bad = list([
        cube("x", 0.0, 1.0),
        obj(vec![("id", text("300"))]),
        obj(vec![("id", text("300")), ("from", place(0.0)), ("to", obj(vec![("position", list([1.0, 0.0, 0.0].map(num))), ("rotation", list([0.0, 0.0, 0.0, 1.0].map(num))), ("scale", list([1.0, 1.0].map(num)))]))]),
        obj(vec![("id", text("300")), ("from", place(0.0)), ("to", obj(vec![("position", short(Value::Null)), ("rotation", list([0.0, 0.0, 0.0, 1.0].map(num))), ("scale", list([1.0, 1.0, 1.0].map(num)))]))]),
        Value::Null,
    ]);
    let calls: Vec<(&str, &str, Value, &str)> = vec![
        ("first", a, list([cube("100", 0.0, 1.0), moved(word("200:-3"), 0.0, 2.0, &"n".repeat(300))]), game_text),
        ("sameObjectAgain", a, list([cube("100", 1.0, 5.0)]), game_text),
        ("otherScene", "Assets/Scenes/B.unity", list([moved(num(100.0), 0.0, 1.0, "Cube")]), game_text),
        ("badOnesDropped", a, bad, game_text),
        ("notAList", a, word("x"), game_text),
        ("noSuchScene", "Assets/Scenes/C.unity", list([cube("1", 0.0, 1.0)]), game_text),
        ("outside", "Assets/../../x.unity", list([cube("1", 0.0, 1.0)]), game_text),
        ("notAScene", "Assets/Scenes/A.txt", list([cube("1", 0.0, 1.0)]), game_text),
        ("notAProject", a, list([]), root.to_str().unwrap()),
    ];
    for (name, scene, what, dir) in calls {
        let result = attempt(queue_unity_moves(dir, scene, &what, &mut |_, _, _| Ok(())).map(|(queued, waiting)| obj(vec![("queued", num(queued as f64)), ("waiting", num(waiting as f64))])));
        let file = match fs::read_to_string(game.join("KesherAI").join("pending-moves.json")) {
            Ok(t) if name == "first" => word(&t),
            Ok(t) => Value::parse(&t).unwrap(),
            Err(_) => Value::Null,
        };
        out.push((name, obj(vec![("result", result), ("file", file)])));
    }
    let mut names: Vec<String> = fs::read_dir(game.join("KesherAI")).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    out.push(("folder", list(names.iter().map(|n| word(n)))));
    obj(out)
}

fn walk(game: &Path, dir: &Path, out: &mut Vec<(String, Value)>) {
    let mut entries: Vec<PathBuf> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            walk(game, &p, out);
        } else if p.extension().is_none_or(|e| e != "unity") {
            out.push((p.strip_prefix(game).unwrap().to_str().unwrap().to_string(), word(&fs::read_to_string(&p).unwrap())));
        }
    }
}

fn assets(root: &Path, game: &Path) -> Value {
    let write = |path: &str, data: &[u8]| attempt(write_unity_asset(game, path, data).map(Value::Str).map_err(|e| e.to_string()));
    let mut out = vec![("t", word("assets"))];
    for (name, path, data) in [
        ("picture", "Assets/Art/Deep/wall.png", "made-up"),
        ("script", "Assets\\Scripts\\A.cs", "class A {}"),
        ("other", " Assets/notes.txt ", "x"),
        ("again", "Assets/notes.txt", "other"),
        ("outside", "../x.txt", "x"),
        ("absolute", "/x.txt", "x"),
        ("drive", "C:/x.txt", "x"),
        ("notUnderAssets", "Packages/x.txt", "x"),
        ("folder", "Assets/Art/", "x"),
        ("meta", "Assets/a.png.meta", "x"),
        ("badCharacter", "Assets/a?.txt", "x"),
        ("throughAFile", "Assets/notes.txt/x.txt", "x"),
    ] {
        out.push((name, write(path, data.as_bytes())));
    }
    out.push(("tooBig", write("Assets/big.bin", &vec![0; 16 * 1024 * 1024 + 1])));
    let elsewhere = root.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, game.join("Assets").join("Link")).unwrap();
    out.push(("throughALink", write("Assets/Link/x.txt", b"x")));
    out.push(("linkedFolderStaysEmpty", list(fs::read_dir(&elsewhere).unwrap().map(|e| word(&e.unwrap().file_name().to_string_lossy())))));
    fs::remove_file(game.join("Assets").join("Link")).unwrap();
    let mut tree = Vec::new();
    walk(game, &game.join("Assets"), &mut tree);
    out.push(("tree", Value::Obj(tree)));
    obj(out)
}

/// The tree's members by name: the two sides order a folder and the `.meta` beside it differently.
fn sorted(mut line: Value) -> Value {
    if let Value::Obj(members) = &mut line {
        if let Some((_, Value::Obj(tree))) = members.iter_mut().find(|m| m.0 == "tree") {
            tree.sort_by(|a, b| a.0.cmp(&b.0));
        }
    }
    line
}

#[test]
fn goes_as_recorded() {
    let temp = Temp::new("unity-link-replay");
    let root = temp.path();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../kesher-core/tests/fixtures/unity-link.jsonl");
    let want: Vec<Value> = fs::read_to_string(fixture).unwrap().lines().map(|l| Value::parse(l).unwrap()).collect();
    let first = link(root);
    let game = game_project(root);
    let got = [first, moves(root, &game), assets(root, &game)];
    assert_eq!(want.len(), got.len());
    for (want, got) in want.into_iter().zip(got) {
        let got = got.write().replace(root.to_str().unwrap(), "ROOT");
        let got = sorted(Value::parse(&got).unwrap());
        let want = sorted(want);
        if let (Value::Obj(w), Value::Obj(g)) = (&want, &got) {
            for (w, g) in w.iter().zip(g) {
                assert_eq!((&g.0, g.1.write()), (&w.0, w.1.write()));
            }
        }
        assert_eq!(got.write(), want.write());
    }
}

#[test]
fn a_link_out_of_the_project_takes_no_queue() {
    let temp = Temp::new("unity-moves-links");
    let root = temp.path();
    let game = game_project(root);
    let elsewhere = root.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    let queue = |scene: &str| queue_unity_moves(game.to_str().unwrap(), scene, &list([moved(word("1"), 0.0, 1.0, "Cube")]), &mut |_, _, _| Ok(()));
    std::os::unix::fs::symlink(&elsewhere, game.join("Packages")).unwrap();
    assert!(queue("Packages/new.unity").is_err());
    std::os::unix::fs::symlink(&elsewhere, game.join("KesherAI")).unwrap();
    assert!(queue("Assets/Scenes/A.unity").is_err());
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
    fs::remove_file(game.join("KesherAI")).unwrap();
    fs::create_dir(game.join("KesherAI")).unwrap();
    fs::write(game.join("KesherAI").join("pending-moves.json"), "half a file {").unwrap();
    assert!(queue("Assets/Scenes/A.unity").is_err());
    assert_eq!(fs::read_to_string(game.join("KesherAI").join("pending-moves.json")).unwrap(), "half a file {");
}
