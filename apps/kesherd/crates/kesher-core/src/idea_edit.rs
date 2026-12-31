//! Edit, merge and split of one session's ideas (`packages/shared/src/ideas.ts`: `editIdea`, `mergeIdeas`,
//! `splitIdea`). An idea is a JSON object, so fields this file does not know are kept. Nothing calls it yet.

use kesher_base::json::Value;

/// White space as JavaScript's `\s` and `trim` see it.
pub fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `slice(0, units)` in UTF-16 units. JavaScript may keep half of a surrogate pair at the cut; here it is dropped.
pub fn head(text: &str, units: usize) -> String {
    let mut used = 0;
    text.chars()
        .take_while(|c| {
            used += c.len_utf16();
            used <= units
        })
        .collect()
}

fn one_line(text: &str, units: usize) -> String {
    let words: Vec<&str> = text.split(js_space).filter(|w| !w.is_empty()).collect();
    head(&words.join(" "), units)
}

fn set(pairs: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match pairs.iter_mut().find(|(k, _)| k == key) {
        Some(pair) => pair.1 = value,
        None => pairs.push((key.to_string(), value)),
    }
}

/// A member's text, or "" when it is missing or not text.
pub fn field<'a>(idea: &'a Value, key: &str) -> &'a str {
    idea.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A member that is a list, or nothing.
pub fn list<'a>(idea: &'a Value, key: &str) -> &'a [Value] {
    match idea.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// An idea with her edits (`e`: the request body, any shape). A real change sets `kept`.
pub fn edit_idea(idea: &Value, e: &Value) -> Value {
    let Value::Obj(before) = idea else {
        return idea.clone();
    };
    let mut out = before.clone();
    let title = one_line(field(e, "title"), 120);
    if !title.is_empty() {
        set(&mut out, "title", Value::text(title));
    }
    let prompt = field(e, "prompt").trim_matches(js_space);
    if !prompt.is_empty() {
        set(&mut out, "prompt", Value::text(head(prompt, 4000)));
    }
    let kind = field(e, "kind");
    if matches!(kind, "idea" | "task" | "question") {
        set(&mut out, "kind", Value::text(kind));
    }
    let verdict = field(e, "verdict");
    if matches!(verdict, "good" | "maybe" | "weak") {
        set(&mut out, "verdict", Value::text(verdict));
    }
    for (key, max) in [("quote", 600), ("next", 300)] {
        let Some(text) = e.get(key).and_then(Value::as_str) else {
            continue;
        };
        let value = one_line(text, max);
        if value.is_empty() {
            out.retain(|(k, _)| k != key);
        } else {
            set(&mut out, key, Value::text(value));
        }
    }
    if out != *before {
        set(&mut out, "kept", Value::Bool(true));
    }
    Value::Obj(out)
}

fn unique(values: impl Iterator<Item = Value>) -> Vec<Value> {
    let mut seen: Vec<Value> = Vec::new();
    for value in values {
        if !seen.contains(&value) {
            seen.push(value);
        }
    }
    seen
}

fn joined(parts: &[&Value], key: &str, between: &str, units: usize) -> String {
    let texts: Vec<&str> = parts.iter().map(|p| field(p, key)).collect();
    head(&texts.join(between), units)
}

fn filled<'a>(parts: &[&'a Value], key: &str) -> Vec<&'a str> {
    parts
        .iter()
        .map(|p| field(p, key))
        .filter(|t| !t.is_empty())
        .collect()
}

