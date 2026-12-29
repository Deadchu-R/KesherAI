//! SH3.1: the log search and the new-error note give what the TypeScript gives
//! (tools/identity/fixtures/log-search.ts writes the fixture; made-up data only). Where a pattern is left to the
//! app, the search declines; it never answers differently.

mod golden;

use kesher_core::json::Value;
use kesher_core::log_search as s;

struct Entry {
    time: Option<f64>,
    level: String,
    cat: Option<String>,
    msg: String,
    extra: Vec<String>,
}

impl s::Entry for Entry {
    fn time(&self) -> Option<f64> {
        self.time
    }
    fn level(&self) -> &str {
        &self.level
    }
    fn category(&self) -> Option<&str> {
        self.cat.as_deref()
    }
    fn message(&self) -> &str {
        &self.msg
    }
    fn extra(&self) -> &[String] {
        &self.extra
    }
}

struct Pattern {
    id: String,
    template: String,
    level: String,
    label: Option<String>,
    count: f64,
}

impl s::Pattern for Pattern {
    fn id(&self) -> &str {
        &self.id
    }
    fn template(&self) -> &str {
        &self.template
    }
    fn level(&self) -> &str {
        &self.level
    }
    fn label(&self) -> Option<&str> {
        self.label.as_deref()
    }
    fn count(&self) -> f64 {
        self.count
    }
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn texts(v: Option<&Value>) -> Vec<String> {
    v.map_or_else(Vec::new, |v| items(v).iter().map(|t| t.as_str().expect("text").to_string()).collect())
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn numbers(range: impl IntoIterator<Item = usize>) -> Value {
    Value::Arr(range.into_iter().map(|n| Value::number(n as f64)).collect())
}

fn strings<'a>(list: impl IntoIterator<Item = &'a str>) -> Value {
    Value::Arr(list.into_iter().map(|t| Value::Str(t.to_string())).collect())
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn patterns(v: &Value) -> Vec<Pattern> {
    items(v.get("patterns").expect("patterns"))
        .iter()
        .map(|p| Pattern {
            id: text(p, "id").expect("id"),
            template: text(p, "template").expect("template"),
            level: text(p, "level").expect("level"),
            label: text(p, "label"),
            count: num(p, "count").expect("count"),
        })
        .collect()
}

#[test]
fn the_log_search_matches_the_typescript() {
    let cases: Vec<_> = golden::cases("log-search").into_iter().collect();
    let entries: Vec<Entry> = cases
        .iter()
        .find(|(_, c)| text(c, "fn").as_deref() == Some("entries"))
        .map(|(_, c)| items(c.get("out").expect("out")))
        .expect("entries")
        .iter()
        .map(|e| Entry {
            time: num(e, "t"),
            level: text(e, "level").expect("level"),
            cat: text(e, "cat"),
            msg: text(e, "msg").expect("msg"),
            extra: texts(e.get("extra")),
        })
        .collect();
    let (mut checked, mut patterns_run, mut left) = (0, 0, Vec::new());
    for (written, case) in &cases {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match text(case, "fn").expect("fn").as_str() {
            "const" => numbers([s::MAX_HITS, s::DEFAULT_HITS, s::MAX_CONTEXT, s::MAX_PATTERN_CHARS, s::LOG_ALERT_EVERY_MS as usize, s::LOG_ALERT_KEEP]),
            "entries" => continue,
            "match" => {
                let q = text(input, "q").expect("q");
                let regex = input.get("regex") == Some(&Value::Bool(true));
                match s::make_matcher(&q, regex) {
                    Ok(test) => {
                        patterns_run += usize::from(regex);
                        let found = texts(input.get("texts")).iter().map(|t| Value::Bool(test.matches(t))).collect();
                        object(vec![("ok", Value::Arr(found))])
                    }
                    Err(refusal) => match refusal.message() {
                        Some(message) => object(vec![("error", Value::Str(message))]),
                        None => {
                            left.push(q);
                            continue;
                        }
                    },
                }
            }
            "search" => {
                let query = input.get("query").expect("query");
                let levels = texts(query.get("levels"));
                let cats = texts(query.get("cats"));
                let levels: Vec<&str> = levels.iter().map(String::as_str).collect();
                let cats: Vec<&str> = cats.iter().map(String::as_str).collect();
                let q = text(query, "q");
                let asked = s::Query {
                    q: q.as_deref(),
                    regex: query.get("regex") == Some(&Value::Bool(true)),
                    levels: &levels,
                    cats: &cats,
                    since: num(query, "since"),
                    until: num(query, "until"),
                    context: num(query, "context"),
                    limit: num(query, "limit"),
                };
                let found = s::search_entries(&entries, &asked).expect("searched");
                let hits = found.hits.into_iter().map(|h| Value::Arr(vec![Value::number(h.at as f64), numbers(h.before), numbers(h.after)])).collect();
                object(vec![("hits", Value::Arr(hits)), ("matched", Value::number(found.matched as f64)), ("truncated", Value::Bool(found.truncated))])
            }
            "fresh" => {
                let patterns = patterns(input);
                let told = input.get("told").filter(|t| **t != Value::Null).map(|t| texts(Some(t)));
                let (fresh, keep) = s::fresh_error_patterns(&patterns, told.as_deref());
                object(vec![("fresh", strings(fresh.iter().map(|p| p.id.as_str()))), ("told", strings(keep.iter().map(String::as_str)))])
            }
            "note" => {
                let patterns = patterns(input);
                let fresh: Vec<&Pattern> = patterns.iter().collect();
                let note = s::log_alert_note(&fresh, text(input, "lang").as_deref() == Some("he")).expect("checked");
                object(vec![("title", Value::Str(note.title)), ("body", Value::Str(note.body)), ("path", Value::Str(note.path.to_string()))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, want, "{written}");
        checked += 1;
    }
    assert!(checked > 150 && patterns_run > 45, "{checked} cases, {patterns_run} patterns");
    // Declined: broken in JavaScript, or outside the part both engines read the same way.
    let declined = ["a{1001}", "(?=a)", "(a)\\1", "[]", "[^]", "a{", "a**", "(", "a)", "é", "Σ", "\\q", "\\x41", "\\u0041", "[\\w]"];
    assert_eq!(left, declined);
}
