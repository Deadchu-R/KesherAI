//! What `llama-fit-params` prints, read into a plan per graphics card: the port of `parseFitPrint` and `parseFit` in
//! `packages/core/src/fit-preview.ts`. Library only, nothing calls it yet. The regular expressions of the TypeScript are
//! written out by hand (no regex crate), and give the same answer on the same text.

use crate::json::Value;
use kesher_base::js;

/// One graphics card in the plan.
#[derive(Debug, Clone, PartialEq)]
pub struct FitDevice {
    /// `"NVIDIA GeForce RTX 3090 (CUDA0)"`.
    pub name: String,
    /// Layers on this card.
    pub layers: f64,
    pub used_mib: f64,
    /// Left free on the card after loading.
    pub free_mib: f64,
}

/// The plan for one model.
#[derive(Debug, Clone, PartialEq)]
pub struct FitPlan {
    /// Whether it fits in the free memory.
    pub ok: bool,
    pub devices: Vec<FitDevice>,
    /// Layers in the model (with the output layer), when the log says.
    pub total_layers: Option<f64>,
    /// Layers on the graphics cards together.
    pub gpu_layers: f64,
    /// Context per the plan (tokens), when it sets one.
    pub context: Option<f64>,
    /// Parts kept in system memory (tensor overrides).
    pub in_system_memory: bool,
    /// The arguments llama.cpp chose.
    pub args: Vec<String>,
    pub ms: f64,
    /// Why there is no plan, from llama.cpp's own words.
    pub error: Option<String>,
}

impl FitPlan {
    /// The plan as the TypeScript's object, members in its order.
    pub fn to_value(&self) -> Value {
        let n = Value::number;
        let devices = self
            .devices
            .iter()
            .map(|d| {
                Value::Obj(vec![
                    ("name".into(), Value::text(&d.name)),
                    ("layers".into(), n(d.layers)),
                    ("usedMiB".into(), n(d.used_mib)),
                    ("freeMiB".into(), n(d.free_mib)),
                ])
            })
            .collect();
        let mut o = vec![("ok".to_string(), Value::Bool(self.ok)), ("devices".to_string(), Value::Arr(devices))];
        if let Some(t) = self.total_layers {
            o.push(("totalLayers".into(), n(t)));
        }
        o.push(("gpuLayers".into(), n(self.gpu_layers)));
        if let Some(c) = self.context {
            o.push(("context".into(), n(c)));
        }
        o.push(("inSystemMemory".into(), Value::Bool(self.in_system_memory)));
        o.push(("args".into(), Value::Arr(self.args.iter().map(Value::text).collect())));
        o.push(("ms".into(), n(self.ms)));
        if let Some(e) = &self.error {
            o.push(("error".into(), Value::text(e)));
        }
        Value::Obj(o)
    }
}

/// JavaScript's `\s`.
fn space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// A cursor over the text's characters, for the hand-written patterns.
struct Cur<'a> {
    s: &'a [char],
    at: usize,
}

impl Cur<'_> {
    /// `\s+`.
    fn spaces(&mut self) -> bool {
        let from = self.at;
        while self.s.get(self.at).is_some_and(|&c| space(c)) {
            self.at += 1;
        }
        self.at > from
    }
    fn lit(&mut self, text: &str) -> bool {
        let n = text.chars().count();
        let ok = self.s.len() >= self.at + n && self.s[self.at..self.at + n].iter().copied().eq(text.chars());
        if ok {
            self.at += n;
        }
        ok
    }
    /// `\d+`, as text.
    fn digits(&mut self) -> Option<String> {
        let from = self.at;
        while self.s.get(self.at).is_some_and(char::is_ascii_digit) {
            self.at += 1;
        }
        (self.at > from).then(|| self.s[from..self.at].iter().collect())
    }
}

fn num(text: &str) -> f64 {
    text.parse().unwrap_or(f64::NAN)
}

/// Reads `llama-fit-params --fit-print on`: one line per card and one "Host" line, each "name model context compute"
/// in MiB. Returns the system memory needed (MiB), when it says.
pub fn parse_fit_print(stdout: &str) -> Option<f64> {
    // /^Host\s+(\d+)\s+(\d+)\s+(\d+)/m
    let mut start = 0;
    loop {
        let rest = &stdout[start..];
        if let Some(after) = rest.strip_prefix("Host") {
            let chars: Vec<char> = after.chars().collect();
            let mut c = Cur { s: &chars, at: 0 };
            let mut sum = 0.0;
            let mut found = 0;
            while found < 3 && c.spaces() {
                match c.digits() {
                    Some(d) => sum += num(&d),
                    None => break,
                }
                found += 1;
            }
            if found == 3 {
                return Some(sum);
            }
        }
        // `^` with the m flag: after \n, \r, U+2028 or U+2029.
        let (i, c) = rest.char_indices().find(|&(_, c)| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))?;
        start += i + c.len_utf8();
    }
}

