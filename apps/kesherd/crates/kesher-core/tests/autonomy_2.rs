//! Replays fixtures/autonomy_2.jsonl (written by packages/core/src/autonomy-2.identity.test.ts): the helpers and whole
//! lives of the autonomy loop against a made-up GitHub, git and inbox. No network, no program runs. The zone is UTC.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::autonomy::VERSION_FILES;
use kesher_core::autonomy_2::{bump_version, clean_merges, github_slug, pr_push_allowed, pr_text, ready_for_real_release, release_due, release_message, release_notes_prompt, set_version, AutonomyLoop, Deps};
use kesher_core::json::Value;

const T: f64 = 1_798_453_800_000.0;
const USER: &str = "madeupuser";
const HOME: &str = "/home/madeupuser";

fn array(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn items(v: &Value) -> &[Value] {
    array(Some(v))
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `{...a, ...b}`.
fn over(a: &Value, b: &Value) -> Value {
    let (Value::Obj(a), Value::Obj(b)) = (a, b) else { panic!("objects") };
    let mut out = a.clone();
    for (k, v) in b {
        match out.iter_mut().find(|(key, _)| key == k) {
            Some(m) => m.1 = v.clone(),
            None => out.push((k.clone(), v.clone())),
        }
    }
    Value::Obj(out)
}

fn word(s: impl AsRef<str>) -> Value {
    Value::text(s.as_ref())
}

struct App {
    env: Value,
    script: Value,
    calls: Vec<Value>,
    root: PathBuf,
    copy: String,
    next: u64,
}

impl App {
    fn call(&mut self, parts: Vec<Value>) {
        self.calls.push(Value::Arr(parts));
    }

    fn hide(&self, s: &str) -> String {
        if self.copy.is_empty() { s.to_string() } else { s.replace(&self.copy, "<dir>") }
    }

    fn no(&self, key: &str) -> bool {
        self.env.get(key) == Some(&Value::Bool(false))
    }

    fn said(&self, key: &str) -> Option<String> {
        self.env.get(key).and_then(Value::as_str).map(String::from)
    }
}

impl Deps for App {
    fn settings(&self) -> Value {
        self.env.get("settings").cloned().unwrap_or(Value::Null)
    }
    fn connected(&self) -> bool {
        !self.no("connected")
    }
    fn tasks(&mut self) -> Result<Vec<Value>, String> {
        Ok(array(self.env.get("tasks")).to_vec())
    }
    fn repo_folder(&self) -> Option<PathBuf> {
        (self.env.get("repo") != Some(&Value::Null)).then(|| PathBuf::from("made-up/repo"))
    }
    fn ci_fix(&mut self, id: &str, note: &str) -> Result<(), String> {
        self.call(vec![word("ciFix"), word(id), word(note)]);
        if self.env.get("ciFixFail") == Some(&Value::Bool(true)) { Err("no".into()) } else { Ok(()) }
    }
    fn paths(&self) -> (Vec<String>, Vec<String>) {
        (vec!["apps/**".into(), "packages/*/src/**".into()], Vec::new())
    }
    fn self_work(&self) -> Option<Value> {
        self.env.get("selfWork").cloned()
    }
    fn release_hold(&self) -> Option<String> {
        self.said("hold")
    }
    fn pr_for(&mut self, _slug: &str, branch: &str) -> Result<Option<Value>, String> {
        self.call(vec![word("prFor"), word(branch)]);
        Ok(self.env.get("prFor").cloned())
    }
    fn create_pr(&mut self, _slug: &str, head: &str, base: &str, title: &str, body: &str) -> Result<Value, String> {
        self.call(vec![word("createPr"), word(head), word(base), word(title), word(body)]);
        self.next += 1;
        Ok(obj(vec![("number", Value::number(self.next as f64)), ("url", word(format!("https://github.invalid/pull/{}", self.next))), ("state", word("open")), ("sha", word(""))]))
    }
    fn pr(&mut self, _slug: &str, number: f64) -> Result<Value, String> {
        self.env.get("prs").and_then(|p| p.get(&Value::number(number).write())).cloned().ok_or("gone".into())
    }
    fn checks(&mut self, _slug: &str, sha: &str) -> Result<Value, String> {
        let all = self.env.get("checks");
        all.and_then(|c| c.get(sha).or_else(|| c.get("*"))).cloned().ok_or("no checks".into())
    }
    fn failed_logs(&mut self, _slug: &str, run: f64, max: usize) -> Result<String, String> {
        self.call(vec![word("failedLogs"), Value::number(run), Value::number(max as f64)]);
        Ok(self.said("log").unwrap_or_default())
    }
    fn recent_runs(&mut self, _slug: &str) -> Option<Result<Vec<Value>, String>> {
        self.script.get("runs").is_some().then(|| Ok(array(self.env.get("runs")).to_vec()))
    }
    fn merge(&mut self, _slug: &str, number: f64, _sha: Option<&str>) -> Result<(), String> {
        self.call(vec![word("merge"), Value::number(number)]);
        self.said("mergeFail").map_or(Ok(()), Err)
    }
    fn close(&mut self, _slug: &str, number: f64) -> Result<(), String> {
        self.call(vec![word("close"), Value::number(number)]);
        if array(self.env.get("closeFail")).contains(&Value::number(number)) { Err("no".into()) } else { Ok(()) }
    }
    fn git(&mut self, cwd: &Path, args: &[&str], _timeout_ms: Option<u64>) -> (i32, String) {
        if args[..2.min(args.len())] == ["worktree", "add"] {
            self.copy = args[3].to_string();
            if let Some(Value::Obj(files)) = self.env.get("files") {
                for (name, body) in files {
                    let file = Path::new(&self.copy).join(name);
                    fs::create_dir_all(file.parent().unwrap()).unwrap();
                    fs::write(file, body.as_str().unwrap()).unwrap();
                }
            }
        }
        let place = if cwd == Path::new("made-up/repo") { "repo".to_string() } else { self.hide(&cwd.to_string_lossy()) };
        let shown = Value::Arr(args.iter().map(|a| word(self.hide(a))).collect());
        self.call(vec![word("git"), word(place), shown]);
        if args[0] == "add" {
            let files = VERSION_FILES.iter().map(|name| (name.to_string(), word(fs::read_to_string(Path::new(&self.copy).join(name)).unwrap()))).collect();
            self.call(vec![word("files"), Value::Obj(files)]);
        }
        match self.env.get("git").and_then(|g| g.get(&args.join(" "))) {
            Some(r) => (r_code(r), items(r)[1].as_str().unwrap().to_string()),
            None => (0, String::new()),
        }
    }
    fn has_ask(&self) -> bool {
        self.script.get("ask").is_some()
    }
    fn ask(&mut self, system: &str, prompt: &str) -> Option<String> {
        self.call(vec![word("ask"), word(system), word(prompt)]);
        self.said("ask")
    }
    fn has_ask_on_demand(&self) -> bool {
        self.script.get("onDemand").is_some()
    }
    fn ask_on_demand(&mut self, _system: &str, prompt: &str) -> Option<String> {
        self.call(vec![word("onDemand"), word(prompt)]);
        self.said("onDemand")
    }
    fn may_review(&mut self) -> bool {
        !self.no("mayReview")
    }
    fn notify(&mut self, title: &str, body: &str, path: &str) {
        self.call(vec![word("notify"), word(title), word(body), word(path)]);
    }
    fn alerts_on(&self) -> Option<bool> {
        self.script.get("alerts").map(|_| !self.no("alerts"))
    }
    fn alert(&mut self, kind: &str, message: &str) {
        self.call(vec![word("alert"), word(kind), word(message)]);
    }
    fn me(&self) -> (Option<String>, Option<String>) {
        (Some(USER.into()), Some(HOME.into()))
    }
    fn temp_dir(&mut self) -> Result<PathBuf, String> {
        let dir = self.root.join("copy");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir)
    }
    fn remove_folder(&mut self, dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }
    fn now_ms(&self) -> f64 {
        self.env.get("at").and_then(Value::as_f64).unwrap_or(T)
    }
    fn zone(&self, _at: f64) -> i32 {
        0
    }
}

fn r_code(r: &Value) -> i32 {
    items(r)[0].as_f64().unwrap() as i32
}

fn run(number: usize, input: &Value) -> Value {
    let script = input.get("env").unwrap().clone();
    let steps = array(input.get("steps"));
    let root = std::env::temp_dir().join(format!("kau-{}-{number}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let file = root.join("autonomy.json");
    let env = over(&script, &steps[0]);
    if let Some(saved) = env.get("state").and_then(Value::as_str) {
        fs::write(&file, saved).unwrap();
    }
    let next = env.get("nextNumber").and_then(Value::as_f64).unwrap_or(20.0) as u64;
    let app = App { env, script: script.clone(), calls: Vec::new(), root: root.clone(), copy: String::new(), next };
    let mut autonomy = AutonomyLoop::new(file.clone(), app);
    let mut out = Vec::new();
    for step in steps {
        let app = autonomy.deps();
        app.env = over(&script, step);
        app.calls.clear();
        let refused = |(code, why): (u16, String)| obj(vec![("error", word(why)), ("code", Value::number(f64::from(code)))]);
        let result = match text(step, "op").as_str() {
            "tick" => {
                autonomy.tick();
                Value::Null
            }
            "view" => autonomy.view(),
            "act" => autonomy.act(step.get("number").and_then(Value::as_f64).unwrap(), step.get("merge") == Some(&Value::Bool(true))).unwrap_or_else(refused),
            "plan" => autonomy.plan_now().unwrap_or_else(refused),
            _ => autonomy.close_stale().map_or_else(refused, |(closed, failed)| obj(vec![("closed", Value::number(closed as f64)), ("failed", Value::number(failed as f64))])),
        };
        let saved = fs::read_to_string(&file).map_or(Value::Null, Value::text);
        out.push(obj(vec![("result", result), ("calls", Value::Arr(autonomy.deps().calls.clone())), ("file", saved)]));
    }
    let _ = fs::remove_dir_all(root);
    Value::Arr(out)
}

fn failed(r: Result<String, String>) -> Value {
    r.map_or_else(|e| obj(vec![("error", word(e))]), word)
}

#[test]
fn replays_the_typescript() {
    for (number, (line, case)) in golden::cases("autonomy_2").into_iter().enumerate() {
        let input = case.get("in").expect("in");
        let said = input.as_str().unwrap_or_default();
        let at = |i: usize| &items(input)[i];
        let s = |i: usize| at(i).as_str().unwrap_or_default();
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "githubSlug" => github_slug(said).map_or(Value::Null, word),
            "prPushAllowed" => Value::Bool(pr_push_allowed(said)),
            "prText" => {
                let source = over(at(0), &obj(vec![("executor", word(text(at(0), "runBy")))]));
                let why: Vec<String> = items(at(1)).iter().map(|w| w.as_str().unwrap().to_string()).collect();
                let (title, body) = pr_text(&source, &why, Some(USER), Some(HOME)).unwrap();
                obj(vec![("title", word(title)), ("body", word(body))])
            }
            "bumpVersion" => failed(bump_version(said)),
            "setVersion" => failed(set_version(s(0), s(1), s(2))),
            "releaseDue" => {
                let n = |i: usize| at(i).as_f64().unwrap();
                Value::Bool(release_due(n(0), n(1), s(2), n(3), n(4), n(5), &|_| 0))
            }
            "cleanMerges" => {
                let prs = items(at(0));
                Value::Arr(vec![Value::Arr(clean_merges(prs)), Value::Bool(ready_for_real_release(prs, s(1), at(2).as_f64().unwrap() as usize))])
            }
            "notesPrompt" => {
                let titles: Vec<String> = items(input).iter().map(|t| t.as_str().unwrap().to_string()).collect();
                let (system, prompt) = release_notes_prompt(&titles);
                obj(vec![("system", word(system)), ("prompt", word(prompt))])
            }
            "releaseMessage" => {
                let prs: Vec<(f64, String)> = items(at(1)).iter().map(|p| (p.get("number").and_then(Value::as_f64).unwrap(), text(p, "title"))).collect();
                word(release_message(s(0), &prs, at(2).as_str()))
            }
            "loop" => run(number, input),
            other => panic!("unknown op {other}"),
        };
        let want = case.get("out").unwrap();
        if let (Value::Arr(got), Value::Arr(want)) = (&out, want) {
            for (i, (g, w)) in got.iter().zip(want).enumerate() {
                let (g, w) = (g.write(), w.write());
                let at = g.bytes().zip(w.bytes()).take_while(|(a, b)| a == b).count();
                let cut = |s: &str| s[s.floor_char_boundary(at.saturating_sub(200))..s.floor_char_boundary(at + 200)].to_string();
                assert!(g == w, "case {number} step {i}: {}\n  rust: {}\n  ts:   {}", &line[..line.floor_char_boundary(160)], cut(&g), cut(&w));
            }
        }
        assert_eq!(out.write(), want.write(), "case {number}");
    }
}

/// One tick over a saved state: (the calls as text, the saved state as text).
fn one_tick(number: usize, env: &str) -> (String, String) {
    let env = Value::parse(env).expect("env");
    let out = run(number, &obj(vec![("env", env), ("steps", Value::Arr(vec![obj(vec![("op", word("tick"))])]))]));
    let step = &items(&out)[0];
    (step.get("calls").unwrap().write(), text(step, "file"))
}

const OPEN_PR: &str = r#"{\"since\":0,\"mergedSinceRelease\":0,\"prs\":[{\"taskId\":\"t1\",\"number\":20,\"title\":\"x\",\"branch\":\"kesher-inbox/t1\",\"sha\":\"aaa\",\"size\":\"S\",\"files\":1,\"lines\":2,\"ci\":\"pending\",\"stage\":\"watching\",\"why\":[],\"fixes\":0,\"openedAt\":0}]}"#;

#[test]
fn a_head_that_moved_does_not_merge() {
    let reviewed = OPEN_PR.replace(r#"\"why\":[],"#, r#"\"why\":[],\"review\":{\"verdict\":\"ok\"},"#);
    let env = format!(r#"{{"settings":{{"autoMerge":true}},"git":{{"remote get-url origin":[0,"https://github.com/o/r.git"]}},"state":"{reviewed}","prs":{{"20":{{"state":"open","sha":"bbb"}}}},"checks":{{"*":{{"state":"success","runs":[]}}}}}}"#);
    let (calls, saved) = one_tick(9001, &env);
    assert!(!calls.contains(r#"["merge""#), "{calls}");
    assert!(saved.contains("needs-roee") && saved.contains("the branch changed"), "{saved}");
}

#[test]
fn a_new_commit_on_an_open_pr_is_judged_again() {
    for file in ["package.json", "apps/{old => new}.ts", "apps/web/a.ts"] {
        let task = format!(r#"{{"id":"t1","status":"done","pushed":true,"headSha":"bbb","branch":"kesher-inbox/t1","endedAt":5,"title":"x","files":[{{"path":"{file}","added":1,"removed":0}}],"checks":[]}}"#);
        let reviewed = OPEN_PR.replace(r#"\"why\":[],"#, r#"\"why\":[],\"review\":{\"verdict\":\"ok\"},"#);
        let env = format!(r#"{{"settings":{{"autoMerge":true}},"git":{{"remote get-url origin":[0,"https://github.com/o/r.git"]}},"state":"{reviewed}","tasks":[{task}],"prs":{{"20":{{"state":"open","sha":"bbb"}}}},"checks":{{"*":{{"state":"success","runs":[]}}}}}}"#);
        let (calls, saved) = one_tick(9002, &env);
        assert!(!calls.contains(r#"["merge""#), "{file}: {calls}");
        assert!(saved.contains("needs-roee"), "{file}: {saved}");
    }
}

#[test]
fn an_unreadable_state_file_is_kept() {
    let root = std::env::temp_dir().join(format!("kau-broken-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let file = root.join("autonomy.json");
    fs::write(&file, "{cut").unwrap();
    let env = obj(vec![("at", Value::number(7.0))]);
    let app = App { env: env.clone(), script: env, calls: Vec::new(), root: root.clone(), copy: String::new(), next: 0 };
    AutonomyLoop::new(file, app).view();
    assert_eq!(fs::read_to_string(root.join("autonomy.broken-7.json")).unwrap(), "{cut");
    let _ = fs::remove_dir_all(root);
}
