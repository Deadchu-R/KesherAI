//! The paired phone's own model setting and the change waiting for its next report.

use kesher_base::{date, js, json::Value};
use std::{io, path::Path};

/// How long a change waits for the phone.
pub const PHONE_USE_WAIT_MS: u64 = 7 * 24 * 60 * 60_000;
const WAIT_MS: f64 = PHONE_USE_WAIT_MS as f64;
const FILE: &str = "phone-model-use.json";

/// The phone's supported settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhoneModelUse {
    Off,
    Offline,
    Always,
}

impl PhoneModelUse {
    fn from_value(value: Option<&Value>) -> Option<Self> {
        match value.and_then(Value::as_str)? {
            "off" => Some(Self::Off),
            "offline" => Some(Self::Offline),
            "always" => Some(Self::Always),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Offline => "offline",
            Self::Always => "always",
        }
    }

    fn description(self) -> &'static str {
        match self {
            Self::Off => "never",
            Self::Offline => "only when the computer cannot be reached",
            Self::Always => "always (in the phone chat)",
        }
    }
}

/// Storage and nondeterministic inputs for the phone setting.
pub trait PhoneUseIo {
    fn read(&self, path: &Path) -> io::Result<String>;
    fn write_atomic(&self, path: &Path, text: &str) -> io::Result<()>;
    fn random_uuid(&self) -> String;
    fn now_ms(&self) -> f64;

    /// Serialize mutations under the same root, releasing the turn even after an error.
    fn in_turn<T>(&self, root: &Path, change: impl FnOnce(&Self) -> io::Result<T>) -> io::Result<T>;
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn set(state: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = state {
        if let Some((_, current)) = members.iter_mut().find(|(name, _)| name == key) {
            *current = value;
        } else {
            members.push((key.into(), value));
        }
    }
}

fn array_index(key: &str) -> u32 {
    key.parse::<u32>()
        .ok()
        .filter(|index| index.to_string() == key)
        .unwrap_or(u32::MAX)
}

// JSON.parse keeps the last value of a repeated key and enumerates array indices first.
fn parsed_state(value: Value) -> Value {
    match value {
        Value::Obj(members) => {
            let mut state = object([]);
            for (key, value) in members {
                set(&mut state, &key, parsed_state(value));
            }
            if let Value::Obj(members) = &mut state {
                members.sort_by_key(|(key, _)| array_index(key));
            }
            state
        }
        Value::Arr(items) => Value::Arr(items.into_iter().map(parsed_state).collect()),
        Value::Num(_) => value.as_f64().filter(|n| n.is_finite()).map_or(value, Value::number),
        value => value,
    }
}

/// Read the state. Missing, broken, and primitive state files read as an empty object.
pub fn read_phone_use(io: &impl PhoneUseIo, root: &Path) -> Value {
    match io.read(&root.join(FILE)).ok().and_then(|text| Value::parse(&text)) {
        Some(value @ (Value::Obj(_) | Value::Arr(_))) => parsed_state(value),
        _ => object([]),
    }
}

/// Save a new change for the phone.
pub fn ask_phone_use(
    io: &impl PhoneUseIo,
    root: &Path,
    setting: PhoneModelUse,
    now: f64,
) -> io::Result<()> {
    io.in_turn(root, |io| {
        let mut state = match read_phone_use(io, root) {
            Value::Arr(items) => Value::Obj(items.into_iter().enumerate()
                .map(|(index, value)| (index.to_string(), value)).collect()),
            state => state,
        };
        let uuid = io.random_uuid();
        set(&mut state, "wanted", object([
            ("id", Value::text(js::head(&uuid, 12))),
            ("use", Value::text(setting.as_str())),
            ("at", Value::number(now)),
        ]));
        io.write_atomic(&root.join(FILE), &state.write())
    })
}

fn same_value(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (Some(Value::Obj(_) | Value::Arr(_)), _) => false,
        (Some(left @ Value::Num(_)), Some(right @ Value::Num(_))) => left.as_f64() == right.as_f64(),
        _ => left == right,
    }
}

