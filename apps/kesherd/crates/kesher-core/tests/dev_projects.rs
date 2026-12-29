//! SH2.3 (part): the build-folder check and the processor limits give what the TypeScript gives
//! (tools/identity/fixtures/dev-projects.ts writes the fixture; made-up data only). Nothing is run or deleted.

mod golden;

use kesher_core::cpu_limits as cpu;
use kesher_core::dev_projects as dev;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn str_of(t: &str) -> Value {
    Value::Str(t.to_string())
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

struct Fake<'a> {
    folders: &'a Value,
    asked: Vec<Value>,
}

impl dev::Probe for Fake<'_> {
    fn list(&mut self, dir: &str) -> Vec<String> {
        self.asked.push(str_of(&format!("list {dir}")));
        self.folders.get(dir).map_or_else(Vec::new, |f| items(f.get("names").expect("names")).iter().map(|n| n.as_str().expect("a name").to_string()).collect())
    }

    fn git(&mut self, dir: &str) -> dev::GitState {
        self.asked.push(str_of(&format!("git {dir}")));
        let state = self.folders.get(dir).map_or("unknown", |f| text(f, "git"));
        [dev::GitState::Clean, dev::GitState::Dirty, dev::GitState::None, dev::GitState::Unknown].into_iter().find(|s| s.name() == state).expect("a state")
    }
}

fn check(input: &Value) -> Value {
    let recs = items(input.get("recs").expect("recs"));
    let found: Vec<dev::Found> = recs.iter().map(|r| dev::Found { rule: text(r, "ruleId"), path: text(r, "path"), advice: text(r, "action") == "advice" }).collect();
    let mut probe = Fake { folders: input.get("folders").expect("folders"), asked: Vec::new() };
    let (mut kept, mut withheld) = (Vec::new(), Vec::new());
    for (rec, verdict) in recs.iter().zip(dev::check(&found, text(input, "plat") == "win32", &mut probe)) {
        let id = str_of(text(rec, "id"));
        match verdict {
            dev::Verdict::Kept => kept.push(object(vec![("id", id), ("project", Value::Null)])),
            dev::Verdict::Project { marker, git } => kept.push(object(vec![("id", id), ("project", object(vec![("marker", str_of(&marker)), ("git", str_of(git.name()))]))])),
            dev::Verdict::Dirty { project } => withheld.push(object(vec![("path", str_of(text(rec, "path"))), ("project", str_of(&project))])),
            dev::Verdict::Unknown | dev::Verdict::NoProject => {}
        }
    }
    object(vec![("kept", Value::Arr(kept)), ("withheld", Value::Arr(withheld)), ("asked", Value::Arr(probe.asked))])
}

fn temp(name: &str) -> Value {
    let l = cpu::temp_limits(name);
    let mut fields = Vec::new();
    if let Some(t) = l.tjmax {
        fields.push(("tjmax", Value::number(t)));
    }
    fields.extend([("slowAt", Value::number(l.slow_at)), ("stopAt", Value::number(l.stop_at)), ("resumeAt", Value::number(l.resume_at)), ("source", str_of(l.source))]);
    object(fields)
}

fn settings(v: &Value) -> cpu::CpuSettings {
    let guard = v.get("guard").expect("guard");
    let number = |key: &str| guard.get(key).and_then(Value::as_f64);
    let pin = v.get("cpuPool").and_then(|p| p.get("pinCcd")).map(|p| *p == Value::Bool(true));
    cpu::CpuSettings { max_percent: number("maxCpuPercent"), max_temp: number("maxCpuTemp"), resume_temp: number("resumeCpuTemp"), pin_ccd: pin }
}

#[test]
fn the_build_folder_check_and_processor_limits_match_the_typescript() {
    let mut checked = 0;
    for (written, case) in golden::cases("dev-projects") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        match text(&case, "fn") {
            "dirname" => {
                let p = input.as_str().expect("a path");
                assert_eq!(&Value::Arr(vec![str_of(dev::dirname(p, false)), str_of(dev::dirname(p, true))]), want, "{written}");
            }
            "check" => assert_eq!(&check(input), want, "{written}"),
            // Every rule the TypeScript checks is checked here: with no project next to it, it is not offered.
            "kinds" => {
                for rule in items(want) {
                    let found = [dev::Found { rule: rule.as_str().expect("a rule"), path: "/a/b/c", advice: false }];
                    let empty = object(Vec::new());
                    assert_eq!(dev::check(&found, false, &mut Fake { folders: &empty, asked: Vec::new() }), [dev::Verdict::NoProject], "{written}");
                }
            }
            "temp" => assert_eq!(&temp(input.as_str().expect("a name")), want, "{written}"),
            "safety" => {
                let mut c = settings(input);
                let changed = cpu::migrate(&mut c);
                assert_eq!(Some(&Value::Bool(changed)), want.get("changed"), "{written}");
                assert_eq!(c, settings(want.get("after").expect("after")), "{written}");
            }
            other => panic!("unknown case {other}"),
        }
        checked += 1;
    }
    assert!(checked > 60, "{checked}");
}

#[test]
fn git_runs_are_read_as_the_typescript_reads_them() {
    use dev::{git_state, GitState};
    for outside in [false, true] {
        assert_eq!(git_state(Ok(" \n"), outside), GitState::Clean);
        assert_eq!(git_state(Ok(" M a.rs\n"), outside), GitState::Dirty);
        assert_eq!(git_state(Err(Some(Err("ERR_CHILD_PROCESS_STDIO_MAXBUFFER"))), outside), GitState::Dirty);
        let want = if outside { GitState::None } else { GitState::Unknown };
        for failure in [Some(Ok(128)), Some(Ok(1)), Some(Err("ENOENT")), None] {
            assert_eq!(git_state(Err(failure), outside), want);
        }
    }
}
