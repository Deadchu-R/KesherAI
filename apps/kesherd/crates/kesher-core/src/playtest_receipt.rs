//! Playtest anomaly detection, receipt storage and bilingual tool output.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf, MAIN_SEPARATOR_STR};
use std::sync::LazyLock;

use kesher_base::js::{self, found, pattern};
use kesher_base::json::Value;

const RECEIPTS: &str = "playtest-receipts";

/// The receipt store only needs to create folders, list entries, and read and write text.
pub trait ReceiptFs {
    fn create_dir_all(&mut self, path: &str) -> Result<(), String>;
    fn write_file(&mut self, path: &str, text: &str) -> Result<(), String>;
    fn read_file(&mut self, path: &str) -> Result<String, String>;
    fn read_dir(&mut self, path: &str) -> Result<Vec<ReceiptEntry>, String>;
}

/// An entry in the order returned by the receipt store.
pub struct ReceiptEntry {
    pub name: String,
    pub is_dir: bool,
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value.and_then(|v| v.get(key))
}

fn text(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(s) | Value::Num(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|item| {
            if *item == Value::Null { String::new() } else { text(Some(item)) }
        }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(value) => value.write(),
    }
}

fn number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(value) => {
            let string = text(Some(value));
            let string = js::trim(&string);
            if string.is_empty() { return 0.0; }
            if let Some(prefix) = string.get(..2) {
                let radix = match prefix {
                    "0x" | "0X" => 16,
                    "0o" | "0O" => 8,
                    "0b" | "0B" => 2,
                    _ => 0,
                };
                if radix != 0 {
                    let digits = &string[2..];
                    if digits.is_empty() { return f64::NAN; }
                    return digits.chars().fold(0.0, |n, digit| {
                        n * f64::from(radix) + digit.to_digit(radix).map_or(f64::NAN, f64::from)
                    });
                }
            }
            if string.bytes().all(|b| matches!(b, b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-'))
                || matches!(string, "Infinity" | "+Infinity" | "-Infinity") {
                string.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
        None => f64::NAN,
    }
}

fn nullish(value: Option<&Value>) -> bool {
    matches!(value, None | Some(Value::Null))
}

fn property<'a>(value: Option<&'a Value>, key: &str) -> Result<Option<&'a Value>, String> {
    if nullish(value) {
        return Err(format!("Cannot read properties of {} (reading '{key}')", text(value)));
    }
    Ok(field(value, key))
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn join(parts: &[&str]) -> String {
    // Node concatenates first, so a later component with a root does not replace the base.
    let joined = parts.iter().copied().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(MAIN_SEPARATOR_STR);
    let mut result = PathBuf::new();
    for component in Path::new(&joined).components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir if result.file_name().is_some() => { result.pop(); }
            Component::ParentDir if result.has_root() => {}
            part => result.push(part.as_os_str()),
        }
    }
    if result.as_os_str().is_empty() { return ".".into(); }
    let result = result.to_string_lossy().into_owned();
    if cfg!(windows) { result.replace('/', "\\") } else { result }
}