/// One card line at `i` (a `-`): `- CUDA0 (name): 60 layers[ (N overflowing)], 16727 MiB used, 1237 MiB free`.
fn device_at(s: &[char], i: usize) -> Option<(FitDevice, usize)> {
    let mut c = Cur { s, at: i };
    if !c.lit("-") || !c.spaces() {
        return None;
    }
    let letters = c.at;
    while s.get(c.at).is_some_and(char::is_ascii_alphabetic) {
        c.at += 1;
    }
    if c.at == letters {
        return None;
    }
    c.digits()?;
    let id: String = s[letters..c.at].iter().collect();
    if !c.spaces() || !c.lit("(") {
        return None;
    }
    let from = c.at;
    while s.get(c.at).is_some_and(|&ch| ch != ')') {
        c.at += 1;
    }
    if c.at == from {
        return None;
    }
    let model: String = s[from..c.at].iter().collect();
    if !c.lit("):") || !c.spaces() {
        return None;
    }
    let layers = num(&c.digits()?);
    if !c.spaces() || !c.lit("layers") {
        return None;
    }
    // (?:\s+\(\s*\d+\s+overflowing\))?
    let save = c.at;
    let over = c.spaces() && c.lit("(") && {
        c.spaces();
        c.digits().is_some() && c.spaces() && c.lit("overflowing)")
    };
    if !over {
        c.at = save;
    }
    if !c.lit(",") || !c.spaces() {
        return None;
    }
    let used = num(&c.digits()?);
    if !c.spaces() || !c.lit("MiB used,") || !c.spaces() {
        return None;
    }
    let neg = c.lit("-");
    let free = num(&c.digits()?);
    if !c.spaces() || !c.lit("MiB free") {
        return None;
    }
    let name = format!("{} ({})", js::trim(&model), id);
    Some((FitDevice { name, layers, used_mib: used, free_mib: if neg { -free } else { free } }, c.at))
}

/// `Number(text)` for one word: a finite number, or `None`.
fn finite(text: &str) -> Option<f64> {
    let radix = |lower: &str, upper: &str, r: u32| {
        text.strip_prefix(lower).or_else(|| text.strip_prefix(upper)).filter(|d| !d.is_empty()).map(|d| u64::from_str_radix(d, r).map_or(f64::NAN, |v| v as f64))
    };
    let v = radix("0x", "0X", 16).or_else(|| radix("0b", "0B", 2)).or_else(|| radix("0o", "0O", 8)).unwrap_or_else(|| {
        if text.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-')) {
            num(text)
        } else {
            f64::NAN
        }
    });
    v.is_finite().then_some(v)
}

/// `line.replace(/^[\d.]+\s+[IWE]\s+/, "")`: llama.cpp's timestamp and level.
fn strip_stamp(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut c = Cur { s: &chars, at: 0 };
    while chars.get(c.at).is_some_and(|&ch| ch.is_ascii_digit() || ch == '.') {
        c.at += 1;
    }
    if c.at > 0 && c.spaces() && chars.get(c.at).is_some_and(|ch| matches!(ch, 'I' | 'W' | 'E')) {
        c.at += 1;
        if c.spaces() {
            return chars[c.at..].iter().collect();
        }
    }
    line.to_string()
}

/// Reads llama-fit-params' output: `log` is its stderr, `stdout` the fitted arguments it printed (e.g. "-c 49152 -ngl
/// 60"), `ms` how long it took.
pub fn parse_fit(log: &str, stdout: &str, ms: f64) -> FitPlan {
    let flat: String = log.replace('\r', "");
    let chars: Vec<char> = flat.chars().collect();
    let mut devices: Vec<FitDevice> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        match if chars[i] == '-' { device_at(&chars, i) } else { None } {
            Some((d, end)) => {
                // A card can be written more than once: the last line is the plan.
                match devices.iter().position(|x| x.name == d.name) {
                    Some(k) => devices[k] = d,
                    None => devices.push(d),
                }
                i = end;
            }
            None => i += 1,
        }
    }
    let args: Vec<String> = stdout.split(space).filter(|a| !a.is_empty()).map(String::from).collect();
    let arg = |names: &[&str]| args.iter().position(|a| names.contains(&a.as_str())).and_then(|k| args.get(k + 1));
    // /n_layer\s*=\s*(\d+)/
    let mut n_layer = 0.0;
    for (at, _) in flat.match_indices("n_layer") {
        let rest: Vec<char> = flat[at + 7..].chars().collect();
        let mut c = Cur { s: &rest, at: 0 };
        c.spaces();
        if c.lit("=") {
            c.spaces();
            if let Some(d) = c.digits() {
                n_layer = num(&d);
                break;
            }
        }
    }
    let ngl = arg(&["-ngl", "--n-gpu-layers", "--gpu-layers"]).and_then(|v| finite(v));
    let gpu_layers = if devices.is_empty() { ngl.unwrap_or(0.0) } else { devices.iter().map(|d| d.layers).sum() };
    let context = arg(&["-c", "--ctx-size"]).and_then(|v| finite(v));
    let lower = flat.to_ascii_lowercase();
    let ok = (lower.contains("successfully fit params") || !args.is_empty()) && !lower.contains("failed to fit");
    let err_line = if !ok && args.is_empty() {
        flat.split('\n').find(|l| {
            let l = l.to_ascii_lowercase();
            l.contains("unknown model architecture") || l.contains("failed to load") || l.contains("error")
        })
    } else {
        None
    };
    let error = err_line.map(|l| js::head(js::trim(&strip_stamp(l)), 300).to_string()).filter(|e| !e.is_empty());
    let in_system_memory = args.iter().any(|a| matches!(a.as_str(), "-ot" | "--override-tensor" | "-ncmoe" | "--n-cpu-moe" | "-cmoe" | "--cpu-moe"));
    FitPlan { ok, devices, total_layers: (n_layer != 0.0).then_some(n_layer + 1.0), gpu_layers, context, in_system_memory, args, ms, error }
}
