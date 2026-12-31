//! MD1.2: the one owner of the graphics card. It does what `gpu-gate.jsonl` records of the TypeScript
//! (tools/identity/fixtures/gpu-gate.ts), and two programs never take the card at once. Engines, readings and the clock
//! are stand-ins; the second program is this test binary itself.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::engines::card_owner::*;
use kesher_core::engines::gpu_guard::{CpuStage, Limits, SystemReading};
use kesher_core::engines::gpu_idle::Unloadable;
use kesher_core::engines::heavy::{Label, Turn};
use kesher_core::json::Value;

const T0: u64 = 1_798_459_200_000; // 2026-12-28T12:00:00Z
const GB: f64 = 1_073_741_824.0;
const CARD: &str = "0, Example Card 0, 50, 0, 1000, 8000, 50, 200";

type Events = Arc<Mutex<Vec<Value>>>;

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn say(events: &Events, text: String) {
    events.lock().unwrap().push(Value::Str(text));
}

/// The computer of a story.
struct Stand {
    events: Events,
    settings: Mutex<Settings>,
    smi: Mutex<Option<String>>,
    now: AtomicU64,
    memory: Mutex<f64>,
    temp: Mutex<f64>,
    unload_hours: bool,
    before_use: AtomicBool,
}

impl Stand {
    fn new() -> Self {
        let limits = Limits { max_ram_percent: 0.0, max_cpu_percent: 0.0, max_cpu_temp: 0.0, resume_cpu_temp: Some(80.0), slow_cpu_temp: None };
        Stand {
            events: Events::default(),
            settings: Mutex::new(Settings { enabled: true, max_temp: 83.0, resume_temp: 75.0, unload_after_minutes: 10.0, gentle: false, limits }),
            smi: Mutex::new(Some(CARD.to_string())),
            now: AtomicU64::new(T0),
            memory: Mutex::new(10.0),
            temp: Mutex::new(40.0),
            unload_hours: false,
            before_use: AtomicBool::new(false),
        }
    }

    fn set(&self, what: &Value) {
        if let Some(v) = what.get("smi") {
            *self.smi.lock().unwrap() = v.as_str().map(str::to_string);
        }
        if let Some(v) = what.get("memory").and_then(Value::as_f64) {
            *self.memory.lock().unwrap() = v;
        }
        if let Some(v) = what.get("temp").and_then(Value::as_f64) {
            *self.temp.lock().unwrap() = v;
        }
        let Some(config) = what.get("config") else { return };
        let mut s = self.settings.lock().unwrap();
        if let Some(Value::Bool(on)) = config.get("enabled") {
            s.enabled = *on;
        }
        let number = |k: &str, to: &mut f64| *to = config.get(k).and_then(Value::as_f64).unwrap_or(*to);
        number("maxRamPercent", &mut s.limits.max_ram_percent);
        number("maxCpuTemp", &mut s.limits.max_cpu_temp);
        s.limits.resume_cpu_temp = config.get("resumeCpuTemp").and_then(Value::as_f64).or(s.limits.resume_cpu_temp);
    }
}

impl CardHost for Stand {
    fn settings(&self) -> Settings {
        *self.settings.lock().unwrap()
    }
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }
    fn in_unload_hours(&self) -> bool {
        self.unload_hours
    }
    fn smi(&self) -> Option<String> {
        self.smi.lock().unwrap().clone()
    }
    fn system(&self) -> SystemReading {
        SystemReading { ram_used: *self.memory.lock().unwrap() * GB, ram_total: 100.0 * GB, cpu: 0.0, cpu_temp: Some(*self.temp.lock().unwrap()) }
    }
    fn notice(&self, text: &str) {
        self.events.lock().unwrap().push(object([("notice", Value::text(text))]));
    }
    fn cpu_stage(&self, stage: CpuStage) {
        if stage != CpuStage::Ok {
            self.events.lock().unwrap().push(object([("cpuStage", Value::text(stage_word(stage)))]));
        }
    }
    fn idle(&self) {
        say(&self.events, "idle".into());
    }
    fn before_use(&self) {
        if self.before_use.load(Ordering::SeqCst) {
            say(&self.events, "closed left-over engines".into());
        }
    }
}

