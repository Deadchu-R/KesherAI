//! The TypeScript UnityFast fake-editor cases, replayed without Unity or a socket.

use std::{
    cell::{Cell, RefCell},
    fs,
    path::{Path, PathBuf},
    rc::Rc,
    sync::atomic::{AtomicUsize, Ordering},
};

use kesher_base::json::Value;
use kesher_games::{
    unity_fast::scene_actions,
    unity_fast_flow::{
        Boot, Connection, EditorHost, EditorLink, PreviewOptions, PreviewResult, ReadyResult,
        UnityFastFlow, WarmChild, install_link,
    },
    unity_hub::Editor,
};

struct Project(PathBuf);

impl Project {
    fn new(assets: bool) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(4).unwrap();
        let scratch = repo.join(".kesher-tmp");
        fs::create_dir_all(&scratch).unwrap();
        assert!(scratch.canonicalize().unwrap().starts_with(repo.canonicalize().unwrap()));
        let project = scratch.join(format!(
            "unity-fast-flow-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&project).unwrap();
        if assets {
            fs::create_dir(project.join("Assets")).unwrap();
        }
        Self(project)
    }

    fn write(&self, path: &str, contents: &str) {
        let file = self.0.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, contents).unwrap();
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let inside = self.0.canonicalize().unwrap().parent().unwrap()
            == self.0.parent().unwrap().canonicalize().unwrap();
        assert!(inside);
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

fn number(n: u64) -> Value {
    Value::number(n as f64)
}

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
}

#[derive(Default)]
struct FakeEditor {
    transcript: RefCell<Vec<Value>>,
    connected: Cell<bool>,
    readies: Cell<u64>,
    now: Cell<u64>,
    exited: Cell<bool>,
    killed: Cell<bool>,
    fail_quit: Cell<bool>,
}

#[derive(Clone)]
struct Fake {
    project: PathBuf,
    editor: Rc<FakeEditor>,
    case: &'static str,
}

impl Fake {
    fn new(project: &Path, case: &'static str) -> Self {
        let editor = Rc::new(FakeEditor::default());
        editor.now.set(1234);
        editor.connected.set(case == "package");
        Self { project: project.to_owned(), editor, case }
    }

    fn record(&self, event: Vec<Value>) {
        self.editor.transcript.borrow_mut().push(Value::Arr(event));
    }
}

impl EditorLink for Fake {
    fn start(&mut self) -> Result<u16, String> {
        self.record(vec![Value::text("start")]);
        Ok(4242)
    }

    fn token(&self) -> &str { "fake" }

    fn connected(&self, _: &Path) -> bool { self.editor.connected.get() }

    fn readies(&self, _: &Path) -> u64 { self.editor.readies.get() }