fn number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Null) => 0.0,
        Some(Value::Bool(value)) => f64::from(u8::from(*value)),
        Some(Value::Num(text) | Value::Str(text)) => parse_number(text),
        Some(Value::Arr(items)) => parse_number(&array_string(items)),
        _ => f64::NAN,
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Str(text) => !text.is_empty(),
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::Obj(_) | Value::Arr(_) => true,
    }
}

fn parse_number(text: &str) -> f64 {
    let text = js::trim(text);
    match text {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => {
            let radix = match text.as_bytes().get(..2) {
                Some(b"0x" | b"0X") => 16,
                Some(b"0o" | b"0O") => 8,
                Some(b"0b" | b"0B") => 2,
                _ => return if text.bytes().any(|c| c.is_ascii_alphabetic() && !matches!(c, b'e' | b'E')) {
                    f64::NAN
                } else {
                    text.parse().unwrap_or(f64::NAN)
                },
            };
            let digits = &text[2..];
            if digits.is_empty() {
                return f64::NAN;
            }
            digits.chars().fold(0.0, |n, c| {
                n * f64::from(radix) + c.to_digit(radix).map_or(f64::NAN, f64::from)
            })
        }
    }
}

fn array_string(items: &[Value]) -> String {
    items.iter().map(|item| match item {
        Value::Null => String::new(),
        Value::Arr(items) => array_string(items),
        Value::Obj(_) => "[object Object]".into(),
        Value::Str(text) => text.clone(),
        _ => item.write(),
    }).collect::<Vec<_>>().join(",")
}

/// Record a report and return the pending change, if any. Invalid reports return `None`.
pub fn phone_use_report(
    io: &impl PhoneUseIo,
    root: &Path,
    body: &Value,
    now: f64,
) -> io::Result<Option<Value>> {
    let Some(setting) = PhoneModelUse::from_value(body.get("use")) else {
        return Ok(None);
    };
    io.in_turn(root, |io| {
        let mut state = read_phone_use(io, root);
        set(&mut state, "report", object([
            ("use", Value::text(setting.as_str())),
            ("at", Value::number(now)),
            ("ready", Value::Bool(body.get("ready") == Some(&Value::Bool(true)))),
        ]));
        let mut answer = object([]);
        let pending = state.get("wanted")
            .filter(|wanted| now - number(wanted.get("at")) <= WAIT_MS)
            .and_then(|wanted| {
                PhoneModelUse::from_value(wanted.get("use")).map(|setting| (wanted.clone(), setting))
            });
        if let Some((mut wanted, setting)) = pending {
            if same_value(body.get("seen"), wanted.get("id")) {
                if matches!(wanted.get("applied"), None | Some(Value::Null)) {
                    set(&mut wanted, "applied", Value::number(now));
                    set(&mut state, "wanted", wanted);
                }
            } else if body.get("changedAgoMs").and_then(Value::as_f64)
                .is_some_and(|ago| now - ago > number(wanted.get("at")))
            {
                set(&mut wanted, "kept", Value::number(now));
                set(&mut state, "wanted", wanted);
            } else {
                let mut change = object([]);
                if let Some(id) = wanted.get("id") {
                    set(&mut change, "id", id.clone());
                }
                set(&mut change, "use", Value::text(setting.as_str()));
                set(&mut answer, "wanted", change);
            }
        }
        io.write_atomic(&root.join(FILE), &state.write())?;
        Ok(Some(answer))
    })
}

fn says(value: Option<&Value>) -> &'static str {
    PhoneModelUse::from_value(value).map_or("undefined", PhoneModelUse::description)
}

