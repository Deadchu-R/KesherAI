//! "Test vision models": ten fixed tasks on local fixture pages (five web pages and five on a Notepad-like window), a
//! point-in-box check and the runner, as packages/core/src/vision-bench.ts has them. A library nothing calls yet: the
//! runner asks its host to load, draw and ask, so a test passes a fake.

use crate::json::Value;

/// Points this close outside the box still count (anti-aliased edges, a model aiming at the border).
const SLACK: f64 = 4.0;

/// One task: a page with one `#target` element and how a person would describe it.
#[derive(Debug, Clone, PartialEq)]
pub struct BenchTask {
    pub id: String,
    /// `web` or `notepad`.
    pub kind: &'static str,
    pub query: String,
    pub html: String,
}

/// A box: x, y, width, height.
pub type Rect = [f64; 4];

/// A drawn task: the picture's size and the target's box in its pixels.
#[derive(Debug, Clone, PartialEq)]
pub struct Drawn {
    pub width: f64,
    pub height: f64,
    pub target: Rect,
}

/// What one grounding call found.
#[derive(Debug, Clone, PartialEq)]
pub enum GroundResult {
    Found { x: f64, y: f64, confidence: Option<f64>, ms: f64 },
    NotFound { why: String, ms: f64 },
}

/// One task's result for one model.
#[derive(Debug, Clone, PartialEq)]
pub struct BenchTaskResult {
    pub id: String,
    pub ok: bool,
    pub ms: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub confidence: Option<f64>,
    pub error: Option<String>,
}

/// One model's results.
#[derive(Debug, Clone, PartialEq)]
pub struct BenchModelResult {
    pub model: String,
    pub name: String,
    pub right: usize,
    pub of: usize,
    /// The median time per task, ms.
    pub median_ms: f64,
    /// How long loading the model took, ms.
    pub load_ms: f64,
    pub tasks: Vec<BenchTaskResult>,
    pub error: Option<String>,
}

/// One test run.
#[derive(Debug, Clone, PartialEq)]
pub struct BenchRun {
    pub at: String,
    pub models: Vec<BenchModelResult>,
}

/// A model to test: its id and name.
#[derive(Debug, Clone, PartialEq)]
pub struct BenchModel {
    pub id: String,
    pub name: String,
}

/// What the runner needs from its host; an error is the message of the failure.
pub trait BenchHost {
    /// Loads a model into the vision slot; its time, ms.
    fn load(&mut self, model: &BenchModel) -> Result<f64, String>;
    /// Asks a model where the query is in the drawn page.
    fn ground(&mut self, model: &BenchModel, drawn: &Drawn, query: &str) -> Result<GroundResult, String>;
    /// Draws a task's page (once per task; every model sees the same picture).
    fn draw(&mut self, task: &BenchTask) -> Result<Drawn, String>;
    /// After each task: done, of, the model's id.
    fn progress(&mut self, _done: usize, _of: usize, _model: &str) {}
    /// Whether the user stopped the run.
    fn aborted(&self) -> bool {
        false
    }
}

fn page(body: &str, css: &str) -> String {
    format!(
        r##"<!doctype html><html><head><meta charset="utf-8"><style>*{{box-sizing:border-box}}body{{margin:0;font:15px "Segoe UI",system-ui,sans-serif;color:#1b1b1f;background:#fff}}{css}</style></head><body>{body}</body></html>"##
    )
}

const NOTEPAD_CSS: &str = concat!(
    ".np{position:fixed;inset:0;display:flex;flex-direction:column;background:#f3f3f3}.tabs{height:40px;display:flex;align-items:end;gap:4px;padding:0 8px;background:#e9e9e9}",
    ".tab{height:32px;display:flex;align-items:center;gap:10px;padding:0 10px;background:#fbfbfb;border-radius:8px 8px 0 0;font-size:13px}.x,.plus{border:0;background:none;font-size:14px;width:24px;height:24px;border-radius:4px}",
    ".menu{height:36px;display:flex;align-items:center;gap:2px;padding:0 6px;background:#fbfbfb;border-bottom:1px solid #e5e5e5}.menu button{border:0;background:none;padding:6px 10px;font-size:13px;border-radius:4px}",
    ".gear{margin-inline-start:auto;width:32px;height:28px}.text{flex:1;background:#fff;padding:12px 16px;font:15px Consolas,monospace;white-space:pre}",
    ".status{height:28px;display:flex;align-items:center;font-size:12px;color:#444;background:#f3f3f3;border-top:1px solid #e5e5e5}.status span{padding:0 14px;border-inline-end:1px solid #ddd}",
);

const GEAR_SVG: &str = r##"<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>"##;

const FORM_CSS: &str = ".card{max-width:520px;margin:60px auto;padding:28px;border:1px solid #ddd;border-radius:12px}label{display:block;margin:12px 0 4px}input[type=text],input[type=email]{width:100%;padding:9px;border:1px solid #bbb;border-radius:6px}.row{display:flex;gap:10px;margin-top:22px}.row button{padding:10px 18px;border-radius:8px;border:0;font-size:15px}";

