//! Read-only visual search tools, backed by accessibility and a host-provided vision service.

use std::sync::{LazyLock, atomic::AtomicBool};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};
use kesher_core::agent::api::{Image, ToolOutput, ToolSpec};
use kesher_core::engines::vision::{Ground, best_name_match, found_text};

/// The marker the chat turns into an Install button.
pub fn offer_mark(id: &str) -> String {
    format!("[offer_install:{id}]")
}

/// Installation details for an unavailable vision model.
pub struct VisionMissing {
    pub install_id: String,
    pub name: String,
    pub size_gb: f64,
    pub saved_in: String,
}

/// Describes the install offer when accessibility search has no match.
pub fn missing_text(model: &VisionMissing) -> String {
    let VisionMissing { install_id, name, size_gb, saved_in } = model;
    let size = number_text(*size_gb);
    let offer = offer_mark(install_id);
    format!("Nothing named like that in the accessibility tree, and no vision model is installed to look at the screen. The chat now shows an Install button for {name} ({size} GB, saved in {saved_in}). Tell the user in one short sentence and stop; after it is installed the chat continues by itself. {offer}")
}

/// A named element in the browser's accessibility snapshot.
#[derive(Debug, PartialEq, Eq)]
pub struct SnapshotElement<'a> {
    pub reference: &'a str,
    pub role: &'a str,
    pub name: &'a str,
}

/// A usable reference and its display label.
#[derive(Debug, PartialEq, Eq)]
pub struct SnapshotHit {
    pub reference: String,
    pub label: String,
}

/// Extracts the named elements with references, preserving the snapshot's order and name escapes.
pub fn snapshot_elements(tree: &str) -> Vec<SnapshotElement<'_>> {
    // JavaScript's non-Unicode word/digit classes are ASCII. Dot skips all four line terminators.
    static ELEMENT: LazyLock<RegexMatcher> = LazyLock::new(|| {
        js::pattern(
            r#"^[\t\x0B\x0C\r\n\x20\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]*- (?-u:(\w+))(?: "((?:[^"\\]|\\[^\n\r\x{2028}\x{2029}])*)")?[^\n\r\x{2028}\x{2029}]*\[ref=(e(?-u:\d+))\]"#,
            false,
        )
    });
    let mut captures = ELEMENT.new_captures().expect("capture storage");
    tree.split('\n')
        .filter_map(|line| {
            if !ELEMENT.captures(line.as_bytes(), &mut captures).expect("fixed pattern") {
                return None;
            }
            let get = |index| captures.get(index).map(|m| &line[m.start()..m.end()]);
            let name = get(2).filter(|name| !name.is_empty())?;
            Some(SnapshotElement { reference: get(3)?, role: get(1)?, name })
        })
        .collect()
}

/// Finds the best named element for the description.
pub fn match_snapshot(tree: &str, query: &str) -> Option<SnapshotHit> {
    let elements = snapshot_elements(tree);
    let names: Vec<_> = elements.iter().map(|element| element.name).collect();
    let element = &elements[best_name_match(query, &names)?];
    Some(SnapshotHit { reference: element.reference.to_owned(), label: format!("{} \"{}\"", element.role, element.name) })
}

/// A screenshot in its own pixels.
pub struct Picture {
    pub png: Vec<u8>,
    pub width: f64,
    pub height: f64,
}

/// A completed vision query, even when no point was found.
pub struct GroundResult {
    pub model: String,
    pub ms: f64,
    pub confidence: Option<f64>,
    pub point: Result<Ground, String>,
}

/// The vision service used by either kind of search.
pub trait Grounding {
    fn model_available(&self) -> bool;
    fn missing(&self) -> VisionMissing;
    fn ground(&self, picture: Picture, query: &str, stop: &AtomicBool) -> Result<GroundResult, String>;
}

/// A matching computer control in screenshot pixels.
pub struct ControlHit {
    pub x: f64,
    pub y: f64,
    pub label: String,
    pub reference: String,
}

/// Computer control operations needed for a visual search.
pub trait ComputerFindHost {
    fn gate(&self) -> Result<(), String>;
    fn shoot(&self) -> Result<Picture, String>;
    fn tree_match(&self, _query: &str, _stop: &AtomicBool) -> Result<Option<ControlHit>, String> {
        Ok(None)
    }
    fn around(&self, _x: f64, _y: f64) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }
    /// Records the action in UTF-16 because truncating the query can split a surrogate pair.
    fn record(&self, action: &[u16], ok: bool, note: Option<&str>);
    fn vision(&self) -> Option<&dyn Grounding>;
}

