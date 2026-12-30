//! Read-only chat tools ported from TypeScript. Dependencies are supplied by the caller.

use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::net::url::Url;

/// The tool's ordered descriptor and its callable implementation.
pub struct Tool<R> {
    pub descriptor: Value,
    pub run: R,
}

fn tool<R>(risk: &str, name: &str, description: &str, schema: &str, run: R) -> Tool<R> {
    let spec = object([
        ("name", Value::text(name)),
        ("description", Value::text(description)),
        ("inputSchema", Value::parse(schema).expect("fixed schema")),
    ]);
    Tool { descriptor: object([("risk", Value::text(risk)), ("spec", spec)]), run }
}

const EMPTY_SCHEMA: &str = r#"{"type":"object","properties":{}}"#;

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn text(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

fn array(value: Option<&Value>) -> Option<&[Value]> {
    match value? {
        Value::Arr(items) => Some(items),
        _ => None,
    }
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(items)) => items.iter().map(|item| {
            if matches!(item, Value::Null) { String::new() } else { js_string(Some(item)) }
        }).collect::<Vec<_>>().join(","),
        Some(v @ Value::Num(_)) => v.as_f64().map(Value::number).unwrap_or(Value::Null).write(),
        Some(v) => v.write(),
    }
}

fn number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Null) => 0.0,
        Some(Value::Bool(v)) => u8::from(*v).into(),
        Some(v @ Value::Num(_)) => v.as_f64().unwrap_or(f64::NAN),
        Some(v @ (Value::Str(_) | Value::Arr(_))) => {
            let s = js_string(Some(v));
            let s = js::trim(&s);
            if s.is_empty() {
                return 0.0;
            }
            for (prefixes, radix) in [(["0x", "0X"], 16), (["0b", "0B"], 2), (["0o", "0O"], 8)] {
                if let Some(digits) = s.strip_prefix(prefixes[0]).or_else(|| s.strip_prefix(prefixes[1])) {
                    if digits.is_empty() {
                        return f64::NAN;
                    }
                    return digits.chars().try_fold(0.0, |n, c| {
                        c.to_digit(radix).map(|digit| n * f64::from(radix) + f64::from(digit))
                    }).unwrap_or(f64::NAN);
                }
            }
            if s.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) {
                s.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
        _ => f64::NAN,
    }
}

fn surface(output: impl Into<String>, kind: &str, data: Value) -> Value {
    object([
        ("output", Value::text(output)),
        ("surface", object([("kind", Value::text(kind)), ("data", data)])),
    ])
}

fn pick(status: &Value, area: &str, key: &str) -> String {
    match status.get(area).and_then(|area| area.get(key)) {
        Some(Value::Str(s)) => js::head(s, 40).into(),
        Some(value @ (Value::Num(_) | Value::Bool(_))) => js::head(&js_string(Some(value)), 40).into(),
        _ => "?".into(),
    }
}

/// Summarize the Companion's current status for the model.
pub fn companion_status_text(status: Option<&Value>) -> String {
    let Some(s) = status.filter(|s| truthy(Some(s))) else {
        return "Kesher Companion is not running on this PC (the user can start it from the Start menu).".into();
    };
    let free = number(s.get("disk").and_then(|disk| disk.get("freeBytes")));
    let free = if free.is_finite() {
        let gb = free / 1024_f64.powi(3);
        let rounded = if gb.fract() >= 0.5 { gb.ceil() } else if gb.fract() < -0.5 { gb.floor() } else { gb.trunc() };
        format!("{} GB free", Value::number(rounded).write())
    } else {
        "free space unknown".into()
    };
    let available = if pick(s, "update", "available") == "true" {
        format!(", {} available", pick(s, "update", "latest"))
    } else {
        String::new()
    };
    format!(
        "Companion {}; KesherAI running: {}, answering: {}, version {}.\nSystem drive {}: {free}.\nWatchdog restarts this hour: {}/{}. Update: {}{available}.",
        pick(s, "companion", "version"), pick(s, "app", "running"), pick(s, "app", "apiAnswering"),
        pick(s, "app", "version"), pick(s, "disk", "drive"), pick(s, "watchdog", "used"),
        pick(s, "watchdog", "max"), pick(s, "update", "phase"),
    )
}

