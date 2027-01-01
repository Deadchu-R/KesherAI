//! The design render's support for the Kesher Cloud hub page (SD5.6), as a library: the same decisions, texts and
//! scripts as packages/core/src/design-hub.ts, which stays the one in use: change both together. Nothing calls it yet.
//! The disk and the network are behind [`HubFiles`] and [`HubNet`]. A seed is the JSON object
//! [`crate::design_scenarios`] makes. `tests/design_hub.rs` replays a fixture that the TypeScript writes
//! (packages/core/src/design-hub.identity.test.ts).

use std::path::{Component, Path, PathBuf, MAIN_SEPARATOR, MAIN_SEPARATOR_STR};

use crate::js_coerce;
use crate::json::Value;
use crate::{local_time, web_files};

/// Where the hub's static files are in the repo.
pub const HUB_PUBLIC: &str = "apps/hub/public";

/// The hub's public address, shown in boards instead of the render's own local one.
pub const HUB_PUBLIC_ORIGIN: &str = "https://hub.roeetal.com";

/// This render's browser as a device of the hub.
pub const HUB_DEVICE_ID: &str = "design-phone";

/// The address the local server listens on (this computer only) and its port (any free one).
pub const HUB_HOST: &str = "127.0.0.1";
/// See [`HUB_HOST`].
pub const HUB_PORT: u16 = 0;

/// The hub's Web Push key as the page checks it: a fixed fake, never a real key.
pub fn fake_vapid() -> String {
    format!("B{}", "x".repeat(86))
}

/// The first part of a PC's opt-in the hub page needs to list it (`PC_OPT_IN`).
pub fn pc_opt_in() -> Value {
    let flags = [("appear", true), ("acceptTasks", true), ("acceptLocal", true), ("acceptAntigravity", true), ("reportLinks", false), ("reportActivity", true), ("reportFileNames", false), ("connector", true)];
    Value::Obj(flags.iter().map(|(k, v)| ((*k).to_string(), Value::Bool(*v))).collect())
}

/// The disk as the hub's file lookup needs it.
pub trait HubFiles {
    /// `path.resolve(root)`: absolute, without `.` and `..` steps.
    fn resolve_root(&self, root: &str) -> String;
    /// Whether the path exists and is a file.
    fn is_file(&self, path: &str) -> bool;
    /// The file's bytes; `None` when it cannot be read.
    fn read(&self, path: &str) -> Option<Vec<u8>>;
}

/// The real disk.
pub struct DiskFiles;

impl HubFiles for DiskFiles {
    fn resolve_root(&self, root: &str) -> String {
        let path = Path::new(if root.is_empty() { "." } else { root });
        let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
        normalized(&absolute).to_string_lossy().into_owned()
    }

    fn is_file(&self, path: &str) -> bool {
        Path::new(path).is_file()
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        std::fs::read(path).ok()
    }
}

/// A path without `.` and `..` steps and repeated separators, by its text alone.
fn normalized(path: &Path) -> PathBuf {
    let mut out: Vec<Component<'_>> = Vec::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => match out.last() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                Some(Component::RootDir | Component::Prefix(_)) => {}
                _ => out.push(part),
            },
            other => out.push(other),
        }
    }
    if out.is_empty() {
        return PathBuf::from(".");
    }
    out.iter().collect()
}

/// The file a request path means, only ever inside the hub's folder (`hubStaticFile`). The check is on the text of the
/// path, as in the TypeScript: a link inside the folder is followed wherever it leads.
pub fn hub_static_file(files: &dyn HubFiles, root: &str, url_path: &str) -> Option<String> {
    let mut p = web_files::decode(url_path)?;
    if p.contains(['\0', '\\']) {
        return None;
    }
    match p.as_str() {
        "/" => p = "/index.html".into(),
        "/connect" => p = "/connect.html".into(),
        "/__blank" => return None,
        _ => {}
    }
    let base = files.resolve_root(root);
    let file = resolved(&base, &format!(".{p}"));
    let inside = format!("{base}{MAIN_SEPARATOR}");
    if file != base && !file.starts_with(&inside) {
        return None;
    }
    files.is_file(&file).then_some(file)
}

