//! Replays what the TypeScript `Ideas` did with the session files (`fixtures/idea-store.gen.mjs`).

use kesher_core::idea_store::{IdeaHost, IdeaStore, Recordings};
use kesher_core::ideas_audio::{AudioMode, AudioPolicy};
use kesher_core::json::Value;
use kesher_core::owned_file::{Answer, OwnedHost};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};

struct Disk {
    files: RefCell<BTreeMap<String, String>>,
    now: u64,
}

impl OwnedHost for Disk {
    fn ask(&self, _: &str, _: &str, _: Option<&str>, _: &str) -> Result<Option<Answer>, String> {
        Ok(None)
    }
    fn read_file(&self, file: &str) -> Result<Option<String>, String> {
        Ok(self.files.borrow().get(&file.replace('\\', "/")).cloned())
    }
    fn make_dir(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn lock(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn unlock(&self, _: &str) {}
    fn write_durable(&self, file: &str, text: &str, _: Option<u32>) -> Result<(), String> {
        self.files.borrow_mut().insert(file.replace('\\', "/"), text.into());
        Ok(())
    }
    fn remove_file(&self, file: &str) -> Result<(), String> {
        self.files.borrow_mut().remove(&file.replace('\\', "/"));
        Ok(())
    }
    fn copy_file(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
}

impl IdeaHost for Disk {
    fn names(&self, _: &str) -> Result<Vec<String>, String> {
        Ok(self.files.borrow().keys().map(|k| k.rsplit('/').next().unwrap().to_string()).collect())
    }
}

/// The recordings as the TypeScript's `IdeaAudio` keeps them (itself ported and compared in `ideas_audio.rs`).
struct Kept {
    files: BTreeMap<String, (f64, f64)>,
    now: f64,
}

fn id_of(name: &str) -> &str {
    name.rsplit_once('.').map_or(name, |(id, _)| id)
}

impl Recordings for Kept {
    fn find(&mut self, id: &str) -> Option<(f64, f64)> {
        self.files.iter().find(|(n, _)| id_of(n) == id).map(|(_, v)| *v)
    }
    fn remove(&mut self, id: &str) -> Result<(), String> {
        self.files.retain(|n, _| id_of(n) != id);
        Ok(())
    }
    fn cleanup(&mut self, policy: &AudioPolicy, sessions: &HashSet<String>) -> Result<(), String> {
        let now = self.now;
        self.files.retain(|n, (_, t)| {
            let old = policy.mode == AudioMode::Days && now - *t > policy.days * 86_400_000.0;
            policy.mode != AudioMode::Off && sessions.contains(id_of(n)) && !old
        });
        let mut left: Vec<(f64, f64, String)> = self.files.iter().map(|(n, (b, t))| (*t, *b, n.clone())).collect();
        left.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut total: f64 = left.iter().map(|e| e.1).sum();
        for (_, bytes, name) in left {
            if total <= policy.cap_bytes {
                break;
            }
            total -= bytes;
            self.files.remove(&name);
        }
        Ok(())
    }
}

fn members(v: Option<&Value>) -> Vec<(String, Value)> {
    match v {
        Some(Value::Obj(m)) => m.clone(),
        _ => Vec::new(),
    }
}

fn num(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Num(n)) => n.parse().unwrap(),
        _ => panic!("not a number"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

#[test]
fn matches_the_typescript() {
    let fixture = Value::parse(include_str!("fixtures/idea-store.json")).unwrap();
    let now = num(fixture.get("now"));
    let Some(Value::Arr(cases)) = fixture.get("cases") else { panic!("no cases") };
    for case in cases {
        let name = text(case, "name");
        let put = |n: &str| format!("/data/ideas/{n}");
        let disk = Disk {
            files: RefCell::new(members(case.get("files")).iter().map(|(n, t)| (put(n), t.as_str().unwrap().into())).collect()),
            now: now as u64,
        };
        let mut kept = Kept {
            files: members(case.get("audio"))
                .into_iter()
                .map(|(n, v)| {
                    let Value::Arr(v) = v else { panic!("audio") };
                    (n, (num(v.first()), num(v.get(1))))
                })
                .collect(),
            now,
        };
        let policy = case.get("policy").cloned();
        let read = || {
            let p = policy.as_ref().unwrap();
            let mode = match text(p, "mode") {
                "days" => AudioMode::Days,
                "forever" => AudioMode::Forever,
                _ => AudioMode::Off,
            };
            AudioPolicy { mode, days: num(p.get("days")), cap_bytes: num(p.get("capBytes")) }
        };
        let mut store = IdeaStore {
            dir: "/data/ideas".into(),
            host: &disk,
            audio: Some(&mut kept),
            policy: policy.as_ref().map(|_| &read as &dyn Fn() -> AudioPolicy),
            live: members(case.get("live")),
        };
        let id = text(case, "id");
        let done = match text(case, "op") {
            "get" => store.get(id).map(Some),
            "save" => store.save(case.get("value").unwrap()).map(|()| None),
            "remove" => store.remove(id).map(|()| None),
            "removeRecording" => store.remove_recording(id).map(Some),
            _ => store.cleanup_audio().map(|()| None),
        };
        drop(store);
        match done {
            Ok(result) => {
                assert!(case.get("error").is_none(), "{name}: expected a refusal");
                let got = result.map_or(Value::Null, |r| Value::Str(r.write()));
                assert_eq!(&got, case.get("result").unwrap(), "{name}");
            }
            Err(failure) => {
                let want = case.get("error").unwrap_or_else(|| panic!("{name}: {failure:?}"));
                assert_eq!(failure.message, text(want, "message"), "{name}");
                let status = failure.status.map_or(Value::Null, |s| Value::number(s.into()));
                assert_eq!(&status, want.get("status").unwrap(), "{name}");
            }
        }
        let after: BTreeMap<String, String> =
            members(case.get("after")).iter().map(|(n, t)| (put(n), t.as_str().unwrap().into())).collect();
        assert_eq!(*disk.files.borrow(), after, "{name}");
        let names: Vec<Value> = kept.files.keys().map(|n| Value::Str(n.clone())).collect();
        assert_eq!(Some(&Value::Arr(names)), case.get("kept"), "{name}");
    }
}