/// The Companion tool reads the clock before requesting the status and treats a rejected status as unavailable.
pub fn companion_status_tools(
    mut status: impl FnMut() -> Result<Option<Value>, String>,
    mut now: impl FnMut() -> f64,
) -> [Tool<impl FnMut() -> Value>; 1] {
    [tool(
        "read",
        "companion_status",
        "Shows Kesher Companion, the small PC program that keeps KesherAI running: whether KesherAI is up, its version, free space on the system drive, the watchdog and any update. The card has the buttons Open, Repair, Restart, Stop and Install update. Read only.",
        EMPTY_SCHEMA,
        move || {
            let at = now();
            let status = status().ok().flatten();
            surface(companion_status_text(status.as_ref()), "companion", object([("at", Value::number(at))]))
        },
    )]
}

fn missing_property(value: Option<&Value>, property: &str) -> String {
    format!("Cannot read properties of {} (reading '{property}')", js_string(value))
}

fn paired_day(value: Option<&Value>) -> Result<&str, String> {
    match value {
        None | Some(Value::Null) => Err(missing_property(value, "slice")),
        Some(value) => value.as_str().map(|s| js::head(s, 10)).ok_or_else(|| "iso.slice is not a function".into()),
    }
}

/// List paired and revoked devices, using only the fields shown to the model.
pub fn paired_devices_text(view: Option<&Value>) -> Result<String, String> {
    let Some(v) = view.filter(|v| truthy(Some(v))) else {
        return Ok("The paired devices are not ready yet.".into());
    };
    let devices = v.get("devices");
    let devices = match devices {
        None | Some(Value::Null) => return Err(missing_property(devices, "length")),
        Some(Value::Str(s)) if s.is_empty() => &[],
        Some(Value::Str(_)) => return Err(missing_property(None, "slice")),
        _ => array(devices).ok_or("v.devices is not iterable")?,
    };
    let mut lines = vec![if devices.is_empty() {
        "No paired devices.".into()
    } else {
        format!("{} paired devices:", devices.len())
    }];
    for d in devices {
        if matches!(d, Value::Null) {
            return Err(missing_property(Some(d), "name"));
        }
        let name = js_string(d.get("name"));
        let scope = d.get("scope").filter(|scope| truthy(Some(scope)))
            .map_or_else(String::new, |scope| format!(" ({} only)", js_string(Some(scope))));
        let paired = paired_day(d.get("createdAt"))?;
        let last_seen = d.get("lastSeen");
        let seen = if truthy(last_seen) { format!("last seen {}", paired_day(last_seen)?) } else { "never seen".into() };
        lines.push(format!("- {name}{scope}: paired {paired}, {seen}"));
    }
    let blocked = v.get("blocked");
    match blocked {
        None | Some(Value::Null) => return Err(missing_property(blocked, "length")),
        Some(Value::Arr(blocked)) if !blocked.is_empty() => {
            let names: Result<Vec<_>, String> = blocked.iter().map(|b| {
                if matches!(b, Value::Null) {
                    return Err(missing_property(Some(b), "name"));
                }
                Ok(format!("{} ({})", js_string(b.get("name")), paired_day(b.get("at"))?))
            }).collect();
            lines.push(format!("Revoked and blocked: {}.", names?.join(", ")));
        }
        Some(Value::Str(s)) if !s.is_empty() => return Err("v.blocked.map is not a function".into()),
        Some(b) if truthy(b.get("length")) => return Err("v.blocked.map is not a function".into()),
        _ => {}
    }
    let mode = if truthy(v.get("devicesOnly")) { "on" } else { "off" };
    lines.push(format!("\"Only paired devices\" is {mode}. To remove or revoke a device: Settings › Phone › Paired devices, on the computer."));
    Ok(lines.join("\n"))
}

/// The workspace surface kind.
pub const WORKSPACE_KIND: &str = "engine-workspace";