fn stage_word(stage: CpuStage) -> &'static str {
    match stage {
        CpuStage::Ok => "ok",
        CpuStage::Slow => "slow",
        CpuStage::Hold => "hold",
    }
}

/// What the story may change of an engine.
#[derive(Default)]
struct Life {
    loaded: AtomicBool,
    busy: AtomicBool,
    last_used: AtomicU64,
}

struct Fake {
    name: String,
    spec: Value,
    life: Arc<Life>,
    events: Events,
}

impl Fake {
    fn is(&self, key: &str) -> bool {
        matches!(self.spec.get(key), Some(Value::Bool(true)))
    }
}

impl Unloadable for Fake {
    fn name(&self) -> String {
        self.name.clone()
    }
    fn providers(&self) -> Vec<String> {
        strings(self.spec.get("providers"))
    }
    fn loaded(&self) -> bool {
        self.life.loaded.load(Ordering::SeqCst)
    }
    fn unload(&mut self) -> bool {
        say(&self.events, format!("unload {}", self.name));
        if self.is("unloadFails") {
            return false;
        }
        if !self.is("staysLoaded") {
            self.life.loaded.store(false, Ordering::SeqCst);
        }
        true
    }
    fn reload(&mut self) -> Option<Result<(), String>> {
        if self.is("noReload") {
            return None;
        }
        say(&self.events, format!("reload {}", self.name));
        if self.is("reloadFails") {
            return Some(Err(format!("{} did not load", self.name)));
        }
        self.life.loaded.store(true, Ordering::SeqCst);
        Some(Ok(()))
    }
    fn used(&mut self) {
        say(&self.events, format!("used {}", self.name));
    }
    fn idle_minutes(&self) -> Option<f64> {
        self.spec.get("idle").and_then(Value::as_f64)
    }
    fn own_idle_at_night(&self) -> bool {
        self.is("ownIdleAtNight")
    }
    fn busy(&self) -> bool {
        self.life.busy.load(Ordering::SeqCst)
    }
    fn last_used(&self) -> Option<u64> {
        Some(self.life.last_used.load(Ordering::SeqCst))
    }
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    items(v).iter().filter_map(Value::as_str).map(str::to_string).collect()
}

fn names(v: Vec<String>) -> Value {
    Value::Arr(v.into_iter().map(Value::Str).collect())
}

/// An ISO time of the recording's day, as ms.
fn at(iso: &str) -> u64 {
    let n = |from: usize, to: usize| iso[from..to].parse::<u64>().unwrap();
    T0 - 12 * 3_600_000 + n(11, 13) * 3_600_000 + n(14, 16) * 60_000 + n(17, 19) * 1000 + n(20, 23)
}

fn label(v: &Value) -> Label {
    let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap().to_string();
    Label { en: text("en"), he: text("he") }
}