/// The Notepad-like window with `#target` on one of its parts.
fn notepad(target: &str) -> String {
    let t = |k: &str| if k == target { r#" id="target""# } else { "" };
    let body = format!(
        r##"<div class="np"><div class="tabs"><div class="tab">Untitled<button class="x" aria-label="Close tab">✕</button></div><button class="plus"{plus} aria-label="New tab">+</button></div><div class="menu"><button{file}>File</button><button{edit}>Edit</button><button>View</button><button class="gear"{gear} aria-label="Settings">{GEAR_SVG}</button></div><div class="text">Shopping list
- milk
- bread
- coffee</div><div class="status"><span>Ln 4, Col 9</span><span>54 characters</span><span{zoom}>100%</span><span>Windows (CRLF)</span><span>UTF-8</span></div></div>"##,
        plus = t("plus"),
        file = t("file"),
        edit = t("edit"),
        gear = t("gear"),
        zoom = t("zoom"),
    );
    page(&body, NOTEPAD_CSS)
}

/// The ten tasks.
pub fn bench_tasks() -> Vec<BenchTask> {
    let web = |id: &str, query: &str, html: String| BenchTask { id: id.into(), kind: "web", query: query.into(), html };
    let pad = |id: &str, query: &str, target: &str| BenchTask { id: id.into(), kind: "notepad", query: query.into(), html: notepad(target) };
    vec![
        web("web-save", "the blue Save button", page(r##"<div class="card"><h2>Profile</h2><label>Name</label><input type="text" value="Dana"><label>Email</label><input type="email" value="dana@example.com"><div class="row"><button style="background:#d93025;color:#fff">Delete</button><button style="background:#e0e0e0">Cancel</button><button id="target" style="background:#1a73e8;color:#fff">Save</button></div></div>"##, FORM_CSS)),
        web("web-search-icon", "the magnifying glass search icon in the header", page(r##"<header style="display:flex;align-items:center;gap:24px;padding:14px 28px;background:#202124;color:#fff"><b style="font-size:20px">Shop</b><a style="color:#ccc">Deals</a><a style="color:#ccc">Help</a><span style="flex:1"></span><button id="target" aria-label="Search" style="background:none;border:0;padding:6px"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4"><circle cx="11" cy="11" r="7"/><path d="M21 21l-5-5"/></svg></button><button style="background:none;border:0;color:#fff;font-size:20px">🛒</button></header><main style="padding:40px 28px"><h1>Winter sale</h1><p>Up to 40% off coats and boots.</p></main>"##, "")),
        web("web-remember", "the checkbox next to Remember me", page(r##"<div class="card"><h2>Sign in</h2><label>Email</label><input type="email"><div style="display:flex;align-items:center;gap:8px;margin-top:16px"><input id="target" type="checkbox" style="width:18px;height:18px;margin:0"><span>Remember me</span></div><div class="row"><button style="background:#1a73e8;color:#fff">Next</button></div><p style="margin-top:18px"><a href="#" style="color:#1a73e8">Forgot email?</a></p></div>"##, FORM_CSS)),
        web("web-next-arrow", "the right arrow that shows the next photo", page(r##"<div style="position:relative;width:640px;height:360px;margin:50px auto;background:linear-gradient(135deg,#5b8def,#9c6ade);border-radius:12px"><button aria-label="Previous" style="position:absolute;left:12px;top:156px;width:48px;height:48px;border-radius:50%;border:0;background:#fffc;font-size:22px">‹</button><button id="target" aria-label="Next" style="position:absolute;right:12px;top:156px;width:48px;height:48px;border-radius:50%;border:0;background:#fffc;font-size:22px">›</button><div style="position:absolute;bottom:14px;width:100%;text-align:center;color:#fff">2 / 7</div></div>"##, "")),
        web("web-cart-icon", "the shopping cart icon", page(r##"<header style="display:flex;align-items:center;gap:20px;padding:16px 28px;border-bottom:1px solid #ddd"><b style="font-size:20px">Books</b><input type="text" placeholder="Search books" style="flex:1;max-width:360px;padding:8px;border:1px solid #bbb;border-radius:6px"><span style="flex:1"></span><button aria-label="Account" style="background:none;border:0;font-size:22px">👤</button><button id="target" aria-label="Cart" style="background:none;border:0;padding:4px"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#222" stroke-width="2"><path d="M3 4h2l2.4 11h11l2-8H6.2"/><circle cx="9" cy="20" r="1.6"/><circle cx="17" cy="20" r="1.6"/></svg></button></header><main style="padding:30px 28px;display:grid;grid-template-columns:repeat(3,160px);gap:24px"><div style="height:220px;background:#eee"></div><div style="height:220px;background:#e4e4e4"></div><div style="height:220px;background:#eee"></div></main>"##, "")),
        pad("notepad-file", "the File menu", "file"),
        pad("notepad-edit", "the Edit menu", "edit"),
        pad("notepad-gear", "the settings gear icon at the top right", "gear"),
        pad("notepad-zoom", "the zoom level 100% in the status bar", "zoom"),
        pad("notepad-plus", "the plus button that opens a new tab", "plus"),
    ]
}

/// Whether a point is in a box (with [`SLACK`] pixels around it).
pub fn in_box(x: f64, y: f64, r: &Rect) -> bool {
    x >= r[0] - SLACK && y >= r[1] - SLACK && x <= r[0] + r[2] + SLACK && y <= r[1] + r[3] + SLACK
}

/// The median of numbers (0 for none); an even count gives the rounded middle of the two.
pub fn median(list: &[f64]) -> f64 {
    if list.is_empty() {
        return 0.0;
    }
    let mut s = list.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let m = s.len() / 2;
    if s.len() % 2 == 1 {
        s[m]
    } else {
        // JavaScript's Math.round: halves go up.
        ((s[m - 1] + s[m]) / 2.0 + 0.5).floor()
    }
}

/// Runs the test: draws each task once, then asks every model for every task. `at` is the time to record.
///
/// # Errors
/// `Stopped.` when the host reports an abort between two tasks.
pub fn run_vision_bench(host: &mut dyn BenchHost, models: &[BenchModel], tasks: &[BenchTask], at: &str) -> Result<BenchRun, String> {
    let drawn: Vec<Result<Drawn, String>> = tasks.iter().map(|t| host.draw(t)).collect();
    let of = tasks.len() * models.len();
    let mut done = 0;
    let mut out_models = Vec::new();
    for m in models {
        let mut out = BenchModelResult { model: m.id.clone(), name: m.name.clone(), right: 0, of: tasks.len(), median_ms: 0.0, load_ms: 0.0, tasks: Vec::new(), error: None };
        match host.load(m) {
            Ok(ms) => out.load_ms = ms,
            Err(e) => {
                out.error = Some(e);
                done += tasks.len();
                host.progress(done, of, &m.id);
                out_models.push(out);
                continue;
            }
        }
        for (t, pic) in tasks.iter().zip(&drawn) {
            if host.aborted() {
                return Err("Stopped.".into());
            }
            let blank = |ms: f64, error: String| BenchTaskResult { id: t.id.clone(), ok: false, ms, x: None, y: None, confidence: None, error: Some(error) };
            let r = match pic {
                Err(e) => blank(0.0, format!("Could not draw the page: {e}")),
                Ok(pic) => match host.ground(m, pic, &t.query) {
                    Ok(GroundResult::Found { x, y, confidence, ms }) => BenchTaskResult { id: t.id.clone(), ok: in_box(x, y, &pic.target), ms, x: Some(x), y: Some(y), confidence, error: None },
                    Ok(GroundResult::NotFound { why, ms }) => blank(ms, why),
                    Err(e) => blank(0.0, e),
                },
            };
            out.tasks.push(r);
            done += 1;
            host.progress(done, of, &m.id);
        }
        out.right = out.tasks.iter().filter(|t| t.ok).count();
        let times: Vec<f64> = out.tasks.iter().filter(|t| t.ms > 0.0).map(|t| t.ms).collect();
        out.median_ms = median(&times);
        out_models.push(out);
    }
    Ok(BenchRun { at: at.to_string(), models: out_models })
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl BenchTaskResult {
    /// As the TypeScript's `JSON.stringify` has its keys.
    pub fn to_json(&self) -> Value {
        let mut m = vec![("id", Value::text(&self.id)), ("ok", Value::Bool(self.ok)), ("ms", Value::number(self.ms))];
        if let Some(x) = self.x {
            m.push(("x", Value::number(x)));
        }
        if let Some(y) = self.y {
            m.push(("y", Value::number(y)));
        }
        if let Some(c) = self.confidence {
            m.push(("confidence", Value::number(c)));
        }
        if let Some(e) = &self.error {
            m.push(("error", Value::text(e)));
        }
        object(m)
    }
}

impl BenchRun {
    /// As the TypeScript's `JSON.stringify` has its keys.
    pub fn to_json(&self) -> Value {
        let models = self.models.iter().map(|m| {
            let mut o = vec![
                ("model", Value::text(&m.model)),
                ("name", Value::text(&m.name)),
                ("right", Value::number(m.right as f64)),
                ("of", Value::number(m.of as f64)),
                ("medianMs", Value::number(m.median_ms)),
                ("loadMs", Value::number(m.load_ms)),
                ("tasks", Value::Arr(m.tasks.iter().map(BenchTaskResult::to_json).collect())),
            ];
            if let Some(e) = &m.error {
                o.push(("error", Value::text(e)));
            }
            object(o)
        });
        object(vec![("at", Value::text(&self.at)), ("models", Value::Arr(models.collect()))])
    }
}
