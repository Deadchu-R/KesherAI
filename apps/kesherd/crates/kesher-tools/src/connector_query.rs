//! The check of a connector question before it reaches the desk (`parseConnectorQuery` of
//! `packages/shared/src/hub-connector.ts`), for the operations the connector's own tools send. The other operations
//! (approvals, jobs, batch claims, the tool bridge) are not ported: they are refused here. Change it with the TypeScript.

use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::one_list_inputs::TASK_CATEGORIES;
use kesher_core::tasks::state::clean_built_note;
use kesher_core::tasks::task_file::category_from_title;

const KINDS: [&str; 5] = ["research", "deep-research", "design", "code", "task"];
const ACTIONS: [&str; 7] = ["run", "queue", "unqueue", "stop", "assign", "done", "model"];
const EXECUTORS: [&str; 11] = ["auto", "antigravity", "local", "opus", "gemini", "opencode", "ghostcli", "gemini-code", "codex", "claude", "claude-code"];
const CODE_EXECUTORS: [&str; 9] = ["auto", "antigravity", "local", "opencode", "ghostcli", "gemini-code", "claude", "claude-code", "codex"];
const ASSIGN: [&str; 9] = ["claude", "antigravity", "gemini", "claude-code", "opencode", "ghostcli", "gemini-code", "codex", "local"];
const GOAL_CHARS: usize = 6000;
/// The longest question of `kesher_ask`.
pub const ASK_PROMPT_CHARS: usize = 8000;
/// The longest instructions of `kesher_ask`.
pub const ASK_SYSTEM_CHARS: usize = 2000;
/// The most tokens `kesher_ask` may answer with.
pub const ASK_MAX_TOKENS: f64 = 2000.0;
/// The most hours of `kesher_quick_large`.
pub const QUICK_LARGE_MAX_HOURS: f64 = 12.0;

fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Num(_) => v.as_f64().filter(|n| n.is_finite()),
        _ => None,
    }
}

fn whole(v: &Value, from: f64, to: f64) -> bool {
    number(v).is_some_and(|n| n.fract() == 0.0 && n >= from && n <= to)
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn id(v: Option<&Value>) -> Option<&str> {
    v?.as_str().filter(|s| (1..=64).contains(&s.len()) && s.bytes().all(|b| is_word(b) || b == b'-'))
}

/// `^[a-z][…]{min,max}$` with lower-case letters and the given extra bytes.
fn lower_name(s: &str, min: usize, max: usize, extra: &[u8]) -> bool {
    let b = s.as_bytes();
    (min..=max).contains(&b.len()) && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || extra.contains(c))
}

/// Whether a text is a model's name as `kesher_ask` takes it.
pub fn ask_model(s: &str) -> bool {
    (1..=120).contains(&s.len()) && s.bytes().all(|b| is_word(b) || b".:/@-".contains(&b))
}

/// Whether a text names where `kesher_ask` may run.
pub fn ask_prefer(s: &str) -> bool {
    lower_name(s, 2, 40, b"0123456789-")
}

fn action_model(s: &str) -> bool {
    s.len() <= 80 && s.bytes().all(|b| is_word(b) || b".:/@-".contains(&b))
}

/// Whether a text is a clock time, "HH:MM".
pub fn clock_time(s: &str) -> bool {
    let Some((h, m)) = s.split_once(':') else { return false };
    let digits = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
    (1..=2).contains(&h.len()) && m.len() == 2 && digits(h) && digits(m) && h.parse::<u8>().is_ok_and(|h| h < 24) && m.as_bytes()[0] < b'6'
}

/// A string with its control characters turned to one space per run, cut.
fn line(v: Option<&Value>, max: usize) -> String {
    let mut out = String::new();
    let mut run = false;
    for c in v.and_then(Value::as_str).unwrap_or_default().chars() {
        if !c.is_control() {
            out.push(c);
        } else if !run {
            out.push(' ');
        }
        run = c.is_control();
    }
    js::head(&out, max).to_string()
}

/// Control characters other than a new line and a tab become spaces.
fn paragraphs(text: &str) -> String {
    text.chars().map(|c| if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c }).collect()
}

