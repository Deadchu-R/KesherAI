//! training_runner.rs against the TypeScript (packages/core/src/training-runner.identity.test.ts), with a fake disk and a
//! fake trainer: no program starts and nothing real is written.

mod golden;

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::rc::Rc;
use std::sync::atomic::Ordering;

use kesher_core::json::Value;
use kesher_core::training_runner::*;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings<'a>(items: impl IntoIterator<Item = &'a str>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn support_value(s: &Support) -> Value {
    obj(vec![("supported", Value::Bool(s.supported)), ("blockers", strings(s.blockers.iter().map(|b| b.as_str()))), ("needVramGb", Value::number(s.need_vram_gb))])
}

fn spec_members(s: &KindSpec) -> Vec<(&'static str, Value)> {
    vec![
        ("id", Value::text(s.id.as_str())),
        ("category", Value::text(s.category.as_str())),
        ("minVramGb", Value::number(s.min_vram_gb)),
        ("dataset", Value::text(s.dataset)),
        ("ext", strings(s.ext.iter().copied())),
        ("steps", strings(s.steps.iter().copied())),
    ]
}

fn hardware(v: &Value) -> Hardware {
    let mut hw = Hardware { vram_gb: v.get("vramGb").and_then(Value::as_f64).unwrap(), game_running: v.get("gameRunning") == Some(&Value::Bool(true)), engines: [None; 4] };
    for spec in &KIND_SPECS {
        if let Some(Value::Bool(b)) = v.get("engines").and_then(|e| e.get(spec.id.as_str())) {
            hw.engines[spec.id as usize] = Some(*b);
        }
    }
    hw
}

/// A disk held in memory: the paths that exist, resolved the way a real disk would (`..` and `.`).
#[derive(Clone, Default)]
struct FakeFiles(Rc<RefCell<BTreeSet<String>>>);

fn normal(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    format!("/{}", parts.join("/"))
}

impl FakeFiles {
    fn add(&self, path: &str) {
        self.0.borrow_mut().insert(normal(path));
    }
}

impl Files for FakeFiles {
    fn real_path(&self, path: &str) -> Result<String, String> {
        let n = normal(path);
        if self.0.borrow().contains(&n) { Ok(n) } else { Err("no such file".to_string()) }
    }
    fn exists(&self, path: &str) -> bool {
        self.0.borrow().contains(&normal(path))
    }
    fn make_dir(&self, path: &str) -> Result<(), String> {
        self.add(path);
        Ok(())
    }
    fn copy_new(&self, from: &str, to: &str) -> Result<(), String> {
        if !self.exists(from) || self.exists(to) {
            return Err("cannot copy".to_string());
        }
        self.add(to);
        Ok(())
    }
}

#[derive(Clone, Default)]
struct Plan {
    make: String,
    ext: String,
    lines: usize,
    long: bool,
}

type Seen = Rc<RefCell<Option<(String, u32, String)>>>;

struct FakeTrainer {
    plan: Plan,
    files: FakeFiles,
    seen: Seen,
}

impl Trainer for FakeTrainer {
    fn run(&mut self, ctx: &TrainCtx, log: &mut dyn FnMut(&str)) -> Result<String, String> {
        *self.seen.borrow_mut() = Some((ctx.dataset.clone(), ctx.steps, ctx.name.clone()));
        for i in 0..self.plan.lines {
            if self.plan.long && i == self.plan.lines - 1 {
                log(&"ab".repeat(200));
            } else {
                log(&format!("line {i}"));
            }
        }
        match self.plan.make.as_str() {
            "throw" => return Err("boom".to_string()),
            "stop" => {
                ctx.stop.store(true, Ordering::SeqCst);
                return Err("stopped by user".to_string());
            }
            _ => {}
        }
        let file = match self.plan.make.as_str() {
            "outside" => "/t/outside-made.safetensors".to_string(),
            "badext" => format!("{}/made.txt", ctx.work_dir),
            _ => format!("{}/made{}", ctx.work_dir, self.plan.ext),
        };
        self.files.add(&file);
        Ok(file)
    }
}

struct FakeHost {
    hw: Hardware,
    cat_root: &'static str,
    trainers: Vec<(Kind, FakeTrainer)>,
    counter: Cell<u32>,
}

impl Host for FakeHost {
    fn hardware(&self) -> Hardware {
        self.hw.clone()
    }
    fn category_dir(&self, category: Category) -> String {
        format!("{}/{}", self.cat_root, category.as_str())
    }
    fn dataset_root(&self) -> String {
        "/t/ds".to_string()
    }
    fn work_root(&self) -> String {
        "/t/work".to_string()
    }
    fn new_id(&self) -> String {
        self.counter.set(self.counter.get() + 1);
        format!("id{}", self.counter.get())
    }
    fn now(&self) -> String {
        "now".to_string()
    }
    fn trainer(&mut self, kind: Kind) -> Option<&mut dyn Trainer> {
        self.trainers.iter_mut().find(|(k, _)| *k == kind).map(|(_, t)| t as &mut dyn Trainer)
    }
}

fn rel(path: &str) -> String {
    path.strip_prefix("/t/").unwrap_or(path).to_string()
}