/// `path.resolve(base, relative)` for an absolute, normal `base` and a `relative` that starts with `.`. The steps are
/// joined as text, so a step such as `C:` never replaces the path.
fn resolved(base: &str, relative: &str) -> String {
    // The part of `base` no `..` removes: the root (and on Windows the drive).
    let fixed: PathBuf = Path::new(base).components().take_while(|c| matches!(c, Component::Prefix(_) | Component::RootDir)).collect();
    let fixed = fixed.to_string_lossy().into_owned();
    let mut parts: Vec<&str> = base.get(fixed.len()..).unwrap_or_default().split(MAIN_SEPARATOR).filter(|s| !s.is_empty()).collect();
    for step in relative.split('/') {
        match step {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    let joined = parts.join(MAIN_SEPARATOR_STR);
    let gap = if fixed.is_empty() || fixed.ends_with(MAIN_SEPARATOR) || joined.is_empty() { "" } else { MAIN_SEPARATOR_STR };
    format!("{fixed}{gap}{joined}")
}

/// `path.extname`: from the last dot of the name, unless the name starts with it.
fn extension(file: &str) -> &str {
    let name = file.rsplit(['/', MAIN_SEPARATOR]).next().unwrap_or_default();
    match name.rfind('.') {
        Some(at) if at > 0 && name != ".." => &name[at..],
        _ => "",
    }
}

fn content_type(extension: &str) -> &'static str {
    match extension {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json",
        ".webmanifest" => "application/manifest+json",
        ".png" => "image/png",
        _ => "application/octet-stream",
    }
}

/// One answer of the local server.
#[derive(Debug, Clone, PartialEq)]
pub struct HubReply {
    /// The HTTP status.
    pub status: u16,
    /// The headers the server sets, in order.
    pub headers: Vec<(&'static str, &'static str)>,
    /// The body.
    pub body: Vec<u8>,
}

/// What the server of `startHubServer` answers a request for `url` (the request line's target).
pub fn hub_answer(files: &dyn HubFiles, root: &str, url: Option<&str>) -> HubReply {
    let path = url.unwrap_or("/").split('?').next().unwrap_or("/");
    let plain = |status, body: &str| HubReply { status, headers: Vec::new(), body: body.as_bytes().to_vec() };
    if path == "/__blank" {
        return HubReply { status: 200, headers: vec![("content-type", "text/html; charset=utf-8")], body: b"<!doctype html><title>seed</title>".to_vec() };
    }
    let Some(file) = hub_static_file(files, root, path) else { return plain(404, "not found") };
    match files.read(&file) {
        Some(body) => HubReply { status: 200, headers: vec![("content-type", content_type(extension(&file))), ("cache-control", "no-store")], body },
        None => plain(500, "error"),
    }
}

/// The network as `startHubServer` needs it.
pub trait HubNet {
    /// Listens on `host` and `port` (0: any free one), answering with [`hub_answer`]; the port it got, if it has one.
    fn listen(&mut self, host: &str, port: u16) -> Result<Option<u16>, String>;
}

/// Starts the local server and gives its origin.
pub fn start_hub_server(net: &mut dyn HubNet) -> Result<String, String> {
    let port = net.listen(HUB_HOST, HUB_PORT)?.ok_or_else(|| "no port for the hub server".to_string())?;
    Ok(format!("http://{HUB_HOST}:{port}"))
}

type Members = Vec<(String, Value)>;

fn member(key: &str, value: Value) -> (String, Value) {
    (key.to_string(), value)
}

/// An object literal with spreads: a key written again keeps its place and takes the last value, whole-number keys first.
fn object(members: Members) -> Value {
    js_coerce::as_parsed(Value::Obj(members))
}

/// `...v` for an object (nothing for `undefined`).
fn spread(v: Option<&Value>) -> Members {
    match v {
        Some(Value::Obj(m)) => m.clone(),
        _ => Vec::new(),
    }
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn num(x: f64) -> Value {
    Value::number(x)
}

/// What the hub page reads from `/api/state` for a signed-in owner (`hubOwnerState`).
pub fn hub_owner_state(seed: &Value, presence: &[Value]) -> Value {
    let devices = presence
        .iter()
        .map(|d| {
            let mut m = spread(Some(d));
            m.extend([
                member("publicKey", Value::text("")),
                member("busy", Value::Bool(false)),
                member("optIn", pc_opt_in()),
                member("agents", Value::Arr(Vec::new())),
                member("fingerprint", Value::text("4f2a 91c0 7be3 d518")),
            ]);
            object(m)
        })
        .collect();
    let agents = vec![member("kept", num(0.0)), member("writtenToday", num(0.0)), member("freeWrites", num(1000.0))];
    let mut m = vec![
        member("devices", Value::Arr(devices)),
        member("paused", Value::Bool(false)),
        member("cloudOff", Value::Bool(false)),
        member("cloudReady", Value::Bool(true)),
        member("queued", num(0.0)),
        member("agents", Value::Obj(agents)),
        member("connections", Value::Arr(Vec::new())),
        member("audit", Value::Arr(Vec::new())),
    ];
    m.extend(spread(seed.get("owner")));
    object(m)
}

/// The tasks the hub page keeps in the browser, filled in, newest first (`hubTasks`).
pub fn hub_tasks(seed: &Value, now: f64) -> Vec<Value> {
    items(seed, "tasks")
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let created = match t.get("createdAt") {
                Some(v @ Value::Num(_)) => v.clone(),
                _ => num(now - (i + 1) as f64 * 3_600_000.0),
            };
            let status = t.get("status").and_then(Value::as_str).unwrap_or("done").to_string();
            let history = match t.get("history") {
                Some(h @ Value::Arr(_)) => h.clone(),
                _ => Value::Arr(vec![object(vec![member("t", created.clone()), member("he", Value::text("נוצרה")), member("en", Value::text("Created"))])]),
            };
            let mut m = vec![member("taskId", Value::text(format!("t{}", i + 1)))];
            for (key, value) in [("title", "Task"), ("spec", ""), ("executor", "auto"), ("ifOffline", "cloud"), ("route", "pc")] {
                m.push(member(key, Value::text(value)));
            }
            m.push(member("to", Value::Null));
            m.push(member("toName", Value::text("")));
            m.extend(spread(Some(t)));
            m.extend([member("createdAt", created), member("status", Value::Str(status)), member("history", history)]);
            object(m)
        })
        .collect()
}

