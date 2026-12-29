//! MC4.2: the terminal sessions, agent CLIs, editor files, SSH and editor answers are those the TypeScript recorded
//! (tools/identity/fixtures/terminals.ts writes the fixture). Programs are fakes: nothing is started.
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kesher_core::config::{parse_args, Command};
use kesher_core::ide::IdeRoutes;
use kesher_core::json::Value;
use kesher_core::machine::{Machine, Platform, Programs};
use kesher_core::terminal::{self, Environment, Terminal};
use kesher_core::{editor_files, ssh};

fn word(s: &str) -> Value {
    Value::text(s)
}

fn num(n: f64) -> Value {
    Value::number(n)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(list: &[String]) -> Value {
    Value::Arr(list.iter().map(|s| word(s)).collect())
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(list)) => list,
        _ => panic!("no list {key}"),
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// Members by name, all the way down: for objects whose order says nothing.
fn sorted(value: &Value) -> Value {
    match value {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(sorted).collect()),
        other => other.clone(),
    }
}

struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(dir.canonicalize().unwrap())
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The made-up computer.
struct World {
    root: PathBuf,
    home: PathBuf,
    env: HashMap<&'static str, String>,
    present: RefCell<Vec<String>>,
}

impl World {
    fn new(root: &Path) -> World {
        let path = |p: &str| root.join(p).to_str().unwrap().to_string();
        let env = HashMap::from([
            ("SHELL", "/bin/example-sh".to_string()),
            ("ComSpec", "C:\\Windows\\system32\\cmd.exe".to_string()),
            ("PATH", "/example/bin".to_string()),
            ("APPDATA", path("appdata")),
            ("LOCALAPPDATA", path("local")),
        ]);
        World { root: root.to_path_buf(), home: root.join("home"), env, present: RefCell::new(Vec::new()) }
    }