fn safe_name(name: &str) -> bool {
    // The regex engine has no lookahead. Enforce the dot exclusions and JS's UTF-16 length separately.
    static SAFE: LazyLock<grep_regex::RegexMatcher> =
        LazyLock::new(|| pattern(r#"^[^/\\:*?"<>|]+$"#, false));
    name != "." && name != ".." && js::len(name) <= 120 && found(&SAFE, name)
}

fn path_arg(value: &Value) -> Result<&str, String> {
    value.as_str().ok_or_else(|| {
        let received = match value {
            Value::Num(_) => format!("type number ({})", text(Some(value))),
            Value::Bool(_) => format!("type boolean ({})", text(Some(value))),
            Value::Null => "null".into(),
            Value::Arr(_) => "an instance of Array".into(),
            _ => "an instance of Object".into(),
        };
        format!("The \"path\" argument must be of type string. Received {received}")
    })
}

fn fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() || x.abs() >= 1e21 {
        return number_text(x);
    }
    let sign = if x < 0.0 { "-" } else { "" };
    let abs = x.abs();
    // JS rounds exact binary ties towards the larger magnitude. At one decimal
    // place the only representable ties have a fractional part of .25 or .75.
    match (digits, abs.fract()) {
        (0, 0.5) => format!("{sign}{:.0}", abs.ceil()),
        (1, 0.25) => format!("{sign}{:.0}.3", abs.trunc()),
        (1, 0.75) => format!("{sign}{:.0}.8", abs.trunc()),
        _ => format!("{sign}{abs:.digits$}"),
    }
}

fn number_text(x: f64) -> String {
    if x.is_nan() { "NaN".into() }
    else if x == f64::INFINITY { "Infinity".into() }
    else if x == f64::NEG_INFINITY { "-Infinity".into() }
    else { Value::number(x).write() }
}

fn hypot(values: [f64; 3]) -> f64 {
    let max = values.iter().fold(0.0_f64, |max, n| max.max(n.abs()));
    if max == f64::INFINITY { return max; }
    if values.iter().any(|n| n.is_nan()) { return f64::NAN; }
    if max == 0.0 { return 0.0; }
    let (mut sum, mut correction) = (0.0, 0.0);
    for n in values {
        let scaled = n / max;
        let term = scaled * scaled - correction;
        let next = sum + term;
        correction = (next - sum) - term;
        sum = next;
    }
    sum.sqrt() * max
}

fn vector(value: Option<&Value>) -> Result<[f64; 3], String> {
    property(value, "x")?;
    Ok(["x", "y", "z"].map(|key| number(field(value, key))))
}

fn anomaly(kind: &str, index: usize, time: Option<&Value>, reason: String) -> Value {
    let mut members = vec![
        ("kind".into(), Value::text(kind)),
        ("sampleIndex".into(), Value::number(index as f64)),
    ];
    if let Some(time) = time {
        members.push(("t_ms".into(), time.clone()));
    }
    members.push(("reason".into(), Value::text(reason)));
    Value::Obj(members)
}

fn less(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a.and_then(Value::as_str), b.and_then(Value::as_str)) {
        (Some(a), Some(b)) => a.encode_utf16().lt(b.encode_utf16()),
        _ => number(a) < number(b),
    }
}

