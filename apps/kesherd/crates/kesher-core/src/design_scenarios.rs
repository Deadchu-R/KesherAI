//! Design-doc scenarios (SD5.5), as a library: the same reading of tools/design/scenarios/*.json as
//! packages/core/src/design-scenarios.ts, which stays the one in use: change both together. Nothing calls it yet.
//! A render job is the JSON object the TypeScript makes, member for member. Text that is not JSON is refused with this
//! library's own words (the TypeScript's carry the engine's). `tests/design_scenarios.rs` replays a fixture that the
//! TypeScript writes (tools/identity/fixtures/design-scenarios.ts).

use std::sync::{Arc, OnceLock};

use crate::design_schema::{parse, Check, Fail, Kind, Missing, Schema};
use crate::js_coerce;
use crate::js_exp::{exp, Exp};
use crate::json::Value;
use crate::local_time::{self, Zone};

/// The clock every render runs at when a file names none.
pub const DEFAULT_NOW: &str = "2026-11-20T10:00:00.000Z";

/// Width and default height of a size: `desktop` or `phone`.
pub fn viewport_size(viewport: &str) -> (u32, u32) {
    if viewport == "phone" { (390, 844) } else { (1280, 800) }
}

type S = Arc<Schema>;

fn need(kind: Kind) -> S {
    Arc::new(Schema { kind, missing: Missing::Required })
}

fn opt(kind: Kind) -> S {
    Arc::new(Schema { kind, missing: Missing::Optional })
}

fn or(kind: Kind, value: Value) -> S {
    Arc::new(Schema { kind, missing: Missing::Default(value) })
}

fn text(min: usize, max: usize) -> Kind {
    Kind::Text(vec![Check::Min(min), Check::Max(max)])
}

fn most(max: usize) -> Kind {
    Kind::Text(vec![Check::Max(max)])
}

/// `.regex(/source/, words)`; without words, zod's own.
fn pattern(source: &str, words: Option<&str>) -> Check {
    let words = words.map_or_else(|| format!("Invalid string: must match pattern /{source}/"), str::to_string);
    Check::Pattern(Exp::new(source), words)
}

fn id_text(source: &str) -> Kind {
    Kind::Text(vec![pattern(source, None)])
}

fn base64_text(max: usize) -> Kind {
    Kind::Text(vec![Check::Max(max), pattern("^[A-Za-z0-9+/=]*$", None)])
}