/// Whether a path of a code task stays inside the project.
pub fn valid_code_path(p: &str) -> bool {
    let shaped = (1..=120).contains(&p.len()) && p.bytes().all(|b| is_word(b) || b"@+.*/-".contains(&b));
    // A drive letter has a colon, which the shape above already refuses.
    shaped && !p.starts_with('/') && !p.split('/').any(|s| s == ".." || s == "." || s.is_empty() || s.eq_ignore_ascii_case(".git"))
}

/// Why the arguments of a code task are refused (`codeArgsFault`).
pub fn code_args_fault(paths: Option<&Value>, check: Option<&Value>, max_files: Option<&Value>, risk: Option<&Value>) -> Option<String> {
    if let Some(paths) = paths {
        let Value::Arr(list) = paths else { return Some("paths must be a list of at most 20 relative paths.".into()) };
        if list.len() > 20 {
            return Some("paths must be a list of at most 20 relative paths.".into());
        }
        if let Some(bad) = list.iter().find(|p| !p.as_str().is_some_and(valid_code_path)) {
            let shown = crate::connector_text::text(bad);
            return Some(format!("The path \"{}\" is not allowed: use relative paths or globs (letters, digits, . _ - @ + * /), with no \"..\", no absolute path and no .git.", js::head(&shown, 60)));
        }
    }
    if check.is_some_and(|c| !c.as_str().is_some_and(|c| !c.chars().any(|x| x.is_control() || "`$<>".contains(x)))) {
        return Some("check must be one line (a test command or a done-when sentence) with no backtick, $, < or >.".into());
    }
    if max_files.is_some_and(|m| !whole(m, 1.0, 60.0)) {
        return Some("max_files must be a whole number from 1 to 60.".into());
    }
    if risk.is_some_and(|r| !matches!(r.as_str(), Some("low" | "normal" | "high"))) {
        return Some("risk must be low, normal or high.".into());
    }
    None
}

fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn rank(category: &str) -> usize {
    TASK_CATEGORIES.iter().position(|c| *c == category).unwrap_or(TASK_CATEGORIES.len())
}

/// `parseCategorySet`: the categories a list or a line of words names, once each, in their order.
fn category_set(x: Option<&Value>) -> Vec<&'static str> {
    let words: Vec<String> = match x {
        Some(Value::Arr(list)) => list.iter().map(crate::connector_text::text).collect(),
        Some(Value::Str(s)) => js::head(s, 200).split(|c| js_space(c) || c == ',' || c == '+').map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let mut ids: Vec<&'static str> = words
        .iter()
        .filter_map(|w| {
            let w = js::trim(w).to_lowercase();
            TASK_CATEGORIES.iter().copied().find(|c| *c == w).or_else(|| category_from_title(&format!("{w}:")))
        })
        .collect();
    ids.sort_by_key(|c| rank(c));
    ids.dedup();
    ids
}

/// The design tools' pick of items (`parseBatchRequest`); `None` when it is refused.
fn batch_pick(q: &Value) -> Option<Vec<(&'static str, Value)>> {
    const BATCH_KINDS: [&str; 4] = ["design", "research", "deep", "code"];
    let mut out = Vec::new();
    let scope = match q.get("scope") {
        None => None,
        Some(v) => Some(v.as_str().filter(|s| ["all", "waiting", "category"].contains(s))?),
    };
    out.extend(scope.map(|s| ("scope", Value::text(s))));
    let category = q.get("category").and_then(Value::as_str).map(|c| js::head(js::trim(c), 16)).filter(|c| !c.is_empty());
    if scope == Some("category") && category.is_none() {
        return None;
    }
    out.extend(category.map(|c| ("category", Value::text(c))));
    let unique = |list: &[Value]| list.iter().enumerate().filter(|(i, v)| !list[..*i].contains(v)).map(|(_, v)| v.clone()).collect::<Vec<_>>();
    if let Some(kinds) = q.get("kinds") {
        let Value::Arr(list) = kinds else { return None };
        if list.iter().any(|k| !k.as_str().is_some_and(|k| BATCH_KINDS.contains(&k))) {
            return None;
        }
        if !list.is_empty() {
            out.push(("kinds", Value::Arr(unique(list))));
        }
    }
    if let Some(ids) = q.get("ids") {
        let Value::Arr(list) = ids else { return None };
        let key = |i: &Value| i.as_str().and_then(|i| i.split_once(':')).is_some_and(|(k, n)| BATCH_KINDS.contains(&k) && id(Some(&Value::text(n))).is_some());
        if list.len() > 200 || !list.iter().all(key) {
            return None;
        }
        out.push(("ids", Value::Arr(unique(list))));
    }
    Some(out)
}