/// Run the five detectors in source order, with optional threshold overrides.
pub fn detect_anomalies(samples: &Value, logs: &Value, config: &Value) -> Result<Value, String> {
    let threshold = |key, default| config.get(key).cloned().unwrap_or_else(|| Value::number(default));
    let stuck_speed = threshold("stuckThreshold", 0.05);
    let stuck_duration = threshold("stuckDuration", 5000.0);
    let fall_y = threshold("fallThreshold", -100.0);
    let fps_min = threshold("fpsThreshold", 15.0);
    let fps_count = threshold("fpsSampleCount", 5.0);
    let clip_speed = threshold("clipSpeed", 50.0);
    let default_categories = Value::Arr(["LogShaderCompilers", "Shader", "shader"].map(Value::text).into());

    property(Some(samples), "length")?;
    let string_samples;
    let samples = match samples {
        Value::Arr(items) => items.as_slice(),
        Value::Str(s) => {
            string_samples = s.chars().map(|c| Value::text(c.to_string())).collect::<Vec<_>>();
            &string_samples
        }
        _ => &[],
    };
    let mut anomalies = Vec::new();
    let time = |i: usize| samples[i].get("t_ms");
    let mut start = None;
    for (i, sample) in samples.iter().enumerate() {
        let velocity = property(Some(sample), "velocity")?;
        let speed = if truthy(velocity) {
            let [x, y, z] = vector(velocity)?;
            (x * x + y * y + z * z).sqrt()
        } else {
            0.0
        };
        if speed < number(Some(&stuck_speed)) { start.get_or_insert(i); } else { start = None; }
        if let Some(first) = start {
            let elapsed = number(time(i)) - number(time(first));
            if elapsed >= number(Some(&stuck_duration)) {
                anomalies.push(anomaly("STUCK", first, time(first), format!(
                    "Player velocity below {} m/s for {} ms", text(Some(&stuck_speed)), text(Some(&stuck_duration))
                )));
                start = None;
            }
        }
    }

    for (i, sample) in samples.iter().enumerate() {
        let y = property(sample.get("position"), "y")?;
        if less(y, Some(&fall_y)) {
            anomalies.push(anomaly("FALL_THROUGH", i, time(i), format!(
                "Player y position ({}) below threshold ({})", text(y), text(Some(&fall_y))
            )));
            break;
        }
    }

    for (i, pair) in samples.windows(2).enumerate() {
        let dt = (number(time(i + 1)) - number(time(i))) / 1000.0;
        if dt <= 0.0 { continue; }
        let a = vector(pair[0].get("position"))?;
        let b = vector(pair[1].get("position"))?;
        let distance = hypot(std::array::from_fn(|j| b[j] - a[j]));
        if distance / dt > number(Some(&clip_speed)) {
            anomalies.push(anomaly("CLIP", i + 1, time(i + 1), format!(
                "Player moved {} m in {} ms (over {} m/s)", fixed(distance, 1), fixed(dt * 1000.0, 0),
                text(Some(&clip_speed))
            )));
            break;
        }
    }

    let mut start = None;
    for (i, sample) in samples.iter().enumerate() {
        let fps = sample.get("fps");
        if fps.is_some() && less(fps, Some(&fps_min)) {
            let first = *start.get_or_insert(i);
            let count = i - first + 1;
            if count as f64 >= number(Some(&fps_count)) {
                anomalies.push(anomaly("FPS_DROP", first, time(first), format!(
                    "FPS below {} for {count} consecutive samples", text(Some(&fps_min))
                )));
                break;
            }
        } else {
            start = None;
        }
    }

    property(Some(logs), "filter")?;
    let Value::Arr(logs) = logs else { return Err("logs.filter is not a function".into()); };
    let mut shader_errors = 0;
    for log in logs {
        if property(Some(log), "kind")?.and_then(Value::as_str) != Some("error") { continue; }
        let categories = config.get("shaderCategories").unwrap_or(&default_categories);
        property(Some(categories), "some")?;
        let Value::Arr(categories) = categories else { return Err("cfg.shaderCategories.some is not a function".into()); };
        for item in categories {
            let category = log.get("category");
            property(category, "toLowerCase")?;
            let category = category.and_then(Value::as_str).ok_or("l.category.toLowerCase is not a function")?;
            property(Some(item), "toLowerCase")?;
            let item = item.as_str().ok_or("c.toLowerCase is not a function")?;
            if category.to_lowercase().contains(&item.to_lowercase()) {
                shader_errors += 1;
                break;
            }
        }
    }
    if shader_errors > 0 {
        anomalies.push(anomaly("SHADER_ERROR", 0, Some(&Value::number(0.0)),
            format!("{shader_errors} shader error(s) in engine log")));
    }
    Ok(object([("anomalies", Value::Arr(anomalies))]))
}

/// Return the source severity, or no rating for an unknown kind.
pub fn anomaly_severity(kind: &Value) -> Option<&'static str> {
    match kind.as_str()? {
        "STUCK" | "FALL_THROUGH" => Some("critical"),
        "CLIP" => Some("high"),
        "SHADER_ERROR" => Some("medium"),
        "FPS_DROP" => Some("low"),
        _ => None,
    }
}

/// Inputs from one playtest run. The caller supplies the receipt UUID and UTC timestamp.
pub struct ReceiptRun<'a> {
    pub anomaly: &'a Value,
    pub sample: &'a Value,
    pub engine: &'a Value,
    pub project: &'a Value,
    pub scene: &'a Value,
    pub logs: &'a Value,
    pub screenshot_path: &'a Value,
    pub total_seconds: &'a Value,
    pub agent_phase: &'a Value,
}

fn position_text(position: Option<&Value>, prefix: &str) -> Result<String, String> {
    let coord = |key| -> Result<String, String> {
        let value = property(position, key)?;
        property(value, "toFixed")?;
        Ok(fixed(value.and_then(Value::as_f64)
            .ok_or_else(|| format!("{prefix}.{key}.toFixed is not a function"))?, 1))
    };
    Ok(format!("({}, {}, {})", coord("x")?, coord("y")?, coord("z")?))
}

