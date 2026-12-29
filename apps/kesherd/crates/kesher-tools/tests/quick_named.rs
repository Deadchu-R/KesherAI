//! quick_named against the app's own answers (packages/core/src/quick-named.identity.test.ts writes the fixture in
//! kesher-core/tests/fixtures): the same runner or the same words for every case, with a fake server behind `QuickEnv`.

use kesher_base::json::Value;
use kesher_tools::quick_named::{limit_keys_of, named_quick, one_text, pick_quick_model, AskOptions, CodexMay, Named, QuickEnv};

struct Fake {
    models: Vec<String>,
    cap: i64,
    limits: Vec<(String, i64)>,
    now: i64,
    codex: Option<Result<CodexMay, String>>,
}

impl QuickEnv for Fake {
    fn chat_models(&self) -> Vec<String> {
        self.models.clone()
    }
    fn codex(&self, _used: i64) -> Option<Result<CodexMay, String>> {
        self.codex.clone()
    }
    fn limit_until(&self, executor: &str) -> Option<i64> {
        self.limits.iter().find(|(k, _)| k == executor).map(|(_, v)| *v)
    }
    fn cap(&self, _provider: &str) -> i64 {
        self.cap
    }
    fn now(&self) -> i64 {
        self.now
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(Value::as_f64).unwrap() as i64
}

fn fake_of(setup: &Value) -> Fake {
    let Some(Value::Arr(models)) = setup.get("models") else { panic!("models") };
    let Some(Value::Obj(limits)) = setup.get("limits") else { panic!("limits") };
    let codex = match setup.get("codex") {
        Some(c @ Value::Obj(_)) => Some(match text(c, "error") {
            Some(e) => Err(e),
            None => Ok(CodexMay { model: text(c, "model").unwrap(), effort: text(c, "effort") }),
        }),
        _ => None,
    };
    Fake {
        models: models.iter().map(|m| m.as_str().unwrap().to_string()).collect(),
        cap: number(setup, "cap"),
        limits: limits.iter().map(|(k, v)| (k.clone(), v.as_f64().unwrap() as i64)).collect(),
        now: number(setup, "now"),
        codex,
    }
}

#[test]
fn the_same_answers_as_the_app() {
    let mut named = 0;
    for (n, line) in include_str!("../../kesher-core/tests/fixtures/quick_named.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let provider = text(&case, "provider").unwrap();
        let out = case.get("out").unwrap();
        if text(&case, "kind").as_deref() == Some("limit_keys") {
            let Value::Arr(want) = out else { panic!("case {n}") };
            let want: Vec<&str> = want.iter().map(|k| k.as_str().unwrap()).collect();
            assert_eq!(limit_keys_of(&provider), want.as_slice(), "case {n}: {provider}");
            continue;
        }
        named += 1;
        let ask = case.get("ask").unwrap();
        let options = AskOptions { model: text(ask, "model"), used: number(ask, "used") };
        let got = named_quick(&fake_of(case.get("setup").unwrap()), &provider, &options);
        match (got, text(out, "error")) {
            (Err(e), Some(want)) => assert_eq!(e, want, "case {n}"),
            (Ok(r), None) => {
                let (model, prompt) = match r {
                    Named::Codex { model, .. } | Named::Registry { model } => (model, None),
                    Named::Claude { model } => (model, Some(one_text(Some("Saל"), "", "Hi שלום?"))),
                };
                assert_eq!(Some(model), text(out, "model"), "case {n}");
                assert_eq!(prompt, text(out, "prompt"), "case {n}");
            }
            (got, want) => panic!("case {n} ({provider}): got {got:?}, the app gave {want:?}"),
        }
    }
    assert!(named > 50);
}

#[test]
fn a_model_is_picked_by_the_callers_name_or_by_speed() {
    let ids: Vec<String> = ["gemini/models/gemini-2.5-flash-preview-tts", "gemini/models/gemini-3-pro", "gemini/models/gemini-3-flash"].map(String::from).to_vec();
    assert_eq!(pick_quick_model("gemini", &ids, None).unwrap(), "gemini/models/gemini-3-flash");
    assert_eq!(pick_quick_model("gemini", &ids, Some("models/gemini-3-pro")).unwrap(), "gemini/models/gemini-3-pro");
    assert!(pick_quick_model("gemini", &ids, Some("nope")).is_err());
    assert!(pick_quick_model("nvidia-nim", &ids, None).is_err());
}
