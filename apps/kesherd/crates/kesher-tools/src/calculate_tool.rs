//! Calculation, cloud tool sizing, connector exposure, memory and site status tools.

use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

use grep_matcher::Matcher;
use kesher_base::js;
use kesher_base::json::Value;

pub const CLOUD_TOOL_BUDGET: usize = 48_000;
pub const SITES_TEXT_MAX: usize = 30;

/// Counts the UTF-16 code units the tool specs occupy in JSON.
pub fn tool_spec_chars(tools: &[Value]) -> usize {
    tools
        .iter()
        .filter_map(|tool| tool.get("spec"))
        .map(|spec| js::len(&spec.write()))
        .sum()
}

pub fn cloud_needs_tool_search(
    tools: &[Value],
    setting: Option<bool>,
    budget: Option<f64>,
) -> bool {
    setting != Some(false) && tool_spec_chars(tools) as f64 > budget.unwrap_or(CLOUD_TOOL_BUDGET as f64)
}

fn site_line(sites: &[String]) -> String {
    let mut shown = sites[..sites.len().min(SITES_TEXT_MAX)].join(", ");
    if sites.len() > SITES_TEXT_MAX {
        shown.push_str(&format!(" and {} more", sites.len() - SITES_TEXT_MAX));
    }
    shown
}

pub fn sites_text(allowed: &[Value], blocked: &[String]) -> String {
    let mut lines = vec![if allowed.is_empty() {
        "No allowed sites: every browser action asks first.".into()
    } else {
        format!("Allowed sites ({}), where the browser tools act without asking each time:", allowed.len())
    }];
    for (level, label) in [("act", "Open, click and type"), ("open", "Open and read only")] {
        let sites: Vec<_> = allowed
            .iter()
            .filter(|entry| string(entry, "level") == level)
            .map(|entry| join_text(entry.get("site")))
            .collect();
        if !sites.is_empty() {
            lines.push(format!("- {label}: {}", site_line(&sites)));
        }
    }
    lines.push(if blocked.is_empty() {
        "No blocked sites.".into()
    } else {
        format!("Blocked sites ({}), never opened: {}", blocked.len(), site_line(blocked))
    });
    lines.push("Sensitive sites (banks, payments, mail, account settings, government) always ask. Passwords and downloads: never.".into());
    lines.push("Only the owner adds or removes a site (the card, or Settings > Browser and computer > Sites); adding is on the computer only.".into());
    lines.join("\n")
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn join_text(value: Option<&Value>) -> String {
    value.filter(|v| !matches!(v, Value::Null)).map_or_else(String::new, js_string)
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|item| join_text(Some(item))).collect::<Vec<_>>().join(","),
        other => other.write(),
    }
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn literal(text: &str) -> Value {
    Value::parse(text).expect("valid tool schema")
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Str(text)) => !text.is_empty(),
        Some(Value::Num(_)) => value.and_then(Value::as_f64).is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::Arr(_) | Value::Obj(_)) => true,
    }
}

fn text_or(value: Option<&Value>, default: &str) -> String {
    value.filter(|v| !matches!(v, Value::Null)).map_or_else(|| default.into(), js_string)
}

type Run<'a> = dyn Fn(&Value, Option<&AtomicBool>) -> Result<Value, String> + 'a;

/// A tool's model-facing metadata and callable body.
pub struct Tool<'a> {
    pub metadata: Value,
    run: Box<Run<'a>>,
}

impl Tool<'_> {
    pub fn run(&self, input: &Value, stop: Option<&AtomicBool>) -> Result<Value, String> {
        (self.run)(input, stop)
    }
}

fn read_tool<'a>(
    name: &str,
    description: &str,
    schema: Value,
    run: impl Fn(&Value, Option<&AtomicBool>) -> Result<Value, String> + 'a,
) -> Tool<'a> {
    Tool {
        metadata: object([
            ("risk", Value::text("read")),
            ("spec", object([
                ("name", Value::text(name)),
                ("description", Value::text(description)),
                ("inputSchema", schema),
            ])),
        ]),
        run: Box::new(run),
    }
}

fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

/// The site permission readers and an optional clock, read at call time.
pub struct SitesDeps<'a> {
    pub allowed: &'a dyn Fn() -> Vec<Value>,
    pub blocked: &'a dyn Fn() -> Vec<String>,
    pub now: Option<&'a dyn Fn() -> f64>,
}