fn plus_height(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Str(_) | Value::Obj(_) | Value::Arr(_)) =>
            Value::text(format!("{}1.7", text(value))),
        _ => Value::number(number(value) + 1.7),
    }
}

/// Build the receipt, retaining the source's field order and the original position and log objects.
pub fn build_receipt(run: &ReceiptRun<'_>, id: &str, timestamp: &str) -> Result<Value, String> {
    let rotation = || object([
        ("x", Value::number(0.0)), ("y", Value::number(0.0)),
        ("z", Value::number(0.0)), ("w", Value::number(1.0)),
    ]);
    let fps = property(Some(run.sample), "fps")?
        .filter(|v| **v != Value::Null)
        .cloned()
        .unwrap_or_else(|| Value::number(0.0));
    let kind = property(Some(run.anomaly), "kind")?;
    let position = run.sample.get("position");
    let y = plus_height(property(position, "y")?);
    let Value::Obj(mut camera_position) = position.cloned().unwrap_or(Value::Null) else {
        // Non-object positions cannot supply the numeric coordinates used in the steps.
        return position_text(position, "sample.position").map(Value::text);
    };
    match camera_position.iter_mut().find(|(key, _)| key == "y") {
        Some((_, existing)) => *existing = y,
        None => camera_position.push(("y".into(), y)),
    }
    let seconds = number(run.anomaly.get("t_ms")) / 1000.0;
    let at = position_text(position, "sample.position")?;
    let mut result = vec![
        ("receipt_id".into(), Value::text(id)),
        ("timestamp_utc".into(), Value::text(timestamp)),
        ("engine".into(), run.engine.clone()),
        ("project".into(), run.project.clone()),
        ("scene_or_level".into(), run.scene.clone()),
    ];
    if let Some(kind) = kind {
        result.push(("anomaly_type".into(), kind.clone()));
        if let Some(severity) = anomaly_severity(kind) {
            result.push(("severity".into(), Value::text(severity)));
        }
    }
    result.extend([
        ("player_transform".into(), object([
            ("position", position.cloned().unwrap_or(Value::Null)), ("rotation", rotation()),
        ])),
        ("camera_transform".into(), object([
            ("position", Value::Obj(camera_position)), ("rotation", rotation()), ("fov", Value::number(60.0)),
        ])),
        ("engine_log_trace".into(), run.logs.clone()),
        ("fps_at_detection".into(), fps),
        ("fps_window_ms".into(), Value::number(3000.0)),
        ("screenshot_path".into(), run.screenshot_path.clone()),
        ("reproduction_steps".into(), Value::Arr([
            Value::text("Entered Play Mode"),
            Value::text(format!("Ran for {} s", fixed(seconds, 1))),
            Value::text(format!("Player at {at}")),
            Value::text(format!("{}: {}", text(kind), text(run.anomaly.get("reason")))),
        ].into())),
        ("exploration_seconds_elapsed".into(), Value::number(seconds)),
        ("total_run_seconds".into(), run.total_seconds.clone()),
        ("agent_phase".into(), run.agent_phase.clone()),
    ]);
    Ok(Value::Obj(result))
}

fn kind_text(kind: Option<&Value>) -> Option<(&'static str, &'static str)> {
    Some(match kind?.as_str()? {
        "STUCK" => ("השחקן נתקע", "Player stuck"),
        "FALL_THROUGH" => ("נפילה דרך הרצפה", "Fell through the floor"),
        "CLIP" => ("מעבר דרך קיר", "Clipped through geometry"),
        "SHADER_ERROR" => ("שגיאת shader", "Shader error"),
        "FPS_DROP" => ("ירידה ב-FPS", "FPS drop"),
        _ => return None,
    })
}

/// A tool result whose JSON can retain a UTF-16 code unit split by the log limit.
pub struct ReceiptToolOutput {
    output: String,
    split_units: Vec<(usize, u16)>,
    cards: Option<Value>,
}