    fn wait_ready(&mut self, project: &Path, after: Option<u64>, timeout_ms: u64) -> ReadyResult {
        assert_eq!(project, self.project);
        self.record(vec![Value::text("wait"), after.map_or(Value::Null, number), number(timeout_ms)]);
        self.editor.readies.set(self.editor.readies.get() + 1);
        if matches!(self.case, "open-timeout" | "log-fallback") {
            return ReadyResult { state: "timeout".into(), errors: vec![], via: "none".into() };
        }
        let errors = if self.case == "compile" {
            vec![json(r#"{"file":"Assets/A.cs","line":3,"column":9,"severity":"error","code":"CS1002","message":"חסר תו"}"#)]
        } else {
            vec![]
        };
        ReadyResult { state: "ready".into(), errors, via: "link".into() }
    }

    fn send(&mut self, project: &Path, command: &str, args: Value, timeout_ms: u64) -> Result<String, String> {
        assert_eq!(project, self.project);
        if command == "screenshot" {
            fs::create_dir_all(project.join("Temp")).unwrap();
            let path = args.get("path").unwrap().as_str().unwrap();
            assert!(path.starts_with("Temp/kesher-shot-"));
            fs::write(project.join(path), [137, 80, 78, 71]).unwrap();
        }
        self.record(vec![Value::text(command), args, number(timeout_ms)]);
        if command == "quit" && self.editor.fail_quit.get() {
            return Err("Fake editor disconnected".into());
        }
        Ok(format!("{command} done"))
    }
}

impl WarmChild for Fake {
    fn has_exited(&mut self) -> bool { self.editor.exited.get() }

    fn kill(&mut self) { self.editor.killed.set(true); }
}

impl EditorHost for Fake {
    type Child = Self;

    fn allowed(&self, project: &Path) -> bool { project == self.project }

    fn bridge_source(&self) -> Result<String, String> { Ok("// בדיקה".into()) }

    fn editors(&mut self) -> Vec<Editor> {
        if self.case == "missing-editor" {
            return vec![];
        }
        vec![Editor { version: "6000.6.8f1".into(), exe: "fake-unity".into(), templates: vec![] }]
    }

    fn spawn(&mut self, exe: &str, args: &[String]) -> Result<Self::Child, String> {
        let path = self.project.to_str().unwrap();
        let mut event = vec![Value::text("spawn"), Value::text(exe)];
        event.extend(args.iter().map(|arg| Value::text(arg.replace(path, "<project>").replace('\\', "/"))));
        self.record(event);
        self.editor.connected.set(true);
        Ok(self.clone())
    }

    fn now_ms(&self) -> u64 { self.editor.now.get() }
}

fn preview(result: PreviewResult) -> Value {
    let mut fields = vec![
        ("success", Value::Bool(result.success)),
        ("errors", Value::Arr(result.errors)),
        ("steps", Value::Arr(result.steps.into_iter().map(Value::text).collect())),
    ];
    if let Some(bytes) = result.screenshot {
        fields.push(("screenshot", Value::Arr(bytes.into_iter().map(|byte| number(byte.into())).collect())));
    }
    fields.push(("seconds", Value::number(result.seconds)));
    object(fields)
}

fn boot(result: Boot) -> Value {
    let how = match result.how {
        Connection::Connected => "connected",
        Connection::OpenEditor => "open-editor",
        Connection::Started => "started",
    };
    object([
        ("how", Value::text(how)),
        ("ready", object([
            ("state", Value::text(result.ready.state)),
            ("errors", Value::Arr(result.ready.errors)),
            ("via", Value::text(result.ready.via)),
        ])),
    ])
}

fn record<T>(result: Result<T, String>, value: impl FnOnce(T) -> Value) -> Value {
    result.map_or_else(Value::text, value)
}

fn replay(name: &'static str) -> Value {
    let project = Project::new(name != "missing-assets");
    let path = &project.0;
    let fake = Fake::new(path, name);
    let mut fast = UnityFastFlow::new(fake.clone(), fake.clone());
    let scripts = [json(r#"{"path":"Assets/Scripts/Spin.cs","code":"// סיבוב"}"#)];
    let results = match name {
        "preview" => {
            let scene = json(r#"[{"type":"open_scene","path":"Assets/Scenes/Main.unity"},{"type":"create_primitive","name":"קובייה","components":["Spin"],"position":[1,2,3]}]"#);
            let first = fast.build_and_preview(path, PreviewOptions { scripts: &scripts, scene: Some(&scene), ..PreviewOptions::default() });
            let save = json(r#"[{"type":"save_scene","path":"Assets/Scenes/Next.unity"}]"#);
            let second = fast.build_and_preview(path, PreviewOptions { scripts: &scripts, scene: Some(&save), screenshot: Some(false), ..PreviewOptions::default() });
            vec![record(first, preview), record(second, preview), record(fast.stop(path), Value::Bool)]
        }
        "compile" => {
            let scene = json(r#"[{"type":"create_primitive"}]"#);
            let result = fast.build_and_preview(path, PreviewOptions { scripts: &scripts, scene: Some(&scene), ..PreviewOptions::default() });
            vec![record(result, preview)]
        }
        "package" | "manifest" => {
            if name == "manifest" {
                project.write("Packages/manifest.json", r#"{"dependencies":{}}"#);
            }
            vec![
                record(fast.add_package(path, "com.unity.cinemachine@3.1.2"), Value::text),
                record(fast.add_package(path, "bad id;"), Value::text),
            ]
        }
        "refusals" => {
            let outside = [scripts[0].clone(), json(r#"{"path":"../outside.cs","code":""}"#)];
            let executable = [json(r#"{"path":"Assets/a.exe","code":""}"#)];
            vec![
                record(fast.build_and_preview(&path.join("elsewhere"), PreviewOptions::default()), preview),
                record(fast.build_and_preview(path, PreviewOptions { scripts: &outside, ..PreviewOptions::default() }), preview),
                record(fast.build_and_preview(path, PreviewOptions { scripts: &executable, ..PreviewOptions::default() }), preview),
                record(scene_actions(Some(&json(r#"[{"type":"rm"}]"#))), Value::Arr),
            ]
        }
        "open" | "open-timeout" => {
            project.write("Temp/UnityLockfile", "");
            vec![record(fast.ensure(path, 100_000), boot), record(fast.stop(path), Value::Bool)]
        }
        "missing-assets" | "missing-editor" => vec![record(fast.ensure(path, 100_000), boot)],
        _ => panic!("Unknown fixture case {name}"),
    };
    let files = ["Assets/Editor/KesherLink.cs", "Assets/Scripts/Spin.cs", "Temp/kesher_link.json", "Packages/manifest.json"]
        .into_iter().filter_map(|file| fs::read_to_string(path.join(file)).ok().map(|text| (file, Value::text(text))));
    let transcript = fake.editor.transcript.take();
    object([
        ("name", Value::text(name)),
        ("results", Value::Arr(results)),
        ("transcript", Value::Arr(transcript)),
        ("files", object(files)),
    ])
}

#[test]
fn running_editor_matches_typescript_byte_for_byte() {
    let cases = include_str!("../../kesher-core/tests/fixtures/games-unity-fast-flow.jsonl");
    for line in cases.lines() {
        let case = json(line);
        let name = ["preview", "compile", "open", "open-timeout", "package", "manifest", "refusals", "missing-assets", "missing-editor"]
            .into_iter().find(|name| case.get("name").and_then(Value::as_str) == Some(name)).unwrap();
        assert_eq!(replay(name).write(), line, "{name}");
    }
}

#[test]
fn removes_exited_children_and_restarts_the_idle_deadline_on_use() {
    let project = Project::new(true);
    let fake = Fake::new(&project.0, "idle");
    let mut fast = UnityFastFlow::new(fake.clone(), fake.clone());
    assert_eq!(fast.ensure(&project.0, 1).unwrap().how, Connection::Started);
    fake.editor.now.set(900_000);
    assert_eq!(fast.ensure(&project.0, 1).unwrap().how, Connection::Connected);
    fake.editor.now.set(1_799_999);
    fast.reap_idle();
    assert!(!fake.editor.killed.get());
    fake.editor.fail_quit.set(true);
    fake.editor.now.set(1_800_000);
    fast.reap_idle();
    assert!(fake.editor.killed.get());
    assert!(!fast.stop(&project.0).unwrap());

    fake.editor.connected.set(false);
    assert_eq!(fast.ensure(&project.0, 1).unwrap().how, Connection::Started);
    fake.editor.connected.set(false);
    fake.editor.transcript.take();
    assert_eq!(fast.ensure(&project.0, 1).unwrap().how, Connection::Started);
    assert_eq!(fake.editor.transcript.take(), vec![json(r#"["start"]"#), json(r#"["wait",null,1]"#)]);
    fake.editor.exited.set(true);
    fast.reap_idle();
    assert!(!fast.stop(&project.0).unwrap());
}

#[test]
fn falls_back_to_the_warm_log_and_only_replaces_changed_bridge_contents() {
    let project = Project::new(true);
    assert!(install_link(&project.0, "// old").unwrap());
    assert!(!install_link(&project.0, "// old").unwrap());
    project.write("Logs/kesher-warm.log", "Assets/A.cs(3,9): error CS1002: חסר תו\n");
    let fake = Fake::new(&project.0, "log-fallback");
    let mut fast = UnityFastFlow::new(fake.clone(), fake);
    let boot = fast.ensure(&project.0, 1).unwrap();
    assert_eq!(boot.ready.state, "timeout");
    assert_eq!(boot.ready.errors[0].get("message").and_then(Value::as_str), Some("חסר תו"));
    assert_eq!(fs::read_to_string(project.0.join("Assets/Editor/KesherLink.cs")).unwrap(), "// בדיקה");
}
