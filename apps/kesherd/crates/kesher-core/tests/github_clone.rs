//! CX5.2: cloning and git's credential system give what the TypeScript gives (tools/identity/fixtures/github-clone.ts),
//! with a fake git; the real runner is tried with `git version`.

mod golden;

use std::cell::RefCell;
use std::fs;
use std::time::Duration;

use kesher_core::github_clone as g;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

struct Fake(RefCell<Vec<(i32, String)>>, RefCell<Vec<Value>>, String);

impl Fake {
    fn new(answers: Vec<(i32, String)>, root: String) -> Fake {
        Fake(RefCell::new(answers), RefCell::default(), root)
    }

    fn calls(&self) -> Value {
        Value::Arr(self.1.borrow().clone())
    }
}

fn plain(s: &str, root: &str) -> String {
    let s = if root.is_empty() { s.to_string() } else { s.replace(root, "<root>") };
    s.replace('\\', "/")
}

impl g::GitRun for Fake {
    fn run(&self, call: g::GitCall<'_>) -> (i32, String) {
        let env = call.env.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect();
        let args = call.args.iter().map(|a| Value::Str(if self.2.is_empty() { a.to_string() } else { plain(a, &self.2) })).collect();
        let mut made = vec![("args", Value::Arr(args)), ("input", Value::text(call.input)), ("env", Value::Obj(env)), ("limit", Value::number(call.limit.as_millis() as f64))];
        // The TypeScript gives no environment at all where nothing is added.
        made.retain(|(k, _)| *k != "env" || !call.env.is_empty());
        self.1.borrow_mut().push(obj(made));
        let mut answers = self.0.borrow_mut();
        if answers.is_empty() { (0, String::new()) } else { answers.remove(0) }
    }
}

fn credential(c: Option<g::GitCredential>) -> Value {
    c.map_or(Value::Null, |c| {
        let mut out = Vec::new();
        if let Some(u) = &c.username {
            out.push(("username", Value::text(u)));
        }
        out.push(("password", Value::text(&c.password)));
        obj(out)
    })
}

#[test]
fn cloning_and_credentials_match_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-clone-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for dir in ["full/repo", "empty/repo", "isfile"] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    for file in ["full/repo/x", "file", "isfile/repo"] {
        fs::write(root.join(file), "x").unwrap();
    }
    let at = root.to_string_lossy().into_owned();
    let mut checked = 0;
    for (line, case) in golden::cases("github-clone") {
        let input = case.get("in").expect("in");
        let s = || input.as_str().unwrap();
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "name" => g::clean_repo_name(s()).map_or(Value::Null, Value::Str),
            "entries" => g::to_repo_entries(input),
            "credential" => credential(g::parse_credential(s())),
            "gcm" => Value::Bool(g::is_gcm_helper(s())),
            "available" => {
                let answers = list(input).iter().map(|a| (a.get("code").and_then(Value::as_f64).unwrap() as i32, a.get("out").and_then(Value::as_str).unwrap().to_string()));
                let fake = Fake::new(answers.collect(), String::new());
                let out = g::GcmGitHub(&fake).available();
                obj(vec![("out", Value::Bool(out)), ("calls", fake.calls())])
            }
            "fill" => {
                let code = list(input)[1].as_f64().unwrap() as i32;
                let fake = Fake::new(vec![(code, "username=u\npassword=example\n".into())], String::new());
                let out = credential(g::GcmGitHub(&fake).fill(list(input)[0] == Value::Bool(true), None));
                obj(vec![("out", out), ("calls", fake.calls())])
            }
            "report" => {
                let fake = Fake::new(Vec::new(), String::new());
                let username = list(input)[0].as_str().map(str::to_string);
                g::GcmGitHub(&fake).report(&g::GitCredential { username, password: "example".into() }, list(input)[1] == Value::Bool(true));
                fake.calls()
            }
            "reportRefused" => {
                let fake = Fake::new(Vec::new(), String::new());
                let username = list(input)[0].as_str().map(str::to_string);
                let password = list(input)[1].as_str().expect("password").to_string();
                g::GcmGitHub(&fake).report(&g::GitCredential { username, password }, true);
                fake.calls()
            }
            "clone" => {
                let t = |k| input.get(k).and_then(Value::as_str);
                let fake = Fake::new(vec![(input.get("code").and_then(Value::as_f64).unwrap() as i32, t("out").unwrap().into())], at.clone());
                let parent = match t("parent").unwrap() {
                    "relative" => "relative/folder".to_string(),
                    p => root.join(p).to_string_lossy().into_owned(),
                };
                let opts = g::Clone { repo: t("repo").unwrap(), parent: &parent, token: t("token"), web: t("web"), home: root.clone(), config_count: "" };
                let out = match g::clone_repo(&opts, &fake) {
                    Ok(folder) => obj(vec![("ok", Value::text(folder.file_name().unwrap().to_string_lossy())), ("folder", Value::Str(plain(&folder.to_string_lossy(), &at)))]),
                    Err(e) => obj(vec![("err", Value::Str(plain(&e, &at)))]),
                };
                obj(vec![("out", out), ("calls", fake.calls())])
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&root);
    assert!(checked > 50, "{checked}");
}

#[test]
fn the_real_runner_answers_and_a_line_break_is_never_sent() {
    let (code, out) = g::GitRun::run(&g::SystemGit, g::GitCall { args: &["version"], input: "", env: &[], limit: Duration::from_secs(30) });
    assert_eq!(code, 0, "{out}");
    assert!(out.starts_with("git version"));
    let fake = Fake::new(Vec::new(), String::new());
    g::GcmGitHub(&fake).report(&g::GitCredential { username: Some("u\nhost=example.com".into()), password: "example".into() }, true);
    assert_eq!(fake.calls(), Value::Arr(Vec::new()));
    let shown = format!("{:?}", g::GitCredential { username: None, password: "example".into() });
    assert!(!shown.contains("example"), "{shown}");
}
