use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicI64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

use kesher_base::json::{Value, Wire};
use kesher_core::auto_model::*;
use kesher_core::engines::router::{NeedContext, Strength};

const FIXTURES: &str = include_str!("fixtures/auto_model.jsonl");
const ANSWER: &str = r#"{"need":"code","long":true}"#;
const QWEN: &str = ".kesher-tmp/Qwen3.6-27B-Q4_K_M.gguf";
const DICTA: &str = ".kesher-tmp/DictaLM-3.0-24B-Q4_K_M.gguf";
const QWEN_ID: &str = "llamacpp/Qwen3.6-27B-Q4_K_M";
const DICTA_ID: &str = "llamacpp/DictaLM-3.0-24B-Q4_K_M";

fn obj<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(false) => false,
        Value::Str(s) => !s.is_empty(),
        Value::Num(_) => v.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn arr(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    arr(v).iter().filter_map(Value::as_str).map(str::to_owned).collect()
}

fn error(name: &str, message: &str) -> Value {
    obj([("name", Value::text(name)), ("message", Value::text(message))])
}

fn value(v: Value) -> Value {
    obj([("value", v)])
}

fn result(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => value(v),
        Err(message) => error("Error", &message),
    }
}

fn ask_result(r: Result<String, AskError>) -> Value {
    match r {
        Ok(v) => value(Value::text(v)),
        Err(AskError::NotReady(err)) => error(PoolNotReady::NAME, &err.to_string()),
        Err(AskError::Failed { name, message }) => error(&name, &message),
    }
}

fn alternative(input: &Value) -> Value {
    let rows = arr(input.get("rows")).iter().map(|r| AutoModelRow {
        id: text(r, "id").into(),
        name: String::new(),
        location: String::new(),
        strengths: strings(r.get("strengths")),
        loaded: r.get("loaded").is_some_and(truthy),
        custom: false,
        path: None,
        load_sec: None,
    }).collect::<Vec<_>>();
    pick_alternative(&rows, text(input, "failed"), &strings(input.get("wanted")))
        .map_or(Value::Null, Value::text)
}

struct Pool<'a> {
    input: &'a Value,
    calls: RefCell<Vec<Value>>,
}

impl PoolAskSource for Pool<'_> {
    fn enabled(&self) -> bool {
        self.input.get("enabled").is_none_or(truthy)
    }

    fn gate_role(&self) -> Result<Option<String>, AskError> {
        Ok(self.input.get("role").map_or(Some("gate"), Value::as_str).map(str::to_owned))
    }

    fn status(&self) -> PoolStatus {
        PoolStatus {
            stopped: flag(self.input, "stopped"),
            keep: strings(self.input.get("keep")),
            throttle: text(self.input, "throttle").into(),
        }
    }

    fn model_state(&self, _: &str) -> String {
        self.input.get("state").map_or_else(|| "ready".into(), |v| {
            v.as_str().map_or_else(|| v.write(), str::to_owned)
        })
    }

    fn complete(&self, role: &str, messages: &Value, options: &Value, aborted: &dyn Fn() -> bool) -> Result<String, AskError> {
        self.calls.borrow_mut().push(obj([
            ("role", Value::text(role)),
            ("messages", messages.clone()),
            ("options", options.clone()),
            ("aborted", Value::Bool(aborted())),
        ]));
        Ok(ANSWER.into())
    }
}

fn pool_case(input: &Value) -> Value {
    let pool = Pool { input, calls: RefCell::default() };
    let request = AskRequest {
        system: "system", user: "שלום", schema: &obj([("type", Value::text("object"))]),
        aborted: &|| flag(input, "aborted"), options: Some(&obj([])),
    };
    let result = ask_result(pool_ask(&pool, &request));
    obj([("result", result), ("calls", Value::Arr(pool.calls.into_inner()))])
}

