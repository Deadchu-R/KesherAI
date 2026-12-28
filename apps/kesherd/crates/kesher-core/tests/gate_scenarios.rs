//! TO3.3 against the app: replays `fixtures/gate.jsonl` (tools/identity/fixtures/gate.ts) with the same scripted model
//! and stand-in PC, and compares each recorded line's text. Clocks, plan ids and call ids are written as the recording
//! writes them. Made-up data only.

use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant};

use kesher_core::gate::front::{ack_loading, ack_progress, ack_reading, reading_seconds, Gate, GateHost, ModelState};
use kesher_core::gate::plans::{plan_summary, PlanStore, Plans};
use kesher_core::gate::runner::{Busy, Pc, PlanChat, When};
use kesher_core::gate::translate_in::{protect, restore, translate_input};
use kesher_core::gate::turn::{busy_line, check_args, is_gate_call, model_turn, step_schema, system, tool_args, tool_spec, transcript, ToolSpec};
use kesher_core::gate_plan::{AskJson, GateText, ManifestEntry, PlanStep};
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/gate.jsonl");
const NOW: &str = "Mon Jan 01 2035 09:00:00 (example)";

fn lines(part: &str) -> Vec<Value> {
    let all: Vec<Value> = FIXTURE.lines().map(|l| Value::parse(l).expect("json")).filter(|v| v.get("part").and_then(Value::as_str) == Some(part)).collect();
    assert!(!all.is_empty(), "{part}");
    all
}

fn case(part: &str, why: &str) -> Value {
    lines(part).into_iter().find(|v| v.get("why").and_then(Value::as_str) == Some(why)).unwrap_or_else(|| panic!("{part}: {why}"))
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("no {key} in {}", v.write()))
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().unwrap_or_default()
}

fn items(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(all) => all.clone(),
        _ => panic!("not a list"),
    }
}

fn s(text: &str) -> Value {
    Value::text(text)
}

fn b(flag: bool) -> Value {
    Value::Bool(flag)
}

fn n(number: f64) -> Value {
    Value::number(number)
}

