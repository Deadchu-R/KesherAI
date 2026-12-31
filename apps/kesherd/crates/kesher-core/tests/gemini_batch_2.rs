use kesher_base::json::Value;
use kesher_core::gemini_batch_2::*;
use kesher_core::gemini_batch_build::{is_security_item, short_design_brief, Item};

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

fn items(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("a list") };
    items
}

fn offered(value: &Value) -> Offered {
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
    let all = |key: &str| items(value.get(key).expect("a field"));
    let entry = |e: &Value| {
        let item = e.get("item").expect("item");
        let of = |key: &str| text(item, key).expect("a text");
        Entry {
            kind: of("kind"),
            id: of("id"),
            title: of("title"),
            prompt: of("prompt"),
            category: text(e, "category").expect("category"),
            sent_at: text(e, "sentAt"),
        }
    };
    let pair = |v: &Value, key: &str| text(v, key).expect("a text");
    Offered {
        entries: all("entries").iter().map(entry).collect(),
        tasks: all("tasks").iter().map(|t| (pair(t, "id"), pair(t, "status"))).collect(),
        proposals: all("proposals").iter().map(|p| (pair(p, "id"), pair(p, "state"), text(p, "taskId"))).collect(),
    }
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
            Some(op @ ("list" | "setState")) => {
                let offered = offered(of("offered"));
                let mut store = Memory { state: of("state").clone(), saved: Value::Null };
                let now = of("now").as_f64().expect("now");
                let leaks = |t: &str| t.contains("SECRET");
                let done = |ids: &[i64]| ids.iter().copied().filter(|id| *id == 7).collect();
                let mut told = Vec::new();
                let out = if op == "list" {
                    list(&mut store, &offered, false, now, &leaks, &done)
                } else {
                    let keys: Vec<String> = items(of("keys")).iter().filter_map(|k| k.as_str().map(str::to_owned)).collect();
                    let mut tell = |mark: bool, ids: &[i64]| {
                        let ids = ids.iter().map(|i| Value::Num(i.to_string())).collect();
                        told.push(Value::Arr(vec![Value::Bool(mark), Value::Arr(ids)]));
                    };
                    let action = of("action").as_str().expect("action");
                    let n = set_state(&mut store, &offered, &keys, action, now, &done, &mut tell);
                    Value::Num(n.to_string())
                };
                object(vec![("out", out), ("saved", store.saved), ("told", Value::Arr(told))])
            }
            Some("brief") => Value::text(short_design_brief(of("text").as_str().expect("text"))),
            Some("security") => {
                let text = of("text").as_str().expect("text").to_owned();
                let item = Item { kind: "code".into(), id: "1".into(), title: text, prompt: String::new() };
                Value::Bool(is_security_item(&item))
            }
            Some("build") => {
                let offered = offered(of("offered"));
                let mut store = Memory { state: of("state").clone(), saved: Value::Null };
                let asked = of("args");
                let texts = |key: &str| match asked.get(key) {
                    Some(v) => items(v).iter().filter_map(|k| k.as_str().map(str::to_owned)).collect(),
                    None => Vec::new(),
                };
                let text = |key: &str| asked.get(key).and_then(Value::as_str).map(str::to_owned);
                let size = |key: &str| asked.get(key).and_then(Value::as_f64).map(|n| n as usize);
                let selection = Selection {
                    ids: texts("ids"),
                    kinds: texts("kinds"),
                    scope: text("scope").unwrap_or_default(),
                    category: text("category"),
                    max_chars: size("maxChars"),
                    max_items: size("maxItems"),
                    mode: text("mode"),
                };
                let rules = of("rules");
                let part = |key: &str| rules.get(key).and_then(Value::as_str).expect("a rule");
                let mut links = 0;
                let mut link_id = || {
                    links += 1;
                    format!("link{links}")
                };
                let mut host = BuildHost {
                    rules: KindRules {
                        design: part("design"),
                        research: Some((part("context"), part("rule"))),
                        code: part("code"),
                    },
                    hub: of("hub").as_str(),
                    leaks: &|t: &str| t.contains("SECRET"),
                    research_done: &|ids: &[i64]| ids.iter().copied().filter(|id| *id == 7).collect(),
                    link_id: &mut link_id,
                };
                let out = build(&mut store, &offered, &selection, &mut host, of("now").as_f64().expect("now"))
                    .unwrap_or_else(|e| object(vec![("error", Value::text(e))]));
                object(vec![("out", out), ("saved", store.saved)])
            }
            kind => panic!("unexpected case: {kind:?}"),
        };
        assert_eq!(actual.write(), of("result").write(), "{:.300}", line);
    }
}