/// The instruction supplied to the model when the workspace tool is offered.
pub const WORKSPACE_NOTE: &str = "game_workspace shows a game project's workspace (scene, view, console, materials, animation, graphs, code) as a card the user taps; use it when they ask to see or browse a project, not to change it.";

/// Select the named project, the project in use, or the only available project.
pub fn pick_project<'a>(all: &'a [Value], want: &str, current: Option<&str>) -> Result<&'a Value, String> {
    if all.is_empty() {
        return Err("No Unity, Unreal or Godot projects were found on this computer.".into());
    }
    let names = || all.iter().map(|p| format!("{} ({})", js_string(p.get("name")), js_string(p.get("kind"))))
        .collect::<Vec<_>>().join(", ");
    let matches = |p: &Value, key, target: &str| text(p.get(key)).is_some_and(|s| s.to_lowercase() == target);
    let w = js::trim(want).to_lowercase();
    if !w.is_empty() {
        return all.iter().find(|p| matches(p, "name", &w) || matches(p, "path", &w))
            .ok_or_else(|| format!("No project named \"{}\". Projects: {}", js::head(want, 80), names()));
    }
    if let Some(cur) = current.filter(|s| !s.is_empty()).map(str::to_lowercase) {
        if let Some(p) = all.iter().find(|p| matches(p, "name", &cur)
            || text(p.get("path")).is_some_and(|path| cur.starts_with(&path.to_lowercase()))) {
            return Ok(p);
        }
    }
    if all.len() == 1 { Ok(&all[0]) } else { Err(format!("Which project? {}", names())) }
}

/// The read-only workspace card tool.
pub fn game_workspace_tool(
    mut found: impl FnMut() -> Result<Vec<Value>, String>,
    mut current: impl FnMut() -> Option<String>,
) -> Tool<impl FnMut(&Value) -> Result<Value, String>> {
    tool(
        "read",
        "game_workspace",
        "Opens a game project's workspace (Unity, Unreal or Godot) in the chat as a card: its scene tree and values, the engine's picture, the console, materials, animation, node graphs and code, read from the project's files (also with the engine closed). Read only.",
        r#"{"type":"object","properties":{"project":{"type":"string","description":"A project name or folder (as listed), when there are several."}}}"#,
        move |input: &Value| {
            let all = found()?;
            let current = current();
            Ok(match pick_project(&all, text(input.get("project")).unwrap_or_default(), current.as_deref()) {
                Err(error) => object([("output", Value::text(error)), ("isError", Value::Bool(true))]),
                Ok(p) => surface(
                    format!("The workspace of {} ({}) is shown to the user as a card.", js_string(p.get("name")), js_string(p.get("kind"))),
                    WORKSPACE_KIND,
                    object([("engine", p.get("kind")), ("name", p.get("name")), ("path", p.get("path"))]
                        .into_iter().filter_map(|(key, value)| value.cloned().map(|v| (key, v)))),
                ),
            })
        },
    )
}

fn decode_host(host: &str) -> Option<String> {
    let mut bytes = host.bytes();
    let mut decoded = Vec::new();
    while let Some(b) = bytes.next() {
        let b = if b == b'%' {
            let hi = char::from(bytes.next()?).to_digit(16)?;
            let lo = char::from(bytes.next()?).to_digit(16)?;
            (hi * 16 + lo) as u8
        } else {
            b
        };
        decoded.push(b);
    }
    String::from_utf8(decoded).ok()
}

