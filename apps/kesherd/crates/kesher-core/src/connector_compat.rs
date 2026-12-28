//! `connector-compat.ts`: "does it work here?" for plugins, `.mcpb` extensions and connectors. Pure: it reads the states
//! the stores report, as JSON of the TypeScript's shapes. Names are ordered by `agent_files::name_order` (the app's
//! `localeCompare` for ASCII). Nothing calls it yet (CX1.4).

use crate::agent_files::name_order;
use crate::json::Value;
use kesher_base::js;

/// The most items of one kind in a report.
const MAX_ITEMS: usize = 200;

/// The verdict, worst first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Verdict {
    /// Nothing works.
    Not,
    /// Only part of it.
    Partly,
    /// It does what it does on Claude.
    Works,
}

impl Verdict {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        match self {
            Verdict::Not => "not",
            Verdict::Partly => "partly",
            Verdict::Works => "works",
        }
    }
}

/// One reason.
#[derive(Debug, Clone)]
pub struct Reason {
    /// The code the interface words.
    pub code: &'static str,
    /// Whether it lowers the verdict (`limit`) or only informs (`info`).
    pub limit: bool,
    /// A short English detail, never a secret.
    pub detail: Option<String>,
}

/// One checked item.
#[derive(Debug, Clone)]
pub struct Item {
    /// `connector`, `extension` or `plugin`.
    pub kind: &'static str,
    /// The server id, extension id or plugin name.
    pub id: String,
    /// The shown name.
    pub name: String,
    /// The verdict.
    pub verdict: Verdict,
    /// Why.
    pub reasons: Vec<Reason>,
    /// What the owner still has to do.
    pub todo: Vec<&'static str>,
    /// What it brings.
    pub counts: Vec<(&'static str, usize)>,
}

/// The whole answer.
#[derive(Debug, Clone)]
pub struct Report {
    /// Plugins, extensions, connectors; worst first in each.
    pub items: Vec<Item>,
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn reason(code: &'static str, limit: bool, detail: Option<String>) -> Reason {
    Reason { code, limit, detail }
}

impl Item {
    /// The TypeScript's `CompatItem`.
    pub fn to_value(&self) -> Value {
        let reasons = self.reasons.iter().map(|r| {
            let mut m = vec![("code", Value::text(r.code)), ("level", Value::text(if r.limit { "limit" } else { "info" }))];
            if let Some(d) = &r.detail {
                m.push(("detail", Value::text(&**d)));
            }
            object(m)
        });
        object(vec![
            ("kind", Value::text(self.kind)),
            ("id", Value::text(&*self.id)),
            ("name", Value::text(&*self.name)),
            ("verdict", Value::text(self.verdict.as_str())),
            ("reasons", Value::Arr(reasons.collect())),
            ("todo", Value::Arr(self.todo.iter().map(|t| Value::text(*t)).collect())),
            ("counts", object(self.counts.iter().map(|(k, n)| (*k, Value::number(*n as f64))).collect())),
        ])
    }
}

impl Report {
    fn count(&self, verdict: Verdict) -> usize {
        self.items.iter().filter(|i| i.verdict == verdict).count()
    }

    /// The TypeScript's `CompatReport`.
    pub fn to_value(&self) -> Value {
        let n = |v| Value::number(self.count(v) as f64);
        object(vec![
            ("items", Value::Arr(self.items.iter().map(Item::to_value).collect())),
            ("summary", object(vec![("works", n(Verdict::Works)), ("partly", n(Verdict::Partly)), ("not", n(Verdict::Not))])),
        ])
    }
}

fn items<'a>(v: Option<&'a Value>, key: &str) -> &'a [Value] {
    match v.and_then(|v| v.get(key)) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// A string member; `""` when it is missing.
fn text<'a>(v: Option<&'a Value>, key: &str) -> &'a str {
    v.and_then(|v| v.get(key)).and_then(Value::as_str).unwrap_or("")
}

fn truthy(v: Option<&Value>, key: &str) -> bool {
    match v.and_then(|v| v.get(key)) {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

/// An error as one safe line: no newlines, no long tokens that could be a key.
fn one_line(text: &str) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    let spaced = js::one_space(text);
    let token = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let mut out = String::new();
    let mut run = String::new();
    for c in spaced.chars().map(Some).chain([None]) {
        if let Some(c) = c.filter(|c| token(*c)) {
            run.push(c);
            continue;
        }
        out.push_str(if run.len() >= 32 { "…" } else { &run });
        run.clear();
        out.extend(c);
    }
    Some(js::head(&out, 160).to_string())
}

fn verdict_of(reasons: &[Reason], has_nothing: bool) -> Verdict {
    match () {
        () if has_nothing => Verdict::Not,
        () if reasons.iter().any(|r| r.limit) => Verdict::Partly,
        () => Verdict::Works,
    }
}

/// `/^The (\w+) hook is not used by KesherAI/`.
fn dropped_event(warning: &str) -> Option<&str> {
    let rest = warning.strip_prefix("The ")?;
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))?;
    (end > 0 && rest[end..].starts_with(" hook is not used by KesherAI")).then(|| &rest[..end])
}