    fn with<T>(&self, platform: &str, run: impl FnOnce(&Machine<'_>) -> T) -> T {
        let env = |k: &str| self.env.get(k).cloned();
        let exists = |p: &Path| {
            if p.starts_with(&self.root) {
                p.exists()
            } else {
                let s = p.to_string_lossy().replace('\\', "/");
                self.present.borrow().contains(&s)
            }
        };
        let platform = if platform == "win32" { Platform::Windows } else { Platform::Linux };
        run(&Machine { platform, env: &env, home: self.home.clone(), exists: &exists })
    }

    /// The fixture's `<tmp>` for this run's folder.
    fn real(&self, v: &Value) -> Value {
        Value::parse(&v.write().replace("<tmp>", self.root.to_str().unwrap())).unwrap()
    }

    fn clean(&self, v: &Value) -> Value {
        Value::parse(&v.write().replace(self.root.to_str().unwrap(), "<tmp>")).unwrap()
    }
}

/// Answers from the list, records what was asked; `after` runs when a key is to be made.
#[derive(Default)]
struct Fake {
    calls: Vec<Value>,
    answers: Vec<(i32, String)>,
    makes_key_in: Option<PathBuf>,
}

impl Programs for Fake {
    fn run(&mut self, program: &str, args: &[String], limit: Duration) -> (i32, String) {
        self.calls.push(obj(vec![("execFile", word(program)), ("args", strings(args)), ("timeout", num(limit.as_millis() as f64))]));
        if let Some(folder) = &self.makes_key_in {
            fs::write(folder.join("id_rsa"), "made-up private key").unwrap();
            fs::write(folder.join("id_rsa.pub"), "ssh-rsa MADEUP kesherai\n").unwrap();
        }
        if self.answers.is_empty() {
            (0, String::new())
        } else {
            self.answers.remove(0)
        }
    }
    fn start(&mut self, program: &str, args: &[String]) {
        let flag = |b| Value::Bool(b);
        self.calls.push(obj(vec![("spawn", word(program)), ("args", strings(args)), ("detached", flag(true)), ("stdio", word("ignore")), ("windowsHide", flag(false))]));
    }
}

#[derive(Default)]
struct FakeTerminal {
    calls: Vec<Value>,
    pipes: bool,
}

impl Terminal for FakeTerminal {
    fn write(&mut self, data: &str) {
        let call = if self.pipes { ("stdin", word(&terminal::pipe_input(data))) } else { ("write", word(data)) };
        self.calls.push(obj(vec![call]));
    }
    fn resize(&mut self, cols: u16, rows: u16) {
        if !self.pipes {
            self.calls.push(obj(vec![("resize", Value::Arr(vec![num(cols.into()), num(rows.into())]))]));
        }
    }
}

fn environment(id: &str) -> Option<Environment> {
    (id == "env").then(|| Environment { env: vec![("EXAMPLE_PORT".into(), "5173".into())], actions: vec!["npm run dev".into(), "npm test".into()] })
}

/// One recorded session, played: what was started and done, and what the page received.
fn session(world: &mut World, step: &Value) -> (Vec<Value>, Vec<Value>) {
    let why = text(step, "why").unwrap();
    let id = text(step, "id").unwrap();
    let run = text(step, "run").map(|r| r.replace("%20", " ").replace("%2F", "/"));
    let platform = text(step, "platform").unwrap().to_string();
    let com = if why == "Windows: ComSpec is a PowerShell" || why.starts_with("pipes") { "C:\\Example\\powershell.exe" } else { "C:\\Windows\\system32\\cmd.exe" };
    world.env.insert("ComSpec", com.to_string());
    let folder = match id {
        "none" | "no-folder" => None,
        "gone" => Some(world.root.join("gone")),
        _ => Some(world.root.join("project")),
    };
    let host = if why == "no port in the host" { "localhost" } else { "127.0.0.1:7999" };
    let plan = world.with(&platform, |m| terminal::plan(folder.as_deref(), run.as_deref(), environment(id).as_ref(), host, m));
    let mut received = Vec::new();
    let plan = match plan {
        Ok(plan) => plan,
        Err(said) => return (Vec::new(), vec![word(said)]),
    };
    let pipes = why.starts_with("pipes");
    let cwd = plan.cwd.to_str().unwrap();
    let mut fake = FakeTerminal { calls: Vec::new(), pipes };
    if pipes {
        fake.calls.push(obj(vec![("spawn", word(&plan.shell)), ("args", strings(&plan.pipe_args)), ("cwd", word(cwd)), ("windowsHide", Value::Bool(true))]));
        received.push(word(terminal::SIMPLE_TERMINAL));
    } else {
        let env = Value::Obj(plan.env.iter().map(|(k, v)| (k.clone(), word(v))).collect());
        let (cols, rows) = terminal::SIZE;
        fake.calls.push(obj(vec![("pty", word(&plan.shell)), ("args", strings(&plan.args)), ("name", word("xterm-256color")), ("cols", num(cols.into())), ("rows", num(rows.into())), ("cwd", word(cwd)), ("env", env)]));
    }
    if let Some(command) = &plan.command {
        fake.write(&format!("{command}\r"));
    }
    let mut type_in = |messages: &[&str]| messages.iter().for_each(|m| terminal::client_message(&mut fake, m));
    if why.starts_with("a shell") {
        type_in(&[
            r#"{"type":"input","data":"ls\r"}"#,
            r#"{"type":"resize","cols":3,"rows":2}"#,
            r#"{"type":"resize","cols":120,"rows":40}"#,
            r#"{"type":"resize","cols":0,"rows":40}"#,
            r#"{"type":"input","data":5}"#,
            "not JSON",
            r#"{"type":"input","data":"end"}"#,
        ]);
        received.push(word("made-up output\r\n"));
    } else if why == "it exits" {
        received.push(word(&terminal::exited(3)));
    } else if pipes {
        type_in(&[r#"{"type":"resize","cols":120,"rows":40}"#, r#"{"type":"input","data":"dir\r"}"#]);
        received.extend([word("made-up out"), word("made-up err"), word(&terminal::exited(0))]);
    }
    (fake.calls, received)
}

fn sessions(world: &mut World, line: &Value) {
    let commands = Value::Obj(terminal::AGENT_CLIS.iter().map(|(k, v)| (k.to_string(), word(v))).collect());
    assert_eq!(commands.write(), line.get("commands").unwrap().write());
    for step in items(line, "steps") {
        let (calls, received) = session(world, step);
        let why = text(step, "why").unwrap();
        let got = sorted(&world.clean(&Value::Arr(calls)));
        assert_eq!(got.write(), sorted(step.get("calls").unwrap()).write(), "{why}");
        assert_eq!(Value::Arr(received).write(), step.get("received").unwrap().write(), "{why}");
    }
}

fn clis(world: &World, line: &Value) {
    for case in items(line, "env") {
        let (platform, run) = (text(case, "platform").unwrap(), text(case, "run").unwrap());
        let env = world.with(platform, |m| terminal::agent_env(run, 7421, Some(("Path", "C:\\Example")), m));
        let got = world.clean(&Value::Obj(env.into_iter().map(|(k, v)| (k, Value::Str(v))).collect()));
        // The fixture writes every backslash of a path with this folder in it as a slash.
        let got = got.write().replace("/agy/bin;C:\\\\Example", "/agy/bin;C:/Example");
        assert_eq!(got, case.get("env").unwrap().write(), "{platform} {run}");
    }
    let installed = world.root.join("local").join("agy").join("bin");
    for case in items(line, "routes") {
        let why = text(case, "why").unwrap();
        if why == "agy only in its installer's folder" {
            fs::create_dir_all(&installed).unwrap();
            fs::write(installed.join("agy.exe"), "made-up").unwrap();
        }
        let has = |name: &str| why != "nothing on the path" && (name == "claude" || name == "npm");
        let got = world.with(text(case, "platform").unwrap(), |m| terminal::agent_clis(&has, m));
        assert_eq!(got.write(), case.get("reply").unwrap().write(), "{why}");
    }
}

fn files(world: &World, line: &Value) {
    let work = world.root.join("project");
    fs::create_dir_all(work.join("src")).unwrap();
    fs::write(work.join("src").join("example.txt"), "made-up text\n").unwrap();
    fs::write(work.join("binary.bin"), [1, 0, 2]).unwrap();
    fs::write(work.join("big.txt"), "x".repeat(2 * 1024 * 1024 + 1)).unwrap();
    for step in items(line, "steps") {
        let why = text(step, "why").unwrap();
        let root = (text(step, "id") != Some("none")).then_some(work.as_path());
        let path = text(step, "path");
        let (status, mut reply) = if text(step, "method") == Some("GET") {
            editor_files::read(root, path)
        } else {
            let content = match why {
                "save a new file in a new folder" => Some("made-up"),
                "save without text" => None,
                _ => Some("x"),
            };
            editor_files::save(root, path, content)
        };
        // The system's own words for a missing file differ between systems.
        if status == 400 && why == "not there" {
            reply = obj(vec![("error", word("<system error>"))]);
        }
        assert_eq!(Value::number(status.into()).write(), step.get("status").unwrap().write(), "{why}");
        assert_eq!(world.clean(&reply).write(), step.get("reply").unwrap().write(), "{why}");
    }
    assert!(!world.root.join("out.txt").exists());
}

fn ssh_part(world: &World, line: &Value) {
    let number = |v: &Value| match v {
        Value::Num(n) => n.parse::<f64>().unwrap(),
        _ => panic!("not a number"),
    };
    let found = |l: Option<(String, u16)>| l.map_or(Value::Null, |(login, port)| obj(vec![("login", word(&login)), ("port", num(port.into()))]));
    for case in items(line, "logins") {
        let target = text(case, "target").unwrap();
        assert_eq!(found(ssh::login(target, None)).write(), case.get("login").unwrap().write(), "{target}");
    }
    for case in items(line, "ports") {
        let port = number(case.get("port").unwrap());
        assert_eq!(found(ssh::login("a@b", Some(port))).write(), case.get("login").unwrap().write(), "{port}");
    }
    for case in items(line, "paths") {
        let folder = text(case, "folder").unwrap();
        let port = number(case.get("port").unwrap()) as u16;
        assert_eq!(word(&ssh::sshfs_path("me@box", port, folder)).write(), case.get("path").unwrap().write(), "{folder}");
    }
    for step in items(line, "steps") {
        let why = text(step, "why").unwrap();
        let platform = text(step, "platform").unwrap();
        let url = text(step, "url").unwrap();
        let local = text(step, "from") != Some("phone");
        let body = step.get("body").cloned().unwrap_or(Value::Obj(Vec::new()));
        let mut fake = Fake::default();
        let answer = |code, out: &str| vec![(code, out.to_string())];
        match why {
            "the key cannot be made" => fake.answers = answer(1, "made-up: no entropy\n"),
            "the key is made" => fake.makes_key_in = Some(world.home.join(".ssh")),
            "it works" => fake.answers = answer(0, "kesher-ok\n"),
            "the key is refused" => fake.answers = answer(255, "me@box: Permission denied (publickey).\n"),
            "not reachable" => fake.answers = answer(255, "ssh: connect to host box port 22: Connection timed out\n"),
            "the host key changed" => fake.answers = answer(255, "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.\n"),
            "something else" => fake.answers = answer(1, "line one\nline two\nline three\n"),
            "already installed" => {
                world.present.borrow_mut().push("C:/Program Files/SSHFS-Win/bin/sshfs.exe".into());
                fake.answers = vec![(1, "Found an existing package already installed.\n".to_string()); 2];
            }
            "the second package fails" => fake.answers = vec![(0, String::new()), (2, "downloading\nmade-up installer error\n".to_string())],
            _ => {}
        }
        let (status, reply) = world.with(platform, |m| match url {
            "/api/ssh" => ssh::status(local, m),
            "/api/ssh/key" => ssh::make_key(local, m, &mut fake),
            "/api/ssh/check" => ssh::check(local, &body, &mut fake),
            "/api/ssh/install" => ssh::install(local, m, &mut fake),
            _ => ssh::path(&body),
        });
        assert_eq!(num(status.into()).write(), step.get("status").unwrap().write(), "{why}");
        assert_eq!(reply.write(), step.get("reply").unwrap().write(), "{why}");
        assert_eq!(world.clean(&Value::Arr(fake.calls)).write(), step.get("calls").unwrap().write(), "{why}");
    }
    world.present.borrow_mut().clear();
}

/// The made-up editors' settings and themes, as the recording makes them.
fn editors(world: &World) {
    let user = world.home.join(".config/Code/User");
    let theme = world.home.join(".vscode/extensions/example.theme");
    let rider = world.home.join(".local/share/JetBrains/Toolbox/apps/rider");
    let config = world.home.join(".config/JetBrains/Rider2026.1");
    for dir in [&user, &theme.join("themes"), &rider.join("bin"), &config.join("options"), &config.join("colors")] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(rider.join("bin/rider.sh"), "made-up").unwrap();
    fs::write(user.join("settings.json"), "{\n  // a comment\n  \"workbench.colorTheme\": \"Example Night\",\n  \"editor.fontFamily\": \"Example Mono\",\n  \"editor.fontSize\": 15,\n  \"editor.fontLigatures\": true,\n  \"editor.tabSize\": 2,\n  \"editor.minimap.enabled\": false,\n}\n").unwrap();
    fs::write(theme.join("package.json"), r#"{"contributes":{"themes":[{"label":"Example Night","uiTheme":"vs-dark","path":"./themes/night.json"}]}}"#).unwrap();
    fs::write(theme.join("themes/base.json"), r##"{"colors":{"editor.background":"#101010"},"tokenColors":[{"scope":"comment, string","settings":{"foreground":"#aabbcc"}}]}"##).unwrap();
    fs::write(theme.join("themes/night.json"), r##"{"include":"./base.json","colors":{"editor.foreground":"#eeeeee","editorCursor.foreground":"red"},"tokenColors":[{"scope":["keyword.control","entity.name.class","nothing.known"],"settings":{"foreground":"#112233","fontStyle":"italic bold"}},{"scope":"constant.numeric","settings":{"fontStyle":"<bad>"}}]}"##).unwrap();
    fs::write(config.join("options/colors.scheme.xml"), r#"<global_color_scheme name="_@user_../../Mine" />"#).unwrap();
    fs::write(config.join("options/editor-font.xml"), r#"<option name="FONT_FAMILY" value="Example Mono"/><option name="FONT_SIZE" value="14"/>"#).unwrap();
    fs::write(config.join("colors/Mine.icls"), "<option name=\"TEXT\"><value><option name=\"BACKGROUND\" value=\"202020\"/></value></option>\n<option name=\"DEFAULT_KEYWORD\"><value><option name=\"FOREGROUND\" value=\"ff0000\"/></value></option>").unwrap();
}

fn ides(world: &World, line: &Value) {
    let (mut none, mut some) = (IdeRoutes::default(), IdeRoutes::default());
    let mut set_up = false;
    for step in items(line, "steps") {
        let why = text(step, "why").unwrap();
        if why == "editors" {
            editors(world);
            world.present.borrow_mut().extend(["/usr/bin/code".to_string(), "/usr/bin/cursor".to_string()]);
            set_up = true;
        }
        let routes = if set_up { &mut some } else { &mut none };
        let url = text(step, "url").unwrap();
        let body = step.get("body").map(|b| world.real(b)).unwrap_or(Value::Null);
        let mut fake = Fake::default();
        let (status, reply) = world.with(text(step, "platform").unwrap(), |m| match url.split_once("?id=") {
            Some((_, id)) => routes.look(Some(id), 1000, m, &mut fake),
            None if url == "/api/ides/open" => routes.open(&body, 1000, m, &mut fake),
            None => routes.list(1000, m, &mut fake),
        });
        assert_eq!(num(status.into()).write(), step.get("status").unwrap().write(), "{why}");
        assert_eq!(reply.write(), step.get("reply").unwrap().write(), "{why}");
        assert_eq!(world.clean(&Value::Arr(fake.calls)).write(), step.get("calls").unwrap().write(), "{why}");
    }
}

/// The app starts kesherd with no `--allow-pty`, so `/v1/pty` runs nothing.
fn pty_stays_off(line: &Value) {
    let args: Vec<String> = items(line, "args").iter().map(|a| a.as_str().unwrap().to_string()).collect();
    assert!(matches!(parse_args(&args, None), Ok(Command::Serve(c)) if !c.allow_pty));
}

#[test]
fn goes_as_recorded() {
    let temp = Temp::new("terminals-replay");
    let mut world = World::new(&temp.0);
    fs::create_dir_all(temp.0.join("project")).unwrap();
    fs::create_dir_all(&world.home).unwrap();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/terminals.jsonl");
    let lines: Vec<Value> = fs::read_to_string(fixture).unwrap().lines().map(|l| Value::parse(l).unwrap()).collect();
    let parts: Vec<&str> = lines.iter().map(|l| text(l, "part").unwrap()).collect();
    assert_eq!(parts, ["kesherd", "sessions", "clis", "files", "ssh", "ides"]);
    pty_stays_off(&lines[0]);
    sessions(&mut world, &lines[1]);
    clis(&world, &lines[2]);
    files(&world, &lines[3]);
    ssh_part(&world, &lines[4]);
    ides(&world, &lines[5]);
}

#[test]
fn a_theme_never_reads_outside_its_extension() {
    let temp = Temp::new("terminals-theme");
    let world = World::new(&temp.0);
    let extension = world.home.join(".vscode/extensions/example.theme");
    fs::create_dir_all(extension.join("themes")).unwrap();
    fs::create_dir_all(world.home.join(".config/Code/User")).unwrap();
    fs::write(world.home.join(".config/Code/User/settings.json"), r#"{"workbench.colorTheme":"Out"}"#).unwrap();
    fs::write(temp.0.join("outside.json"), r##"{"colors":{"editor.background":"#123456"}}"##).unwrap();
    std::os::unix::fs::symlink(temp.0.join("outside.json"), extension.join("themes/link.json")).unwrap();
    world.present.borrow_mut().push("/usr/bin/code".into());
    for path in ["../../../../outside.json", "./themes/link.json"] {
        let package = format!(r#"{{"contributes":{{"themes":[{{"label":"Out","path":"{path}"}}]}}}}"#);
        fs::write(extension.join("package.json"), package).unwrap();
        let mut routes = IdeRoutes::default();
        let (status, look) = world.with("linux", |m| routes.look(Some("vscode"), 1, m, &mut Fake::default()));
        assert_eq!(status, 200);
        assert!(!look.write().contains("#123456"), "{path}");
    }
}