fn figma_link(link: &str) -> bool {
    let clean = link.trim_matches(|c| c <= ' ').replace(['\t', '\r', '\n'], "");
    let Some((scheme, rest)) = clean.split_once(':') else { return false };
    if !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    let end = rest.find(['?', '#']).unwrap_or(rest.len());
    let rest = rest[..end].replace('\\', "/");
    let rest = rest.trim_start_matches('/');
    let (authority, tail) = rest.split_once('/').unwrap_or((rest, ""));
    let authority = authority.rsplit('@').next().unwrap_or_default();
    let (raw_host, port) = authority.split_once(':').unwrap_or((authority, ""));
    let Some(host) = decode_host(raw_host) else { return false };
    let host = host.replace(['。', '．', '｡'], ".").to_lowercase();
    if host.chars().any(|c| c <= ' ' || "#%/:<>?@[\\]^|\u{7f}".contains(c))
        || (!port.is_empty() && (!port.bytes().all(|b| b.is_ascii_digit()) || port.parse::<u16>().is_err()))
        || !js::found(&js::pattern(r"(^|\.)figma\.com$", false), &host) {
        return false;
    }
    // The card only needs the parser's yes/no answer. The node-id and captured file key stay in the link.
    let base = Url::parse("https://figma.com/").expect("fixed URL");
    let Some(url) = base.join(&format!("/./{tail}")) else { return false };
    js::found(&js::pattern(r"^/(?:design|file|proto|board)/([A-Za-z0-9]{10,64})(?:/branch/([A-Za-z0-9]{10,64}))?", false), &url.path)
}

/// The Figma comments card tool with an injectable clock.
pub fn figma_comments_tools(mut now: impl FnMut() -> f64) -> [Tool<impl FnMut(&Value) -> Result<Value, String>>; 1] {
    [tool(
        "read",
        "figma_comments",
        "Shows the comments card of a Figma file (the user reads and replies there; the text is not returned to you).",
        r#"{"type":"object","properties":{"link":{"type":"string","description":"The file's figma.com link; empty: the one used last."}}}"#,
        move |input: &Value| {
            let link = input.get("link").filter(|v| !matches!(v, Value::Null)).map_or_else(String::new, |v| js_string(Some(v)));
            let link = js::head(js::trim(&link), 500);
            if !link.is_empty() && !figma_link(link) {
                return Err("That is not a Figma file link (figma.com/design/…).".into());
            }
            Ok(surface("The comments card is shown. The user reads and replies there.", "figma-comments",
                object([("at", Value::number(now())), ("link", Value::text(link))])))
        },
    )]
}

fn index(hop: &Value) -> Option<&Value> {
    hop.get("index").filter(|v| !matches!(v, Value::Null))
}

fn worker_number(hop: &Value) -> String {
    match index(hop) {
        Some(v @ (Value::Str(_) | Value::Arr(_) | Value::Obj(_))) => format!("{}1", js_string(Some(v))),
        i => Value::number(i.map_or(0.0, |v| number(Some(v))) + 1.0).write(),
    }
}

fn subtask(hop: &Value, max: usize) -> Result<String, String> {
    match hop.get("subtask") {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::Arr(items)) => Ok(js_string(Some(&Value::Arr(items.iter().take(max).cloned().collect())))),
        Some(v) => v.as_str().map(|s| js::head(s, max).into())
            .ok_or_else(|| "(h.subtask ?? \"\").slice is not a function".into()),
    }
}

/// One progress line for a completed fanout hop.
pub fn hop_line(hop: &Value) -> Result<String, String> {
    if matches!(hop, Value::Null) {
        return Err(missing_property(Some(hop), "role"));
    }
    let failed = truthy(hop.get("failed"));
    Ok(match text(hop.get("role")) {
        Some("planner") if failed => "Planner: failed, asking the whole question\n".into(),
        Some("planner") => "Planner: split the question\n".into(),
        Some("worker") => format!("Worker {}: {} - {}\n", worker_number(hop), if failed { "failed" } else { "done" }, subtask(hop, 80)?),
        _ if failed => "Synthesizer: failed\n".into(),
        _ => "Synthesizer: wrote the answer\n".into(),
    })
}