/// Checks one Claude Code plugin (`PluginInfo`).
pub fn check_plugin(p: &Value) -> Item {
    let p = Some(p);
    let mut reasons = Vec::new();
    let mut todo = Vec::new();
    let add = p.and_then(|p| p.get("adds"));
    let counts: Vec<(&'static str, usize)> = [("skills", "skills"), ("commands", "commands"), ("agents", "agents"), ("servers", "mcp"), ("hooks", "hooks")].map(|(as_, key)| (as_, items(add, key).len())).to_vec();
    let total: usize = counts.iter().map(|c| c.1).sum();
    let warnings: Vec<&str> = items(p, "warnings").iter().filter_map(Value::as_str).collect();
    let hooks = items(add, "hooks");
    let unused_hooks = hooks.iter().filter(|h| !truthy(Some(h), "used")).map(|h| text(Some(h), "event"));
    // The loader drops hooks of events KesherAI does not run and says so in `warnings`; both count.
    let mut unused_events: Vec<&str> = Vec::new();
    for event in unused_hooks.chain(warnings.iter().filter_map(|w| dropped_event(w))) {
        if !unused_events.contains(&event) {
            unused_events.push(event);
        }
    }
    if !unused_events.is_empty() {
        reasons.push(reason("hook-events", true, Some(unused_events.iter().take(6).copied().collect::<Vec<_>>().join(", "))));
    }
    let prompt_hooks = hooks.iter().filter(|h| text(Some(h), "type") == "prompt" && truthy(Some(h), "used")).count();
    if prompt_hooks > 0 {
        reasons.push(reason("prompt-hooks", false, Some(prompt_hooks.to_string())));
    }
    let not_used = |w: &str| w.ends_with("not used by KesherAI") || w.ends_with("not used by KesherAI.");
    let unused: Vec<&str> = warnings
        .iter()
        .filter(|w| not_used(w) && !w.contains("hook is not used"))
        .map(|w| w.strip_suffix('.').unwrap_or(w).strip_suffix(" are not used by KesherAI").unwrap_or(w))
        .collect();
    if !unused.is_empty() {
        reasons.push(reason("unused-parts", true, Some(js::head(&unused.join("; "), 200).to_string())));
    }
    let skipped = warnings.iter().filter(|w| w.contains("skipped") && !w.contains("hook is not used") && !w.contains("prompt hook")).count();
    if skipped > 0 {
        reasons.push(reason("skipped-files", true, Some(skipped.to_string())));
    }
    let dependencies = items(p, "dependencies");
    let wrong: Vec<String> = dependencies.iter().filter(|d| text(Some(d), "state") == "version").map(|d| format!("{} {}", text(Some(d), "name"), text(Some(d), "range"))).collect();
    if !wrong.is_empty() {
        reasons.push(reason("dependency-version", true, Some(js::head(&wrong.join(", "), 160).to_string())));
    }
    let sandbox = text(p.and_then(|p| p.get("sandbox")), "state");
    if sandbox != "none" && sandbox != "on" {
        reasons.push(reason("no-sandbox", false, Some(sandbox.to_string())));
    }
    if !truthy(p, "enabled") {
        todo.push("turn-on");
    }
    if text(p, "hooks") == "needs-approval" {
        todo.push("approve-hooks");
    }
    if text(p, "mcp") == "needs-approval" {
        todo.push("approve-servers");
    }
    if !truthy(p, "ready") {
        todo.push("fill-settings");
    }
    if dependencies.iter().any(|d| matches!(text(Some(d), "state"), "missing" | "disabled")) {
        todo.push("install-dependency");
    }
    if total == 0 {
        reasons.push(reason("empty", true, None));
    }
    let name = text(p, "name").to_string();
    Item { kind: "plugin", id: name.clone(), name, verdict: verdict_of(&reasons, total == 0), reasons, todo, counts }
}

/// Checks one `.mcpb` extension (`ExtensionInfo`).
pub fn check_extension(x: &Value) -> Item {
    let x = Some(x);
    let mut reasons = Vec::new();
    let mut todo = Vec::new();
    let kind = text(x, "type");
    // Node bundles run on the app's own Node; the others need their program here, which is not checked.
    if kind != "node" {
        let python = text(x.and_then(|x| x.get("runtimes")), "python");
        let detail = match kind {
            "python" if !python.is_empty() => format!("python {python}"),
            other => other.to_string(),
        };
        reasons.push(reason("runtime", true, Some(detail)));
    }
    let signature = x.and_then(|x| x.get("signature"));
    match text(signature, "status") {
        "invalid" => reasons.push(reason("signature-invalid", true, one_line(text(signature, "reason")))),
        status @ ("untrusted" | "self-signed") => reasons.push(reason("signature-untrusted", false, Some(status.to_string()))),
        _ => {}
    }
    let sandbox = text(x.and_then(|x| x.get("sandbox")), "state");
    if sandbox != "on" {
        reasons.push(reason("no-sandbox", false, Some(sandbox.to_string())));
    }
    if !truthy(x, "approved") {
        todo.push("approve-extension");
    }
    if !truthy(x, "ready") {
        todo.push("fill-settings");
    }
    let tools = items(x, "tools").len();
    Item { kind: "extension", id: text(x, "id").into(), name: text(x, "displayName").into(), verdict: verdict_of(&reasons, false), reasons, todo, counts: vec![("tools", tools)] }
}

/// Checks one connector of the MCP list, with its live `status`.
pub fn check_connector(c: &Value) -> Item {
    let c = Some(c);
    let mut reasons = Vec::new();
    let mut todo = Vec::new();
    let status = c.and_then(|c| c.get("status"));
    let state = text(status, "state");
    // Off, waiting for a sign-in and failing all mean "does nothing now"; only the reason differs.
    let off = !truthy(c, "enabled") || state == "off";
    let down = off || state == "needs-sign-in" || state == "error";
    let needs_scope = truthy(status, "needsScope");
    let tools = items(status, "tools").len();
    if off {
        reasons.push(reason("off", false, None));
        todo.push("turn-on");
    } else if state == "needs-sign-in" {
        todo.push(if needs_scope { "more-access" } else { "sign-in" });
    } else if state == "error" {
        reasons.push(reason("connect-error", true, one_line(text(status, "error"))));
    } else if state == "ready" && tools == 0 && !truthy(status, "asleep") {
        reasons.push(reason("no-tools", true, None));
    }
    if needs_scope && !todo.contains(&"more-access") {
        todo.push("more-access");
    }
    Item { kind: "connector", id: text(c, "id").into(), name: text(c, "name").into(), verdict: verdict_of(&reasons, down), reasons, todo, counts: vec![("tools", tools)] }
}

/// The whole report. A server of an extension or plugin (`managed`) is judged with its owner.
pub fn check_compat(plugins: &[Value], extensions: &[Value], connectors: &[Value]) -> Report {
    let group = |list: &[&Value], check: fn(&Value) -> Item| {
        let mut out: Vec<Item> = list.iter().take(MAX_ITEMS).map(|v| check(v)).collect();
        out.sort_by(|a, b| a.verdict.cmp(&b.verdict).then_with(|| name_order(&a.name, &b.name)));
        out
    };
    let all = |list: &[Value], check| group(&list.iter().collect::<Vec<_>>(), check);
    let own: Vec<&Value> = connectors.iter().filter(|c| !truthy(Some(c), "managed")).collect();
    let mut items = all(plugins, check_plugin);
    items.extend(all(extensions, check_extension));
    items.extend(group(&own, check_connector));
    Report { items }
}

/// The report as short English text for the model.
pub fn compat_text(r: &Report) -> String {
    if r.items.is_empty() {
        return "Nothing from Claude is installed: no online connector, extension or plugin.".into();
    }
    let mut lines = vec![format!("{} work, {} partly, {} do not.", r.count(Verdict::Works), r.count(Verdict::Partly), r.count(Verdict::Not))];
    for i in &r.items {
        let reasons: Vec<String> = i
            .reasons
            .iter()
            .map(|x| match x.detail.as_deref().filter(|d| !d.is_empty()) {
                Some(d) => format!("{}: {d}", x.code),
                None => x.code.to_string(),
            })
            .collect();
        let why = if reasons.is_empty() { String::new() } else { format!(" ({})", reasons.join("; ")) };
        let todo = if i.todo.is_empty() { String::new() } else { format!("; to do: {}", i.todo.join(", ")) };
        lines.push(format!("- {} {}: {}{why}{todo}", i.kind, i.name, i.verdict.as_str()));
    }
    js::head(&lines.join("\n"), 8000).to_string()
}