/// Browser operations needed for a visual search.
pub trait BrowserFindHost {
    fn snapshot_match(&self, input: &Value, query: &str, stop: &AtomicBool) -> Result<Option<SnapshotHit>, String>;
    fn shot(&self, input: &Value, stop: &AtomicBool) -> Result<Picture, String>;
    fn around(&self, _input: &Value, _x: f64, _y: f64, _stop: &AtomicBool) -> Result<Option<Vec<u8>>, String> {
        Ok(None)
    }
    fn vision(&self) -> Option<&dyn Grounding>;
    fn tab_arg(&self) -> Vec<(String, Value)>;
}

/// A computer search tool and its definition.
pub struct ComputerFindTool<'a> {
    pub risk: &'static str,
    pub spec: ToolSpec,
    host: &'a dyn ComputerFindHost,
}

/// A browser search tool and its definition.
pub struct BrowserFindTool<'a> {
    pub risk: &'static str,
    pub spec: ToolSpec,
    host: &'a dyn BrowserFindHost,
}

/// Builds the accessibility-first computer search.
pub fn computer_find_tool(host: &dyn ComputerFindHost) -> ComputerFindTool<'_> {
    ComputerFindTool {
        risk: "read",
        spec: spec(
            "computer_find",
            "Find a thing on the screen by describing it ('the blue Save button', 'the play icon'). Looks in the window's controls first, then asks the local vision model to look at a screenshot. Returns x, y in screenshot pixels for computer_click (which still asks the user) and a crop to check. Use it when computer_tree has no match (games, Unity/Unreal, canvases, icons without names).",
            vec![],
        ),
        host,
    }
}

/// Builds the accessibility-first browser search.
pub fn browser_find_tool(host: &dyn BrowserFindHost) -> BrowserFindTool<'_> {
    BrowserFindTool {
        risk: "read",
        spec: spec(
            "browser_find_visual",
            "Find a thing on the page by describing how it looks ('the red heart icon', 'the arrow to the next photo'). Looks in the page's accessibility snapshot first (then answers with a ref for browser_click), else asks the local vision model to look at the visible area and answers x, y for browser_click_at (which still asks the user) with a crop to check. Use it when browser_snapshot has no match (canvases, maps, icons without labels).",
            host.tab_arg(),
        ),
        host,
    }
}

impl ComputerFindTool<'_> {
    /// Searches the foreground controls, then the screenshot when vision is available.
    pub fn run(&self, input: &Value, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let host = self.host;
        host.gate()?;
        let query = query_text(input)?;
        if let Ok(Some(hit)) = host.tree_match(&query, stop) {
            host.record(&log_action("found \"", &query, "\" in the controls"), true, None);
            let ControlHit { x, y, label, reference } = hit;
            let (x, y) = (number_text(x), number_text(y));
            return Ok(output(format!("Found in the window's controls: {label} (ref {reference}), at x={x}, y={y} in the screenshot's pixels. Prefer computer_invoke with ref {reference}; or computer_click at that point."), None));
        }
        let vision = host.vision();
        let Some(service) = vision.filter(|v| v.model_available()) else {
            return Ok(missing_output(vision));
        };
        let result = service.ground(host.shoot()?, &query, stop)?;
        host.record(
            &log_action("looked for \"", &query, &format!("\" with {}", result.model)),
            result.point.is_ok(),
            result.point.as_ref().err().map(String::as_str),
        );
        Ok(vision_answer(result, "computer_click", |x, y| host.around(x, y)))
    }
}

impl BrowserFindTool<'_> {
    /// Searches the page snapshot, then the visible area when vision is available.
    pub fn run(&self, input: &Value, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let host = self.host;
        let query = query_text(input)?;
        if let Ok(Some(SnapshotHit { reference, label })) = host.snapshot_match(input, &query, stop) {
            return Ok(output(format!("Found in the page's accessibility snapshot: {label} [ref={reference}]. Use browser_click with ref {reference} (refs from older snapshots are gone)."), None));
        }
        let vision = host.vision();
        let Some(service) = vision.filter(|v| v.model_available()) else {
            return Ok(missing_output(vision));
        };
        let result = service.ground(host.shot(input, stop)?, &query, stop)?;
        Ok(vision_answer(result, "browser_click_at", |x, y| host.around(input, x, y, stop)))
    }
}

fn log_action(prefix: &str, query: &str, suffix: &str) -> Vec<u16> {
    prefix.encode_utf16().chain(query.encode_utf16().take(60)).chain(suffix.encode_utf16()).collect()
}