/// List the worker hops in worker index order.
pub fn hops_summary(hops: &[Value]) -> Result<String, String> {
    if hops.iter().any(|h| matches!(h, Value::Null)) {
        return Err(missing_property(Some(&Value::Null), "role"));
    }
    let mut workers: Vec<_> = hops.iter().filter(|h| text(h.get("role")) == Some("worker")).collect();
    // Insertion sort preserves the input order for equal or NaN comparisons in these small lists.
    for i in 1..workers.len() {
        let mut j = i;
        while j > 0 && index(workers[j - 1]).map_or(0.0, |v| number(Some(v)))
            > index(workers[j]).map_or(0.0, |v| number(Some(v))) {
            workers.swap(j - 1, j);
            j -= 1;
        }
    }
    let lines: Result<Vec<_>, String> = workers.into_iter().map(|h| {
        let failed = if truthy(h.get("failed")) { "(failed) " } else { "" };
        Ok(format!("- {}. {failed}{}", worker_number(h), subtask(h, 120)?))
    }).collect();
    Ok(lines?.join("\n"))
}

fn short(value: Option<&Value>, max: usize) -> Option<Value> {
    let s = js::trim(text(value)?);
    (!s.is_empty()).then(|| Value::text(js::head(s, max)))
}

fn short_list(value: Option<&Value>) -> Option<Value> {
    let items: Vec<_> = array(value)?.iter().filter_map(|v| short(Some(v), 400)).take(8).collect();
    (!items.is_empty()).then_some(Value::Arr(items))
}

fn finite(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|v| v.is_finite())
}

fn nonnegative(value: Option<&Value>) -> Option<f64> {
    finite(value).filter(|v| *v >= 0.0).map(f64::round)
}

/// One completed hop with its model and elapsed time, prior to trace validation.
pub struct TimedHop<'a> {
    pub hop: &'a Value,
    pub model: &'a Value,
    pub ms: &'a Value,
}

fn trace_hop(timed: &TimedHop<'_>) -> Option<Value> {
    let h = timed.hop;
    let role = text(h.get("role"))?;
    if !matches!(role, "planner" | "worker" | "synthesizer") {
        return None;
    }
    let report = h.get("report");
    let narrative = if truthy(report) || role == "planner" { None } else { short(h.get("text"), 2000) };
    let fields = [
        ("role", Some(Value::text(role))),
        ("index", nonnegative(h.get("index")).map(|v| Value::number(v.min(99.0)))),
        ("subtask", short(h.get("subtask"), 300)),
        ("model", short(Some(timed.model), 120)),
        ("ms", nonnegative(Some(timed.ms)).map(Value::number)),
        ("failed", (h.get("failed") == Some(&Value::Bool(true))).then_some(Value::Bool(true))),
        ("text", narrative),
        ("findings", short_list(report.and_then(|r| r.get("findings")))),
        ("confidence", finite(report.and_then(|r| r.get("confidence"))).map(|v| Value::number(v.clamp(0.0, 1.0)))),
        ("openQuestions", short_list(report.and_then(|r| r.get("openQuestions")))),
    ];
    Some(object(fields.into_iter().filter_map(|(key, v)| v.map(|v| (key, v)))))
}

/// Build the stored fanout trace with the same validation and limits as the shared TypeScript parser.
pub fn fanout_trace(question: &Value, hops: &[TimedHop<'_>], ms: &Value, at: &Value) -> Option<Value> {
    let question = short(Some(question), 1200)?;
    let at = nonnegative(Some(at)).filter(|at| *at > 0.0)?;
    let hops: Vec<_> = hops.iter().take(8).filter_map(trace_hop).collect();
    if hops.is_empty() {
        return None;
    }
    Some(object([
        ("question", question),
        ("at", Value::number(at)),
        ("ms", Value::number(nonnegative(Some(ms)).unwrap_or(0.0))),
        ("hops", Value::Arr(hops)),
    ]))
}

/// The model choices and arguments passed to the synthesis dependency.
pub struct FanoutRequest<'a> {
    pub question: &'a str,
    pub lead: &'a str,
    pub worker: &'a str,
    pub workers: Option<f64>,
    pub stop: &'a AtomicBool,
}

/// The parts of a synthesis result the tool displays.
pub struct FanoutResult {
    pub answer: String,
    pub hops: Vec<Value>,
    pub reports: usize,
}