fn ask_call(name: &str, request: &AskRequest<'_>) -> Value {
    let mut call = vec![
        ("asker".into(), Value::text(name)),
        ("system".into(), Value::text(request.system)),
        ("user".into(), Value::text(request.user)),
        ("schema".into(), request.schema.clone()),
        ("aborted".into(), Value::Bool((request.aborted)())),
    ];
    if let Some(options) = request.options {
        call.push(("options".into(), options.clone()));
    }
    Value::Obj(call)
}

fn fallback_case(input: &Value) -> Value {
    let aborted = Cell::new(flag(input, "aborted"));
    let calls = RefCell::new(Vec::new());
    let first = |request: &AskRequest<'_>| {
        calls.borrow_mut().push(ask_call("first", request));
        if flag(input, "stopDuringFirst") {
            aborted.set(true);
        }
        match text(input, "first") {
            "busy" => Err(AskError::NotReady(PoolNotReady::new("busy"))),
            "timeout" => Err(AskError::Failed { name: "Error".into(), message: "timeout".into() }),
            "lookalike" => Err(AskError::Failed { name: "PoolNotReady".into(), message: "busy".into() }),
            s => Ok(s.into()),
        }
    };
    let next = |request: &AskRequest<'_>| {
        calls.borrow_mut().push(ask_call("next", request));
        Ok(text(input, "next").into())
    };
    let request = AskRequest {
        system: "system", user: "שלום", schema: &obj([]), aborted: &|| aborted.get(),
        options: Some(&obj([("temperature", Value::number(0.0))])),
    };
    let result = ask_result(ask_with_fallback(
        &first, input.get("next").map(|_| &next as &AskJson<'_>), &request,
    ));
    obj([("result", result), ("calls", Value::Arr(calls.into_inner()))])
}

struct Usage {
    saved: Mutex<Option<Value>>,
    calls: Mutex<Vec<Value>>,
    pending: Mutex<Option<(UsageStopTool, Value)>>,
    cards: String,
    fail: bool,
}

impl UsageStopDeps for Usage {
    fn current(&self) -> Option<Value> {
        self.saved.lock().unwrap().clone()
    }

    fn save(&self, change: &Value) -> Result<(), String> {
        self.calls.lock().unwrap().push(obj([("save", change.clone())]));
        if self.fail {
            return Err("save refused".into());
        }
        let mut saved = self.saved.lock().unwrap();
        let mut fields = match saved.take() {
            Some(Value::Obj(fields)) => fields,
            _ => Vec::new(),
        };
        if let Value::Obj(change) = change {
            for (key, val) in change {
                if let Some((_, old)) = fields.iter_mut().find(|(k, _)| k == key) {
                    *old = val.clone();
                } else {
                    fields.push((key.clone(), val.clone()));
                }
            }
        }
        *saved = Some(Value::Obj(fields));
        Ok(())
    }

    fn cards(&self) -> Option<&dyn UsageStopCards> {
        (self.cards != "missing").then_some(self)
    }

    fn notify(&self, text: &str) {
        self.calls.lock().unwrap().push(obj([("notify", Value::text(text))]));
    }
}

impl UsageStopCards for Usage {
    fn ask_owner(&self, tool: UsageStopTool, args: Value, preview: &str) -> bool {
        self.calls.lock().unwrap().push(obj([
            ("tool", tool.metadata()), ("args", args.clone()), ("preview", Value::text(preview)),
        ]));
        if self.cards == "full" {
            return false;
        }
        *self.pending.lock().unwrap() = Some((tool, args));
        true
    }

    fn withdraw(&self, name: &str) {
        self.calls.lock().unwrap().push(obj([("withdraw", Value::text(name))]));
        self.pending.lock().unwrap().take();
    }
}