fn run_case(input: &Value) -> Value {
    let req = input.get("req").unwrap();
    let text = |key: &str| req.get(key).and_then(Value::as_str).unwrap().to_string();
    let files = FakeFiles::default();
    for d in ["/t", "/t/ds", "/t/work", "/t/out/images", "/t/out/chat", "/t/out/knowledge", "/t/out/audio", "/t/ds/a.txt", "/t/outside.txt"] {
        files.add(d);
    }
    if let Some(Value::Arr(existing)) = input.get("existing") {
        for f in existing {
            files.add(&format!("/t/out/images/{}", f.as_str().unwrap()));
        }
    }
    let seen: Seen = Rc::default();
    let mut trainers = Vec::new();
    if let (Some(r), Some(kind)) = (input.get("runner").filter(|r| **r != Value::Null), Kind::parse(&text("kind"))) {
        let plan = Plan {
            make: r.get("make").and_then(Value::as_str).unwrap().to_string(),
            ext: r.get("ext").and_then(Value::as_str).unwrap_or(".safetensors").to_string(),
            lines: r.get("lines").and_then(Value::as_f64).unwrap_or(0.0) as usize,
            long: r.get("long") == Some(&Value::Bool(true)),
        };
        trainers.push((kind, FakeTrainer { plan, files: files.clone(), seen: seen.clone() }));
    }
    let host = FakeHost { hw: hardware(input.get("hw").unwrap()), cat_root: "/t/out", trainers, counter: Cell::new(0) };
    let mut runner = TrainingRunner::new(files, host);
    let request = RunRequest {
        kind: text("kind"),
        name: text("name"),
        dataset: format!("/t/{}", text("dataset")),
        steps: req.get("steps").and_then(Value::as_f64),
        dry_run: req.get("dryRun") == Some(&Value::Bool(true)),
    };
    match runner.start(&request) {
        Err(message) => obj(vec![("error", Value::text(message))]),
        Ok(Started::Plan(p)) => obj(vec![(
            "plan",
            obj(vec![
                ("kind", Value::text(p.kind.as_str())),
                ("name", Value::text(p.name)),
                ("category", Value::text(p.category.as_str())),
                ("destination", Value::text(rel(&p.destination))),
                ("steps", strings(p.steps.iter().copied())),
                ("support", support_value(&p.support)),
                ("problems", strings(p.problems.iter().copied())),
            ]),
        )]),
        Ok(Started::Job(j)) => {
            let mut members = vec![("kind", Value::text(j.kind.as_str())), ("name", Value::text(j.name)), ("category", Value::text(j.category.as_str())), ("status", Value::text(j.status.as_str()))];
            if let Some(f) = j.file {
                members.push(("file", Value::text(f)));
            }
            if let Some(m) = j.message {
                members.push(("message", Value::text(m)));
            }
            members.push(("log", strings(j.log.iter().map(String::as_str))));
            let (dataset, steps, name) = seen.borrow().clone().expect("the trainer ran");
            obj(vec![("job", obj(members)), ("seen", obj(vec![("dataset", Value::text(rel(&dataset))), ("steps", Value::number(steps as f64)), ("name", Value::text(name))]))])
        }
    }
}

struct Idle;

impl Trainer for Idle {
    fn run(&mut self, _: &TrainCtx, _: &mut dyn FnMut(&str)) -> Result<String, String> {
        Ok(String::new())
    }
}

fn catalog_case(input: &Value) -> Value {
    let Some(Value::Arr(have)) = input.get("trainers") else { panic!("trainers") };
    let host = CatalogHost { hw: hardware(input), have: have.iter().filter_map(Value::as_str).filter_map(Kind::parse).collect(), idle: Idle };
    let mut runner = TrainingRunner::new(FakeFiles::default(), host);
    Value::Arr(
        runner
            .catalog()
            .into_iter()
            .map(|(spec, support, destination)| {
                let mut members = spec_members(spec);
                members.push(("support", support_value(&support)));
                members.push(("destination", Value::text(destination)));
                obj(members)
            })
            .collect(),
    )
}

struct CatalogHost {
    hw: Hardware,
    have: Vec<Kind>,
    idle: Idle,
}

impl Host for CatalogHost {
    fn hardware(&self) -> Hardware {
        self.hw.clone()
    }
    fn category_dir(&self, category: Category) -> String {
        format!("/cat/{}", category.as_str())
    }
    fn dataset_root(&self) -> String {
        "/ds".to_string()
    }
    fn work_root(&self) -> String {
        "/work".to_string()
    }
    fn new_id(&self) -> String {
        "id".to_string()
    }
    fn now(&self) -> String {
        "now".to_string()
    }
    fn trainer(&mut self, kind: Kind) -> Option<&mut dyn Trainer> {
        if self.have.contains(&kind) { Some(&mut self.idle) } else { None }
    }
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("training_runner");
    assert!(cases.len() > 60);
    for (line, case) in &cases {
        let input = case.get("in").unwrap();
        let out = case.get("out").unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "specs" => Value::Obj(KIND_SPECS.iter().map(|s| (s.id.as_str().to_string(), obj(spec_members(s)))).collect()),
            "logLines" => Value::number(LOG_LINES as f64),
            "support" => {
                let kind = Kind::parse(input.get("kind").and_then(Value::as_str).unwrap()).unwrap();
                support_value(&support_for(kind.spec(), &hardware(input.get("hw").unwrap())))
            }
            "slug" => Value::text(slug(input.as_str().unwrap())),
            "catalog" => catalog_case(input),
            "run" => run_case(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}

#[test]
fn a_dry_run_changes_nothing() {
    let files = FakeFiles::default();
    for d in ["/t", "/t/ds", "/t/ds/a.txt"] {
        files.add(d);
    }
    let host = FakeHost { hw: Hardware { vram_gb: 24.0, game_running: false, engines: [None; 4] }, cat_root: "/t/out", trainers: Vec::new(), counter: Cell::new(0) };
    let mut runner = TrainingRunner::new(files.clone(), host);
    let req = RunRequest { kind: "image-lora".into(), name: "x".into(), dataset: "/t/ds/a.txt".into(), steps: None, dry_run: true };
    assert!(matches!(runner.start(&req), Ok(Started::Plan(_))));
    assert_eq!(files.0.borrow().len(), 3);
    assert!(runner.list().is_empty());
}
