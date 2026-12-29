//! Replays the recorded asks of a chat (`tools/identity/fixtures/chat-asks.ts`): grants, rules, number match, risk, the
//! hub's answer and the answer route, over [`crate::port`]'s route and [`crate::approval_grants`].

use std::collections::VecDeque;

use crate::agent::api::{AgentMessage, Event};
use crate::agent::approvals::Cards;
use crate::approval_grants as grants;
use crate::approval_rules::{rule_allows, Call, Rule};
use crate::json::{Value, Wire};
use crate::port::{approval, EditRefused, Gate, match_number as number, LiveChat, NumberMatch, Waiting};

const FIXTURE: &str = include_str!("../tests/fixtures/chat-asks.jsonl");

fn part(name: &str) -> Value {
    FIXTURE.lines().map(|l| Value::parse(l).expect("JSON")).find(|p| text(p, "part") == name).expect("the part")
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn num(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_f64).unwrap_or_default() as u64
}

fn flag(value: &Value, key: &str) -> bool {
    value.get(key) == Some(&Value::Bool(true))
}

fn or_null(value: Option<Value>) -> Value {
    value.unwrap_or(Value::Null)
}

fn written(values: &[Value]) -> String {
    Value::Arr(values.to_vec()).write()
}

#[test]
fn grants_as_recorded() {
    let p = part("grants");
    let now = num(&p, "now");
    for case in list(&p, "cases") {
        let request = case.get("request").expect("request");
        let r = grants::Request::read(request);
        assert_eq!(or_null(grants::always_asks(&r).map(Value::text)).write(), or_null(case.get("alwaysAsks").cloned()).write(), "{}", request.write());
        assert_eq!(or_null(grants::target_of(r.name, r.input, r.scope).map(Value::text)).write(), or_null(case.get("target").cloned()).write(), "{}", request.write());
        for choice in ["once", "chat", "hour", "day", "revoke"] {
            let want = or_null(case.get("rules").and_then(|r| r.get(choice)).cloned()).write();
            assert_eq!(or_null(grants::grant_for(&r, choice, "chat-1", now, None)).write(), want, "{choice} {}", request.write());
        }
    }
    let first = list(&p, "cases")[0].get("request").expect("request");
    for start in list(&p, "starts") {
        let got = grants::grant_for(&grants::Request::read(first), "chat", "chat-1", now, Some(text(start, "command")));
        assert_eq!(or_null(got).write(), or_null(start.get("rule").cloned()).write());
    }
    let lists = p.get("lists").expect("lists");
    let old = list(lists, "old");
    let added = list(lists, "added");
    let with = list(lists, "withGrant");
    let everywhere = old[0].clone();
    assert_eq!(written(&grants::with_grant(old, &added[0], now)), with[0].write());
    assert_eq!(written(&grants::with_grant(old, &everywhere, now)), with[1].write());
    assert_eq!(written(&grants::active_grants(old, now)), written(list(lists, "active")));
    let odd = Value::parse(r#"{"tool":"x","scope":"everywhere","until":"soon"}"#).expect("JSON");
    assert!(grants::active_grants(std::slice::from_ref(&odd), now).is_empty(), "an end that is not understood has ended");
}

fn rule(v: &Value) -> Rule {
    let of = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    Rule { tool: text(v, "tool").into(), scope: text(v, "scope").into(), conversation_id: of("conversationId"), model_id: of("modelId"), until: of("until"), command: of("command"), target: of("target") }
}

#[test]
fn rules_as_recorded() {
    let p = part("rules");
    for case in list(&p, "cases") {
        let c = case.get("call").expect("call");
        let of = |key: &str| c.get(key).and_then(Value::as_str).map(str::to_string);
        let call = Call { tool: text(c, "tool").into(), model_id: text(c, "modelId").into(), conversation_id: text(c, "conversationId").into(), command: of("command"), target: of("target") };
        assert_eq!(rule_allows(&rule(case.get("rule").expect("rule")), &call, num(&p, "now") as f64), flag(case, "allows"), "{}", case.write());
    }
}

/// The app's side of the route, with a set clock and set "random" numbers.
struct AppGate {
    now: u64,
    drawn: VecDeque<u32>,
    number_match: bool,
    block_phone: bool,
    rules: Vec<Value>,
    saved: u64,
}

impl AppGate {
    fn new(number_match: bool, block_phone: bool) -> AppGate {
        AppGate { now: 1_000_000_000_000, drawn: VecDeque::new(), number_match, block_phone, rules: Vec::new(), saved: 0 }
    }
}

impl Gate for AppGate {
    fn number_match_on(&self) -> bool {
        self.number_match
    }
    fn high_risk(&self, ask: &Event) -> bool {
        grants::high_risk_ask(&Wire::to_value(ask))
    }
    fn phone_blocked(&self, ask: &Event, local: bool, decision: &str) -> bool {
        grants::phone_approve_blocked(&Wire::to_value(ask), self.block_phone, local, decision, self.high_risk(ask))
    }
    fn keep_grant(&mut self, choice: &str, ask: &Event, chat: &str, command: Option<&str>) -> Result<(), String> {
        let ask = Wire::to_value(ask);
        if let Some(rule) = grants::grant_for(&grants::Request::read(&ask), choice, chat, self.now, command) {
            self.rules = grants::with_grant(&self.rules, &rule, self.now);
            self.saved += 1;
        }
        Ok(())
    }
    fn keep_rule(&mut self, rule: Value) -> Result<(), String> {
        self.rules = grants::with_grant(&self.rules, &rule, self.now);
        self.saved += 1;
        Ok(())
    }
    fn iso(&self, ms: u64) -> String {
        crate::date::iso(ms as f64)
    }
    fn now(&self) -> u64 {
        self.now
    }
    fn random(&mut self, n: u32) -> u32 {
        // Two-digit numbers in turn when the recording gave none.
        self.drawn.pop_front().unwrap_or_else(|| {
            self.now += 1;
            (self.now % u64::from(n.max(1))) as u32
        })
    }
}

#[test]
fn number_match_as_recorded() {
    let p = part("match");
    let t0 = num(&p, "now");
    let mut codes = NumberMatch::default();
    let mut gate = AppGate::new(true, false);
    gate.drawn = list(&p, "drawn").iter().filter_map(Value::as_f64).map(|n| n as u32).collect();
    for step in list(&p, "steps") {
        gate.now = t0 + num(step, "at");
        let ask = text(step, "ask");
        match text(step, "op") {
            "issue" => {
                let got = codes.issue(ask, num(step, "arg"), &mut gate);
                let want = step.get("out").and_then(|o| o.get("view"));
                assert_eq!(got.is_some(), want.is_some(), "{}", step.write());
                if let (Some(got), Some(want)) = (got, want) {
                    assert_eq!((got.code.as_str(), got.expires_at), (text(want, "code"), num(want, "expiresAt")));
                    let choices: Vec<&str> = list(want, "choices").iter().filter_map(Value::as_str).collect();
                    assert_eq!(got.choices, choices);
                }
            }
            "check" => assert_eq!(codes.check(ask, text(step, "arg"), gate.now), text(step, "out"), "{}", step.write()),
            _ => codes.drop_ask(ask),
        }
    }
}

#[test]
fn risk_and_the_hub_as_recorded() {
    for case in list(&part("risk"), "cases") {
        let step = case.get("step").expect("step");
        let mut ask = step.clone();
        if let Value::Obj(members) = &mut ask {
            members.push(("type".into(), Value::text("approval_request")));
        }
        let r = grants::Request::read(step);
        let high = grants::high_risk_ask(&ask);
        assert_eq!(high, text(case, "askRisk") == "high", "{}", step.write());
        assert_eq!(grants::user_only(r.name, r.reason, &[]), flag(case, "userOnly"), "{}", step.write());
        let v = grants::classify_approval(step, high);
        assert_eq!((v.level.name(), v.blocked), (text(case, "level"), flag(case, "blocked")), "{}", step.write());
        assert_eq!(grants::remote_may_approve(v.level, v.blocked), flag(case, "remoteMayApprove"));
        for p in list(case, "phoneBlocked") {
            let got = grants::phone_approve_blocked(step, flag(p, "setting"), flag(p, "local"), text(p, "decision"), high);
            assert_eq!(got, flag(p, "refused"), "{} {}", step.write(), p.write());
        }
    }
    let p = part("hub");
    for case in list(&p, "cases") {
        let Some(request) = case.get("request").filter(|r| **r != Value::Null) else { continue };
        if let Some(Value::Bool(want)) = case.get("allowsForWhile") {
            assert_eq!(grants::allows_for_while(request), *want, "{}", case.write());
        }
        let rules = grants::hub_rules(request, &[], text(case, "decision"), case.get("forMinutes").and_then(Value::as_f64), "chat-1", num(&p, "now"));
        assert_eq!(u64::from(rules.is_some()), num(case, "saved"), "{}", case.write());
        assert_eq!(written(&rules.unwrap_or_default()), written(list(case, "rules")), "{}", case.write());
    }
}

/// A recorded event, which has no number or time.
fn event(recorded: &Value) -> Event {
    let Value::Obj(members) = recorded else { panic!("an event") };
    let rest = members.iter().filter(|(k, _)| k != "type").cloned().collect();
    Event::new(text(recorded, "type"), rest, 1, "")
}

/// An open chat with the recorded cards waiting.
#[derive(Default)]
struct Recorded {
    events: Vec<Event>,
    cards: Cards,
    waiting: Waiting,
    /// The recorded answer to the step's edit: the app's policy on it is not replayed here.
    edit: Option<(u64, String)>,
}

impl LiveChat for Recorded {
    fn waiting(&mut self) -> &mut Waiting {
        &mut self.waiting
    }
    fn busy(&self) -> bool {
        false
    }
    fn can_steer(&self) -> bool {
        false
    }
    fn queue_changed(&mut self) {}
    fn drain(&mut self) {}
    fn send_now(&mut self, _text: &str, _options: &Value) -> Result<(), String> {
        Ok(())
    }
    fn new_id(&mut self) -> String {
        String::new()
    }
    fn stop_turn(&mut self) {}
    fn wait_idle(&mut self, _ms: u64) -> bool {
        true
    }
    fn events(&self) -> &[Event] {
        &self.events
    }
    fn messages(&self) -> &[AgentMessage] {
        &[]
    }
    fn model_id(&self) -> &str {
        "fake/m"
    }
    fn touched(&mut self) {}
    fn regenerate(&mut self, _keep: usize, _of_user: u64) -> Result<(), String> {
        Ok(())
    }
    fn outcome(&self, request: &str) -> Option<String> {
        self.cards.outcome(request).map(str::to_string)
    }
    fn approve(&mut self, request: &str, decision: &str, feedback: Option<&str>) -> bool {
        let waited = self.cards.approve(request, decision, feedback.unwrap_or_default()).is_some();
        if waited {
            let result = Value::Obj(vec![("type".into(), Value::text("approval_result")), ("requestId".into(), Value::text(request)), ("decision".into(), Value::text(decision))]);
            self.events.push(event(&result));
        }
        waited
    }
    fn approve_edited(&mut self, request: &str, _edit: &Value, feedback: Option<&str>) -> Result<(), EditRefused> {
        match self.edit.take() {
            Some((400, error)) => Err(EditRefused::Invalid(error)),
            Some((409, error)) => Err(EditRefused::Blocked(error)),
            _ if self.approve(request, "allow", feedback) => Ok(()),
            _ => Err(EditRefused::Gone("That request is no longer waiting.".into())),
        }
    }
    fn answer(&mut self, _question: &str, _text: &str) -> bool {
        false
    }
}

#[test]
fn the_answer_route_refuses_and_grants_as_recorded() {
    let p = part("route");
    let scenarios = list(&p, "scenarios");
    assert!(scenarios.len() >= 15);
    for scenario in scenarios {
        let name = text(scenario, "name");
        let settings = scenario.get("settings").expect("settings");
        let mut gate = AppGate::new(flag(settings, "numberMatchAsk"), flag(settings, "blockHighRiskPhone"));
        let mut codes = NumberMatch::default();
        let mut chat = Recorded::default();
        let asks: Vec<&Value> = list(scenario, "events").iter().filter(|e| text(e, "type") == "approval_request").collect();
        let mut shown = 0;
        let mut code = String::new();
        for step in list(scenario, "steps") {
            let at = step.get("ask").and_then(Value::as_f64).unwrap_or(0.0);
            let id = if at < 0.0 { "no-such-ask".to_string() } else { format!("ask-{}", at as usize + 1) };
            // Cards appear one at a time, as the run reaches them.
            while at >= 0.0 && shown <= at as usize {
                let ask = asks[shown];
                chat.events.push(event(ask));
                chat.cards.wait_for_approval(text(ask, "requestId"));
                shown += 1;
            }
            // A card that ran out of time was closed before the answer came.
            if flag(step, "late") {
                chat.approve(&id, "expired", None);
            }
            let reply = step.get("reply").expect("reply");
            let status = num(step, "status") as u16;
            let local = text(step, "from") == "computer";
            let open = (text(step, "chat") != "chat-9").then_some(&mut chat as &mut Recorded);
            let got = if text(step, "op") == "match" {
                number(open.map(|c| c as &mut dyn LiveChat), &mut gate, &mut codes, &id, local, 900_000)
            } else {
                let mut body = step.get("body").cloned().unwrap_or(Value::Obj(Vec::new()));
                if let Value::Obj(members) = &mut body {
                    for (key, value) in members.iter_mut() {
                        if key == "match" && value.as_str() == Some("right") {
                            *value = Value::text(&code);
                        } else if key == "match" && value.as_str() == Some("wrong") {
                            *value = Value::text(if code == "10" { "11" } else { "10" });
                        }
                    }
                }
                let open = open.map(|c| {
                    c.edit = body.get("edit").map(|_| (u64::from(status), text(reply, "error").to_string()));
                    c as &mut dyn LiveChat
                });
                approval(open, &mut gate, &mut codes, "chat-1", &id, &body, local)
            };
            assert_eq!(got.status, status, "{name}: {}", step.write());
            let got = Value::parse(&got.body).expect("JSON");
            if status == 200 && text(step, "op") == "match" {
                if let Some(shown) = got.get("code").and_then(Value::as_str) {
                    code = shown.to_string();
                }
                assert_eq!(flag(&got, "required"), flag(reply, "required"), "{name}");
                assert_eq!(flag(&got, "phoneBlocked"), flag(reply, "phoneBlocked"), "{name}");
                assert_eq!(got.get("code").is_some(), reply.get("code").is_some(), "{name}: only the computer sees the code");
            } else {
                assert_eq!(got.write(), reply.write(), "{name}: {}", step.write());
            }
        }
        // The recorded rules carry how long they last in place of their times.
        let timeless = |rule: &Value| {
            let Value::Obj(members) = rule else { return rule.write() };
            let kept = members.iter().filter(|(k, _)| !matches!(k.as_str(), "createdAt" | "until" | "lastsMinutes"));
            Value::Obj(kept.cloned().collect()).write()
        };
        let got: Vec<String> = gate.rules.iter().map(timeless).collect();
        let want: Vec<String> = list(scenario, "rules").iter().map(timeless).collect();
        assert_eq!(got, want, "{name}: rules kept");
        assert_eq!(gate.saved, num(scenario, "saved"), "{name}: saves");
    }
}

#[test]
fn the_signed_code_as_recorded() {
    use crate::approval_broker::Broker;

    let p = part("broker");
    let t0 = num(&p, "now");
    let folder = std::env::temp_dir().join(format!("kesher-broker-{}", std::process::id()));
    std::fs::create_dir_all(&folder).expect("a folder");
    let file = folder.join("approvals.json");
    let mut broker = Broker::open(Some(file.clone()), 120_000, t0).expect("a broker");
    let mut spent = None;
    for step in list(&p, "steps") {
        let why = text(step, "why");
        let verdict = step.get("verdict").expect("verdict");
        let level = match text(verdict, "level") {
            "LOW" => crate::agent_rules::RiskLevel::Low,
            "MEDIUM" => crate::agent_rules::RiskLevel::Medium,
            _ => crate::agent_rules::RiskLevel::High,
        };
        let (token, claims) = broker.issue("chat-1", "ask-1", (level, flag(verdict, "blocked")), t0).expect("a code");
        assert_eq!(claims.expires - t0, num(step, "lastsMs"), "{why}");
        let token = match why {
            "a changed signature" => {
                let cut = &token[..token.len() - 2];
                format!("{cut}{}", if token.ends_with("AA") { "BB" } else { "AA" })
            }
            "not a token" => "nonsense".to_string(),
            _ => token,
        };
        for r in list(step, "results") {
            let got = broker.verify(&token, text(r, "decision"), text(r, "from") == "remote", Some((text(r, "taskId"), text(r, "step"))), t0 + num(r, "at"));
            assert_eq!(got, text(r, "result"), "{why} {}", r.write());
            if got == "ok" {
                spent = Some(token.clone());
            }
        }
    }
    // A restart keeps the key and what was spent.
    let token = spent.expect("one was spent");
    let mut again = Broker::open(Some(file), 120_000, t0).expect("a broker");
    assert_eq!(again.verify(&token, "allow", false, None, t0), "replayed");
    std::fs::remove_dir_all(folder).expect("removed");
}