fn arr(all: impl IntoIterator<Item = Value>) -> Value {
    Value::Arr(all.into_iter().collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn parse(text: &str) -> Value {
    Value::parse(text).expect("json")
}

/// Compares a built line with the recorded one, byte for byte.
fn same(part: &str, why: &str, data: Vec<(&str, Value)>) {
    let mut all = vec![("part", s(part)), ("why", s(why))];
    all.extend(data);
    let mut wanted = case(part, why);
    if let Value::Obj(m) = &mut wanted {
        m.retain(|(k, _)| k != "options");
    }
    assert_eq!(obj(all).write(), wanted.write(), "{part}: {why}");
}

// --- the scripted model ---

enum Say {
    Text(String),
    Fail(&'static str),
    Never,
}

fn say(text: &str) -> Say {
    Say::Text(text.to_string())
}

#[derive(Default)]
struct Model {
    answers: Mutex<VecDeque<Say>>,
    sent: Mutex<Vec<Value>>,
}

fn model(answers: Vec<Say>) -> Arc<Model> {
    Arc::new(Model { answers: Mutex::new(answers.into()), sent: Mutex::default() })
}

impl Model {
    fn sent(&self) -> Vec<Value> {
        self.sent.lock().unwrap().clone()
    }
}

impl AskJson for Model {
    fn ask(&self, system: &str, user: &str, schema: &Value, strict: bool, stop: &AtomicBool) -> Result<String, String> {
        self.sent.lock().unwrap().push(obj(vec![("system", s(system)), ("user", s(user)), ("schema", schema.clone()), ("strict", b(strict))]));
        let next = self.answers.lock().unwrap().pop_front();
        match next {
            Some(Say::Text(t)) => Ok(t),
            Some(Say::Fail(why)) => Err(why.to_string()),
            Some(Say::Never) => {
                while !stop.load(SeqCst) {
                    sleep(Duration::from_millis(5));
                }
                Err("aborted".to_string())
            }
            None => Ok("nothing left".to_string()),
        }
    }
}

// --- translate in, and the small model's turn ---

#[test]
fn a_message_is_translated_as_recorded() {
    for c in lines("protect") {
        let why = str_of(&c, "why").to_string();
        let (text, kept) = protect(&why);
        let back = restore(&text, &kept).map_or(Value::Null, |t| s(&t));
        same("protect", &why, vec![("out", obj(vec![("text", s(&text)), ("kept", arr(kept.iter().map(|k| s(k))))])), ("back", back)]);
    }
    let x = [String::from("x")];
    for (why, text) in [("a placeholder missing", "no slot"), ("a placeholder twice", "⟦0⟧ ⟦0⟧"), ("an unknown placeholder", "⟦0⟧ ⟦3⟧")] {
        // The recorder leaves out what is `undefined`.
        same("restore", why, restore(text, &x).iter().map(|t| ("out", s(t))).collect());
    }
    let long = "א".repeat(4001);
    let cases = [
        ("translated", "תפתח את README.md", say(r#"{"en":"Open ⟦0⟧"}"#)),
        ("no Hebrew", "open the file", say(r#"{"en":"x"}"#)),
        ("only kept pieces", "```\n// שלום\n```", say(r#"{"en":"x"}"#)),
        ("too long", long.as_str(), say(r#"{"en":"x"}"#)),
        ("a placeholder lost", "תפתח את README.md", say(r#"{"en":"Open it"}"#)),
        ("Hebrew left", "שלום", say(r#"{"en":"שלום"}"#)),
        ("empty", "שלום", say(r#"{"en":"  "}"#)),
        ("not JSON", "שלום", say("Hello")),
        ("the call fails", "שלום", Say::Fail("made-up failure")),
        ("too slow", "שלום", Say::Never),
    ];
    for (why, text, answer) in cases {
        let m = model(vec![answer]);
        // The recording's 50 ms, with room for a busy test machine where an answer does come.
        let budget = Duration::from_millis(if why == "too slow" { 50 } else { 5000 });
        let out = translate_input(m.clone(), text, Some(budget), None);
        let shown = if text.chars().count() > 200 { format!("{} characters", text.chars().count()) } else { text.to_string() };
        same("translate", why, vec![("text", s(&shown)), ("out", out.map_or(Value::Null, |t| s(&t))), ("sent", arr(m.sent()))]);
    }
}

fn tool(name: &str, properties: &str, required: &str) -> ToolSpec {
    ToolSpec {
        name: name.to_string(),
        description: format!("made-up  {name}\n tool"),
        input_schema: parse(&format!(r#"{{"type":"object","properties":{properties},"required":{required}}}"#)),
    }
}

fn tools() -> Vec<ToolSpec> {
    vec![tool("web_search", r#"{"query":{"type":"string"}}"#, r#"["query"]"#), tool("task_board", r#"{"action":{"enum":["read","add"]}}"#, "[]")]
}

fn travel() -> Vec<ToolSpec> {
    vec![tool("flight_prices", r#"{"from":{"type":"string"},"to":{"type":"string"},"days":{"type":"integer"}}"#, r#"["from","to"]"#)]
}

fn spec_value(t: &ToolSpec) -> Value {
    obj(vec![("name", s(&t.name)), ("description", s(&t.description)), ("inputSchema", t.input_schema.clone())])
}

#[test]
fn the_small_models_step_is_built_as_recorded() {
    for t in tools() {
        same("spec", &t.name, vec![("out", spec_value(&tool_spec(&t)))]);
    }
    same("args", "the board is read only", vec![("out", tool_args("task_board", parse(r#"{"action":"add","text":"x"}"#)))]);
    same("args", "another tool as given", vec![("out", tool_args("web_search", parse(r#"{"query":"x"}"#)))]);
    for c in lines("check") {
        let out = check_args(&travel()[0].input_schema, get(&c, "args")).unwrap_or(Value::Null);
        same("check", str_of(&c, "why"), vec![("args", get(&c, "args").clone()), ("out", out)]);
    }
    for (why, list) in [("no tools", vec![]), ("tools", tools()), ("travel tools", travel())] {
        same("schema", why, vec![("out", step_schema(&list))]);
    }
    same("system", "no tools", vec![("out", s(&system(NOW, &[])))]);
    same("system", "travel", vec![("out", s(&system(NOW, &travel())))]);
    let messages = get(&case("transcript", "a chat"), "messages").clone();
    same("transcript", "a chat", vec![("messages", messages.clone()), ("out", s(&transcript(&items(&messages))))]);
    for id in [Some("gate-abc-0"), Some("call-1"), None] {
        same("isGateCall", id.unwrap_or("undefined"), vec![("out", b(is_gate_call(id)))]);
    }
}

#[test]
fn the_small_models_turns_go_as_recorded() {
    let turn = |why: &str, answers: Vec<Say>, list: Vec<ToolSpec>| {
        let m = model(answers);
        let messages = [parse(r#"{"role":"user","content":"weather?"}"#)];
        let out = model_turn(m.as_ref(), NOW, &messages, &list, &AtomicBool::new(false), || "gate-<t>-0".to_string());
        match out {
            Ok(a) => {
                let said = if a.text.is_empty() { vec![] } else { vec![s(&a.text)] };
                let asked = m.sent().iter().map(|x| obj(vec![("user", get(x, "user").clone()), ("strict", get(x, "strict").clone())])).collect::<Vec<_>>();
                same("turn", why, vec![("out", a.to_value()), ("said", arr(said)), ("asked", arr(asked))]);
            }
            Err(e) => same("turn", why, vec![("error", s(&e)), ("asked", n(m.sent().len() as f64))]),
        }
    };
    turn("a tool call", vec![say(r#"{"action":"tool","tool":"web_search","args":{"query":"weather"}}"#)], tools());
    turn("the board asked to write", vec![say(r#"{"action":"tool","tool":"task_board","args":{"action":"add"}}"#)], tools());
    turn("an answer", vec![say(r#"{"action":"answer","text":"  Sunny.  "}"#)], tools());
    turn("a long answer is cut", vec![say(&format!(r#"{{"action":"answer","text":"{}"}}"#, "x".repeat(1600)))], tools());
    turn("handed to the big model", vec![say(r#"{"action":"answer","text":""}"#)], tools());
    turn("a tool that was not given", vec![say(r#"{"action":"tool","tool":"run_command","args":{}}"#)], tools());
    turn("broken then fixed", vec![say("nope"), say(r#"{"action":"answer","text":"ok"}"#)], tools());
    turn("broken twice", vec![say("nope"), say("still nope")], tools());
    turn("the call fails", vec![Say::Fail("made-up engine failure")], tools());
    turn(
        "a travel call without its required fields",
        vec![say(r#"{"action":"tool","tool":"flight_prices","args":{}}"#), say(r#"{"action":"tool","tool":"flight_prices","args":{"from":"TLV","to":"FCO","other":1}}"#)],
        travel(),
    );
}

#[test]
fn the_fixed_lines_are_those_recorded() {
    same("busy", "a game holds the card", vec![("modelId", s("kesher/busy")), ("he", s(busy_line("שלום"))), ("en", s(busy_line("hi")))]);
    let reading = reading_seconds(12_000.0, Some(500.0)).map_or(Value::Null, n);
    let unknown = reading_seconds(100.0, None).map_or(Value::Null, n);
    let out = [ack_reading(900, 9), ack_reading(12_400, 25), ack_loading("example", 20), ack_progress("example", 5, 20), ack_progress("example", 30, 20)];
    same("lines", "reading and loading", vec![("out", arr([reading, unknown].into_iter().chain(out.iter().map(GateText::to_value))))]);
    same("summary", "empty plan in both languages", vec![("he", s(&plan_summary(&[], true))), ("en", s(&plan_summary(&[], false)))]);
}

// --- sorting a message ---

/// Told how a load went.
type Loaded = Box<dyn FnOnce(Result<bool, String>) + Send>;

struct Host {
    on: bool,
    translate: bool,
    state: ModelState,
    paused: bool,
    name: Option<String>,
    model: Arc<Model>,
    warmed: Mutex<Vec<Value>>,
    loaded: Mutex<Vec<Loaded>>,
    log: Mutex<Vec<String>>,
}

impl GateHost for Host {
    fn on(&self) -> bool {
        self.on
    }
    fn translate_on(&self) -> bool {
        self.translate
    }
    fn ask(&self, force: bool) -> Option<Arc<dyn AskJson>> {
        (self.on || force).then(|| self.model.clone() as Arc<dyn AskJson>)
    }
    fn model_name(&self) -> Option<String> {
        self.name.clone()
    }
    fn model_id(&self) -> String {
        "example/gate".to_string()
    }
    fn paused(&self) -> bool {
        self.paused
    }
    fn model_state(&self) -> ModelState {
        self.state
    }
    fn warm(&self, needed: bool, done: Box<dyn FnOnce(Result<bool, String>) + Send>) {
        self.warmed.lock().unwrap().push(b(needed));
        self.loaded.lock().unwrap().push(done);
    }
    fn translate(&self, sentence: &str) -> Option<Result<String, String>> {
        Some(Ok(format!("en:{sentence}")))
    }
    fn now_text(&self) -> String {
        NOW.to_string()
    }
    fn stamp(&self) -> String {
        "<t>".to_string()
    }
    fn log(&self, line: &str) {
        // The time a sort took differs from run to run.
        let line = match line.split_once(" in ").and_then(|(a, rest)| rest.split_once(" ms").map(|(_, z)| format!("{a} in <ms> ms{z}"))) {
            Some(clean) => clean,
            None => line.to_string(),
        };
        self.log.lock().unwrap().push(line);
    }
}

#[derive(Default)]
struct Sorting {
    off: bool,
    translate: bool,
    state: Option<ModelState>,
    paused: bool,
    force: bool,
    travel: bool,
    name: Option<&'static str>,
    text: Option<&'static str>,
}

fn sorting(why: &str, o: Sorting, answers: Vec<Say>) {
    let host = Arc::new(Host {
        on: !o.off,
        translate: o.translate,
        state: o.state.unwrap_or(ModelState::Ready),
        paused: o.paused,
        name: o.name.map(str::to_string),
        model: model(answers),
        warmed: Mutex::default(),
        loaded: Mutex::default(),
        log: Mutex::default(),
    });
    let gate = Gate::new(host.clone());
    let text = o.text.unwrap_or("what time is it?");
    let on = gate.on(o.force);
    let status = gate.status();
    let mut decision = gate.decide(text, o.force, o.travel, None).to_value();
    if let Value::Obj(m) = &mut decision {
        m.retain(|(k, _)| k != "ms");
    }
    // The load ends a moment after the sort.
    let loads: Vec<_> = host.loaded.lock().unwrap().drain(..).collect();
    loads.into_iter().for_each(|done| done(Ok(true)));
    let (mut quick, mut answer) = (Value::Null, None);
    if let Some(light) = gate.quick_tools(&["web_search", "run_command", "write_file"], o.force) {
        quick = obj(vec![("modelId", s("example/gate")), ("tools", arr(light.iter().map(|t| s(t))))]);
        let messages = [obj(vec![("role", s("user")), ("content", s(text))])];
        let search = [ToolSpec { name: "web_search".into(), description: "made-up  web_search\n tool".into(), input_schema: parse(r#"{"type":"object","properties":{},"required":[]}"#) }];
        answer = Some(match gate.quick_answer(o.force, &messages, &search, &AtomicBool::new(false)) {
            Ok(a) => a.to_value(),
            Err(e) => obj(vec![("error", s(&e))]),
        });
    }
    let inward = gate.translates_input("שלום", o.force);
    let outward = if gate.translates_answer("שלום", o.force) { s(&host.translate("שלום").unwrap().unwrap()) } else { Value::Null };
    let recent = gate.recent().into_iter().map(|r| {
        let mut r = r.to_value();
        if let Value::Obj(m) = &mut r {
            m.retain(|(k, _)| k != "ms");
        }
        r
    });
    let mut data = vec![("on", b(on)), ("status", status), ("decision", decision), ("quick", quick)];
    data.extend(answer.map(|a| ("answer", a)));
    data.push(("recent", arr(recent)));
    data.push(("translators", obj(vec![("in", b(inward)), ("out", outward)])));
    data.push(("warmed", arr(host.warmed.lock().unwrap().clone())));
    data.push(("log", arr(host.log.lock().unwrap().iter().map(|l| s(l)))));
    same("gate", why, data);
}

#[test]
fn messages_are_sorted_as_recorded() {
    let quick = || say(r#"{"route":"quick"}"#);
    let answer = || say(r#"{"action":"answer"}"#);
    let ok = || say(r#"{"action":"answer","text":"ok"}"#);
    let plain = Sorting::default;
    sorting("quick, answered", Sorting { name: Some("example-model"), ..plain() }, vec![quick(), say(r#"{"action":"answer","text":"Noon."}"#)]);
    sorting("quick, a tool call", plain(), vec![quick(), say(r#"{"action":"tool","tool":"web_search","args":{}}"#)]);
    sorting("quick, handed over", plain(), vec![quick(), answer()]);
    sorting("quick, then the model fails", plain(), vec![quick(), Say::Fail("made-up failure")]);
    sorting("big", plain(), vec![say(r#"{"route":"big"}"#), answer()]);
    sorting("a broken sort", plain(), vec![say("x"), say("y"), answer()]);
    sorting("off", Sorting { off: true, ..plain() }, vec![quick()]);
    sorting("off but asked for", Sorting { off: true, force: true, translate: true, ..plain() }, vec![quick(), ok()]);
    sorting("translating", Sorting { translate: true, ..plain() }, vec![quick(), ok()]);
    sorting("paused", Sorting { paused: true, translate: true, ..plain() }, vec![quick()]);
    sorting("model not loaded", Sorting { state: Some(ModelState::Unloaded), ..plain() }, vec![quick()]);
    sorting("model busy", Sorting { state: Some(ModelState::Busy), ..plain() }, vec![quick()]);
    sorting("a short travel message", Sorting { travel: true, text: Some("flights to Rome"), ..plain() }, vec![ok()]);
}

// --- plans ---

#[derive(Default)]
struct PcState {
    busy: Option<(GateText, bool)>,
    free: f64,
    own: f64,
    fail: HashSet<&'static str>,
    hang: HashSet<&'static str>,
    calls: Vec<String>,
    events: Vec<Value>,
    saved: Vec<Vec<Value>>,
}

/// The stand-in PC, chat and plans' file of one world.
#[derive(Default)]
struct Stand {
    state: Mutex<PcState>,
    stored: Vec<Value>,
}

impl Stand {
    fn call(&self, line: String) {
        self.state.lock().unwrap().calls.push(line);
    }
}

impl Pc for Stand {
    fn heavy(&self, label: GateText, job: &mut dyn FnMut() -> Result<Value, String>) -> Result<Value, String> {
        self.call(format!("heavy: {}", label.en));
        job()
    }
    fn busy(&self) -> Option<Busy> {
        self.state.lock().unwrap().busy.clone().map(|(text, soft)| Busy { text, soft })
    }
    fn free_vram_mb(&self) -> Option<f64> {
        Some(self.state.lock().unwrap().free)
    }
    fn own_vram_mb(&self) -> f64 {
        self.state.lock().unwrap().own
    }
    fn free_own(&self) {
        self.call("free own models".into());
    }
    fn unload_media(&self) {
        self.call("unload media".into());
    }
    fn unload_main(&self) {
        self.call("unload main".into());
    }
    fn now_ms(&self) -> f64 {
        1_000_000.0
    }
}

fn entry(name: &str, kind: &str, vram_mb: f64) -> ManifestEntry {
    let (tool, path) = match kind {
        "image" => (Some("generate_image"), None),
        "music" => (Some("make_music"), None),
        _ => (None, Some("/example/writer.gguf")),
    };
    ManifestEntry { name: name.into(), kind: kind.into(), vram_mb, load_sec: 10.0, measured: false, tool: tool.map(Into::into), path: path.map(Into::into), loaded: path.map(|_| true) }
}

impl PlanChat for Stand {
    fn chat_id(&self) -> String {
        "chat-1".into()
    }
    fn manifest(&self) -> Vec<ManifestEntry> {
        vec![entry("painter", "image", 8000.0), entry("painter-small", "image", 2000.0), entry("composer", "music", 4000.0), entry("writer", "chat", 6000.0)]
    }
    fn load(&self, entry: &ManifestEntry, _: &AtomicBool) -> Result<(), String> {
        self.call(format!("load {}", entry.name));
        Ok(())
    }
    fn run_step(&self, step: &PlanStep, inputs: &Value, stop: &AtomicBool) -> Result<Value, String> {
        let after = match inputs {
            Value::Obj(m) if !m.is_empty() => format!(" after {}", m.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>().join("+")),
            _ => String::new(),
        };
        self.call(format!("run {} with {}{after}", step.id, step.model));
        if self.state.lock().unwrap().hang.contains(step.id.as_str()) {
            while !stop.load(SeqCst) {
                sleep(Duration::from_millis(5));
            }
            return Err("aborted".into());
        }
        if self.state.lock().unwrap().fail.contains(step.id.as_str()) {
            return Err(format!("made-up failure of {}", step.id));
        }
        Ok(obj(vec![("ref", s(&format!("{}.done", step.id)))]))
    }
    fn emit(&self, _: &str, update: Value, text: GateText) {
        // The clock is the recording's `<now>`.
        let update = match update {
            Value::Obj(mut m) => {
                for (key, value) in &mut m {
                    if key == "choices" {
                        if let Value::Obj(choices) = value {
                            choices.iter_mut().filter(|(k, _)| k == "since").for_each(|c| c.1 = s("<now>"));
                        }
                    }
                }
                Value::Obj(m)
            }
            other => other,
        };
        self.state.lock().unwrap().events.push(obj(vec![("update", update), ("text", text.to_value())]));
    }
}

impl PlanStore for Stand {
    fn load(&self) -> Vec<Value> {
        self.stored.clone()
    }
    fn save(&self, items: Vec<Value>) {
        self.state.lock().unwrap().saved.push(items);
    }
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "timed out: {what}");
        sleep(Duration::from_millis(10));
    }
}

struct World {
    stand: Arc<Stand>,
    plans: Plans,
}

fn world(delay_ms: u64, stored: Vec<Value>) -> World {
    let stand = Arc::new(Stand { stored, ..Stand::default() });
    stand.state.lock().unwrap().free = 24_000.0;
    let plans = Plans::new(stand.clone(), Some(stand.clone()), Duration::from_millis(delay_ms));
    World { stand, plans }
}

impl World {
    fn phases(&self, phase: &str) -> usize {
        self.stand.state.lock().unwrap().events.iter().filter(|e| str_of(get(e, "update"), "phase") == phase).count()
    }
    fn paused(&self, times: usize) {
        until("paused", || self.phases("paused") == times);
    }
    /// The plan said it is done and left the list.
    fn finished(&self) {
        until("done", || self.phases("done") > 0 && self.plans.running("chat-1").is_empty());
    }
    fn made(&self) -> Vec<(&'static str, Value)> {
        let state = self.stand.state.lock().unwrap();
        vec![("events", arr(state.events.clone())), ("calls", arr(state.calls.iter().map(|c| s(c)))), ("log", arr([]))]
    }
    /// The recording's `start`: the plan is made and, its answer posted, begins.
    fn start(&self, plan_id: &str, answer: String, text: &str) -> Vec<(&'static str, Value)> {
        let head = self.make(plan_id, answer, text);
        assert!(self.plans.begin(plan_id));
        assert!(!self.plans.begin(plan_id), "a plan begins once");
        head
    }
    /// Makes a plan: its id and turn.
    fn make(&self, plan_id: &str, answer: String, text: &str) -> Vec<(&'static str, Value)> {
        let steps = self.plans.plan(model(vec![Say::Text(answer)]), text, plan_id, self.stand.clone(), None).expect("a plan");
        let he = text.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c));
        let summary = plan_summary(&steps, he);
        let reply = obj(vec![("text", s(&summary)), ("toolCalls", arr([]))]);
        let turn = obj(vec![("modelId", s("example/gate")), ("tools", arr([])), ("said", arr([s(&summary)])), ("reply", reply)]);
        vec![("planId", s(plan_id)), ("turn", turn)]
    }
}

fn step(id: &str, kind: &str, model: &str, depends: &str) -> String {
    format!(r#"{{"id":"{id}","kind":"{kind}","model":"{model}","input":"made-up {kind} for {id}","dependsOn":[{depends}]}}"#)
}

fn plan_json(steps: &[String]) -> String {
    format!(r#"{{"steps":[{}]}}"#, steps.join(","))
}

fn three() -> String {
    plan_json(&[step("s1", "image", "painter", ""), step("s2", "music", "composer", ""), step("s3", "chat", "writer", r#""s1""#)])
}

fn one(kind: &str, model: &str) -> String {
    plan_json(&[step("s1", kind, model, "")])
}

const TEXT: &str = "make a picture, then a song, then a caption";

fn check(why: &str, mut head: Vec<(&'static str, Value)>, more: Vec<(&'static str, Value)>, w: &World) {
    head.extend(more);
    head.extend(w.made());
    same("plan", why, head);
}

#[test]
fn a_bad_plan_is_refused_as_recorded() {
    for (why, answers) in [
        ("no plan: the answer is not JSON", vec![say("x"), say("y")]),
        ("no plan: an unknown model", vec![Say::Text(plan_json(&[step("s1", "image", "nobody", "")]))]),
        ("no plan: a circle", vec![Say::Text(plan_json(&[step("s1", "image", "painter", r#""s2""#), step("s2", "music", "composer", r#""s1""#)]))]),
        ("no plan: the call fails", vec![Say::Fail("made-up failure")]),
    ] {
        let w = world(20, Vec::new());
        let error = w.plans.plan(model(answers), TEXT, "plan-0", w.stand.clone(), None).expect_err(why);
        assert!(w.plans.running("chat-1").is_empty());
        same("plan", why, vec![("turn", Value::Null), ("events", arr([])), ("calls", arr([])), ("log", arr([s(&format!("gate: no plan ({error})"))]))]);
    }
}

#[test]
fn a_plan_runs_to_its_end_and_a_failed_step_stops_it() {
    let w = world(20, Vec::new());
    let head = w.start("plan-1", three(), TEXT);
    w.finished();
    let mut data = head;
    data.extend(w.made());
    data.push(("running", arr(w.plans.running("chat-1"))));
    same("plan", "three steps to the end", data);

    let w = world(20, Vec::new());
    w.stand.state.lock().unwrap().fail.insert("s1");
    let head = w.start("plan-3", three(), TEXT);
    w.finished();
    check("a step fails twice", head, vec![], &w);
}

#[test]
fn the_users_order_skip_and_cancel_go_as_recorded() {
    // The user's three choices are in before the plan begins.
    let w = world(20, Vec::new());
    let head = w.make("plan-2", three(), "צייר ותכין שיר וכיתוב");
    let answer = |r: Result<(), GateText>| match r {
        Ok(()) => obj(vec![("ok", b(true))]),
        Err(e) => obj(vec![("ok", b(false)), ("error", e.to_value())]),
    };
    let bad = answer(w.plans.reorder("chat-1", "plan-2", &["s3", "s1", "s2"]));
    let good = answer(w.plans.reorder("chat-1", "plan-2", &["s2", "s1", "s3"]));
    let skipped = w.plans.skip("chat-1", "plan-2", "s2");
    assert!(w.plans.begin("plan-2"));
    w.finished();
    check("reordered and one step skipped before it starts, in Hebrew", head, vec![("bad", bad), ("good", good), ("skipped", b(skipped))], &w);

    let w = world(20, Vec::new());
    w.stand.state.lock().unwrap().hang.insert("s2");
    let head = w.start("plan-4", three(), TEXT);
    until("s2", || w.stand.state.lock().unwrap().calls.iter().any(|c| c.starts_with("run s2")));
    let other = w.plans.cancel("chat-2", "plan-4");
    let cancelled = w.plans.cancel("chat-1", "plan-4");
    w.finished();
    let after = match w.plans.reorder("chat-1", "plan-4", &[]) {
        Ok(()) => obj(vec![("ok", b(true))]),
        Err(e) => obj(vec![("ok", b(false)), ("error", e.to_value())]),
    };
    let mut data = head;
    data.extend([("other", b(other)), ("cancelled", b(cancelled))]);
    data.extend(w.made());
    data.push(("after", after));
    same("plan", "cancelled while a step runs", data);
}

fn smaller(r: Result<String, GateText>) -> Value {
    match r {
        Ok(model) => obj(vec![("ok", b(true)), ("model", s(&model))]),
        Err(e) => obj(vec![("ok", b(false)), ("error", e.to_value())]),
    }
}

fn text(he: &str, en: &str) -> GateText {
    GateText { he: he.into(), en: en.into() }
}

#[test]
fn a_busy_pc_pauses_with_the_recorded_choices() {
    let w = world(20, Vec::new());
    w.stand.state.lock().unwrap().busy = Some((text("משחק פועל", "a game is running"), true));
    let head = w.start("plan-5", one("image", "painter"), TEXT);
    w.paused(1);
    let chosen = smaller(w.plans.smaller("chat-1", "plan-5"));
    w.finished();
    check("a game runs: the smaller model", head, vec![("smaller", chosen)], &w);

    let w = world(20, Vec::new());
    w.stand.state.lock().unwrap().free = 1000.0;
    let head = w.start("plan-6", one("music", "composer"), TEXT);
    w.paused(1);
    let chosen = smaller(w.plans.smaller("chat-1", "plan-6"));
    let waiting = w.plans.wait_free("chat-1", "plan-6");
    w.paused(2);
    w.stand.state.lock().unwrap().own = 9000.0;
    w.plans.wait_free("chat-1", "plan-6");
    w.finished();
    check("not enough memory: wait, then room once our own models go", head, vec![("smaller", chosen), ("waiting", b(waiting))], &w);
}

#[test]
fn a_scheduled_step_is_kept_and_restored_as_recorded() {
    let w = world(20, Vec::new());
    w.stand.state.lock().unwrap().busy = Some((text("המחשב עסוק", "the PC is busy"), false));
    let head = w.start("plan-7", one("image", "painter"), TEXT);
    w.paused(1);
    let at = w.plans.schedule("chat-1", "plan-7", When::At(4_102_444_800_000.0));
    w.paused(2);
    let listed = arr(w.plans.scheduled());
    let moved = w.plans.reschedule("plan-7", When::Free);
    w.paused(3);
    let kept = w.stand.state.lock().unwrap().saved.last().cloned().expect("saved");
    let off = w.plans.unschedule("plan-7");
    w.paused(4);
    let gone = arr(w.plans.scheduled());
    w.plans.cancel("chat-1", "plan-7");
    w.finished();
    let more = vec![("at", b(at)), ("listed", listed), ("moved", b(moved)), ("off", b(off)), ("gone", gone), ("kept", arr(kept.clone()))];
    check("scheduled, moved, taken off the schedule", head, more, &w);

    let mut stored = kept.clone();
    stored.push(parse(r#"{"planId":"broken"}"#));
    let again = world(20, stored);
    let chat = again.stand.clone();
    let restored = again.plans.restore(&|_| Some(chat.clone() as Arc<dyn PlanChat>));
    again.finished();
    until("saved", || again.stand.state.lock().unwrap().saved.last().is_some_and(Vec::is_empty));
    let mut data = vec![("stored", arr(kept)), ("restored", n(restored as f64))];
    data.extend(again.made());
    data.push(("savedLast", arr(again.stand.state.lock().unwrap().saved.last().cloned().unwrap_or_default())));
    same("plan", "restored after a restart, then it runs", data);
}

#[test]
fn a_damaged_saved_plan_is_dropped_and_a_skip_while_waiting_holds() {
    let good = r#"{"planId":"p","chatId":"chat-1","plan":{"steps":[{"id":"s1","kind":"image","model":"painter","input":"x","dependsOn":[],"estSec":1}]},"snapshot":{"states":{"s1":"pending"},"results":{},"stepId":"s1","afterFree":true}}"#;
    assert!(kesher_core::gate::plans::check_stored(&parse(good)).is_some());
    for (from, to) in [(r#""kind":"image""#, r#""kind":"shell""#), (r#""dependsOn":[]"#, r#""dependsOn":["s1"]"#), (r#""afterFree":true"#, r#""afterFree":false"#), (r#""stepId":"s1""#, r#""stepId":"s2""#), (r#""s1":"pending""#, r#""s1":"odd""#)] {
        assert!(kesher_core::gate::plans::check_stored(&parse(&good.replace(from, to))).is_none(), "{to}");
    }
    let w = world(20, Vec::new());
    w.stand.state.lock().unwrap().busy = Some((text("המחשב עסוק", "the PC is busy"), false));
    w.start("plan-8", one("image", "painter"), TEXT);
    w.paused(1);
    assert!(w.plans.skip("chat-1", "plan-8", "s1"));
    w.stand.state.lock().unwrap().busy = None;
    assert!(w.plans.wait_free("chat-1", "plan-8"));
    w.finished();
    assert!(w.stand.state.lock().unwrap().calls.is_empty(), "a skipped step ran");
}
