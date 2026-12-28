//! MC1.3: a computer task's rules answer as the TypeScript does (tools/identity/fixtures/control-task-rules.ts writes
//! the fixture; made-up data only).

mod golden;

use kesher_core::control_task_rules as r;
use kesher_core::json::Value;

/// The fixture's text with its `⟂hex;` marks turned back into the characters.
fn hidden(s: &str) -> String {
    let mut parts = s.split('⟂');
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let (hex, rest) = part.split_once(';').expect("a mark");
        out.push(char::from_u32(u32::from_str_radix(hex, 16).expect("hex")).expect("a character"));
        out.push_str(rest);
    }
    out
}

fn unmarked(v: &Value) -> Value {
    match v {
        Value::Str(s) => Value::Str(hidden(s)),
        Value::Arr(items) => Value::Arr(items.iter().map(unmarked).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, v)| (k.clone(), unmarked(v))).collect()),
        other => other.clone(),
    }
}

fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other.clone(),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn yes(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn list(v: &Value) -> &[Value] {
    let Value::Arr(items) = v else { panic!("a list: {}", v.write()) };
    items
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn number(n: f64) -> Value {
    Value::number(n)
}

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len() / 2).map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).expect("hex")).collect()
}

fn model(word: &str) -> r::Model {
    match word {
        "auto" => r::Model::Auto,
        "gemini" => r::Model::Gemini,
        "local" => r::Model::Local,
        other => panic!("unknown model: {other}"),
    }
}

fn request(i: &Value) -> Value {
    match r::parse_request(i.get("body").expect("body"), i.get("budget").and_then(Value::as_f64).expect("budget")) {
        Err(e) => object(vec![("error", Value::text(e))]),
        Ok(q) => object(vec![
            ("goal", Value::text(q.goal)),
            ("apps", Value::Arr(q.apps.into_iter().map(Value::text).collect())),
            ("maxSteps", number(q.max_steps.into())),
            ("maxMinutes", number(q.max_minutes.into())),
            ("model", Value::text(q.model.as_str())),
        ]),
    }
}

fn step(v: &Value) -> r::Step {
    let owned = |key: &str| text(v, key).map(str::to_string);
    let mut step = r::Step::new(r::Do::from_word(text(v, "do").expect("do")).expect("a step"));
    (step.action, step.value, step.text, step.keys) = (owned("action"), owned("value"), owned("text"), owned("keys"));
    step
}

fn plan(s: Option<r::Step>) -> Value {
    let Some(s) = s else { return Value::Null };
    let mut m = vec![("do", Value::text(s.act.as_str()))];
    for (key, v) in [("ref", s.reference), ("action", s.action), ("value", s.value), ("text", s.text), ("keys", s.keys), ("app", s.app), ("note", s.note), ("summary", s.summary), ("question", s.question)] {
        m.extend(v.map(|v| (key, Value::text(v))));
    }
    for (key, v) in [("x", s.x), ("y", s.y), ("amount", s.amount), ("seconds", s.seconds)] {
        m.extend(v.map(|v| (key, number(v))));
    }
    object(m)
}

fn verdict(i: &Value) -> Value {
    let target = i.get("target").map(|t| r::Element { kind: None, name: text(t, "name").map(str::to_string), password: yes(t, "password") });
    match r::step_verdict(&step(i.get("step").expect("step")), text(i, "goal").expect("goal"), target.as_ref()) {
        None => Value::Null,
        Some(r::Verdict::Never(reason)) => object(vec![("kind", Value::text("never")), ("reason", Value::text(reason))]),
        Some(r::Verdict::Ask(reason)) => object(vec![("kind", Value::text("ask")), ("reason", Value::text(reason))]),
    }
}

fn element(e: Option<r::Element>) -> Value {
    let Some(e) = e else { return Value::Null };
    let mut m = Vec::new();
    m.extend(e.kind.map(|k| ("type", Value::text(k))));
    m.extend(e.name.map(|n| ("name", Value::text(n))));
    m.extend(e.password.then_some(("password", Value::Bool(true))));
    object(m)
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("control-task-rules");
    assert!(cases.len() > 7000, "{}", cases.len());
    let mut wrong = Vec::new();
    for (line, case) in &cases {
        let case = unmarked(case);
        let i = case.get("i").expect("in");
        let out = case.get("o").expect("out");
        let said = || i.as_str().expect("text");
        let size = |key: &str| i.get(key).and_then(Value::as_f64).expect("a number") as usize;
        let made = match text(&case, "fn").expect("fn") {
            "constants" => Value::Arr(
                [r::GOAL_CHARS, r::APPS, r::MAX_STEPS as usize, r::MAX_MINUTES as usize, r::DEFAULT_STEPS as usize, r::DEFAULT_MINUTES as usize, r::FRAME_W, r::TREE_ENOUGH]
                    .map(|n| number(n as f64))
                    .to_vec(),
            ),
            "goal" => Value::Arr(vec![r::goal_refusal(said()).map_or(Value::Null, Value::text), Value::Bool(r::goal_allows_install(said()))]),
            "secret" => Value::Bool(r::looks_secret(said())),
            "verdict" => verdict(i),
            "request" => request(i),
            "plan" => plan(r::parse_plan(said())),
            "tree" => {
                let (tree, reference) = (list(i)[0].as_str().expect("tree"), list(i)[1].as_str().expect("ref"));
                Value::Arr(vec![number(r::actionable_count(tree) as f64), element(r::target_of(tree, reference))])
            }
            "frame" => {
                let picture = r::Picture { width: size("width"), height: size("height"), data: bytes(text(i, "data").expect("data")) };
                Value::text(r::frame_signature(&picture).iter().map(|b| format!("{b:02x}")).collect::<String>())
            }
            "changed" => {
                let before = list(i)[0].as_str().map(bytes);
                Value::Bool(r::frame_changed(before.as_deref(), &bytes(list(i)[1].as_str().expect("after"))))
            }
            "sense" => match r::choose_sense(yes(i, "uia"), size("actionable"), yes(i, "wantLook")) {
                r::Sense::Tree => Value::text("tree"),
                r::Sense::Picture => Value::text("picture"),
            },
            "planner" => r::choose_planner(model(text(i, "model").expect("model")), yes(i, "gemini"), yes(i, "local"), yes(i, "down")).map_or(Value::Null, |m| Value::text(m.as_str())),
            "scrub" => Value::text(r::scrub_log(said())),
            other => panic!("unknown: {other}"),
        };
        if sorted(&made).write() != sorted(out).write() {
            wrong.push(format!("{line}\n  made {}", made.write()));
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.iter().take(40).cloned().collect::<Vec<_>>().join("\n"));
}