fn usage_case(input: &Value) -> Value {
    let usage = Arc::new(Usage {
        saved: Mutex::new(input.get("current").cloned()), calls: Mutex::default(),
        pending: Mutex::default(), cards: text(input, "cards").into(), fail: flag(input, "fail"),
    });
    let deps: Arc<dyn UsageStopDeps> = usage.clone();
    let results = arr(input.get("changes")).iter().map(|change| {
        if change.as_str() == Some("approve") {
            let pending = usage.pending.lock().unwrap().take();
            return result(pending.map_or(Ok(Value::Null), |(tool, args)| tool.run(&args)));
        }
        match usage_stop(&deps, change) {
            Ok(r) => value(r.to_value()),
            Err(message) if *change == Value::Null => error("TypeError", &message),
            Err(message) => error("Error", &message),
        }
    }).collect();
    let calls = usage.calls.lock().unwrap().clone();
    obj([("results", Value::Arr(results)), ("calls", Value::Arr(calls)), ("saved", usage.current().unwrap_or(Value::Null))])
}

type ModelAsker = dyn Fn(&AskRequest<'_>) -> Result<String, AskError> + Send + Sync;

struct Models {
    input: Value,
    now: AtomicI64,
    loaded: Mutex<String>,
    calls: Arc<Mutex<Vec<Value>>>,
    pool: Box<ModelAsker>,
    beside: Box<ModelAsker>,
    main: Box<ModelAsker>,
}

impl Models {
    fn advance(&self, ms: i64) {
        self.now.fetch_add(ms, Relaxed);
    }

    fn new(input: &Value) -> Self {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let asker = |name| {
            let calls = Arc::clone(&calls);
            Box::new(move |request: &AskRequest<'_>| {
                calls.lock().unwrap().push(ask_call(name, request));
                if name == "pool" {
                    Err(AskError::NotReady(PoolNotReady::new("busy")))
                } else {
                    Ok(ANSWER.into())
                }
            }) as Box<ModelAsker>
        };
        Self {
            input: input.clone(), now: AtomicI64::new(100_000), loaded: Mutex::new(QWEN.into()),
            pool: asker("pool"), beside: asker("beside"), main: asker("main"), calls,
        }
    }

    fn asker<'a>(&self, name: &str, asker: &'a ModelAsker) -> Option<&'a AskJson<'a>> {
        arr(self.input.get("askers")).iter().any(|v| v.as_str() == Some(name)).then_some(asker)
    }
}

impl AutoEngine for Models {
    fn loaded_path(&self) -> Option<String> {
        Some(self.loaded.lock().unwrap().clone())
    }

    fn local_models(&self) -> Result<Vec<LocalModel>, String> {
        if flag(&self.input, "failFiles") {
            return Err("files refused".into());
        }
        Ok(arr(self.input.get("files")).iter().map(|f| LocalModel {
            path: text(f, "path").into(), name: text(f, "name").into(),
            size_gib: f.get("sizeGiB").and_then(Value::as_f64).unwrap(),
        }).collect())
    }

    fn warm_file(&self, _: &str) -> Box<dyn FnOnce()> {
        Box::new(|| {})
    }

    fn load_main(&self, path: &str, kind: &str, chats: &[&str]) -> Result<String, String> {
        self.calls.lock().unwrap().push(obj([
            ("load", Value::text(path)),
            ("options", obj([("kind", Value::text(kind)), ("chats", Value::Arr(chats.iter().copied().map(Value::text).collect()))])),
        ]));
        if flag(&self.input, "failLoad") {
            return Err("load refused".into());
        }
        self.advance(12_500);
        *self.loaded.lock().unwrap() = path.into();
        Ok(if path == QWEN { QWEN_ID } else { DICTA_ID }.into())
    }
}

struct ModelDeps(Arc<Models>);

impl AutoModelDeps for ModelDeps {
    fn now_ms(&self) -> i64 {
        self.0.now.load(Relaxed)
    }

    fn list_models(&self, timeout_ms: u64) -> Result<Vec<Value>, String> {
        self.0.calls.lock().unwrap().push(obj([("list", Value::number(timeout_ms as f64))]));
        if flag(&self.0.input, "failList") {
            return Err("list refused".into());
        }
        Ok(arr(self.0.input.get("listed")).to_vec())
    }

