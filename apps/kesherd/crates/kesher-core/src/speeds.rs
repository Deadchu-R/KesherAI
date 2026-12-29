//! Measured writing speed per model on this computer (packages/core/src/speeds.ts), library only.
//!
//! The file behind it is a small trait ([`SpeedFile`]), so a test can use a fake. The TypeScript saves two seconds after
//! the last sample; here [`Speeds::flush`] does the save and the caller decides when to call it. Two differences are
//! left, as nothing needs them yet: a JavaScript object lists keys that look like whole numbers first, and keys such as
//! `constructor` find a member of `Object`; here members stay in the order they were added.

use kesher_base::json::Value;

/// Where the speeds are kept (`speeds.json`).
pub trait SpeedFile {
    /// The text of the file, or `None` when it cannot be read.
    fn read(&self) -> Option<String>;
    /// Replaces the file; a failure is ignored.
    fn write(&mut self, text: &str);
}

/// The speeds of the models, as `Speeds` in the TypeScript.
pub struct Speeds<F: SpeedFile> {
    file: F,
    data: Vec<(String, Value)>,
    loaded: bool,
    dirty: bool,
}

/// Model ids and file names that mean the same model, e.g. `llamacpp/Qwen3-8B-Q4_K_M` and `Qwen3-8B-Q4_K_M`.
pub fn keys(model_id: &str) -> Vec<String> {
    let last = model_id.rsplit('/').next().unwrap_or(model_id);
    let bytes = last.as_bytes();
    let cut = if bytes.len() >= 5 && bytes[bytes.len() - 5..].eq_ignore_ascii_case(b".gguf") { last.len() - 5 } else { last.len() };
    vec![model_id.to_string(), last[..cut].to_lowercase()]
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(n) => n.parse::<f64>().map_or(true, |x| x != 0.0 && !x.is_nan()),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

/// JavaScript's `Math.round` for a positive number.
fn round1(x: f64) -> f64 {
    (x * 10.0 + 0.5).floor() / 10.0
}

impl<F: SpeedFile> Speeds<F> {
    /// @param file - Where they are kept.
    pub fn new(file: F) -> Self {
        Speeds { file, data: Vec::new(), loaded: false, dirty: false }
    }

    /// The file, for a test to look at.
    pub fn file(&self) -> &F {
        &self.file
    }

    fn load(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        self.data = Vec::new();
        let Some(Value::Obj(members)) = self.file.read().and_then(|t| Value::parse(&t)) else { return };
        for (k, v) in members {
            match self.data.iter_mut().find(|(have, _)| *have == k) {
                Some(slot) => slot.1 = v,
                None => self.data.push((k, v)),
            }
        }
    }

    fn entry(&self, key: &str) -> Option<&Value> {
        self.data.iter().find(|(k, _)| k == key).map(|(_, v)| v).filter(|v| truthy(v))
    }

    /// Adds one answer's speed; `at` is the time as an ISO string. Zero, negative and non-finite speeds are ignored.
    pub fn record(&mut self, model_id: &str, tokens: f64, ms: f64, at: &str) {
        self.load();
        let tps = tokens / (ms / 1000.0);
        if !tps.is_finite() || tps <= 0.0 {
            return;
        }
        for k in keys(model_id) {
            let old = self.entry(&k).map(|o| (o.get("tps").and_then(Value::as_f64).unwrap_or(f64::NAN), o.get("n").and_then(Value::as_f64).unwrap_or(0.0)));
            // A running average that follows recent runs (new settings, other cards).
            let next = Value::Obj(vec![
                ("tps".into(), Value::number(old.map_or(tps, |(t, _)| t * 0.7 + tps * 0.3))),
                ("n".into(), Value::number(old.map_or(0.0, |(_, n)| n) + 1.0)),
                ("at".into(), Value::text(at)),
            ]);
            match self.data.iter_mut().find(|(have, _)| *have == k) {
                Some(slot) => slot.1 = next,
                None => self.data.push((k, next)),
            }
        }
        self.dirty = true;
    }

    /// Saves when a sample was added since the last save (the TypeScript does this after two seconds).
    pub fn flush(&mut self) {
        if !self.dirty {
            return;
        }
        self.dirty = false;
        let text = pretty_json(&Value::Obj(self.data.clone()));
        self.file.write(&text);
    }

    /// The measured speed (`tps` rounded to one decimal, and `n`) of a model id or a model file's name, if there is one.
    pub fn get(&mut self, model_or_file: &str) -> Option<(f64, f64)> {
        self.load();
        for k in keys(model_or_file) {
            if let Some(v) = self.entry(&k) {
                let tps = v.get("tps").and_then(Value::as_f64).unwrap_or(f64::NAN);
                return Some((round1(tps), v.get("n").and_then(Value::as_f64).unwrap_or(f64::NAN)));
            }
        }
        None
    }
}

/// `JSON.stringify(value, null, 2)`.
pub fn pretty_json(v: &Value) -> String {
    let mut out = String::new();
    pretty(v, 0, &mut out);
    out
}

fn pretty(v: &Value, depth: usize, out: &mut String) {
    let pad = |n: usize| "  ".repeat(n);
    match v {
        Value::Arr(items) if !items.is_empty() => {
            out.push_str("[\n");
            for (i, item) in items.iter().enumerate() {
                out.push_str(&pad(depth + 1));
                pretty(item, depth + 1, out);
                out.push_str(if i + 1 < items.len() { ",\n" } else { "\n" });
            }
            out.push_str(&pad(depth));
            out.push(']');
        }
        Value::Obj(members) if !members.is_empty() => {
            out.push_str("{\n");
            for (i, (k, item)) in members.iter().enumerate() {
                out.push_str(&pad(depth + 1));
                out.push_str(&Value::text(k.as_str()).write());
                out.push_str(": ");
                pretty(item, depth + 1, out);
                out.push_str(if i + 1 < members.len() { ",\n" } else { "\n" });
            }
            out.push_str(&pad(depth));
            out.push('}');
        }
        other => out.push_str(&other.write()),
    }
}