/// The recorded state after a step, read as a [`Status`].
fn expected(state: &Value) -> Status {
    let count = |k: &str| state.get(k).and_then(Value::as_f64).unwrap() as u32;
    let on = |k: &str| matches!(state.get(k), Some(Value::Bool(true)));
    let text = |k: &str| state.get(k).and_then(Value::as_str).map(str::to_string);
    let gate = state.get("gate").unwrap();
    Status {
        running: count("running"),
        waiting: count("waiting"),
        paused: on("paused"),
        cooling: on("cooling"),
        stage: match text("stage").as_deref() {
            Some("slow") => CpuStage::Slow,
            Some("hold") => CpuStage::Hold,
            _ => CpuStage::Ok,
        },
        game: on("game"),
        others_busy: on("othersBusy"),
        hold: text("hold").zip(text("holdHe")),
        last_unload: state.get("lastUnload").map(|u| (u.get("what").unwrap().as_str().unwrap().to_string(), at(u.get("at").unwrap().as_str().unwrap()))),
        loaded: strings(state.get("loaded")),
        heavy_running: gate.get("running").map(|r| (label(r), r.get("since").and_then(Value::as_f64).unwrap() as u64)),
        heavy_waiting: items(gate.get("waiting")).iter().map(label).collect(),
        low_memory: gate.get("lowMemory").map(label),
    }
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-card-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn default_engines() -> Value {
    Value::parse(r#"[{"name":"chat model","providers":["llamacpp"],"loaded":true},{"name":"ComfyUI","providers":["comfyui"],"loaded":true,"idle":5},{"name":"small model","providers":["llamacpp-cpu"],"loaded":true,"idle":0}]"#).unwrap()
}

fn story(line: &Value, dir: &Path) {
    let name = line.get("name").and_then(Value::as_str).unwrap();
    let options = line.get("options").unwrap();
    let mut stand = Stand::new();
    stand.unload_hours = options.get("config").is_some_and(|c| c.get("unloadHours").is_some());
    stand.set(options);
    let owner = CardOwner::claim(dir, stand).unwrap();
    let events = owner.host().events.clone();
    let engines = options.get("engines").cloned().unwrap_or_else(default_engines);
    let mut lives = Vec::new();
    for spec in items(Some(&engines)) {
        let engine = spec.get("name").and_then(Value::as_str).unwrap().to_string();
        let life = Arc::new(Life::default());
        life.loaded.store(matches!(spec.get("loaded"), Some(Value::Bool(true))), Ordering::SeqCst);
        lives.push((engine.clone(), life.clone()));
        owner.add(Box::new(Fake { name: engine, spec: spec.clone(), life, events: events.clone() }));
    }
    // Who asked, for which provider, whether it gave up.
    let mut pending: Vec<(String, String, AtomicBool, Request<'_, Stand>)> = Vec::new();
    let mut leases: Vec<(String, Lease<'_, Stand>)> = Vec::new();
    let mut heavy: Vec<(String, u64)> = Vec::new();
    let mut wakes = owner.wakes();
    for (number, record) in items(line.get("steps")).iter().enumerate() {
        let step = items(record.get("step"));
        let op = step[0].as_str().unwrap();
        let word = |n: usize| step.get(n).and_then(Value::as_str);
        let flag = matches!(step.get(1), Some(Value::Bool(true)));
        let mut result = None;
        let mut look = false;
        match op {
            "before" => {
                let id = word(2).or(word(1)).unwrap().to_string();
                let provider = word(1).unwrap();
                pending.push((id, provider.to_string(), AtomicBool::new(false), owner.request(provider)));
                look = true;
            }
            "abort" => {
                pending.iter().find(|p| Some(p.0.as_str()) == word(1)).unwrap().2.store(true, Ordering::SeqCst);
                look = true;
            }
            "after" => match leases.iter().position(|l| Some(l.0.as_str()) == word(1)) {
                Some(n) => drop(leases.remove(n)),
                None if !leases.is_empty() => leases.remove(0).1.end_all(),
                // The TypeScript may end more than began; a lease cannot, so only the notice is left.
                None => owner.host().idle(),
            },
            "heavy" => {
                let video = word(1) == Some("generateVideo");
                let (en, he) = if video { ("making a video (comfyui)", "יצירת סרטון (comfyui)") } else { ("making a picture (comfyui)", "יצירת תמונה (comfyui)") };
                let turn = owner.heavy_enter(Label { en: en.into(), he: he.into() });
                let (Turn::Run(ticket) | Turn::Wait(ticket)) = turn else { panic!("{name}: refused") };
                heavy.push((word(2).unwrap().to_string(), ticket));
                if turn == Turn::Run(ticket) {
                    say(&events, format!("{} runs", word(2).unwrap()));
                }
            }
            "finish" => {
                let done = word(1).unwrap();
                let ticket = heavy.iter().find(|h| h.0 == done).unwrap().1;
                for (next, turn) in owner.heavy_release(ticket) {
                    assert_eq!(turn, Turn::Run(next));
                    say(&events, format!("{} runs", heavy.iter().find(|h| h.1 == next).unwrap().0));
                }
                say(&events, format!("{done} done"));
            }
            "tick" => {
                let ms = step[1].as_f64().unwrap() as u64;
                owner.host().now.fetch_add(ms, Ordering::SeqCst);
                // A waiting request looks again every 5 seconds.
                look = ms >= 5000;
            }
            "set" => owner.host().set(&step[1]),
            "engine" => {
                let life = &lives.iter().find(|l| Some(l.0.as_str()) == word(1)).unwrap().1;
                if let Some(Value::Bool(busy)) = step[2].get("busy") {
                    life.busy.store(*busy, Ordering::SeqCst);
                }
                if let Some(used) = step[2].get("lastUsed").and_then(Value::as_f64) {
                    life.last_used.store(used as u64, Ordering::SeqCst);
                }
            }
            "beforeUse" => owner.host().before_use.store(true, Ordering::SeqCst),
            "exempt" => owner.set_game_exempt(vec![word(1).unwrap().to_string()]),
            "check" => owner.check(),
            "setPaused" => owner.set_paused(flag),
            "holdForPlay" => owner.hold_for_play(flag),
            "holdForGame" => owner.hold_for_game(flag, strings(step.get(2))),
            "touch" => owner.touch(word(1).unwrap()),
            "idleDue" => result = Some(names(owner.idle_due())),
            "unloadLoaded" => result = Some(names(owner.unload(None))),
            "unloadProvider" => result = Some(names(owner.unload(word(1)))),
            "reloadNamed" => owner.reload_named(&strings(step.get(1))),
            "freeNow" => owner.free_now(),
            "anyLoaded" => result = Some(Value::Bool(owner.any_loaded())),
            "anyHeld" => result = Some(Value::Bool(owner.any_held())),
            other => panic!("{name}: unknown step {other}"),
        }
        if look || owner.wakes() != wakes {
            wakes = owner.wakes();
            let mut n = 0;
            while n < pending.len() {
                let cancelled = pending[n].2.load(Ordering::SeqCst);
                let Some(answer) = pending[n].3.poll(cancelled) else {
                    n += 1;
                    continue;
                };
                let (id, provider, ..) = pending.remove(n);
                match answer {
                    Ok(lease) => {
                        say(&events, format!("{id} may start"));
                        leases.push((provider, lease));
                    }
                    Err(why) => {
                        let error = if matches!(why, Refusal::Game(_)) { "GameBlockedError" } else { "Error" };
                        events.lock().unwrap().push(object([(&id, Value::Str(why.to_string())), ("error", Value::text(error))]));
                    }
                }
            }
        }
        let place = format!("{name}, step {number} ({op})");
        let seen: Vec<String> = events.lock().unwrap().drain(..).map(|e| e.write()).collect();
        let recorded: Vec<String> = items(record.get("events")).iter().map(Value::write).collect();
        assert_eq!(seen, recorded, "{place}: events");
        assert_eq!(result.map(|r| r.write()), record.get("result").map(Value::write), "{place}: result");
        assert_eq!(owner.status(), expected(record.get("state").unwrap()), "{place}: state");
    }
}

#[test]
fn the_owner_does_what_the_recording_says() {
    let lines: Vec<Value> = include_str!("fixtures/gpu-gate.jsonl").lines().map(|l| Value::parse(l).unwrap()).collect();
    let mut stories = 0;
    for line in lines.iter().filter(|l| l.get("part").and_then(Value::as_str) == Some("guard")) {
        // A folder per story: while another test starts its program, a lock just dropped can stay held for a moment.
        story(line, &folder(&format!("replay-{stories}")));
        stories += 1;
    }
    assert_eq!(stories, 20);
}

#[test]
fn heavy_jobs_never_hold_the_card_together() {
    let owner = CardOwner::claim(&folder("jobs"), Stand::new()).unwrap();
    let (inside, ran) = (AtomicU32::new(0), AtomicU32::new(0));
    let never = AtomicBool::new(false);
    let name = |en: &str| Label { en: en.into(), he: en.into() };
    std::thread::scope(|scope| {
        for n in 0..8 {
            let (owner, inside, ran, never, name) = (&owner, &inside, &ran, &never, &name);
            scope.spawn(move || {
                owner
                    .heavy(name(&format!("job {n}")), never, || {
                        assert_eq!(inside.fetch_add(1, Ordering::SeqCst), 0, "two jobs on the card");
                        // A job's own heavy step needs no turn of its own.
                        owner.heavy(name("inner"), never, || std::thread::sleep(Duration::from_millis(5))).unwrap();
                        inside.fetch_sub(1, Ordering::SeqCst);
                        ran.fetch_add(1, Ordering::SeqCst);
                    })
                    .unwrap();
            });
        }
    });
    assert_eq!(ran.load(Ordering::SeqCst), 8);
}

#[test]
fn a_wait_can_be_given_up_and_a_failed_job_frees_the_card() {
    let owner = CardOwner::claim(&folder("cancel"), Stand::new()).unwrap();
    let name = |en: &str| Label { en: en.into(), he: en.into() };
    let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| owner.heavy(name("breaks"), &AtomicBool::new(false), || panic!("made-up failure"))));
    assert!(failed.is_err());
    assert_eq!(owner.status().heavy_running, None);

    let Turn::Run(first) = owner.heavy_enter(name("long")) else { panic!("the card is free") };
    let cancel = AtomicBool::new(true);
    assert_eq!(owner.heavy(name("gives up"), &cancel, || ()), Err(Refusal::QueueCancelled));
    assert!(owner.status().heavy_waiting.is_empty());
    owner.heavy_release(first);

    owner.set_paused(true);
    assert!(matches!(owner.before("llamacpp", &cancel), Err(Refusal::Cancelled)));
    let go = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let waits = scope.spawn(|| owner.before("llamacpp", &go).map(drop));
        while owner.status().waiting == 0 {
            std::thread::yield_now();
        }
        owner.set_paused(false);
        assert_eq!(waits.join().unwrap(), Ok(()));
    });
    assert_eq!((owner.status().running, owner.status().waiting), (0, 0));
}