/// The checked query, with only what the desk takes, in the TypeScript's key order; `None` when it is not allowed.
pub fn parse_connector_query(q: &Value) -> Option<Value> {
    let query_id = id(q.get("queryId"))?;
    let op = q.get("op")?.as_str()?;
    let mut out: Vec<(&str, Value)> = vec![("queryId", Value::text(query_id)), ("op", Value::text(op))];
    let at = q.get("at").and_then(number).filter(|n| *n >= 0.0).map(f64::floor).filter(|n| *n != 0.0);
    out.extend(at.map(|n| ("at", Value::number(n))));
    let str_of = |key: &str| q.get(key).and_then(Value::as_str);
    let yes = |key: &str| q.get(key) == Some(&Value::Bool(true));
    let task_id = id(q.get("taskId"));
    match op {
        "tasks" => {
            out.push(("filter", Value::text(str_of("filter").filter(|f| ["open", "running", "ended", "all"].contains(f)).unwrap_or("all"))));
            out.extend(str_of("executor").filter(|e| lower_name(e, 1, 24, b"-")).map(|e| ("executor", Value::text(e))));
            let kind = q.get("taskKind").filter(|v| **v != Value::Null).or_else(|| q.get("kind"));
            out.extend(kind.and_then(Value::as_str).filter(|k| KINDS.contains(k)).map(|k| ("taskKind", Value::text(k))));
            out.extend(q.get("page").filter(|p| whole(p, 2.0, 100.0)).map(|p| ("page", p.clone())));
            let mut categories: Vec<Value> = category_set(q.get("categories")).into_iter().map(Value::text).collect();
            let said = q.get("categories").filter(|v| **v != Value::Null).map(crate::connector_text::text).unwrap_or_default().to_lowercase();
            if said.split(|c| js_space(c) || c == ',' || c == '+').any(|w| w == "other") {
                categories.push(Value::text("other"));
            }
            if !categories.is_empty() {
                out.push(("categories", Value::Arr(categories)));
            }
            let deadline = line(q.get("deadline"), 100);
            out.extend(Some(js::trim(&deadline)).filter(|d| !d.is_empty()).map(|d| ("deadline", Value::text(d))));
        }
        "task" => out.push(("taskId", Value::text(task_id?))),
        "quotas" | "agents" | "night" | "update" => {}
        "add" => {
            let title = line(q.get("title"), 200);
            let title = js::trim(&title);
            let goal = paragraphs(str_of("goal").unwrap_or_default());
            let goal = js::trim(js::head(&goal, GOAL_CHARS));
            if title.is_empty() {
                return None;
            }
            out.push(("title", Value::text(title)));
            out.push(("goal", Value::text(if goal.is_empty() { title } else { goal })));
            let code = str_of("kind") == Some("code");
            if code && code_args_fault(q.get("paths"), q.get("check"), q.get("maxFiles"), q.get("risk")).is_some() {
                return None;
            }
            let allowed: &[&str] = if code { &CODE_EXECUTORS } else { &EXECUTORS };
            let found = str_of("executor").filter(|e| allowed.contains(e)).unwrap_or("auto");
            out.push(("executor", Value::text(if found == "claude-code" { "claude" } else { found })));
            if code {
                out.push(("kind", Value::text("code")));
                let check = str_of("check").map_or("", |c| js::head(js::trim(c), 300));
                out.extend(Some(check).filter(|c| !c.is_empty()).map(|c| ("check", Value::text(c))));
                if let Some(Value::Arr(paths)) = q.get("paths") {
                    let unique: Vec<Value> = paths.iter().enumerate().filter(|(i, p)| !paths[..*i].contains(p)).map(|(_, p)| p.clone()).collect();
                    if !unique.is_empty() {
                        out.push(("paths", Value::Arr(unique)));
                    }
                }
                out.extend(q.get("maxFiles").filter(|v| number(v).is_some()).map(|v| ("maxFiles", v.clone())));
                out.extend(q.get("risk").map(|v| ("risk", v.clone())));
            } else if str_of("kind") == Some("design") {
                out.push(("kind", Value::text("design")));
            }
            if yes("urgent") {
                out.push(("urgent", Value::Bool(true)));
            }
        }
        "research" => {
            let title = line(q.get("title"), 200);
            let title = js::trim(&title);
            let note = paragraphs(str_of("goal").unwrap_or_default());
            let note = js::trim(js::head(&note, 1500));
            if title.is_empty() {
                return None;
            }
            out.push(("title", Value::text(title)));
            if !note.is_empty() {
                out.push(("goal", Value::text(note)));
            }
            if yes("deep") {
                out.push(("deep", Value::Bool(true)));
            }
        }
        "research-move" => {
            let Some(Value::Bool(deep)) = q.get("deep") else { return None };
            out.push(("taskId", Value::text(task_id?)));
            out.push(("deep", Value::Bool(*deep)));
        }
        "cancel" => {
            out.push(("taskId", Value::text(task_id?)));
            if yes("confirm") {
                out.push(("confirm", Value::Bool(true)));
            }
        }
        "batch-items" | "batch-plan" => out.extend(batch_pick(q)?),
        "action" => {
            let action = str_of("action").filter(|a| ACTIONS.contains(a))?;
            out.push(("taskId", Value::text(task_id?)));
            out.push(("action", Value::text(action)));
            match action {
                "done" => out.extend(str_of("note").and_then(clean_built_note).map(|n| ("note", Value::Str(n)))),
                "model" => out.push(("model", Value::text(str_of("model").filter(|m| action_model(m))?))),
                "assign" => {
                    out.push(("to", Value::text(str_of("to").filter(|t| ASSIGN.contains(t))?)));
                    if yes("confirm") {
                        out.push(("confirm", Value::Bool(true)));
                    }
                }
                _ => {}
            }
        }
        "ask" => {
            let keep = |key: &str, max: usize| match str_of(key) {
                None => Some(String::new()),
                Some(v) if js::len(v) > max => None,
                Some(v) => Some(js::trim(&paragraphs(v)).to_string()),
            };
            let prompt = keep("prompt", ASK_PROMPT_CHARS).filter(|p| !p.is_empty())?;
            let system = keep("system", ASK_SYSTEM_CHARS)?;
            out.push(("prompt", Value::Str(prompt)));
            if !system.is_empty() {
                out.push(("system", Value::Str(system)));
            }
            let tokens = q.get("maxTokens").and_then(number).map(f64::floor).filter(|n| *n >= 1.0);
            out.extend(tokens.map(|n| ("maxTokens", Value::number(n.min(ASK_MAX_TOKENS)))));
            let prefer = match q.get("prefer") {
                None => "phone",
                Some(v) => v.as_str().filter(|p| ask_prefer(p)).unwrap_or("auto"),
            };
            out.push(("prefer", Value::text(prefer)));
            out.extend(str_of("model").filter(|m| ask_model(m)).map(|m| ("model", Value::text(m))));
        }
        "quick-large" => {
            let action = str_of("largeAction").filter(|a| *a == "on" || *a == "off").unwrap_or("status");
            out.push(("largeAction", Value::text(action)));
            if action == "on" {
                let until = str_of("largeUntil").map(js::trim).filter(|u| clock_time(u));
                let hours = q.get("largeHours").filter(|h| number(h).is_some_and(|n| n > 0.0 && n <= QUICK_LARGE_MAX_HOURS));
                match (until, hours) {
                    (Some(u), None) => out.push(("largeUntil", Value::text(u))),
                    (None, Some(h)) => out.push(("largeHours", h.clone())),
                    _ => return None,
                }
            }
        }
        "usage-stop" => {
            for key in ["fiveHourMax", "weekMax"] {
                if let Some(v) = q.get(key) {
                    if !whole(v, 10.0, 100.0) {
                        return None;
                    }
                    out.push((key, v.clone()));
                }
            }
        }
        "update-act" => {
            let action = str_of("updateAction").filter(|a| *a == "when-free" || *a == "now")?;
            out.push(("updateAction", Value::text(action)));
            if yes("confirm") {
                out.push(("confirm", Value::Bool(true)));
            }
        }
        _ => return None,
    }
    Some(Value::Obj(out.into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
}