    fn providers(&self) -> Vec<String> {
        ["llamacpp", "google", "server"].into_iter().map(str::to_owned).collect()
    }

    fn settings(&self) -> AutoSettings {
        let strengths = match self.0.input.get("strengths") {
            Some(Value::Obj(fields)) => fields.iter().filter(|(_, v)| matches!(v, Value::Arr(_)))
                .map(|(k, v)| (k.clone(), strings(Some(v)))).collect(),
            _ => Default::default(),
        };
        AutoSettings { strengths, cloud_kinds: vec![Strength::Research] }
    }

    fn engine(&self) -> Option<&dyn AutoEngine> {
        (!flag(&self.0.input, "noEngine")).then_some(self.0.as_ref())
    }

    fn is_marked_gone(&self, id: &str) -> bool {
        arr(self.0.input.get("gone")).iter().any(|v| v.as_str() == Some(id))
    }

    fn refresh_in_background(&self, refresh: Box<dyn FnOnce() + Send>) {
        refresh();
    }

    fn pool_ask(&self) -> Option<&AskJson<'_>> {
        self.0.asker("pool", &*self.0.pool)
    }

    fn beside_ask(&self) -> Option<&AskJson<'_>> {
        self.0.asker("beside", &*self.0.beside)
    }

    fn main_ask(&self) -> Option<&AskJson<'_>> {
        self.0.asker("main", &*self.0.main)
    }
}

fn model_case(input: &Value) -> Value {
    let deps = Arc::new(Models::new(input));
    let mut auto = AutoModel::new(ModelDeps(deps.clone()));
    let results = arr(input.get("steps")).iter().map(|step| {
        let no_cloud = flag(step, "noCloud");
        let id = step.get("id").and_then(Value::as_str).unwrap_or(QWEN_ID);
        match text(step, "op") {
            "models" => value(auto.models(flag(step, "screen")).to_value()),
            "pick" => {
                let (pick, row) = auto.pick("chat", &AutoInput {
                    text: text(step, "text"), recent: step.get("recent").and_then(Value::as_str),
                    current: step.get("current").and_then(Value::as_str).unwrap_or(QWEN_ID), no_cloud,
                    context: NeedContext { music: flag(step, "music"), groups: strings(step.get("groups")), ..Default::default() },
                }, &|| false);
                let mut fields = vec![("pick".into(), pick.to_value())];
                if let Some(row) = row {
                    fields.push(("row".into(), row.to_value()));
                }
                value(Value::Obj(fields))
            }
            "load" => result(auto.load(step.get("path").and_then(Value::as_str).unwrap_or(DICTA), "שיר").map(Value::text)),
            "alternative" => value(auto.alternative_to(id, no_cloud).map_or(Value::Null, Value::text)),
            "critic" => value(auto.critic_for(id, no_cloud).map_or(Value::Null, Value::text)),
            "forget" => {
                auto.forget("chat");
                value(Value::Null)
            }
            "advance" => {
                deps.advance(step.get("time").and_then(Value::as_f64).unwrap() as i64);
                value(Value::Null)
            }
            op => panic!("unknown AutoModel operation {op}"),
        }
    }).collect();
    let calls = deps.calls.lock().unwrap().clone();
    obj([("results", Value::Arr(results)), ("calls", Value::Arr(calls))])
}

#[test]
fn typescript_identity() {
    for (index, line) in FIXTURES.lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let input = case.get("input").expect("fixture input");
        let kind = text(&case, "kind");
        let actual = match kind {
            "pickAlternative" => alternative(input),
            "PoolNotReady" => ask_result(Err(AskError::NotReady(PoolNotReady::new(input.as_str().unwrap())))),
            "poolAsk" => pool_case(input),
            "askWithFallback" => fallback_case(input),
            "usageStop" => usage_case(input),
            "AutoModel" => model_case(input),
            _ => panic!("unknown fixture kind {kind}"),
        };
        assert_eq!(actual.write(), case.get("output").unwrap().write(), "{kind}, fixture line {}", index + 1);
    }
}