fn strict(fields: Vec<(&'static str, S)>) -> Kind {
    Kind::Object(fields, true)
}

fn loose(fields: Vec<(&'static str, S)>) -> Kind {
    Kind::Object(fields, false)
}

/// An array, at most `max`, empty when absent.
fn list(item: S, max: usize) -> S {
    or(Kind::List(item, 0, max), Value::Arr(Vec::new()))
}

fn record() -> S {
    need(Kind::Record)
}

fn mock() -> S {
    need(loose(vec![
        ("url", need(text(1, 300))),
        ("method", opt(Kind::Choice(&["GET", "POST", "PUT", "PATCH", "DELETE"]))),
        ("status", opt(Kind::Int(100.0, 599.0))),
        ("json", opt(Kind::Unknown)),
        ("body", opt(most(200_000))),
        ("bodyBase64", opt(base64_text(100_000))),
        ("contentType", opt(most(100))),
        ("delayMs", opt(Kind::Int(0.0, 60_000.0))),
        ("abort", opt(Kind::Bool)),
    ]))
}

fn step() -> S {
    let selector = || need(text(1, 300));
    let one = |key: &'static str, value: S| need(strict(vec![(key, value)]));
    let local = strict(vec![("key", need(id_text(r"^[\w.-]{1,60}$"))), ("value", need(most(200)))]);
    need(Kind::Union(vec![
        need(strict(vec![("click", selector()), ("optional", opt(Kind::Bool)), ("force", opt(Kind::Bool))])),
        one("wait", selector()),
        one("waitMs", need(Kind::Int(0.0, 10_000.0))),
        need(strict(vec![("fill", selector()), ("value", need(most(2000)))])),
        one("hover", selector()),
        one("scroll", selector()),
        one("top", selector()),
        one("select", selector()),
        one("local", need(local)),
    ]))
}

fn hub_seed() -> Kind {
    let pc_id = r"^[\w-]{1,64}$";
    let name = || need(text(1, 60));
    let flag = |value| or(Kind::Bool, Value::Bool(value));
    let pc_list = |key: &'static str, max_items: usize, max_lists: usize| {
        list(need(loose(vec![("pc", need(Kind::Text(Vec::new()))), (key, list(record(), max_items))])), max_lists)
    };
    let pc = need(loose(vec![
        ("id", need(id_text(pc_id))),
        ("name", name()),
        ("online", flag(true)),
        ("kind", or(Kind::Choice(&["pc", "claude-chat"]), Value::text("pc"))),
        ("away", opt(loose(vec![("update", opt(id_text(r"^\d{1,4}\.\d{1,4}\.\d{1,6}$")))]))),
    ]));
    let agent = need(loose(vec![
        ("pc", need(Kind::Text(Vec::new()))),
        ("runId", need(id_text(pc_id))),
        ("state", or(Kind::Record, Value::Obj(Vec::new()))),
        ("events", list(record(), 50)),
    ]));
    let board = need(loose(vec![("pc", need(Kind::Text(Vec::new()))), ("items", list(record(), 80)), ("doneTotal", opt(Kind::Int(0.0, f64::INFINITY)))]));
    let work = need(loose(vec![("pc", need(Kind::Text(Vec::new()))), ("sessions", list(record(), 30)), ("running", list(record(), 10))]));
    strict(vec![
        ("signedIn", flag(true)),
        ("owner", opt(Kind::Record)),
        ("setup", opt(strict(vec![("allowedEmail", need(Kind::Bool)), ("googleClientId", need(Kind::Bool))]))),
        ("device", opt(loose(vec![("name", name())]))),
        ("pcs", list(pc, 8)),
        ("tasks", list(record(), 50)),
        ("agents", list(agent, 30)),
        ("boards", list(board, 4)),
        ("quotas", pc_list("items", 24, 4)),
        ("claudeWork", list(work, 2)),
        ("taskChat", list(record(), 30)),
        ("push", flag(false)),
    ])
}

/// zod's `z.iso.datetime()`.
const DATETIME: &str = r"^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z))$";

fn file_schema() -> Schema {
    let height = || need(Kind::Int(200.0, 6000.0));
    let low = || opt(Kind::Int(200.0, 6000.0));
    let selector = || need(text(1, 300));
    let target = || Kind::Choice(&["app", "hub"]);
    let mocks = || list(mock(), 80);
    let native = loose(vec![
        ("running", need(Kind::Bool)),
        ("paused", or(Kind::Bool, Value::Bool(false))),
        ("silenced", or(Kind::Bool, Value::Bool(false))),
        ("recordedMs", need(Kind::Int(0.0, 36_000_000.0))),
        ("pieces", or(Kind::Int(0.0, 2000.0), Value::number(0.0))),
        ("tag", need(Kind::Choice(&["ideas", "study"]))),
        ("level", or(Kind::Int(0.0, 100.0), Value::number(40.0))),
    ]);
    let message = need(Kind::Union(vec![need(strict(vec![("json", record())])), need(strict(vec![("base64", need(base64_text(300_000)))]))]));
    let socket = need(strict(vec![("path", need(id_text(r"^\/api\/[\w/-]{1,100}$"))), ("messages", need(Kind::List(message, 0, 10)))]));
    let route = Kind::Text(vec![pattern(r"^(#\/|#[a-z]*$|\/)[^\s]*$", Some("route: a page of the interface, like #/games (a hub board: #settings or /connect?…)")), Check::Max(300)]);
    let viewports = Value::Arr(vec![Value::text("desktop"), Value::text("phone")]);
    let by_size = loose(vec![("desktop", opt(Kind::Int(200.0, 6000.0))), ("phone", low())]);
    let shot = loose(vec![("desktop", opt(text(1, 300))), ("phone", opt(text(1, 300)))]);
    let board = need(loose(vec![
        ("id", need(Kind::Text(vec![pattern("^[A-Za-z][A-Za-z0-9-]{0,60}$", Some("id: letters, digits and '-' (it becomes a file name)"))]))),
        ("title", need(text(1, 160))),
        ("titleEn", opt(most(160))),
        ("route", need(route)),
        ("target", opt(target())),
        ("hub", opt(hub_seed())),
        ("viewports", or(Kind::List(need(Kind::Choice(&["desktop", "phone"])), 1, 2), viewports)),
        ("locale", or(Kind::Choice(&["he", "en"]), Value::text("he"))),
        ("height", opt(Kind::Union(vec![height(), need(by_size)]))),
        ("fullPage", or(Kind::Bool, Value::Bool(false))),
        ("shot", opt(Kind::Union(vec![selector(), need(shot)]))),
        ("mocks", mocks()),
        ("steps", list(step(), 60)),
        ("phoneSteps", opt(Kind::List(step(), 0, 60))),
        ("nativeRec", opt(native)),
        ("ws", opt(Kind::List(socket, 0, 4))),
    ]));
    Schema {
        missing: Missing::Required,
        kind: loose(vec![
            ("group", need(text(1, 80))),
            ("now", opt(Kind::Text(vec![Check::Pattern(Exp::new(DATETIME), "Invalid ISO datetime".into())]))),
            ("target", or(target(), Value::text("app"))),
            ("hub", opt(hub_seed())),
            ("mocks", mocks()),
            ("boards", need(Kind::List(board, 1, 60))),
        ]),
    }
}

/// Replaces the relative times in mock data (`resolveTimes`); `now` in ms.
pub fn resolve_times(value: &Value, now: f64) -> Result<Value, String> {
    Ok(match value {
        Value::Arr(items) => Value::Arr(items.iter().map(|v| resolve_times(v, now)).collect::<Result<_, _>>()?),
        Value::Obj(members) => {
            if let [(key, Value::Str(span))] = members.as_slice() {
                if ["$ago", "$agoMs", "$in", "$inMs"].contains(&key.as_str()) {
                    let Some(m) = exp!(r"^(\d+(?:\.\d+)?)([smhd])$").exec(span) else {
                        return Err(format!("time \"{span}\": use a number and s, m, h or d (like 40m)"));
                    };
                    let unit = match m.text(2) {
                        "s" => 1000.0,
                        "m" => 60_000.0,
                        "h" => 3_600_000.0,
                        _ => 86_400_000.0,
                    };
                    let span = m.text(1).parse::<f64>().expect("digits") * unit;
                    let at = if key.starts_with("$in") { now + span } else { now - span };
                    if key.ends_with("Ms") {
                        return Ok(Value::number(at));
                    }
                    if at.abs() > 8.64e15 || at.is_nan() {
                        return Err("Invalid time value".into());
                    }
                    return Ok(Value::text(local_time::iso(at.trunc())));
                }
            }
            Value::Obj(members.iter().map(|(k, v)| Ok::<_, String>((k.clone(), resolve_times(v, now)?))).collect::<Result<_, _>>()?)
        }
        other => other.clone(),
    })
}

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

fn refused(file: &str, fail: &Fail) -> String {
    let path = fail.path.join(".");
    format!("{file}: {}: {}", if path.is_empty() { "(file)" } else { &path }, fail.message)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Reads one scenario file into render jobs, computer first then phone for each board (`parseScenarioFile`).
pub fn parse_scenario_file(body: &str, file: &str) -> Result<Vec<Value>, String> {
    static FILE: OnceLock<Schema> = OnceLock::new();
    static HUB: OnceLock<Schema> = OnceLock::new();
    let raw = js_coerce::as_parsed(Value::parse(body).ok_or_else(|| format!("{file}: not valid JSON (it cannot be read)"))?);
    let f = parse(FILE.get_or_init(file_schema), Some(&raw)).map_err(|e| refused(file, &e))?.unwrap_or(Value::Null);
    let now = local_time::parse_date(f.get("now").and_then(Value::as_str).unwrap_or(DEFAULT_NOW), &Utc).unwrap_or(f64::NAN);
    let mut jobs = Vec::new();
    for b in items(f.get("boards")) {
        let target = b.get("target").or_else(|| f.get("target")).and_then(Value::as_str).unwrap_or("app");
        let (id, route) = (word(b, "id"), word(b, "route"));
        // A route fits its target: the interface's pages are #/…, the hub's are a tab or a path.
        if target == "app" && !route.starts_with("#/") {
            return Err(format!("{file}: board {id}: route {route} is a hub address; add \"target\": \"hub\""));
        }
        if target == "hub" && route.starts_with("#/") {
            return Err(format!("{file}: board {id}: a hub board's route is a tab like #settings or a path like /connect"));
        }
        for viewport in items(b.get("viewports")).iter().filter_map(Value::as_str) {
            let phone = viewport == "phone";
            let (width, default_height) = viewport_size(viewport);
            let height = b.get("height").and_then(|h| if h.as_f64().is_some() { Some(h) } else { h.get(viewport) });
            let shot = b.get("shot").and_then(|s| if s.as_str().is_some() { Some(s) } else { s.get(viewport) });
            let mut mocks = Vec::new();
            for m in items(b.get("mocks")).iter().chain(items(f.get("mocks"))) {
                let mut mock = m.clone();
                if let Value::Obj(members) = &mut mock {
                    for (_, v) in members.iter_mut().filter(|(k, _)| k == "json") {
                        *v = resolve_times(v, now)?;
                    }
                }
                mocks.push(mock);
            }
            let steps = b.get("phoneSteps").filter(|_| phone).or_else(|| b.get("steps"));
            let title = word(b, "title");
            let mut job: Vec<(&str, Value)> = vec![
                ("name", Value::text(format!("{id}{}.dc.html", if phone { "Phone" } else { "" }))),
                ("title", Value::text(if phone { format!("{title} · בטלפון") } else { title.to_string() })),
                ("group", Value::text(word(&f, "group"))),
                ("file", Value::text(file)),
                ("viewport", Value::text(viewport)),
                ("width", Value::number(width.into())),
                ("height", height.cloned().unwrap_or_else(|| Value::number(default_height.into()))),
                ("locale", Value::text(word(b, "locale"))),
                ("route", Value::text(route)),
                ("fullPage", b.get("fullPage").cloned().unwrap_or(Value::Bool(false))),
            ];
            job.extend(shot.map(|s| ("shot", s.clone())));
            job.push(("mocks", Value::Arr(mocks)));
            job.extend(steps.map(|s| ("steps", s.clone())));
            job.push(("now", Value::number(now)));
            job.push(("target", Value::text(target)));
            if target == "hub" {
                let empty = Value::Obj(Vec::new());
                let seed = resolve_times(b.get("hub").or_else(|| f.get("hub")).unwrap_or(&empty), now)?;
                // Only a time written where an object belongs fails here; the TypeScript then lists every issue.
                let seed = parse(HUB.get_or_init(|| Schema { kind: hub_seed(), missing: Missing::Required }), Some(&seed)).map_err(|e| refused(file, &e))?;
                job.extend(seed.map(|s| ("hub", s)));
            }
            for key in ["nativeRec", "ws"] {
                job.extend(b.get(key).map(|v| (key, v.clone())));
            }
            jobs.push(Value::Obj(job.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
        }
    }
    Ok(jobs)
}

/// Reads several files and checks that no board name is used twice (`parseScenarios`): every job, and an error line per
/// file that could not be read. A file is `(name, text)`.
pub fn parse_scenarios(files: &[(String, String)]) -> (Vec<Value>, Vec<String>) {
    let mut jobs: Vec<Value> = Vec::new();
    let mut errors = Vec::new();
    let mut seen: std::collections::HashMap<String, &str> = std::collections::HashMap::new();
    for (name, body) in files {
        match parse_scenario_file(body, name) {
            Ok(made) => {
                for job in made {
                    let board = word(&job, "name").to_string();
                    if let Some(other) = seen.get(&board) {
                        errors.push(format!("{name}: board {board} is already in {other}"));
                        break;
                    }
                    seen.insert(board, name);
                    jobs.push(job);
                }
            }
            Err(e) => errors.push(e),
        }
    }
    (jobs, errors)
}
