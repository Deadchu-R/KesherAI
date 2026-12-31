//! MD1.1's recording, `gpu-gate.jsonl`: its `gate` line (the heavy jobs' line and what waits) and its `rules` line (the
//! guard's small decisions). `tests/card_owner.rs` replays the `guard` stories.

use kesher_core::engines::gpu_guard::*;
use kesher_core::engines::heavy::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn part(name: &str) -> Value {
    include_str!("fixtures/gpu-gate.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).find(|v| text(v, "part") == Some(name)).expect("a part")
}

fn label(v: &Value) -> Label {
    Label { en: text(v, "en").expect("en").into(), he: text(v, "he").expect("he").into() }
}

fn named(name: &str) -> Label {
    Label { en: name.into(), he: format!("{name} (he)") }
}

/// The gate and its jobs, as `(name, ticket)`, with what happened to them since the last step.
#[derive(Default)]
struct Jobs {
    gate: HeavyGate,
    tickets: Vec<(&'static str, u64)>,
    running: Option<(&'static str, u64)>,
    events: Vec<String>,
}

impl Jobs {
    fn runs(&mut self, name: &'static str, ticket: u64) {
        self.running = Some((name, ticket));
        self.events.push(format!("{name} runs"));
        if name == "a" {
            // A job's own heavy step needs no turn.
            self.events.push("a-inner runs inside a".into());
        }
    }
    fn refused(&mut self, name: &str, why: &Label) {
        self.events.push(format!("{name}: {} / {}", why.en, why.he));
    }
    fn start(&mut self, name: &'static str, now: u64) {
        match self.gate.enter(named(name), now) {
            Turn::Run(t) => self.runs(name, t),
            Turn::Wait(t) => self.tickets.push((name, t)),
            Turn::Refused(why) => self.refused(name, &why),
        }
    }
    fn end(&mut self, failed: bool, now: u64) {
        let (name, ticket) = self.running.take().expect("a running job");
        let told = self.gate.release(ticket, now);
        let mut late = Vec::new();
        for (next, turn) in told {
            let who = self.tickets.iter().find(|t| t.1 == next).expect("a waiter").0;
            match turn {
                Turn::Run(t) => self.runs(who, t),
                Turn::Refused(why) => late.push((who, why)),
                Turn::Wait(_) => panic!("told to wait"),
            }
        }
        // The next job starts before the one that ended hears of it; a waiter refused in the line hears after it.
        let end = if failed { format!("{name}: {name} failed") } else { format!("{name} done") };
        self.events.push(end);
        for (who, why) in late {
            self.refused(who, &why);
        }
    }
}

/// An event of the recording, written the way [`Jobs`] writes it.
fn event(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        return s.into();
    }
    let Value::Obj(members) = v else { panic!("an event") };
    let (name, message) = (&members[0].0, members[0].1.as_str().expect("a message"));
    text(v, "he").map_or_else(|| format!("{name}: {message}"), |he| format!("{name}: {message} / {he}"))
}

#[test]
fn the_line_and_the_waiting_are_those_of_the_recording() {
    let line = part("gate");
    let mut jobs = Jobs::default();
    let steps = items(line.get("steps"));
    assert_eq!(steps.len(), 13);
    let mut now = 1_798_459_200_000u64;
    for step in steps {
        let what = text(step, "what").expect("what");
        match what {
            "a starts" => jobs.start("a", now),
            "b waits" => jobs.start("b", now),
            "c waits" => jobs.start("c", now),
            "d waits" => jobs.start("d", now),
            "c gives up" => {
                let ticket = jobs.tickets.iter().find(|t| t.0 == "c").expect("c").1;
                assert!(jobs.gate.cancel(ticket));
                jobs.events.push(format!("c: {CANCELLED}"));
            }
            // Cancelled before it asked: it never enters.
            "e is cancelled before" => jobs.events.push(format!("e: {CANCELLED}")),
            "a ends" => jobs.end(false, now),
            "memory is low" => jobs.gate.set_pressure(Some(low_memory_label())),
            "f is refused" => jobs.start("f", now),
            "b fails" => jobs.end(true, now),
            "memory is fine" => jobs.gate.set_pressure(None),
            "g starts" => jobs.start("g", now),
            "g ends" => jobs.end(false, now),
            other => panic!("unknown step {other}"),
        }
        now += 1000;
        let got: Vec<String> = std::mem::take(&mut jobs.events);
        assert_eq!(got, items(step.get("events")).iter().map(event).collect::<Vec<_>>(), "{what}");
        let status = step.get("status").expect("status");
        let running = status.get("running").map(|r| (label(r), number(r, "since").expect("since") as u64));
        assert_eq!(jobs.gate.running().map(|(l, since)| (l.clone(), since)), running, "{what}");
        assert_eq!(jobs.gate.waiting().cloned().collect::<Vec<_>>(), items(status.get("waiting")).iter().map(label).collect::<Vec<_>>(), "{what}");
        assert_eq!(jobs.gate.low_memory().cloned(), status.get("lowMemory").map(label), "{what}");
    }
}

#[test]
fn the_small_rules_are_those_of_the_recording() {
    let rules = part("rules");
    for case in items(rules.get("smi")) {
        let got = parse_smi(text(case, "text").expect("text"));
        let want = items(case.get("cards"));
        assert_eq!(got.len(), want.len());
        for (g, w) in got.iter().zip(want) {
            let n = |k| number(w, k).expect("a number");
            assert_eq!((g.temp, g.util, g.mem_used, g.mem_total), (n("temp"), n("util"), n("memUsed"), n("memTotal")));
            assert_eq!((g.power, g.power_limit), (number(w, "power"), number(w, "powerLimit")));
        }
    }
    for case in items(rules.get("cool")) {
        let cards: Vec<GpuReading> = items(case.get("temps"))
            .iter()
            .map(|t| {
                let mut card = parse_smi("0, Example, 50, 0, 0, 8000, 0, 0").remove(0);
                card.temp = t.as_f64().expect("a temperature");
                card
            })
            .collect();
        let was = case.get("was") == Some(&Value::Bool(true));
        assert_eq!(should_cool(&cards, 83.0, 75.0, was), case.get("cooling") == Some(&Value::Bool(true)));
    }
    let limits = Limits { max_ram_percent: 90.0, max_cpu_percent: 85.0, max_cpu_temp: 90.0, resume_cpu_temp: Some(80.0), slow_cpu_temp: None };
    for case in items(rules.get("system")) {
        let r = case.get("reading").expect("reading");
        let n = |k| number(r, k).expect("a number");
        let reading = SystemReading { ram_used: n("ramUsed"), ram_total: n("ramTotal"), cpu: n("cpu"), cpu_temp: number(r, "cpuTemp") };
        let hold = system_hold(&reading, &limits, false);
        assert_eq!(hold.as_ref().map(|h| h.0.as_str()), text(case, "hold"));
        assert_eq!(system_hold(&reading, &limits, true).as_ref().map(|h| h.0.as_str()), text(case, "still"));
        assert_eq!(hold.map(|h| Label { en: h.0, he: h.1 }), case.get("words").filter(|w| w.get("en").is_some()).map(label));
        for (was, want) in [CpuStage::Ok, CpuStage::Slow, CpuStage::Hold].into_iter().zip(items(case.get("stage"))) {
            let got = match cpu_stage(&reading, &limits, was) {
                CpuStage::Ok => "ok",
                CpuStage::Slow => "slow",
                CpuStage::Hold => "hold",
            };
            assert_eq!(Some(got), want.as_str());
        }
    }
    let build = Label { en: "a build".into(), he: "בנייה".into() };
    let said = [waiting_for(&build, false), waiting_for(&build, true)];
    assert_eq!(said.iter().map(String::as_str).collect::<Vec<_>>(), items(rules.get("waitingFor")).iter().filter_map(Value::as_str).collect::<Vec<_>>());
    assert_eq!(low_memory_label(), label(rules.get("lowMemory").expect("lowMemory")));
}