/// A run's complete state from the few fields a scenario gives (`hubAgentState`).
pub fn hub_agent_state(s: &Value, run_id: &str, now: f64) -> Value {
    let state = match s.get("state") {
        None | Some(Value::Null) => "running".to_string(),
        Some(v) => js_coerce::string(v),
    };
    let mut m = vec![
        member("runId", Value::text(run_id)),
        member("title", Value::text("Agent")),
        member("source", Value::text("inbox")),
        member("state", Value::text("running")),
        member("step", num(0.0)),
        member("startedAt", num(now - 600_000.0)),
        member("lastEventAt", num(now - 20_000.0)),
        member("files", num(0.0)),
        member("fileNames", Value::Arr(Vec::new())),
    ];
    if ["done", "failed", "cancelled"].contains(&state.as_str()) {
        m.push(member("endedAt", num(now - 120_000.0)));
    }
    m.extend(spread(Some(s)));
    object(m)
}

/// The PC a part of the seed names, which must be one of its `pcs`.
fn known_pc<'a>(seed: &Value, part: &'a Value, what: &str) -> Result<&'a str, String> {
    let pc = text(part, "pc");
    if !items(seed, "pcs").iter().any(|p| text(p, "id") == pc) {
        return Err(format!("hub seed: {what} on PC \"{pc}\", which is not in \"pcs\""));
    }
    Ok(pc)
}