impl ReceiptToolOutput {
    /// Serialize the tool output in the source's key order.
    pub fn write(&self) -> String {
        use std::fmt::Write;
        let mut result = String::from("{\"output\":\"");
        let mut start = 0;
        // Value strings are UTF-8, so insert escaped half-pairs between serialized chunks.
        for &(offset, unit) in &self.split_units {
            let chunk = Value::text(&self.output[start..offset]).write();
            result.push_str(&chunk[1..chunk.len() - 1]);
            write!(result, "\\u{unit:04x}").expect("writes to a string");
            start = offset;
        }
        let tail = Value::text(&self.output[start..]).write();
        result.push_str(&tail[1..]);
        if let Some(cards) = &self.cards {
            result.push_str(",\"cards\":");
            result.push_str(&cards.write());
        }
        result.push('}');
        result
    }
}

/// Format a bilingual receipt summary and optionally attach a rendered screenshot.
pub fn receipt_tool_output(receipt: &Value, screenshot: Option<&Value>) -> Result<ReceiptToolOutput, String> {
    let kind = kind_text(property(Some(receipt), "anomaly_type")?);
    let position = property(receipt.get("player_transform"), "position")?;
    let pos = position_text(position, "p")?;
    let (he, en) = kind.ok_or("Cannot read properties of undefined (reading 'he')")?;
    let seconds = receipt.get("exploration_seconds_elapsed");
    property(seconds, "toFixed")?;
    let seconds = fixed(seconds.and_then(Value::as_f64)
        .ok_or("receipt.exploration_seconds_elapsed.toFixed is not a function")?, 1);
    let mut output = format!("🐞 {he} · {en} — {}\n{} / {} · {} · {seconds} s · {pos}",
        text(receipt.get("severity")), text(receipt.get("project")), text(receipt.get("scene_or_level")),
        text(receipt.get("engine")));
    let logs = receipt.get("engine_log_trace");
    property(logs, "slice")?;
    let Some(Value::Arr(logs)) = logs else {
        return Err(if logs.and_then(Value::as_str).is_some() {
            "receipt.engine_log_trace.slice(...).map is not a function"
        } else {
            "receipt.engine_log_trace.slice is not a function"
        }.into());
    };
    let mut split_units = Vec::new();
    for log in logs.iter().take(5) {
        let kind = property(Some(log), "kind")?;
        let line = format!("  {}: [{}] {}", text(kind), text(log.get("category")), text(log.get("text")));
        let head = js::head(&line, 200);
        output.push('\n');
        output.push_str(head);
        if js::len(head) == 199 {
            if let Some(unit) = line[head.len()..].encode_utf16().next().filter(|u| (0xd800..0xdc00).contains(u)) {
                split_units.push((output.len(), unit));
            }
        }
    }
    output.push_str(&format!("\nid: {}", text(receipt.get("receipt_id"))));

    let mut cards = None;
    if let Some(screenshot) = screenshot.filter(|v| truthy(Some(v))) {
        let path = screenshot.get("path");
        property(path, "split")?;
        let path = path.and_then(Value::as_str).ok_or("screenshot.path.split is not a function")?;
        let name = path.rsplit('/').next().unwrap_or(path);
        if crate::agent::prompt::file_card_kind(name) == "image" {
            let mut card = vec![("path".into(), Value::text(path)), ("name".into(), Value::text(name))];
            if let Some(size) = screenshot.get("size") { card.push(("size".into(), size.clone())); }
            card.extend([
                ("kind".into(), Value::text("image")),
                ("display".into(), Value::text("render")),
                ("caption".into(), Value::text(format!("{he} · {en} {pos}"))),
            ]);
            cards = Some(Value::Arr(vec![Value::Obj(card)]));
        }
    }
    Ok(ReceiptToolOutput { output, split_units, cards })
}

/// Derive a dated receipt folder using the host's path syntax.
pub fn receipt_dir(data_dir: &Value, project: &Value, date: &Value) -> Result<String, String> {
    let project_name = text(Some(project));
    let date_name = text(Some(date));
    if !safe_name(&project_name) || !safe_name(&date_name) {
        return Err(format!("Bad project or date name: {project_name} / {date_name}"));
    }
    Ok(join(&[path_arg(data_dir)?, RECEIPTS, path_arg(project)?, path_arg(date)?]))
}