fn spec(name: &str, description: &str, tab_arg: Vec<(String, Value)>) -> ToolSpec {
    let mut properties = vec![(
        "query".into(),
        Value::parse(r#"{"type":"string","description":"What to find, as a person would say it: 'the blue Save button', 'the gear icon at the top right'."}"#).expect("fixed query schema"),
    )];
    for (key, value) in tab_arg {
        if let Some((_, previous)) = properties.iter_mut().find(|(name, _)| *name == key) {
            *previous = value;
        } else {
            properties.push((key, value));
        }
    }
    ToolSpec {
        name: name.into(),
        description: description.into(),
        input_schema: Value::Obj(vec![
            ("type".into(), Value::text("object")),
            ("properties".into(), Value::Obj(properties)),
            ("required".into(), Value::Arr(vec![Value::text("query")])),
        ]),
        defer_loading: None,
    }
}

fn number_text(value: f64) -> String {
    match value {
        x if x.is_nan() => "NaN".into(),
        f64::INFINITY => "Infinity".into(),
        f64::NEG_INFINITY => "-Infinity".into(),
        x => Value::number(x).write(),
    }
}

fn string_value(value: &Value) -> Result<String, String> {
    match value {
        Value::Str(text) => Ok(text.clone()),
        Value::Num(_) => Ok(number_text(value.as_f64().expect("JSON number"))),
        Value::Arr(items) => items.iter()
            .map(|item| if *item == Value::Null { Ok(String::new()) } else { string_value(item) })
            .collect::<Result<Vec<_>, _>>().map(|items| items.join(",")),
        Value::Obj(_) if value.get("toString").is_some() => Err("Cannot convert object to primitive value".into()),
        Value::Obj(_) => Ok("[object Object]".into()),
        Value::Bool(_) | Value::Null => Ok(value.write()),
    }
}

fn query_text(input: &Value) -> Result<String, String> {
    let raw = match input.get("query") {
        None | Some(Value::Null) => String::new(),
        Some(value) => string_value(value)?,
    };
    let query = js::trim(&raw);
    if query.is_empty() {
        return Err("Say what to find, e.g. 'the blue Save button'.".into());
    }
    Ok(query.to_owned())
}

fn output(text: String, crop: Option<Vec<u8>>) -> ToolOutput {
    ToolOutput {
        output: text,
        diff: None,
        asset_ids: None,
        video_ids: None,
        prompt_used: None,
        audio_ids: None,
        files: None,
        cards: None,
        images: crop.map(|png| vec![Image { mime_type: "image/png".into(), data: base64(&png) }]),
    }
}

fn missing_output(vision: Option<&dyn Grounding>) -> ToolOutput {
    let missing = vision.map_or_else(
        || VisionMissing {
            install_id: "vision-model".into(),
            name: "Qwen3-VL 8B".into(),
            size_gb: 6.2,
            saved_in: "the heavy-data folder".into(),
        },
        Grounding::missing,
    );
    output(missing_text(&missing), None)
}

fn vision_answer(result: GroundResult, click_tool: &str, around: impl FnOnce(f64, f64) -> Result<Option<Vec<u8>>, String>) -> ToolOutput {
    match result.point {
        Err(why) => output(format!("Not found on the screenshot: {why} Try other words, scroll, or bring the right window to the front."), None),
        Ok(point) => {
            let crop = around(point.x, point.y).ok().flatten();
            // The engine formats seconds with Rust's ties-to-even rule. JS toFixed rounds a tie away from zero.
            let seconds = result.ms / 1000.0;
            let ms = if seconds.abs().fract() == 0.25 {
                result.ms.abs().next_up().copysign(result.ms)
            } else {
                result.ms
            };
            output(found_text(&point, result.confidence, &result.model, ms, click_tool), crop)
        }
    }
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let a = chunk[0];
        let b = chunk.get(1).copied().unwrap_or_default();
        let c = chunk.get(2).copied().unwrap_or_default();
        encoded.push(char::from(ALPHABET[usize::from(a >> 2)]));
        encoded.push(char::from(ALPHABET[usize::from((a & 3) << 4 | b >> 4)]));
        encoded.push(if chunk.len() > 1 { char::from(ALPHABET[usize::from((b & 15) << 2 | c >> 6)]) } else { '=' });
        encoded.push(if chunk.len() > 2 { char::from(ALPHABET[usize::from(c & 63)]) } else { '=' });
    }
    encoded
}