/// Fills a hub board's seed in: complete tasks, complete run states, numbered events (`hubPlan`).
pub fn hub_plan(seed: &Value, now: f64) -> Result<Value, String> {
    let mut agents = Vec::new();
    for a in items(seed, "agents") {
        let run = text(a, "runId");
        let pc = known_pc(seed, a, &format!("the run {run} is"))?;
        let state = hub_agent_state(a.get("state").unwrap_or(&Value::Null), run, now);
        let all = items(a, "events");
        let events = all
            .iter()
            .enumerate()
            .map(|(i, e)| {
                let mut m = vec![member("seq", num((i + 1) as f64)), member("t", num(now - (all.len() - i) as f64 * 30_000.0))];
                m.extend(spread(Some(e)));
                object(m)
            })
            .collect();
        agents.push(object(vec![member("pc", Value::text(pc)), member("runId", Value::text(run)), member("state", state), member("events", Value::Arr(events))]));
    }
    let mut boards = Vec::new();
    for b in items(seed, "boards") {
        let pc = known_pc(seed, b, "the board is")?;
        let filled: Vec<Value> = items(b, "items")
            .iter()
            .enumerate()
            .map(|(n, i)| {
                let mut m = vec![
                    member("id", Value::text(format!("t{}", n + 1))),
                    member("status", Value::text("open")),
                    member("size", Value::text("big")),
                    member("priority", num(5.0)),
                    member("at", num(now - (n + 1) as f64 * 600_000.0)),
                ];
                m.extend(spread(Some(i)));
                object(m)
            })
            .collect();
        let done = match b.get("doneTotal") {
            None | Some(Value::Null) => num(filled.iter().filter(|i| text(i, "status") == "done").count() as f64),
            Some(v) => v.clone(),
        };
        boards.push(object(vec![member("pc", Value::text(pc)), member("rev", num(40.0)), member("items", Value::Arr(filled)), member("doneTotal", done), member("at", num(now))]));
    }
    let mut quotas = Vec::new();
    for q in items(seed, "quotas") {
        let pc = known_pc(seed, q, "the quotas are")?;
        let rows = quota_rows::clean(q.get("items"));
        quotas.push(object(vec![member("pc", Value::text(pc)), member("items", Value::Arr(rows)), member("at", num(now))]));
    }
    let mut work = Vec::new();
    for w in items(seed, "claudeWork") {
        let pc = known_pc(seed, w, "the agents' work is")?;
        let kept = |key: &str| w.get(key).cloned().unwrap_or(Value::Arr(Vec::new()));
        work.push(object(vec![member("pc", Value::text(pc)), member("sessions", kept("sessions")), member("running", kept("running")), member("at", num(now))]));
    }
    // The range of a JavaScript `Date`.
    if !now.is_finite() || now.abs() > 8.64e15 {
        return Err("Invalid time value".into());
    }
    let chat = items(seed, "taskChat");
    let chat: Vec<Value> = chat
        .iter()
        .enumerate()
        .map(|(i, message)| {
            let mut m = vec![member("id", Value::text(format!("m{}", i + 1))), member("at", num(now - (chat.len() - i) as f64 * 60_000.0))];
            m.extend(spread(Some(message)));
            object(m)
        })
        .collect();
    let mut plan = vec![member("deviceId", Value::text(HUB_DEVICE_ID))];
    plan.extend(seed.get("device").filter(|d| matches!(d, Value::Obj(_))).map(|d| member("device", d.clone())));
    plan.extend([
        member("nowIso", Value::text(local_time::iso(now.trunc()))),
        member("optIn", pc_opt_in()),
        member("pcs", Value::Arr(items(seed, "pcs").to_vec())),
        member("tasks", Value::Arr(hub_tasks(seed, now))),
        member("agents", Value::Arr(agents)),
        member("boards", Value::Arr(boards)),
        member("quotas", Value::Arr(quotas)),
        member("claudeWork", Value::Arr(work)),
        member("taskChat", Value::Arr(chat)),
    ]);
    Ok(object(plan))
}

/// Where the hub's public folder is, in a repo (`path.join`).
pub fn hub_public_dir(repo: &str) -> String {
    let joined = if repo.is_empty() { PathBuf::from(HUB_PUBLIC) } else { PathBuf::from(format!("{}/{HUB_PUBLIC}", repo.trim_end_matches(['/', '\\']))) };
    normalized(&joined).to_string_lossy().into_owned()
}

/// `cleanProviderQuotas`: the clean rows of a quotas snapshot from anywhere untrusted; a bad row is dropped.
pub fn clean_provider_quotas(x: Option<&Value>) -> Vec<Value> {
    quota_rows::clean(x)
}

/// `cleanProviderQuotas` of packages/shared/src/provider-quotas.ts, which [`hub_plan`] runs over a seed's quotas.
mod quota_rows {
    use super::{member, object, Members};
    use crate::json::Value;
    use kesher_base::js;

    const ITEMS: usize = 24;
    const BARS: usize = 8;
    const NAME: usize = 60;
    const LABEL: usize = 40;
    const MOVES: usize = 6;
    const SOURCES: usize = 8;
    const KINDS: [&str; 11] = ["antigravity", "ghostcli", "opencode", "gemini", "gemini-code", "gemini-chat", "free", "local", "claude", "codex", "batch"];
    const STATES: [&str; 5] = ["ok", "low", "out", "off", "unknown"];
    const OFF_WHY: [&str; 3] = ["not-installed", "signed-out", "api-key"];
    const SAFE: f64 = 9_007_199_254_740_991.0;