fn pretty(value: &Value, depth: usize) -> String {
    let items = match value {
        Value::Arr(items) if !items.is_empty() => items.iter().map(|v| pretty(v, depth + 1)).collect::<Vec<_>>(),
        Value::Obj(items) if !items.is_empty() => items.iter().map(|(key, value)| {
            format!("{}: {}", Value::text(key).write(), pretty(value, depth + 1))
        }).collect(),
        _ => return value.write(),
    };
    let inner = "  ".repeat(depth + 1);
    let outer = "  ".repeat(depth);
    let (open, close) = if matches!(value, Value::Arr(_)) { ('[', ']') } else { ('{', '}') };
    format!("{open}\n{inner}{}\n{outer}{close}", items.join(&format!(",\n{inner}")))
}

// Value retains JSON source order and number spellings. JSON.parse converts both to JS values.
fn javascript_json(value: Value) -> Value {
    match value {
        Value::Arr(items) => Value::Arr(items.into_iter().map(javascript_json).collect()),
        Value::Obj(fields) => {
            let mut positions: HashMap<String, usize> = HashMap::new();
            let mut members: Vec<(String, Value)> = Vec::new();
            for (key, value) in fields {
                let value = javascript_json(value);
                if let Some(&index) = positions.get(&key) {
                    members[index] = (key, value);
                } else {
                    positions.insert(key.clone(), members.len());
                    members.push((key, value));
                }
            }
            members.sort_by_key(|(key, _)| {
                key.parse::<u32>().ok().filter(|number| number.to_string() == *key).unwrap_or(u32::MAX)
            });
            Value::Obj(members)
        }
        Value::Num(number) => Value::number(number.parse().unwrap_or(f64::NAN)),
        other => other,
    }
}

/// Write the pretty JSON receipt and return the written path.
pub fn save_receipt(
    fs: &mut impl ReceiptFs, data_dir: &Value, project: &Value, receipt: &Value,
) -> Result<String, String> {
    let stamp = property(Some(receipt), "timestamp_utc")?;
    property(stamp, "slice")?;
    let stamp = stamp.and_then(Value::as_str).ok_or("receipt.timestamp_utc.slice is not a function")?;
    let date = Value::text(js::head(stamp, 10));
    let dir = receipt_dir(data_dir, project, &date)?;
    fs.create_dir_all(&dir)?;
    let file = join(&[&dir, &format!("{}.json", text(receipt.get("receipt_id")))]);
    fs.write_file(&file, &pretty(&javascript_json(receipt.clone()), 0))?;
    Ok(file)
}

/// List JSON names one directory below the project's receipt folder, in storage order.
pub fn find_receipt_files(
    fs: &mut impl ReceiptFs, data_dir: &Value, project: &Value,
) -> Result<Vec<String>, String> {
    if !safe_name(&text(Some(project))) { return Ok(Vec::new()); }
    let base = join(&[path_arg(data_dir)?, RECEIPTS, path_arg(project)?]);
    let mut scan = || -> Result<Vec<String>, String> {
        let mut result = Vec::new();
        for dir in fs.read_dir(&base)?.into_iter().filter(|entry| entry.is_dir) {
            for file in fs.read_dir(&join(&[&base, &dir.name]))? {
                if file.name.ends_with(".json") {
                    result.push(join(&[&dir.name, &file.name]));
                }
            }
        }
        Ok(result)
    };
    Ok(scan().unwrap_or_default())
}

/// Load the first matching receipt, including JSON values with no receipt fields.
pub fn load_receipt(
    fs: &mut impl ReceiptFs, data_dir: &Value, project: &Value, id: &Value,
) -> Result<Option<Value>, String> {
    let name = format!("{}.json", text(Some(id)));
    let file = find_receipt_files(fs, data_dir, project)?.into_iter()
        .find(|path| Path::new(path).file_name().is_some_and(|file| file == name.as_str()));
    let Some(file) = file else { return Ok(None); };
    let path = join(&[path_arg(data_dir)?, RECEIPTS, path_arg(project)?, &file]);
    let contents = fs.read_file(&path)?;
    Value::parse(&contents).map(javascript_json).map(Some).ok_or_else(|| {
        if js::trim(&contents).is_empty() { "Unexpected end of JSON input".into() }
        else { "Invalid receipt JSON".into() }
    })
}