pub fn sites_tools(deps: SitesDeps<'_>) -> Vec<Tool<'_>> {
    vec![read_tool(
        "sites_status",
        "Shows the allowed sites (the browser tools act there without asking each time) and the blocked sites. The card adds and removes a site. Read only: only the owner changes them.",
        literal(r#"{"type":"object","properties":{}}"#),
        move |_, _| {
            let text = sites_text(&(deps.allowed)(), &(deps.blocked)());
            let at = deps.now.map_or_else(
                || SystemTime::now().duration_since(UNIX_EPOCH).map_or_else(
                    |error| -(error.duration().as_millis() as f64),
                    |duration| duration.as_millis() as f64,
                ),
                |now| now(),
            );
            Ok(object([
                ("output", Value::text(text)),
                ("surface", object([
                    ("kind", Value::text("sites")),
                    ("data", object([("at", Value::number(at))])),
                ])),
            ]))
        },
    )]
}

/// The memory operations used by these tools. The store owns filing and refusal rules.
pub trait MemoryStore {
    fn paused(&self) -> Result<bool, String>;
    fn add(&self, fact: MemoryFact) -> Result<MemoryTopic, String>;
    fn forget(&self, about: &str) -> Result<usize, String>;
}

pub struct MemoryFact<'a> {
    pub topic: String,
    pub text: String,
    pub source: &'static str,
    pub project: Option<&'a str>,
}

pub struct MemoryTopic {
    pub title: String,
    pub project: Option<String>,
}

pub struct MemoryChat<'a> {
    pub project_id: Option<&'a str>,
    pub incognito: bool,
}