/// Ideas joined into one (`id`), in the place of the first. `None` when fewer than two of `ids` exist.
pub fn merge_ideas(ideas: &[Value], ids: &[&str], id: &str) -> Option<Vec<Value>> {
    let wanted = |i: &Value| ids.contains(&field(i, "id"));
    let parts: Vec<&Value> = ideas.iter().filter(|i| wanted(i)).collect();
    if parts.len() < 2 {
        return None;
    }
    let first = parts[0];
    let kind_of = |p: &Value| {
        p.get("kind")
            .and_then(Value::as_str)
            .unwrap_or("idea")
            .to_string()
    };
    let same_kind = parts.iter().all(|p| kind_of(p) == kind_of(first));
    let kind = if same_kind {
        kind_of(first)
    } else {
        "idea".to_string()
    };
    let rank = |v: &&str| match *v {
        "good" => 0,
        "maybe" => 1,
        _ => 2,
    };
    let verdict = parts
        .iter()
        .map(|p| field(p, "verdict"))
        .min_by_key(rank)
        .unwrap_or("");
    let quotes = filled(&parts, "quote");
    let projects = unique(
        parts
            .iter()
            .flat_map(|p| list(p, "projects").iter().cloned()),
    );
    let audience = unique(filled(&parts, "audience").into_iter().map(Value::text));
    let audience: Vec<&str> = audience.iter().filter_map(Value::as_str).collect();
    let tried = parts.iter().any(|p| field(p, "tried") == "yes");

    let mut out: Vec<(String, Value)> = Vec::new();
    let mut put = |key: &str, value: Value| out.push((key.to_string(), value));
    put("id", Value::text(id));
    put("title", Value::text(joined(&parts, "title", " + ", 120)));
    put(
        "prompt",
        Value::text(joined(&parts, "prompt", "\n\n", 4000)),
    );
    put("kind", Value::text(kind));
    if !quotes.is_empty() {
        put("quote", Value::text(head(&quotes.join(" … "), 600)));
    }
    if let Some(next) = filled(&parts, "next").first() {
        put("next", Value::text(*next));
    }
    put("verdict", Value::text(verdict));
    put(
        "why",
        Value::text(head(&filled(&parts, "why").join(" "), 300)),
    );
    put(
        "projects",
        Value::Arr(projects.into_iter().take(5).collect()),
    );
    put("audience", Value::text(head(&audience.join(", "), 120)));
    if !field(first, "category").is_empty() {
        put("category", Value::text(field(first, "category")));
    }
    put("tried", Value::text(if tried { "yes" } else { "no" }));
    if parts.iter().any(|p| !list(p, "triedIn").is_empty()) {
        let chats = parts
            .iter()
            .flat_map(|p| list(p, "triedIn").iter().cloned());
        put("triedIn", Value::Arr(chats.take(6).collect()));
    }
    let notes = filled(&parts, "triedNote");
    if !notes.is_empty() {
        put("triedNote", Value::text(head(&notes.join(" "), 300)));
    }

    let merged = Value::Obj(out);
    let first_id = field(first, "id");
    Some(
        ideas
            .iter()
            .filter_map(|i| {
                if field(i, "id") == first_id {
                    Some(merged.clone())
                } else {
                    (!wanted(i)).then(|| i.clone())
                }
            })
            .collect(),
    )
}

/// The idea `id` replaced by its parts (at least two, at most twelve). `None` when it cannot be.
pub fn split_idea(ideas: &[Value], id: &str, parts: &[Value]) -> Option<Vec<Value>> {
    let at = ideas.iter().position(|i| field(i, "id") == id)?;
    if parts.len() < 2 {
        return None;
    }
    let old = &ideas[at];
    let filled_parts = parts.iter().take(12).map(|part| {
        let Value::Obj(pairs) = part else {
            return part.clone();
        };
        let mut pairs = pairs.clone();
        if list(part, "projects").is_empty() {
            if let Some(projects) = old.get("projects") {
                set(&mut pairs, "projects", projects.clone());
            }
        }
        match old.get("tried") {
            Some(tried) => set(&mut pairs, "tried", tried.clone()),
            None => pairs.retain(|(k, _)| k != "tried"),
        }
        if !field(old, "triedNote").is_empty() {
            set(
                &mut pairs,
                "triedNote",
                Value::text(field(old, "triedNote")),
            );
        }
        if let Some(chats @ Value::Arr(_)) = old.get("triedIn") {
            set(&mut pairs, "triedIn", chats.clone());
        }
        Value::Obj(pairs)
    });
    let mut out: Vec<Value> = ideas[..at].to_vec();
    out.extend(filled_parts);
    out.extend_from_slice(&ideas[at + 1..]);
    Some(out)
}