    fn get<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
        v.and_then(|v| v.get(key))
    }

    fn finite(v: Option<&Value>) -> Option<f64> {
        match v {
            Some(v @ Value::Num(_)) => v.as_f64().filter(|x| x.is_finite()),
            _ => None,
        }
    }

    /// A whole number of at least 0, below 2^53.
    fn n0(v: Option<&Value>) -> Option<f64> {
        finite(v).filter(|x| (0.0..=SAFE).contains(x)).map(f64::floor)
    }

    /// A text on one line, trimmed and cut.
    fn line(v: Option<&Value>, max: usize) -> String {
        v.and_then(Value::as_str).map_or_else(String::new, |s| js::head(js::trim(&js::one_space(s)), max).to_string())
    }

    fn put(m: &mut Members, key: &str, v: Option<f64>) {
        m.extend(v.map(|x| member(key, Value::number(x))));
    }

    fn put_value(m: &mut Members, key: &str, v: Option<Value>) {
        m.extend(v.map(|x| member(key, x)));
    }

    fn put_text(m: &mut Members, key: &str, v: &str) {
        put_value(m, key, (!v.is_empty()).then(|| Value::text(v)));
    }

    /// `Math.round` of a number of at least 0.
    fn round(x: f64) -> f64 {
        x.floor() + if x - x.floor() >= 0.5 { 1.0 } else { 0.0 }
    }

    fn not_zero(v: Option<f64>) -> Option<f64> {
        v.filter(|x| *x != 0.0)
    }

    fn one_of(v: Option<&Value>, list: &[&str]) -> Option<String> {
        v.and_then(Value::as_str).filter(|s| list.contains(s)).map(str::to_string)
    }

    fn some_list(v: Option<&Value>, max: usize, row: impl Fn(&Value) -> Option<Value>) -> Option<Value> {
        let Some(Value::Arr(all)) = v else { return None };
        let out: Vec<Value> = all.iter().take(max).filter_map(row).collect();
        (!out.is_empty()).then_some(Value::Arr(out))
    }

    fn counts(x: Option<&Value>) -> Option<Members> {
        let mut m = vec![member("runs", Value::number(n0(get(x, "runs"))?))];
        for key in ["done", "partial", "failed", "rateLimited"] {
            put(&mut m, key, n0(get(x, key)));
        }
        Some(m)
    }

    fn by_task(x: Option<&Value>, all_time: bool) -> Option<Value> {
        let mut m = vec![member("tasks", Value::number(n0(get(x, "tasks"))?))];
        for key in ["done", "failed", "stopped", "server", "limited"] {
            put(&mut m, key, Some(n0(get(x, key)).unwrap_or(0.0)));
        }
        put(&mut m, "successPct", n0(get(x, "successPct")).filter(|p| *p <= 100.0));
        if all_time {
            put(&mut m, "successPctAll", n0(get(x, "successPctAll")).filter(|p| *p <= 100.0));
        }
        Some(object(m))
    }

    fn moved(r: &Value) -> Option<Value> {
        let name = line(r.get("name"), NAME);
        let tasks = not_zero(n0(r.get("tasks")))?;
        (!name.is_empty()).then(|| object(vec![member("name", Value::Str(name)), member("tasks", Value::number(tasks))]))
    }

    fn week(x: Option<&Value>) -> Option<Value> {
        let tokens = n0(get(x, "tokens")).unwrap_or(0.0);
        let cache = n0(get(x, "cacheRead")).unwrap_or(0.0);
        (tokens != 0.0 || cache != 0.0).then(|| object(vec![member("tokens", Value::number(tokens)), member("cacheRead", Value::number(cache))]))
    }

    fn source(r: &Value) -> Option<Value> {
        let label = line(r.get("label"), NAME);
        let kind = one_of(r.get("kind"), &["tasks", "remote", "bootkeh", "chat"])?;
        let share = finite(r.get("share")).map_or(0.0, |x| x.clamp(0.0, 1.0));
        (!label.is_empty()).then(|| {
            object(vec![
                member("kind", Value::Str(kind)),
                member("label", Value::Str(label)),
                member("tokens", Value::number(n0(r.get("tokens")).unwrap_or(0.0))),
                member("cacheRead", Value::number(n0(r.get("cacheRead")).unwrap_or(0.0))),
                member("share", Value::number(share)),
            ])
        })
    }

    fn bar(b: &Value) -> Option<Value> {
        let label = line(b.get("label"), LABEL);
        if label.is_empty() {
            return None;
        }
        let mut m = vec![member("label", Value::Str(label))];
        put(&mut m, "left", finite(b.get("left")).map(|x| x.clamp(0.0, 1.0)));
        put(&mut m, "used", n0(b.get("used")));
        put(&mut m, "limit", not_zero(n0(b.get("limit"))));
        put(&mut m, "resetAt", not_zero(n0(b.get("resetAt"))));
        put(&mut m, "pace", finite(b.get("pace")).filter(|p| *p > 0.0).map(|p| p.min(1.0)));
        put(&mut m, "outAt", not_zero(n0(b.get("outAt"))));
        Some(object(m))
    }

    fn row(q: &Value) -> Option<Value> {
        let name = line(q.get("name"), NAME);
        let id = q.get("id").and_then(Value::as_str)?;
        let id_fits = (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if !id_fits || name.is_empty() {
            return None;
        }
        let kind = one_of(q.get("kind"), &KINDS)?;
        let h = q.get("health");
        let (ms, at) = (n0(get(h, "ms")), not_zero(n0(get(h, "at"))));
        let total = q.get("total");
        let avg = finite(q.get("avgMinutes")).filter(|x| *x >= 0.0).map(|x| round(x.min(10_000.0) * 10.0) / 10.0);
        let bars = match q.get("bars") {
            Some(Value::Arr(all)) => all.iter().take(BARS).filter_map(bar).collect(),
            _ => Vec::new(),
        };
        let mut m = vec![
            member("id", Value::text(id)),
            member("kind", Value::Str(kind)),
            member("group", Value::text(if q.get("group").and_then(Value::as_str) == Some("chat") { "chat" } else { "tasks" })),
            member("name", Value::Str(name)),
            member("state", Value::Str(one_of(q.get("state"), &STATES).unwrap_or_else(|| "unknown".into()))),
            member("bars", Value::Arr(bars)),
        ];
        put_value(&mut m, "today", counts(q.get("today")).map(object));
        put(&mut m, "tokensToday", not_zero(n0(q.get("tokensToday"))));
        put(&mut m, "cacheReadToday", not_zero(n0(q.get("cacheReadToday"))));
        put_value(&mut m, "week", week(q.get("week")));
        put_value(&mut m, "sources", some_list(q.get("sources"), SOURCES, source));
        put_value(
            &mut m,
            "total",
            counts(total).map(|mut c| {
                put(&mut c, "since", not_zero(n0(get(total, "since"))));
                object(c)
            }),
        );
        put(&mut m, "avgMinutes", avg);
        put_value(&mut m, "byTask", by_task(q.get("byTask"), true));
        put_value(&mut m, "todayByTask", by_task(q.get("todayByTask"), false));
        if let (Some(ms), Some(at)) = (ms, at) {
            let health = vec![
                member("ok", Value::Bool(get(h, "ok") == Some(&Value::Bool(true)))),
                member("model", Value::Str(line(get(h, "model"), NAME))),
                member("ms", Value::number(ms)),
                member("at", Value::number(at)),
            ];
            m.push(member("health", object(health)));
        }
        put(&mut m, "until", not_zero(n0(q.get("until"))));
        put(&mut m, "batchTokens", n0(q.get("batchTokens")));
        put(&mut m, "batchSavedUsd", finite(q.get("batchSavedUsd")).filter(|x| *x >= 0.0).map(|x| round(x.min(1e9) * 10_000.0) / 10_000.0));
        put(&mut m, "lastRateLimitAt", not_zero(n0(q.get("lastRateLimitAt"))));
        put_text(&mut m, "model", &line(q.get("model"), NAME));
        put(&mut m, "readAt", not_zero(n0(q.get("readAt"))));
        put_value(&mut m, "stale", (q.get("stale") == Some(&Value::Bool(true))).then_some(Value::Bool(true)));
        put_value(&mut m, "offWhy", one_of(q.get("offWhy"), &OFF_WHY).map(Value::Str));
        put_value(&mut m, "movedTo", some_list(q.get("movedTo"), MOVES, moved));
        Some(object(m))
    }

    /// The clean rows of a quotas snapshot; a bad row is dropped.
    pub fn clean(x: Option<&Value>) -> Vec<Value> {
        match x {
            Some(Value::Arr(all)) => all.iter().take(ITEMS).filter_map(row).collect(),
            _ => Vec::new(),
        }
    }
}

