use kesher_base::json::Value;
use kesher_core::gemini_batch_2::*;

struct Memory {
    state: Value,
    saved: Value,
}

impl BatchStore for Memory {
    fn load(&mut self) -> Value {
        self.state.clone()
    }
    fn save(&mut self, state: Value) {
        self.saved = state;
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

/// Members in name order, as the fixture records `gem`'s result.
fn sorted(mut value: Value) -> Value {
    if let Value::Obj(members) = &mut value {
        members.sort_by(|a, b| a.0.cmp(&b.0));
    }
    value
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_batch_2.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let of = |key: &str| case.get(key).expect("a field");
        let actual = match of("kind").as_str() {
            Some("limits") => {
                let l = saved_limits(of("limits"), of("version").as_f64());
                Value::Obj(
                    [("maxInFlight", l.max_in_flight), ("perCopy", l.per_copy), ("copyChars", l.copy_chars)]
                        .into_iter()
                        .map(|(k, v)| (k.to_owned(), Value::Num(v.to_string())))
                        .collect(),
                )
            }
            Some("live") => live_published(of("published"), of("marks"), of("now").as_f64().expect("now")),
            Some(op @ ("claim" | "finish")) => {
                let args = of("args");
                let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
                let Some(Value::Arr(ids)) = args.get("ids") else { panic!("ids") };
                let ids = ids.iter().filter_map(|i| i.as_str().map(str::to_owned)).collect();
                let asked = ClaimArgs { ids, copy: text("copy"), by: text("by"), plan: text("plan") };
                let mut store = Memory {
                    state: object(vec![("v", Value::Num("1".into())), ("marks", of("marks").clone()), ("mode", Value::text("link"))]),
                    saved: Value::Null,
                };
                let out = if op == "claim" { claim(&mut store, &asked, of("now").as_f64().expect("now")) } else { finish(&mut store, &asked) };
                object(vec![("out", out), ("saved", store.saved)])
            }
            Some("order") => {
                let mut store = Memory {
                    state: object(vec![
                        ("marks", Value::Obj(Vec::new())),
                        ("order", Value::Arr(vec![Value::text("old:1")])),
                        ("mode", Value::text("text")),
                    ]),
                    saved: Value::Null,
                };
                let out = set_order(&mut store, of("order"))
                    .map_or(Value::Null, |keys| Value::Arr(keys.into_iter().map(Value::text).collect()));
                object(vec![("out", out), ("saved", store.saved)])
            }
            Some("get") => {
                let mut store = Memory { state: of("state").clone(), saved: Value::Null };
                let args = of("args");
                let text = |key: &str| args.get(key).and_then(Value::as_str);
                let part = args.get("part").and_then(Value::as_f64).expect("part") as usize;
                let leaks = |t: &str| t.contains("SECRET");
                get(&mut store, text("copy"), text("link"), part, of("now").as_f64().expect("now"), &leaks)
            }
            Some(op @ ("gem" | "setGem")) => {
                let rules = of("rules");
                let part = |key: &str| rules.get(key).and_then(Value::as_str);
                let research = part("context").zip(part("rule"));
                let rules = KindRules { design: part("design").expect("design"), research, code: part("code").expect("code") };
                let mut store = Memory { state: of("state").clone(), saved: Value::Null };
                let leaks = |t: &str| t.contains("SECRET");
                let out = if op == "gem" {
                    gem(&mut store, &rules, &leaks)
                } else {
                    set_gem(&mut store, of("on") == &Value::Bool(true), &rules, &leaks)
                };
                let out = out.unwrap_or_else(|e| object(vec![("error", Value::text(e))]));
                object(vec![("out", sorted(out)), ("saved", store.saved)])
            }
            kind => panic!("unexpected case: {kind:?}"),
        };
        assert_eq!(actual.write(), of("result").write(), "{:.300}", line);
    }
}
