//! `quick_named` against the TypeScript's decisions (packages/core/src/quick-named.identity.test.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_core::json::Value;
use kesher_tools::quick_named::*;

struct Deps<'a>(&'a Value);

impl Deps<'_> {
    fn table(&self, key: &str, name: &str) -> Option<f64> {
        self.0.get(key)?.get(name)?.as_f64()
    }
}

impl NamedQuickDeps for Deps<'_> {
    fn chat_models(&self) -> Vec<String> {
        let Some(Value::Arr(items)) = self.0.get("models") else { return vec![] };
        items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()
    }

    fn codex(&self, _used: u64) -> Option<CodexRule> {
        let c = self.0.get("codex")?;
        match c.get("error") {
            Some(e) => Some(CodexRule::Refused(e.as_str()?.to_string())),
            None => Some(CodexRule::Allowed { model: c.get("model")?.as_str()?.to_string() }),
        }
    }

    fn limit_until(&self, executor: &str) -> Option<i64> {
        self.table("until", executor).map(|x| x as i64)
    }

    fn cap(&self, provider: &str) -> u64 {
        self.table("caps", provider).map_or(0, |x| x as u64)
    }

    fn now(&self) -> i64 {
        self.0.get("now").and_then(Value::as_f64).unwrap() as i64
    }
}

fn pairs(table: &[(&str, &str)]) -> Value {
    Value::Obj(table.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect())
}

#[test]
fn rust_decides_what_the_typescript_decided() {
    let mut named = 0;
    for (line, case) in golden::cases("quick_named") {
        let kind = case.get("kind").and_then(Value::as_str).unwrap();
        let out = case.get("out").unwrap();
        match kind {
            "aliases" => assert_eq!(pairs(&QUICK_ALIASES).write(), out.write()),
            "cannot" => assert_eq!(pairs(&QUICK_CANNOT).write(), out.write()),
            "limitKeys" => {
                let keys = Value::Arr(limit_keys_of(case.get("in").and_then(Value::as_str).unwrap()).iter().map(|k| Value::text(*k)).collect());
                assert_eq!(keys.write(), out.write(), "{line}");
            }
            _ => {
                let input = case.get("in").unwrap();
                let asked = input.get("asked").and_then(Value::as_str).unwrap();
                let model = input.get("model").and_then(Value::as_str);
                let used = input.get("used").and_then(Value::as_f64).unwrap() as u64;
                let made = match named_quick(&Deps(input), asked, model, used) {
                    Ok(runner) => Value::Obj(vec![("model".to_string(), Value::text(runner.model()))]),
                    Err(why) => Value::Obj(vec![("error".to_string(), Value::text(why))]),
                };
                assert_eq!(made.write(), out.write(), "{line}");
                named += 1;
            }
        }
    }
    assert!(named > 40);
}

#[test]
fn off_the_switch_answers_nothing() {
    let case = golden::cases("quick_named").into_iter().find(|(_, c)| c.get("kind").and_then(Value::as_str) == Some("named")).unwrap().1;
    let deps = Deps(case.get("in").unwrap());
    assert!(named_quick_if_on(Switch::default(), &deps, "gemini", None, 0).is_none());
    assert!(named_quick_if_on(Switch::from_setting(Some("on")), &deps, "gemini", None, 0).is_some());
}