pub fn memory_tools<'a>(memory: &'a dyn MemoryStore, chat: Option<MemoryChat<'a>>) -> Vec<Tool<'a>> {
    if chat.as_ref().is_some_and(|chat| chat.incognito) {
        return vec![];
    }
    let project = chat.and_then(|chat| chat.project_id).filter(|id| !id.is_empty());
    let mut description = "Keep a fact about the user for future chats, when they ask you to remember something (their name, a preference, how they work, a person in their life). One fact per call, in their words; no passwords, keys, card/account/ID numbers or health details.".to_owned();
    let mut properties = vec![
        ("note".into(), literal(r#"{"type":"string","description":"The fact, in a short sentence."}"#)),
        ("topic".into(), literal(r#"{"type":"string","description":"A short topic title, e.g. \"Work\", \"Preferences\", \"Family\". Reuse an existing one."}"#)),
    ];
    if project.is_some() {
        description.push_str(" project: true keeps it only for this chat's project.");
        properties.push(("project".into(), literal(r#"{"type":"boolean"}"#)));
    }
    vec![
        read_tool("remember", &description, object([
            ("type", Value::text("object")),
            ("properties", Value::Obj(properties)),
            ("required", literal(r#"["note"]"#)),
        ]), move |input, _| {
            if memory.paused()? {
                return Ok(output("Memory is paused (on the Memory page), so nothing was kept. Tell the user."));
            }
            let topic = memory.add(MemoryFact {
                topic: text_or(input.get("topic"), "About you"),
                text: text_or(input.get("note"), ""),
                source: "you",
                project: project.filter(|_| input.get("project") == Some(&Value::Bool(true))),
            })?;
            let suffix = if topic.project.is_some_and(|id| !id.is_empty()) { " (this project)" } else { "" };
            Ok(output(format!("Remembered under \"{}\"{suffix}. The user can see and edit it on the Memory page.", topic.title)))
        }),
        read_tool(
            "forget",
            "Remove facts about the user from memory when they ask you to forget something. Removes every fact (and topic) containing the given words.",
            literal(r#"{"type":"object","properties":{"about":{"type":"string","description":"Words from the fact(s) to forget."}},"required":["about"]}"#),
            move |input, _| {
                let count = memory.forget(&text_or(input.get("about"), ""))?;
                Ok(output(if count == 0 { "No fact matched.".into() } else { format!("Forgot {count} fact(s).") }))
            },
        ),
    ]
}

/// An exact result from the arithmetic backend and its decimal display.
pub struct ExactResult {
    pub exact: String,
    pub decimal: String,
    pub is_exact: bool,
}

impl ExactResult {
    fn line(&self) -> String {
        match (self.exact == self.decimal, self.is_exact) {
            (true, true) => self.decimal.clone(),
            (true, false) => format!("≈ {}", self.decimal),
            (false, true) => format!("{} = {}", self.exact, self.decimal),
            (false, false) => format!("{} ≈ {}", self.exact, self.decimal),
        }
    }
}

pub struct Solved {
    pub unknown: String,
    pub roots: Vec<ExactResult>,
    pub all: bool,
}

/// Operations supplied by the shared exact arithmetic and equation engine.
pub trait ExactMath {
    fn calculate(&self, text: &str) -> Result<ExactResult, String>;
    fn solve(&self, text: &str) -> Result<Solved, String>;
}

/// The optional symbolic backend, including its input parser.
pub trait AdvancedSolver {
    fn parse_problem(&self, text: &str) -> Result<Value, String>;
    fn installed(&self) -> bool;
    fn solve(&self, problem: &Value, stop: Option<&AtomicBool>) -> Result<Value, String>;
}

fn solved(math: &dyn ExactMath, text: &str) -> Result<String, String> {
    let Solved { unknown, roots, all } = math.solve(text)?;
    if all {
        return Ok(format!("Every value of {unknown} solves it."));
    }
    if roots.is_empty() {
        return Ok("No real solution.".into());
    }
    Ok(roots.iter().map(|root| {
        if !root.is_exact && root.exact == root.decimal {
            format!("{unknown} ≈ {}", root.decimal)
        } else {
            format!("{unknown} = {}", root.line())
        }
    }).collect::<Vec<_>>().join("\n"))
}

fn advanced_text(answer: &Value) -> Result<String, String> {
    let error = string(answer, "error");
    if !error.is_empty() {
        return Err(error.into());
    }
    if truthy(answer.get("all")) {
        return Ok("Every value of the unknowns solves it.".into());
    }
    let Some(Value::Arr(solutions)) = answer.get("solutions") else {
        return Ok("No solution.".into());
    };
    if solutions.is_empty() {
        return Ok("No solution.".into());
    }
    Ok(solutions.iter().map(|solution| {
        let Value::Obj(bindings) = solution else {
            return String::new();
        };
        if bindings.is_empty() {
            return "Every value solves it.".into();
        }
        bindings.iter().map(|(name, value)| {
            let mut line = format!("{name} = {}", string(value, "exact"));
            let approx = string(value, "approx");
            if !approx.is_empty() {
                line.push_str(&format!(" ≈ {approx}"));
            }
            line
        }).collect::<Vec<_>>().join(", ")
    }).collect::<Vec<_>>().join("\n"))
}

fn equations(
    math: &dyn ExactMath,
    advanced: Option<&dyn AdvancedSolver>,
    text: &str,
    stop: Option<&AtomicBool>,
) -> Result<String, String> {
    let Some(advanced) = advanced else {
        return solved(math, text);
    };
    let why = if js::pattern(r"[;\n]", false).is_match(js::trim(text).as_bytes()).expect("in-memory match") {
        None
    } else {
        match solved(math, text) {
            Ok(answer) => return Ok(answer),
            Err(error) => Some(error),
        }
    };
    let problem = advanced.parse_problem(text).map_err(|error| {
        why.filter(|message| !message.is_empty()).unwrap_or(error)
    })?;
    if !advanced.installed() {
        return Err("Solving this needs SymPy, an optional download that is not installed: call offer_install with id \"sympy\".".into());
    }
    advanced_text(&advanced.solve(&problem, stop)?)
}

pub fn calculate_tools<'a>(math: &'a dyn ExactMath, advanced: Option<&'a dyn AdvancedSolver>) -> Vec<Tool<'a>> {
    let mut description = "Exact arithmetic (fractions and big numbers, no rounding errors). Use it for any sum that must be right. Knows + - * / ^ (whole powers), !, % after a number (a hundredth), parentheses, sqrt, abs, floor, ceil, round, mod(a,b), gcd, lcm, min, max. No thousands separators. With an \"=\" it solves an equation with one unknown letter up to x^2 (2x + 3 = 7, x^2 - x - 1 = 0): use it instead of solving by hand.".to_owned();
    if advanced.is_some() {
        description.push_str(" Several equations (separated by \";\"), several unknowns (one letter each), higher powers, pi, sin, cos, tan, exp and ln are solved with SymPy, an optional download (x + y = 10; x - y = 4).");
    }
    vec![read_tool(
        "calculate",
        &description,
        literal(r#"{"type":"object","properties":{"expression":{"type":"string","description":"For example (1234.5 * 17) / 3, or x^2 - 5x + 6 = 0"}},"required":["expression"]}"#),
        move |input, stop| {
            let text = string(input, "expression");
            let answer = if text.contains('=') {
                equations(math, advanced, text, stop)
            } else {
                math.calculate(text).map(|value| value.line())
            };
            Ok(match answer {
                Ok(text) => output(text),
                Err(error) => object([("output", Value::text(error)), ("isError", Value::Bool(true))]),
            })
        },
    )]
}

const EXPOSURE_AREAS: &str = "design, 3d, sound, pictures, video, engines, remote, computer, connectors, study";
const WAIT_SECONDS_MAX: f64 = 60.0;

/// The exposure registry owns permission checks, execution and the job lifecycle.
pub trait Exposure {
    fn areas(&self) -> Vec<Value>;
    fn list(&self, filters: &Value) -> Vec<Value>;
    fn call(&self, tool: &str, arguments: &Value, wait_ms: Option<f64>) -> Result<Value, String>;
    fn job(&self, id: &str) -> Option<Value>;
    fn cancel(&self, id: &str) -> Option<Value>;
}

pub fn exposure_directory(exposure: &dyn Exposure, filters: &Value) -> Value {
    let areas = exposure.areas();
    let area = string(filters, "area");
    let requested = ["area", "query", "name"].iter().any(|field| truthy(filters.get(field)));
    let tools = if requested { exposure.list(filters) } else { vec![] };
    let note = if !requested {
        Some("Pick an area (or a word, or a tool name for its schema) to list tools: kesher_tools with area, query or name.".into())
    } else if truthy(filters.get("area")) {
        match areas.iter().find(|entry| entry.get("id") == filters.get("area")) {
            None => Some(format!("No such area. Areas: {EXPOSURE_AREAS}.")),
            Some(entry) if !truthy(entry.get("on")) => Some(format!("The \"{area}\" area is off (or the connector is off): the owner turns it on in KesherAI, Settings > Connector.")),
            Some(_) => None,
        }
    } else {
        None
    };
    let mut directory = vec![("areas".into(), Value::Arr(areas)), ("tools".into(), Value::Arr(tools))];
    if let Some(note) = note {
        directory.push(("note".into(), Value::text(note)));
    }
    Value::Obj(directory)
}

fn exposure_job_data(mut job: Value) -> Value {
    let next = match string(&job, "state") {
        "awaiting_approval" => "Waiting for the owner's yes in KesherAI (Settings > Connector, or the chat card). Call kesher_job with this jobId in a few seconds; do not call the tool again.",
        "running" => "Still working. Call kesher_job with this jobId to follow it (every few seconds); it may take minutes for a model.",
        "done" => "Done. The files stay on the PC (assetIds name them in KesherAI's library); use text for the result.",
        "denied" | "expired" => "The owner did not allow it. Do not repeat it unasked; tell the owner what you wanted to do.",
        "cancelled" => "Stopped.",
        _ => "It failed; read error, fix the arguments and try again.",
    };
    if let Value::Obj(fields) = &mut job {
        if let Some((_, value)) = fields.iter_mut().find(|(key, _)| key == "next") {
            *value = Value::text(next);
        } else {
            fields.push(("next".into(), Value::text(next)));
        }
    }
    job
}

fn pretty(value: &Value, depth: usize) -> String {
    let (open, close, lines) = match value {
        Value::Arr(items) if !items.is_empty() => ('[', ']', items.iter().map(|item| pretty(item, depth + 1)).collect::<Vec<_>>()),
        Value::Obj(fields) if !fields.is_empty() => ('{', '}', fields.iter().map(|(key, value)| {
            format!("{}: {}", Value::text(key).write(), pretty(value, depth + 1))
        }).collect()),
        _ => return value.write(),
    };
    let indent = " ".repeat(depth + 1);
    format!("{open}\n{indent}{}\n{}{close}", lines.join(&format!(",\n{indent}")), " ".repeat(depth))
}

fn connector_text(value: &Value) -> Value {
    Value::Arr(vec![object([
        ("type", Value::text("text")),
        ("text", Value::text(pretty(value, 0))),
    ])])
}

fn connector_tool<'a>(
    name: &str,
    description: &str,
    schema: Value,
    annotations: &str,
    run: impl Fn(&Value) -> Result<Value, String> + 'a,
) -> Tool<'a> {
    Tool {
        metadata: object([
            ("name", Value::text(name)),
            ("description", Value::text(description)),
            ("inputSchema", schema),
            ("annotations", literal(annotations)),
        ]),
        run: Box::new(move |input, _| run(input).map(|value| connector_text(&value))),
    }
}

pub fn exposure_mcp_tools(exposure: Option<&dyn Exposure>) -> Vec<Tool<'_>> {
    let Some(exposure) = exposure else {
        return vec![];
    };
    let areas = Value::Arr(EXPOSURE_AREAS.split(", ").map(Value::text).collect()).write();
    vec![
        connector_tool(
            "kesher_tools",
            "Finds KesherAI's tools for design, 3D modeling, sound and music, pictures, video, game engines (Unity, Unreal, Godot) and study. With no arguments it lists the areas and whether each is on; with area, query (a word) or name it lists tools, and a name also returns the tool's JSON schema. Then run one with kesher_call.",
            literal(&format!(r#"{{"type":"object","properties":{{"area":{{"type":"string","enum":{areas},"description":"Only this area's tools."}},"query":{{"type":"string","maxLength":60,"description":"A word to look for in tool names and descriptions."}},"name":{{"type":"string","maxLength":60,"pattern":"^[a-z][a-z0-9_]*$","description":"One tool's exact name: returns its schema."}}}},"additionalProperties":false}}"#)),
            r#"{"readOnlyHint":true}"#,
            move |input| {
                let filters = Value::Obj(["area", "query", "name"].iter().filter_map(|key| {
                    input.get(key).filter(|value| value.as_str().is_some()).map(|value| ((*key).into(), value.clone()))
                }).collect());
                Ok(exposure_directory(exposure, &filters))
            },
        ),
        connector_tool(
            "kesher_call",
            "Runs one KesherAI tool by name with JSON arguments (see kesher_tools for names and schemas). A quick tool answers at once; a long one (a model making a picture, a 3D model, a build) answers with a jobId: follow it with kesher_job. A tool that changes things waits for the owner's yes in KesherAI first (state awaiting_approval); never try to get around it. Models load by themselves at first use.",
            literal(&format!(r#"{{"type":"object","properties":{{"tool":{{"type":"string","maxLength":60,"pattern":"^[a-z][a-z0-9_]*$","description":"The tool's name (from kesher_tools)."}},"arguments":{{"type":"object","description":"The tool's arguments, as its schema says."}},"wait_seconds":{{"type":"integer","minimum":0,"maximum":{WAIT_SECONDS_MAX},"description":"How long to wait for a quick answer before getting a jobId (default 20)."}}}},"required":["tool"],"additionalProperties":false}}"#)),
            r#"{"readOnlyHint":false,"destructiveHint":false,"openWorldHint":false}"#,
            move |input| {
                let wait_ms = input.get("wait_seconds").and_then(Value::as_f64).map(|n| n.clamp(0.0, WAIT_SECONDS_MAX) * 1000.0);
                let empty = object([]);
                let args = input.get("arguments").filter(|value| !matches!(value, Value::Null)).unwrap_or(&empty);
                exposure.call(&text_or(input.get("tool"), ""), args, wait_ms).map(exposure_job_data)
            },
        ),
        connector_tool(
            "kesher_job",
            "Follows a KesherAI tool call that did not finish at once (jobId from kesher_call): running, awaiting_approval (the owner has not answered), done (with the text and assetIds), failed, denied. action cancel stops it.",
            literal(r#"{"type":"object","properties":{"jobId":{"type":"string","pattern":"^[\\w-]{1,64}$","description":"The job's id (from kesher_call)."},"action":{"type":"string","enum":["status","cancel"],"description":"status (default) or cancel."}},"required":["jobId"],"additionalProperties":false}"#),
            r#"{"readOnlyHint":false,"destructiveHint":false}"#,
            move |input| {
                let id = text_or(input.get("jobId"), "");
                let job = if string(input, "action") == "cancel" { exposure.cancel(&id) } else { exposure.job(&id) };
                job.map(exposure_job_data).ok_or_else(|| "No such job (it may be older than an hour, or the PC restarted).".into())
            },
        ),
    ]
}
