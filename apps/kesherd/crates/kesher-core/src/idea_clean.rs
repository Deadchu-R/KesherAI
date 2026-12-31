//! The model's ideas, cleaned (`cleanIdeas` in `packages/shared/src/ideas.ts`, `jsonIn` in
//! `packages/shared/src/study.ts`). Nothing calls it yet.

use crate::config_keep::parse_as_javascript;
use crate::idea_edit::{head, js_space};
use crate::js_coerce;
use kesher_base::json::Value;
use std::collections::HashMap;

/// The inside of the first code fence (```` ``` ```` with an optional `json`), when it is closed.
fn fenced(text: &str) -> Option<&str> {
    let rest = &text[text.find("```")? + 3..];
    let rest = rest.strip_prefix("json").unwrap_or(rest).trim_start_matches(js_space);
    Some(&rest[..rest.find("```")?])
}

/// A plain quote between two Hebrew letters is the gershayim sign.
fn gershayim(body: &str) -> String {
    let hebrew = |c: Option<char>| c.is_some_and(|c| ('\u{5d0}'..='\u{5ea}').contains(&c));
    let mut before = None;
    let mut chars = body.chars().peekable();
    let mut out = String::with_capacity(body.len());
    while let Some(c) = chars.next() {
        let inside = c == '"' && hebrew(before) && hebrew(chars.peek().copied());
        out.push(if inside { '\u{5f4}' } else { c });
        before = Some(c);
    }
    out
}

/// The first JSON array or object in a model's answer.
pub fn json_in(text: &str) -> Option<Value> {
    for src in [fenced(text), Some(text)].into_iter().flatten() {
        let Some(start) = src.find(['[', '{']) else {
            continue;
        };
        let close = if src[start..].starts_with('[') { ']' } else { '}' };
        let Some(end) = src.rfind(close).filter(|&end| end > start) else {
            continue;
        };
        let body = &src[start..=end];
        if let Some(v) = parse_as_javascript(body).or_else(|| parse_as_javascript(&gershayim(body))) {
            return Some(v);
        }
    }
    None
}

fn one_line(v: Option<&Value>, units: usize) -> String {
    let text = v.and_then(Value::as_str).unwrap_or("");
    let words: Vec<&str> = text.split(js_space).filter(|w| !w.is_empty()).collect();
    head(&words.join(" "), units)
}

/// Text folded for matching a quote: no Hebrew points or quote marks, one space, lower case.
fn fold(text: &str) -> String {
    let kept: String = text
        .chars()
        .filter(|c| !('\u{591}'..='\u{5c7}').contains(c) && !"\"'“”„׳״".contains(*c))
        .collect();
    let words: Vec<&str> = kept.split(js_space).filter(|w| !w.is_empty()).collect();
    words.join(" ").to_lowercase()
}

/// The model's ideas, checked: title and prompt required, a known verdict, project names only from `projects`, at
/// most 60. A quote is kept only when `transcript` is missing or really holds it.
pub fn clean_ideas(
    raw: &Value,
    projects: &[&str],
    id: &dyn Fn(usize) -> String,
    transcript: Option<&str>,
) -> Vec<Value> {
    let said = transcript.map(fold);
    let Value::Arr(items) = raw else {
        return Vec::new();
    };
    let known: HashMap<String, &str> = projects.iter().map(|p| (p.to_lowercase(), *p)).collect();
    let mut out = Vec::new();
    for o in items.iter().take(60) {
        let title = one_line(o.get("title"), 120);
        let prompt = o.get("prompt").and_then(Value::as_str).unwrap_or("");
        let prompt = head(prompt.trim_matches(js_space), 4000);
        if title.is_empty() || prompt.is_empty() {
            continue;
        }
        let exact = |key: &str, allowed: &[&'static str], or: &'static str| {
            let v = o.get(key).and_then(Value::as_str);
            allowed.iter().find(|a| Some(**a) == v).copied().unwrap_or(or)
        };
        let mut found: Vec<&str> = Vec::new();
        if let Some(Value::Arr(named)) = o.get("projects") {
            for p in named {
                let name = js_coerce::string(p).trim_matches(js_space).to_lowercase();
                if let Some(&p) = known.get(&name) {
                    if !p.is_empty() && !found.contains(&p) {
                        found.push(p);
                    }
                }
            }
        }
        found.truncate(5);
        let quote = one_line(o.get("quote"), 600);
        let quote = quote
            .trim_start_matches(['"', '“', '„', '\''])
            .trim_end_matches(['"', '”', '\''])
            .trim_matches(js_space);
        let quoted = !quote.is_empty() && said.as_ref().is_none_or(|s| s.contains(&fold(quote)));
        let next = one_line(o.get("next"), 300);
        let category = one_line(o.get("category"), 40);

        let mut idea: Vec<(String, Value)> = Vec::new();
        let mut put = |key: &str, value: Value| idea.push((key.to_string(), value));
        put("id", Value::Str(id(out.len())));
        put("title", Value::Str(title));
        put("prompt", Value::Str(prompt));
        put("kind", Value::Str(exact("kind", &["idea", "task", "question"], "idea").into()));
        if quoted {
            put("quote", Value::Str(quote.into()));
        }
        if !next.is_empty() {
            put("next", Value::Str(next));
        }
        put("verdict", Value::Str(exact("verdict", &["good", "weak"], "maybe").into()));
        put("why", Value::Str(one_line(o.get("why"), 300)));
        put("projects", Value::Arr(found.into_iter().map(|p| Value::Str(p.into())).collect()));
        put("audience", Value::Str(one_line(o.get("audience"), 120)));
        if !category.is_empty() {
            put("category", Value::Str(category));
        }
        if o.get("inferred") == Some(&Value::Bool(true)) {
            put("inferred", Value::Bool(true));
        }
        put("tried", Value::Str("no".into()));
        out.push(Value::Obj(idea));
    }
    out
}
