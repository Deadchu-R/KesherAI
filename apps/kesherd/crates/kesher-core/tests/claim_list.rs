//! Replays fixtures/claim_list.jsonl (written by packages/core/src/claim-list.identity.test.ts) against a made-up
//! branch: the same answers, the same git calls and the same files left on origin.

mod golden;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use kesher_core::claim_list::{claim_item, Answer, ClaimList, Deps, Info, CLAIM_LEASE_MS};
use kesher_core::json::Value;

type Files = BTreeMap<String, String>;

#[derive(Default)]
struct World {
    remote: Files,
    local: Files,
    pending: Files,
    race: Files,
    push_fails: f64,
    calls: Vec<Value>,
    worktree: String,
}

struct Fake {
    holder: String,
    now: f64,
    fail: Option<String>,
    world: Mutex<World>,
}

fn files(v: Option<&Value>) -> Files {
    match v {
        Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect(),
        _ => Files::new(),
    }
}

impl Deps for &Fake {
    fn git(&self, cwd: &Path, args: &[&str]) -> (i32, String) {
        let mut w = self.world.lock().unwrap();
        if args.starts_with(&["worktree", "add"]) {
            w.worktree = args[4].to_string();
        }
        let joined = args.join(" ");
        let shown = if w.worktree.is_empty() { joined } else { joined.replace(&w.worktree, "WT") };
        let place = if cwd == Path::new("repo") { "repo" } else { "wt" };
        w.calls.push(Value::text(format!("{place}: {shown}")));
        let name = match args[0] {
            "worktree" => format!("worktree {}", args[1]),
            _ if args.contains(&"commit") => "commit".to_string(),
            first => first.to_string(),
        };
        if self.fail.as_deref() == Some(name.as_str()) {
            return (128, format!("fatal: made up {}", "x".repeat(400)));
        }
        match name.as_str() {
            "fetch" => w.local = w.remote.clone(),
            "ls-tree" => return (0, w.local.keys().cloned().collect::<Vec<_>>().join("\n")),
            "show" => return (0, w.local.get(args[1].split_once(':').unwrap().1).cloned().unwrap_or_default()),
            "grep" => {
                let hits: String = w.local.values().filter(|v| v.contains(args[3])).cloned().collect();
                return (i32::from(hits.is_empty()), hits);
            }
            "worktree add" => {
                let dir = Path::new(args[4]);
                fs::create_dir_all(dir.join("claims")).unwrap();
                for (k, v) in &w.local {
                    fs::write(dir.join(k), v).unwrap();
                }
            }
            "commit" => {
                w.pending = fs::read_dir(cwd.join("claims"))
                    .unwrap()
                    .map(|e| e.unwrap())
                    .map(|e| (format!("claims/{}", e.file_name().to_string_lossy()), fs::read_to_string(e.path()).unwrap()))
                    .collect();
            }
            "worktree remove" => {
                let _ = fs::remove_dir_all(args[3]);
            }
            _ => {}
        }
        (0, String::new())
    }
    fn repo(&self) -> PathBuf {
        "repo".into()
    }
    fn branch(&self) -> String {
        "kesher-inbox".into()
    }
    fn push(&self, _worktree: &Path, _branch: &str) -> Result<(), String> {
        let mut w = self.world.lock().unwrap();
        w.calls.push(Value::text("push"));
        if w.push_fails > 0.0 {
            w.push_fails -= 1.0;
            let race = w.race.clone();
            w.remote.extend(race);
            return Err("rejected: fetch first".into());
        }
        w.remote = w.pending.clone();
        Ok(())
    }
    fn author(&self) -> Vec<String> {
        vec!["-c".into(), "user.name=t".into()]
    }
    fn holder(&self) -> String {
        self.holder.clone()
    }
    fn now_ms(&self) -> f64 {
        self.now
    }
}

fn answer(a: Result<Answer, String>) -> Value {
    match a {
        Ok(Answer::Ok) => Value::Obj(vec![("ok".into(), Value::Bool(true))]),
        Ok(Answer::Taken { by, item, state, branch }) => {
            let mut out = vec![("ok".into(), Value::Bool(false)), ("by".into(), Value::text(by)), ("item".into(), Value::text(item)), ("state".into(), Value::text(state))];
            out.extend(branch.map(|b| ("branch".into(), Value::text(b))));
            Value::Obj(out)
        }
        Err(e) => Value::Obj(vec![("error".into(), Value::text(e))]),
    }
}

fn run(input: &Value) -> Value {
    let fake = Fake {
        holder: input.get("holder").unwrap().as_str().unwrap().to_string(),
        now: input.get("now").unwrap().as_f64().unwrap(),
        fail: input.get("fail").and_then(Value::as_str).map(String::from),
        world: Mutex::new(World {
            remote: files(input.get("remote")),
            race: files(input.get("race")),
            push_fails: input.get("pushFails").and_then(Value::as_f64).unwrap_or(0.0),
            ..World::default()
        }),
    };
    let list = ClaimList::new(&fake);
    let Some(Value::Arr(ops)) = input.get("ops") else { panic!("ops") };
    let mut steps = Vec::new();
    for op in ops {
        let Value::Arr(op) = op else { panic!("op") };
        fake.world.lock().unwrap().calls.clear();
        let item = op.get(1).and_then(Value::as_str).unwrap_or_default();
        let text = |i: usize| op.get(i).and_then(Value::as_str).unwrap_or_default();
        let info = Info { branch: text(2), task: text(3) };
        let result = match text(0) {
            "claim" => answer(list.claim(item, info)),
            state @ ("built" | "merged" | "open") => answer(list.finish(item, state, info)),
            "fetch" => list.fetch().map_or_else(|e| answer(Err(e)), |()| Value::Null),
            "enabled" => Value::Bool(list.enabled()),
            "held" => Value::Arr(list.held()),
            _ => Value::Arr(list.entries()),
        };
        let w = fake.world.lock().unwrap();
        let remote = w.remote.iter().map(|(k, v)| Value::Arr(vec![Value::text(k), Value::text(v)])).collect();
        steps.push(Value::Obj(vec![("result".into(), result), ("calls".into(), Value::Arr(w.calls.clone())), ("remote".into(), Value::Arr(remote))]));
    }
    Value::Arr(steps)
}

#[test]
fn replays_the_typescript() {
    for (line, case) in golden::cases("claim_list") {
        let input = case.get("in").expect("in");
        let out = match case.get("op").and_then(Value::as_str) {
            Some("constants") => Value::Arr(vec![Value::number(CLAIM_LEASE_MS)]),
            Some("item") => {
                let Value::Arr(a) = input else { panic!("item") };
                Value::text(claim_item(a[0].as_str().unwrap(), a[1].as_str().unwrap()).as_str())
            }
            _ => run(input),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "{line}");
    }
}