/// Runs inside the page before the hub page loads: keys, the device and its tasks into IndexedDB, sealed activity.
pub const HUB_SEED_JS: &str = r#"async (plan) => {
  const c = await import("/js/packages/shared/src/hub-crypto.js");
  const me = await c.generateHubKeys(false);
  const hubKey = "design-hub-key";
  const keys = {};
  const presence = [];
  for (const pc of plan.pcs) {
    const k = await c.generateHubKeys(false);
    keys[pc.id] = k;
    // A PC that said it went away (asleep, or restarting for an update) two minutes ago, as the hub lists it.
    const away = pc.away && !pc.online ? { away: { at: new Date(Date.parse(plan.nowIso) - 120000).toISOString(), note: pc.away } } : {};
    presence.push({ id: pc.id, name: pc.name, kind: pc.kind, publicKey: k.publicKey, online: pc.online, lastSeen: plan.nowIso, busy: false, optIn: plan.optIn, agents: [], ...away });
  }
  const envs = [];
  let seq = 1;
  for (const a of plan.agents) {
    const env = await c.sealMessage({ from: a.pc, to: plan.deviceId, kind: "agent_event" }, { type: "agent_event", runId: a.runId, state: a.state, events: a.events }, keys[a.pc].privateKey, me.publicKey);
    env.run = a.runId; env.n = a.events.length; env.seq = seq++; env.at = a.state.lastEventAt;
    envs.push(env);
  }
  const boardEnvs = [];
  for (const b of plan.boards) boardEnvs.push(await c.sealMessage({ from: b.pc, to: plan.deviceId, kind: "board" }, { type: "board", rev: b.rev, items: b.items, doneTotal: b.doneTotal, at: b.at }, keys[b.pc].privateKey, me.publicKey));
  for (const q of plan.quotas) boardEnvs.push(await c.sealMessage({ from: q.pc, to: plan.deviceId, kind: "quotas" }, { type: "quotas", items: q.items, at: q.at }, keys[q.pc].privateKey, me.publicKey));
  for (const w of plan.claudeWork) boardEnvs.push(await c.sealMessage({ from: w.pc, to: plan.deviceId, kind: "claude_work" }, { type: "claude_work", sessions: w.sessions, running: w.running, at: w.at }, keys[w.pc].privateKey, me.publicKey));
  const db = await new Promise((ok, fail) => {
    const r = indexedDB.open("kesher-hub", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
  const put = (k, v) => new Promise((ok, fail) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(v, k);
    tx.oncomplete = () => ok();
    tx.onerror = () => fail(tx.error);
  });
  if (plan.device) await put("device", { deviceId: plan.deviceId, token: "design-token", hubKey, privateKey: me.privateKey, publicKey: me.publicKey, name: plan.device.name });
  await put("tasks", plan.tasks);
  if (plan.taskChat.length) await put("taskchat", plan.taskChat);
  db.close();
  return { presence, envs, boardEnvs, hubKey };
}"#;

/// Runs in every hub page before its own scripts: the browser looks subscribed to Web Push.
pub const HUB_PUSH_JS: &str = r#"(() => {
  const sub = { toJSON: () => ({ endpoint: "https://push.invalid/design", keys: {} }), unsubscribe: async () => true };
  const reg = { getNotifications: async () => [], pushManager: { getSubscription: async () => (window.__pushOn ? sub : null), subscribe: async () => sub } };
  Object.defineProperty(Notification, "permission", { get: () => "granted" });
  Object.defineProperty(navigator.serviceWorker, "register", { value: async () => reg });
  Object.defineProperty(navigator.serviceWorker, "ready", { get: () => Promise.resolve(reg) });
})()"#;

/// Runs after a hub page is drawn: the render's local address in the texts becomes [`HUB_PUBLIC_ORIGIN`].
pub const HUB_ORIGIN_JS: &str = r#"(() => {
  const local = location.origin, pub = "https://hub.roeetal.com";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.includes(local)) n.nodeValue = n.nodeValue.split(local).join(pub);
  for (const el of document.querySelectorAll("[title]")) if (el.title.includes(local)) el.title = el.title.split(local).join(pub);
})()"#;