fn time(value: Option<&Value>) -> io::Result<String> {
    let ms = number(value);
    if !ms.is_finite() || ms.abs() > 8.64e15 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid time value"));
    }
    // Shift into a supported Gregorian 400-year cycle before formatting.
    const CYCLE_MS: i64 = 146_097 * 86_400_000;
    let ms = ms as i64;
    let cycle = ms.div_euclid(CYCLE_MS);
    let iso = date::iso(ms.rem_euclid(CYCLE_MS) as f64);
    let year = iso[..4].parse::<i64>().expect("ISO year") + cycle * 400;
    let year = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else {
        format!("{year:+07}")
    };
    let iso = format!("{year}{}", &iso[4..]);
    Ok(format!("{} UTC", iso[..16].replace('T', " ")))
}

/// Render the phone state as the tool's English status text.
pub fn phone_use_text(state: &Value, now: f64) -> io::Result<String> {
    let mut text = if let Some(report) = state.get("report").filter(|v| truthy(v)) {
        let ready = report.get("ready").is_some_and(truthy);
        let note = if ready { "" } else { "; the model was not ready on that phone" };
        format!("The phone's own model answers {} (reported {}{note}).",
            says(report.get("use")), time(report.get("at"))?)
    } else {
        "No phone has reported its setting yet: it does when its chat screen is open and reaches this computer.".into()
    };
    if let Some(wanted) = state.get("wanted").filter(|v| {
        truthy(v) && !v.get("applied").is_some_and(truthy)
    }) {
        let setting = says(wanted.get("use"));
        let line = if wanted.get("kept").is_some_and(truthy) {
            format!("The asked change ({setting}) was not taken: the setting was changed on the phone after it was asked.")
        } else if now - number(wanted.get("at")) > WAIT_MS {
            format!("The asked change ({setting}) expired: no phone took it in 7 days.")
        } else {
            format!("A change to \"{setting}\" waits: the phone takes it the next time its chat screen is open and reaches this computer.")
        };
        text.push('\n');
        text.push_str(&line);
    }
    Ok(text)
}

/// A phone model tool with its risk, specification, and callable operation.
pub struct PhoneModelUseTool<'a> {
    pub risk: &'static str,
    pub spec: Value,
    root: &'a Path,
    set: bool,
}

impl PhoneModelUseTool<'_> {
    /// Run the tool against the given storage and clock.
    pub fn run(&self, io: &impl PhoneUseIo, input: &Value) -> io::Result<Value> {
        if self.set {
            let setting = PhoneModelUse::from_value(input.get("use")).ok_or_else(|| {
                let message = if input == &Value::Null {
                    "Cannot read properties of null (reading 'use')"
                } else {
                    "use must be offline, always or off."
                };
                io::Error::new(io::ErrorKind::InvalidInput, message)
            })?;
            ask_phone_use(io, self.root, setting, io.now_ms())?;
        }
        let state = read_phone_use(io, self.root);
        Ok(object([("output", Value::text(phone_use_text(&state, io.now_ms())?))]))
    }
}

/// The read and write tools, in registration order.
pub fn phone_model_use_tools(root: &Path) -> [PhoneModelUseTool<'_>; 2] {
    let status = r#"{"name":"phone_model_status","description":"Says when the paired phone's own model (Gemini Nano) answers, as the phone last reported it, and whether a change waits for the phone. Read only.","inputSchema":{"type":"object","properties":{}}}"#;
    let set = r#"{"name":"phone_model_set","description":"Asks the paired phone to change when its own model (Gemini Nano) answers: offline (only when the computer cannot be reached), always, or off. The phone takes it the next time its chat screen is open; it does not change at once.","inputSchema":{"type":"object","properties":{"use":{"type":"string","enum":["offline","always","off"]}},"required":["use"]}}"#;
    [
        PhoneModelUseTool { risk: "read", spec: Value::parse(status).expect("status spec"), root, set: false },
        PhoneModelUseTool { risk: "write", spec: Value::parse(set).expect("set spec"), root, set: true },
    ]
}
