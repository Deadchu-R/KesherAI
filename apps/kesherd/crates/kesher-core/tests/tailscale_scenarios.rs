//! DH6.2: what the Tailscale part runs and answers, as the TypeScript recorded it against a stand-in program
//! (tools/identity/fixtures/bots.ts writes `bots.jsonl`; made-up names and addresses). Two starts of `status --json`
//! in a row count as one: the TypeScript starts both at once.

mod golden;
mod same;

use kesher_core::json::Value;
use kesher_core::tailscale::{Cli, Tailscale};
use kesher_core::tailscale_watch::{Settings, TailscaleWatch, REFRESH_MS};
use same::{object, s, text};

struct Script {
    answers: Vec<(String, Value)>,
    ran: Vec<String>,
    now: u64,
}

impl Script {
    fn set(&mut self, more: &Value) {
        let Value::Obj(members) = more else { panic!("answers") };
        for (command, answer) in members {
            self.answers.retain(|(c, _)| c != command);
            self.answers.push((command.clone(), answer.clone()));
        }
    }
}

impl Cli for Script {
    fn run(&mut self, args: &[&str]) -> Result<String, String> {
        let command = args.join(" ");
        self.ran.push(command.clone());
        match self.answers.iter().find(|(c, _)| *c == command).map(|(_, a)| a) {
            Some(Value::Str(out)) => Ok(out.clone()),
            Some(failed) => Err(text(failed, "fails").into()),
            None => Ok(String::new()),
        }
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
}

fn tailscale(answers: &Value) -> Tailscale<Script> {
    let mut script = Script { answers: Vec::new(), ran: Vec::new(), now: 1_000 };
    script.set(answers);
    Tailscale::new(script)
}

fn once(commands: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = commands.into_iter().collect();
    out.dedup_by(|a, b| a == "status --json" && b == "status --json");
    out
}

fn recorded(step: &Value) -> Vec<String> {
    let Some(Value::Arr(ran)) = step.get("ran") else { panic!("ran") };
    once(ran.iter().map(|c| c.as_str().expect("a command").to_string()))
}

fn call(ts: &mut Tailscale<Script>, step: &Value) -> Value {
    let Some(Value::Arr(args)) = step.get("call") else { panic!("a call") };
    let word = |i: usize| args.get(i).and_then(Value::as_str);
    let number = |i: usize| args.get(i).and_then(Value::as_f64).expect("a number");
    let op = word(0).expect("an operation");
    let port = || number(1) as u16;
    match op {
        "status" => ts.status(port()),
        "self" => ts.this_computer(),
        "direct" => ts.direct(port()).unwrap_or(Value::Null),
        "funnelActive" => Value::Bool(ts.funnel_active()),
        "closeFunnel" => Value::Bool(ts.close_funnel(port(), word(2))),
        "enable" => ts.enable(port(), word(2).expect("a target")),
        "funnel" => ts.funnel(port(), word(2).expect("a target")),
        "disable" => ts.disable(port()),
        "funnelOff" => {
            ts.funnel_off();
            Value::Null
        }
        "game" => {
            let funnel = args.get(3) == Some(&Value::Bool(true));
            ts.game(port(), word(2).expect("a target"), funnel).map_or_else(|e| object(vec![("error", s(&e))]), |()| Value::Null)
        }
        "gameOff" => {
            ts.game_off();
            Value::Null
        }
        "wait" => {
            ts.cli().now += number(1) as u64;
            Value::Null
        }
        other => panic!("unknown: {other}"),
    }
}

#[test]
fn each_call_runs_and_answers_as_recorded() {
    let mut stories = 0;
    for (_, case) in golden::cases("bots") {
        if text(&case, "part") != "tailscale" {
            continue;
        }
        stories += 1;
        let mut ts = tailscale(case.get("cli").expect("cli"));
        let Some(Value::Arr(steps)) = case.get("steps") else { panic!("steps") };
        for step in steps {
            ts.cli().ran.clear();
            let what = format!("{}: {}", text(&case, "name"), step.write());
            let result = call(&mut ts, step);
            assert_eq!(result.write(), step.get("result").expect("result").write(), "{what}");
            assert_eq!(once(ts.cli().ran.drain(..)), recorded(step), "{what}");
        }
    }
    assert_eq!(stories, 10);
}

fn look(watch: &TailscaleWatch, ts: &mut Tailscale<Script>, changed: Option<Option<Value>>, step: &Value, what: &str) {
    let changes: Vec<Value> = changed.into_iter().map(|c| c.unwrap_or(Value::Null)).collect();
    assert_eq!(once(ts.cli().ran.drain(..)), recorded(step), "{what}");
    assert_eq!(Value::Arr(changes).write(), step.get("changes").expect("changes").write(), "{what}");
    assert_eq!(watch.current().cloned().unwrap_or(Value::Null).write(), step.get("current").expect("current").write(), "{what}");
}

#[test]
fn a_funnel_nobody_chose_is_closed_and_the_addresses_are_followed() {
    const STATUS: &str = "{\"BackendState\":\"Running\",\"Self\":{\"DNSName\":\"example-pc.example-net.ts.net.\",\"TailscaleIPs\":[\"fd7a:115c:a1e0::1\",\"100.64.0.10\"]}}";
    const SERVE_ON: &str = "{\"Web\":{\"example-pc.example-net.ts.net:443\":{\"Handlers\":{\"/\":{\"Proxy\":\"http://100.64.0.10:4100\"}}}}}";
    let mut stories = 0;
    for (_, case) in golden::cases("bots") {
        if text(&case, "part") != "watch" {
            continue;
        }
        stories += 1;
        let name = text(&case, "name");
        let o = case.get("o").expect("o");
        let settings = Settings { port: 4100, allow_funnel: o.get("allowFunnel") == Some(&Value::Bool(true)), remote_on: o.get("remoteOn") == Some(&Value::Bool(true)) };
        let serve = if name == "nothing to close" { "{}" } else { "{\"AllowFunnel\":{\"x\":true}}" };
        let mut ts = tailscale(&object(vec![("status --json", s(STATUS)), ("serve status --json", s(serve))]));
        let Some(Value::Arr(steps)) = case.get("steps") else { panic!("steps") };
        let mut watch = TailscaleWatch::default();

        let start = steps[0].get("start").expect("start");
        let warned = watch.close_unchosen(&mut ts, settings);
        assert_eq!(Some(&Value::Bool(warned.is_some())), start.get("closed"), "{name}");
        assert_eq!(Value::Arr(warned.iter().map(|w| s(w)).collect()).write(), start.get("warned").expect("warned").write(), "{name}");
        let changed = watch.refresh(&mut ts, settings.port);
        look(&watch, &mut ts, changed, start, name);

        let gone = object(vec![("status --json", object(vec![("fails", s("daemon not reachable"))])), ("serve status --json", s("{}"))]);
        for (at, (what, edit)) in [("same", object(vec![])), ("served now", object(vec![("serve status --json", s(SERVE_ON))])), ("gone", gone)].into_iter().enumerate() {
            ts.cli().set(&edit);
            ts.cli().now += REFRESH_MS;
            let changed = watch.refresh(&mut ts, settings.port);
            look(&watch, &mut ts, changed, steps[at + 1].get(what).expect("a step"), what);
        }
    }
    assert_eq!(stories, 4);
}

#[test]
fn only_tailscales_own_addresses_and_ports_count() {
    use kesher_core::tailscale::is_tailscale_ip;
    for ip in ["100.64.0.10", "100.127.255.255"] {
        assert!(is_tailscale_ip(ip), "{ip}");
    }
    for ip in ["100.63.0.1", "100.128.0.1", "100.064.0.1", "101.64.0.1", "100.64.0.256", "100.64.0", "100.64.0.1.2", "100.64.0.099"] {
        assert!(!is_tailscale_ip(ip), "{ip}");
    }
    let status = "{\"BackendState\":\"Running\",\"Self\":{\"DNSName\":\"pc.example.ts.net.\"}}";
    let served = |serve: &str, port: u16| tailscale(&object(vec![("status --json", s(status)), ("serve status --json", s(serve))])).status(port).get("on") == Some(&Value::Bool(true));
    assert!(served("http://100.64.0.10:4100", 4100) && served("localhost:4100/", 4100));
    assert!(!served("http://100.64.0.10:4100", 410) && !served("http://example.com:4100", 4100) && !served("100.64.0.10:4100", 4100));
}

#[test]
fn the_timed_reads_follow_the_clock_and_stop() {
    let status = "{\"BackendState\":\"Running\",\"Self\":{\"TailscaleIPs\":[\"100.64.0.10\"]}}";
    let mut ts = tailscale(&object(vec![("status --json", s(status)), ("serve status --json", s("{}"))]));
    let mut watch = TailscaleWatch::default();
    let settings = Settings { port: 4100, allow_funnel: true, remote_on: true };
    assert_eq!(watch.tick(&mut ts, 4100), None, "not before a start");
    let (warning, changed) = watch.start(&mut ts, settings);
    assert!(warning.is_none() && changed.is_some());
    ts.cli().set(&object(vec![("status --json", object(vec![("fails", s("gone"))]))]));
    ts.cli().now += REFRESH_MS - 1;
    assert_eq!(watch.tick(&mut ts, 4100), None);
    ts.cli().now += 1;
    assert_eq!(watch.tick(&mut ts, 4100), Some(None));
    watch.stop();
    ts.cli().now += REFRESH_MS;
    assert_eq!(watch.tick(&mut ts, 4100), None);
}