/// Model selection and synthesis supplied by the chat host.
pub trait FanoutHost {
    fn current_model(&mut self) -> Option<String>;
    fn research_model(&mut self, lead: &str) -> Result<String, String> {
        Ok(lead.into())
    }
    fn synthesize(
        &mut self,
        request: FanoutRequest<'_>,
        on_hop: &mut dyn FnMut(&Value) -> Result<(), String>,
    ) -> Result<FanoutResult, String>;
}

/// Per-call clock, cancellation and progress for the fanout tool.
pub struct FanoutContext<'a> {
    pub now: &'a mut dyn FnMut() -> f64,
    pub progress: &'a mut dyn FnMut(&str),
    pub stop: &'a AtomicBool,
}

/// Create the fanout tool around a synthesis host.
pub fn fanout_tool(mut host: impl FanoutHost) -> Tool<impl FnMut(&Value, FanoutContext<'_>) -> Result<Value, String>> {
    tool(
        "safe",
        "fanout_synthesize",
        "Answers a broad question from several angles: a planner splits it into 3-6 small questions, workers answer each in a clean context (they see only their question), and one clear answer is written from their reports. Use it when a question has several independent parts and the user wants a considered answer, not for work in files or the web (use delegate or deep_research). Give the whole question in the user's language. Afterwards give the user the answer in your own words; the steps are listed in the result.",
        r#"{"type":"object","properties":{"question":{"type":"string","description":"The whole question, in the user's language."},"workers":{"type":"integer","minimum":3,"maximum":6,"description":"How many small questions (default 3)."}},"required":["question"]}"#,
        move |input: &Value, ctx: FanoutContext<'_>| run_fanout(&mut host, input, ctx),
    )
}

fn run_fanout(host: &mut impl FanoutHost, input: &Value, ctx: FanoutContext<'_>) -> Result<Value, String> {
    let question = js::one_space(text(input.get("question")).unwrap_or_default());
    let question = js::head(js::trim(&question), 1200);
    if question.is_empty() {
        return Err("Give the question.".into());
    }
    let lead = host.current_model().filter(|s| !s.is_empty()).ok_or("No model to run it.")?;
    let worker = host.research_model(&lead)?;
    let start = (ctx.now)();
    let lead_model = Value::text(&lead);
    let worker_model = Value::text(&worker);
    let mut done = Vec::new();
    let result = host.synthesize(
        FanoutRequest { question, lead: &lead, worker: &worker, workers: input.get("workers").and_then(Value::as_f64), stop: ctx.stop },
        &mut |hop| {
            let model = if text(hop.get("role")) == Some("worker") { &worker_model } else { &lead_model };
            done.push((hop.clone(), model, Value::number((ctx.now)() - start)));
            (ctx.progress)(&hop_line(hop)?);
            Ok(())
        },
    )?;
    if ctx.stop.load(Ordering::Relaxed) {
        return Err("Stopped.".into());
    }
    let hops: Vec<_> = done.iter().map(|(hop, model, ms)| TimedHop { hop, model, ms }).collect();
    let elapsed = Value::number((ctx.now)() - start);
    let at = Value::number((ctx.now)());
    let trace = fanout_trace(&Value::text(question), &hops, &elapsed, &at);
    let output = if result.answer.is_empty() {
        "No worker produced anything. Tell the user, and answer from your own knowledge or offer to narrow the question.".into()
    } else {
        let workers = result.hops.iter().filter(|h| text(h.get("role")) == Some("worker")).count();
        format!("{}\n\nSteps ({} of {workers} workers reported):\n{}", result.answer, result.reports, hops_summary(&result.hops)?)
    };
    Ok(match trace {
        Some(trace) => surface(output, "fanout-trace", trace),
        None => object([("output", Value::text(output))]),
    })
}

/// The read-only paired-device tool with a caller-supplied view.
pub fn devices_status_tools(mut view: impl FnMut() -> Option<Value>) -> [Tool<impl FnMut() -> Result<Value, String>>; 1] {
    [tool(
        "read",
        "paired_devices_status",
        "Lists the devices paired with this computer (name, when paired, last seen) and the revoked ones. Read only.",
        EMPTY_SCHEMA,
        move || paired_devices_text(view().as_ref()).map(|output| object([("output", Value::text(output))])),
    )]
}
