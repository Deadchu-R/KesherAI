use std::cell::RefCell;
use std::future::Future;
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use kesher_base::json::Value;
use kesher_core::light_model::*;

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(values) = value else { panic!("expected an array, got {value:?}") };
    values
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or_else(|| panic!("missing {name} in {value:?}"))
}

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    field(value, name).as_str().expect("expected a string")
}

fn flag(value: &Value, name: &str) -> bool {
    value.get(name) == Some(&Value::Bool(true))
}

fn maybe_text(text: Option<String>) -> Value {
    text.map_or(Value::Null, Value::text)
}

fn tags(values: Vec<String>) -> Value {
    Value::Arr(values.into_iter().map(Value::text).collect())
}

fn kind(value: &Value) -> LightKind {
    match text(value, "kind") {
        "title" => LightKind::Title,
        "tags" => LightKind::Tags,
        "query" => LightKind::Query,
        other => panic!("unknown kind {other}"),
    }
}

fn settings(value: Option<&Value>) -> Option<LightSettings> {
    let value = value.filter(|value| **value != Value::Null)?;
    Some(LightSettings {
        on: flag(value, "on"),
        tags: flag(value, "tags"),
        query: flag(value, "query"),
        per_hour: value.get("perHour").and_then(Value::as_f64),
    })
}

fn skip(value: Option<LightSkip>) -> Value {
    match value {
        None => Value::Null,
        Some(LightSkip::Off) => Value::text("off"),
        Some(LightSkip::NoModel) => Value::text("no-model"),
        Some(LightSkip::Game) => Value::text("game"),
        Some(LightSkip::Ceiling) => Value::text("ceiling"),
    }
}

struct Step<'a> {
    data: &'a Value,
    calls: RefCell<Vec<Value>>,
}

impl LightAsk<()> for Step<'_> {
    type Error = ();

    async fn ask(&self, request: LightRequest<'_, ()>) -> Result<Option<String>, ()> {
        let default_signal = flag(self.data, "defaultSignal");
        let signal = match request.signal {
            LightSignal::Provided(()) => !default_signal,
            LightSignal::Deadline(deadline) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                default_signal && remaining > Duration::from_secs(59) && remaining <= Duration::from_secs(60)
            }
        };
        self.calls.borrow_mut().push(object([
            ("system", Value::text(request.system)),
            ("user", Value::text(request.user)),
            ("signal", Value::Bool(signal)),
        ]));
        if flag(self.data, "reject") {
            return Err(());
        }
        Ok(self.data.get("answer").and_then(Value::as_str).map(str::to_owned))
    }
}

impl LightDependencies for Step<'_> {
    type Signal = ();
    type Model = Self;
    type GameError = ();

    fn settings(&self) -> Option<LightSettings> {
        settings(self.data.get("settings"))
    }

    fn ask(&self) -> Option<&Self> {
        (self.data.get("model") != Some(&Value::Bool(false))).then_some(self)
    }

    async fn game_running(&self) -> Result<bool, ()> {
        match self.data.get("game") {
            Some(Value::Str(error)) if error == "error" => Err(()),
            _ => Ok(flag(self.data, "game")),
        }
    }

    fn now(&self) -> f64 {
        self.data.get("now").and_then(Value::as_f64).unwrap_or(0.0)
    }
}

fn run_ready<F: Future>(future: F) -> F::Output {
    match std::pin::pin!(future).poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(value) => value,
        Poll::Pending => panic!("the fixture dependencies complete immediately"),
    }
}

fn run_steps(row: &Value, limit: Option<f64>) -> Value {
    let mut ceiling = limit.map(LightCeiling::new);
    let jobs = LightJobs::default();
    let results = array(field(row, "steps")).iter().map(|data| {
        let step = Step { data, calls: RefCell::default() };
        let kind = kind(data);
        let input = text(data, "text");
        let output = match &mut ceiling {
            Some(ceiling) => run_ready(light_job(&step, ceiling, kind, input, LightSignal::Provided(&()), || step.now())),
            None => run_ready(jobs.run(&step, kind, input, (!flag(data, "defaultSignal")).then_some(&()))),
        };
        let mut fields = vec![("output", match output {
            None => Value::Null,
            Some(LightAnswer::Text(text)) => Value::text(text),
            Some(LightAnswer::Tags(values)) => tags(values),
        })];
        if limit.is_none() {
            fields.push(("skip", skip(jobs.last_skip())));
            fields.push(("used", Value::number(jobs.used_this_hour(step.now()) as f64)));
        }
        fields.push(("calls", Value::Arr(step.calls.into_inner())));
        object(fields)
    });
    Value::Arr(results.collect())
}

fn string_operation(op: &str, input: &Value) -> Value {
    // Invalid JSON types cannot enter the Rust string APIs.
    let Some(input) = input.as_str() else {
        return object([("error", Value::text("TypeError"))]);
    };
    match op {
        "title" => maybe_text(clean_title(input)),
        "tags" => tags(clean_tags(input)),
        "query" => maybe_text(clean_query(input)),
        "rewrite" => Value::Bool(worth_rewriting(input)),
        _ => unreachable!(),
    }
}

fn evaluate(row: &Value) -> Value {
    match text(row, "op") {
        "constants" => Value::Arr(vec![Value::number(INPUT_CHARS as f64), Value::number(LIGHT_PER_HOUR), Value::number(REWRITE_MIN_WORDS as f64)]),
        "switch" => Value::Bool(light_switch_on(settings(row.get("settings")).as_ref(), kind(row))),
        "ceiling" => {
            let mut ceiling = field(row, "limit").as_f64().map_or_else(LightCeiling::default, LightCeiling::new);
            Value::Arr(array(field(row, "times")).iter().map(|time| Value::Bool(ceiling.take(time.as_f64().expect("timestamp")))).collect())
        }
        "job" => run_steps(row, Some(field(row, "limit").as_f64().expect("job limit"))),
        "jobs" => run_steps(row, None),
        op @ ("title" | "tags" | "query" | "rewrite") => string_operation(op, field(row, "input")),
        other => panic!("unknown operation {other}"),
    }
}

#[test]
fn light_model_matches_typescript() {
    for (index, line) in include_str!("fixtures/light_model.jsonl").lines().enumerate() {
        let row = Value::parse(line).expect("valid golden JSON");
        assert_eq!(evaluate(&row).write(), field(&row, "expected").write(), "case {} ({})", index + 1, text(&row, "op"));
    }
}

/// Not in the fixture: every fixture must round-trip through `json::Value`, which holds no lone surrogate.
/// The TypeScript side of these cases is in light-model.identity.test.ts.
#[test]
fn a_cut_through_an_emoji_leaves_u_fffd() {
    let title = format!("{}😀abcdef", "x".repeat(56));
    assert_eq!(clean_title(&title), Some(format!("{}\u{fffd}…", "x".repeat(56))));
    let query = format!("{}😀x", "q".repeat(159));
    assert_eq!(clean_query(&query), Some(format!("{}\u{fffd}", "q".repeat(159))));

    let data = Value::parse(r#"{"answer":""}"#).expect("valid JSON");
    let step = Step { data: &data, calls: RefCell::default() };
    let text = format!("{}😀", "א".repeat(1499));
    run_ready(light_job(&step, &mut LightCeiling::default(), LightKind::Query, &text, LightSignal::Provided(&()), || 0.0));
    let calls = step.calls.into_inner();
    assert_eq!(calls[0].get("user").and_then(Value::as_str), Some(format!("{}\u{fffd}", "א".repeat(1499)).as_str()));
}
