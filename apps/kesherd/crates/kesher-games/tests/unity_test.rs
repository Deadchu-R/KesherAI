//! R219: `unity_test` gives the same Console lines, texts, argv and results as `packages/core/src/unity-test.ts`
//! (packages/core/src/unity-test.identity.test.ts writes the fixture). A fake program stands in for Unity.

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use kesher_core::json::Value;
use kesher_games::unity_cli::CliRun;
use kesher_games::unity_test::*;

fn get<'a>(v: &'a Value, k: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(m) => m.iter().find(|(key, _)| key == k).map(|(_, x)| x),
        _ => None,
    }
}

fn text(v: &Value, k: &str) -> String {
    get(v, k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}")).to_string()
}

fn lines(v: &Value) -> Vec<TestLine> {
    let Value::Arr(rows) = v else { panic!("not a list") };
    rows.iter()
        .map(|r| TestLine {
            kind: match text(r, "kind").as_str() {
                "warning" => LineKind::Warning,
                "error" => LineKind::Error,
                _ => LineKind::Log,
            },
            category: text(r, "category"),
            text: text(r, "text"),
        })
        .collect()
}

fn lines_json(l: &[TestLine]) -> Value {
    Value::Arr(
        l.iter()
            .map(|x| Value::Obj(vec![("kind".into(), Value::text(x.kind.as_str())), ("category".into(), Value::text(x.category.clone())), ("text".into(), Value::text(x.text.clone()))]))
            .collect(),
    )
}

/// The state both fakes share: the calls, the files and a clock that only moves when the run waits.
#[derive(Default)]
struct Sim {
    script: Option<Value>,
    calls: Vec<(Vec<String>, u64)>,
    files: BTreeMap<String, Vec<u8>>,
    info_calls: u32,
    clock: u64,
}

type Shared = Rc<RefCell<Sim>>;

struct Program(Shared);
struct Host(Shared);

const FILE: &str = "<file>";

/// An answer of the script: a text is a run that worked, "throw" a CLI that could not run, an object an exit code.
fn answer(a: Option<&Value>, fallback: &str) -> Result<CliRun, String> {
    match a {
        None => Ok(CliRun { code: 0, stdout: fallback.to_string(), stderr: String::new() }),
        Some(Value::Str(s)) if s == "throw" => Err("boom".to_string()),
        Some(Value::Str(s)) => Ok(CliRun { code: 0, stdout: s.clone(), stderr: String::new() }),
        Some(o) => Ok(CliRun {
            code: get(o, "code").and_then(Value::as_f64).unwrap_or(0.0) as i32,
            stdout: get(o, "stdout").and_then(Value::as_str).unwrap_or("").to_string(),
            stderr: get(o, "stderr").and_then(Value::as_str).unwrap_or("").to_string(),
        }),
    }
}

impl UnityProgram for Program {
    fn active_project(&self) -> Option<String> {
        let sim = self.0.borrow();
        get(sim.script.as_ref().unwrap(), "project").and_then(Value::as_str).map(str::to_string)
    }

    fn cli_raw(&mut self, args: &[String], ms: u64) -> Result<CliRun, String> {
        let mut sim = self.0.borrow_mut();
        let script = sim.script.clone().unwrap();
        let shown = args.iter().map(|a| if a.ends_with("unity-test-run.png") { FILE.to_string() } else { a.clone() }).collect();
        sim.calls.push((shown, ms));
        if args[0] == "logs" {
            let at = args.iter().position(|a| a == "--level").unwrap();
            if args[at + 1] == "error" {
                return answer(get(&script, "error"), "[]");
            }
            sim.info_calls += 1;
            return answer(get(&script, if sim.info_calls == 1 { "infoBefore" } else { "infoAfter" }), "[]");
        }
        let name = format!("{} {}", args[1], args[2]);
        match name.as_str() {
            "editor set_auto_tick" => answer(get(&script, "tick"), ""),
            "editor.playmode start" => answer(get(&script, "start"), ""),
            "editor.playmode stop" => answer(get(&script, "stop"), ""),
            _ => {
                let shot = get(&script, if args.iter().any(|a| a == "--view") { "shot1" } else { "shot2" });
                match shot {
                    Some(Value::Str(_)) => Err("boom".to_string()),
                    Some(s) => {
                        if get(s, "write") == Some(&Value::Bool(true)) {
                            sim.files.insert(FILE.to_string(), b"PNG".to_vec());
                        }
                        Ok(CliRun { code: get(s, "code").and_then(Value::as_f64).unwrap_or(0.0) as i32, ..CliRun::default() })
                    }
                    None => Ok(CliRun::default()),
                }
            }
        }
    }
}