/// The other program of the next test: it claims the card of the folder it is given and keeps it until it is ended.
#[test]
fn holds_the_card_for_another_test() {
    let Some(dir) = std::env::var_os("KESHER_TEST_CARD_DIR") else { return };
    let _owner = CardOwner::claim(Path::new(&dir), Stand::new()).unwrap();
    println!("card held");
    // Ends when the parent closes the pipe or ends this program.
    let _ = std::io::stdin().read_to_end(&mut Vec::new());
}

#[test]
fn two_programs_never_own_the_card_at_once() {
    let dir = folder("programs");
    let mut other = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "holds_the_card_for_another_test", "--nocapture", "--test-threads=1"])
        .env("KESHER_TEST_CARD_DIR", &dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(other.stdout.take().unwrap()).lines();
    assert!(lines.any(|l| l.unwrap().ends_with("card held")), "the other program did not get the card");

    let refused = CardOwner::claim(&dir, Stand::new()).map(|_| ());
    // Ended without a goodbye: the card is free again.
    other.kill().unwrap();
    other.wait().unwrap();
    assert_eq!(refused, Err("another program already owns the graphics card".to_string()));
    let mine = CardOwner::claim(&dir, Stand::new()).unwrap();
    assert!(CardOwner::claim(&dir, Stand::new()).is_err(), "nor two owners in one program");
    drop(mine);
    assert!(CardOwner::claim(&dir, Stand::new()).is_ok());
}