impl TestHost for Host {
    fn now_ms(&mut self) -> u64 {
        self.0.borrow().clock
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.0.borrow_mut().clock += ms;
    }
    fn aborted(&self) -> bool {
        get(self.0.borrow().script.as_ref().unwrap(), "abort") == Some(&Value::Bool(true))
    }
    fn create_dir(&mut self, _dir: &str) -> Result<(), String> {
        Ok(())
    }
    fn remove_file(&mut self, file: &str) {
        self.0.borrow_mut().files.remove(&shown(file));
    }
    fn exists(&self, file: &str) -> bool {
        self.0.borrow().files.contains_key(&shown(file))
    }
    fn read(&mut self, file: &str) -> Option<Vec<u8>> {
        self.0.borrow().files.get(&shown(file)).cloned()
    }
}

fn shown(file: &str) -> String {
    if file.ends_with("unity-test-run.png") { FILE.to_string() } else { file.to_string() }
}

fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= c.len() {
                out.push(A[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn play(script: &Value) -> Value {
    let sim: Shared = Rc::new(RefCell::new(Sim { script: Some(script.clone()), ..Sim::default() }));
    if get(script, "stale") == Some(&Value::Bool(true)) {
        sim.borrow_mut().files.insert(FILE.to_string(), b"STALE".to_vec());
    }
    let (mut program, mut host) = (Program(sim.clone()), Host(sim.clone()));
    let seconds = get(script, "seconds").and_then(Value::as_f64);
    let result = run_unity_test(&mut program, &mut host, seconds, "<dir>");
    let calls = Value::Arr(
        sim.borrow()
            .calls
            .iter()
            .map(|(args, ms)| Value::Obj(vec![("args".into(), Value::Arr(args.iter().map(|a| Value::text(a.clone())).collect())), ("ms".into(), Value::number(*ms as f64))]))
            .collect(),
    );
    let out = match result {
        Err(e) => Value::Obj(vec![("error".into(), Value::text(e))]),
        Ok(r) => {
            let mut o = vec![("played".to_string(), Value::Bool(r.played))];
            if let Some(reason) = r.reason {
                o.push(("reason".into(), Value::text(reason)));
            }
            o.push(("compile".into(), Value::Arr(r.compile.into_iter().map(Value::text).collect())));
            o.push(("log".into(), lines_json(&r.log)));
            if let Some(p) = r.picture {
                o.push(("picture".into(), Value::text(base64(&p))));
            }
            o.push(("seconds".into(), Value::number(r.seconds as f64)));
            Value::Obj(o)
        }
    };
    Value::Obj(vec![("calls".into(), calls), ("out".into(), out)])
}

#[test]
fn the_unity_test_is_that_of_the_typescript() {
    let mut counts = [0_usize; 3];
    for (line, case) in golden::cases("unity_test") {
        let input = get(&case, "in").expect("in");
        let want = get(&case, "out").expect("out");
        let got = match text(&case, "fn").as_str() {
            "parseConsole" => {
                counts[0] += 1;
                lines_json(&parse_console(&text(input, "stdout")))
            }
            "newLines" => {
                counts[1] += 1;
                lines_json(&new_lines(&lines(get(input, "before").unwrap()), &lines(get(input, "after").unwrap())))
            }
            "runUnityTest" => {
                counts[2] += 1;
                play(input)
            }
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
    assert!(counts.iter().all(|n| *n > 0), "{counts:?}");
}
