//! Parse llama-fit-params output into the same JSON records as fit-preview.ts.

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

fn pattern(source: &str) -> RegexMatcher {
    // ECMAScript \s includes BOM and excludes the Unicode next-line character.
    js::pattern(
        &source.replace(
            "{S}",
            r"[\x09-\x0d\x20\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]",
        ),
        false,
    )
}

fn capture<'a>(groups: &impl Captures, index: usize, text: &'a str) -> &'a str {
    let span = groups.get(index).expect("required capture");
    &text[span.start()..span.end()]
}

fn decimal(text: &str) -> f64 {
    text.parse().unwrap_or(f64::NAN)
}

fn arg_number(args: &[&str], names: &[&str]) -> f64 {
    let Some(text) = args.iter().position(|arg| names.contains(arg)).and_then(|i| args.get(i + 1)) else {
        return f64::NAN;
    };
    if let Some((prefix, digits)) = text.split_at_checked(2) {
        let radix: u32 = match prefix {
            "0x" | "0X" => 16,
            "0o" | "0O" => 8,
            "0b" | "0B" => 2,
            _ => return decimal(text),
        };
        return radix_number(digits, radix);
    }
    decimal(text)
}

fn radix_number(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    // Retain 54 leading bits and whether any later bit was set, so conversion rounds only once.
    let mut leading = 0_u64;
    let mut tail_bits = 0;
    let mut sticky = false;
    let width = radix.trailing_zeros();
    for c in digits.chars() {
        let Some(digit) = c.to_digit(radix) else {
            return f64::NAN;
        };
        for shift in (0..width).rev() {
            let bit = u64::from((digit >> shift) & 1);
            if leading < (1 << 53) {
                leading = (leading << 1) | bit;
            } else {
                tail_bits += 1;
                sticky |= bit != 0;
            }
        }
    }
    if tail_bits > 970 {
        return f64::INFINITY;
    }
    if leading >= (1 << 53) {
        let round_up = leading & 1 != 0 && (sticky || leading & 2 != 0);
        return ((leading >> 1) + u64::from(round_up)) as f64 * 2_f64.powi(tail_bits + 1);
    }
    leading as f64
}

/// Read the first Host row in stdout and write its summed memory in MiB as JSON.
pub fn parse_fit_print(stdout: &str) -> String {
    let host = pattern(r"(?:^|[\r\n\x{2028}\x{2029}])Host{S}+([0-9]+){S}+([0-9]+){S}+([0-9]+)");
    let mut groups = host.new_captures().expect("host captures");
    let mut result = Vec::new();
    if host.captures(stdout.as_bytes(), &mut groups).expect("host match") {
        let mib = decimal(capture(&groups, 1, stdout))
            + decimal(capture(&groups, 2, stdout))
            + decimal(capture(&groups, 3, stdout));
        result.push(("hostMiB".into(), Value::number(mib)));
    }
    Value::Obj(result).write()
}

struct Device {
    name: String,
    layers: f64,
    used_mib: f64,
    free_mib: f64,
}

impl Device {
    fn into_json(self) -> Value {
        Value::Obj(vec![
            ("name".into(), Value::text(self.name)),
            ("layers".into(), Value::number(self.layers)),
            ("usedMiB".into(), Value::number(self.used_mib)),
            ("freeMiB".into(), Value::number(self.free_mib)),
        ])
    }
}

fn devices(log: &str) -> Vec<Device> {
    let card = pattern(concat!(
        r"-{S}+([A-Za-z]+[0-9]+){S}+\(([^)]+)\):{S}+([0-9]+){S}+layers",
        r"(?:{S}+\({S}*[0-9]+{S}+overflowing\))?,{S}+([0-9]+){S}+MiB used,{S}+(-?[0-9]+){S}+MiB free"
    ));
    let mut groups = card.new_captures().expect("card captures");
    let mut devices: Vec<Device> = Vec::new();
    card.captures_iter(log.as_bytes(), &mut groups, |groups| {
        let group = |index| capture(groups, index, log);
        let device = Device {
            name: format!("{} ({})", js::trim(group(2)), group(1)),
            layers: decimal(group(3)),
            used_mib: decimal(group(4)),
            free_mib: decimal(group(5)),
        };
        if let Some(previous) = devices.iter_mut().find(|d| d.name == device.name) {
            *previous = device;
        } else {
            devices.push(device);
        }
        true
    })
    .expect("card matches");
    devices
}

fn error_line(log: &str) -> Option<&str> {
    let reason = pattern(r"(?i-u:unknown model architecture|failed to load|error)");
    let prefix = pattern(r"^[0-9.]+{S}+[IWE]{S}+");
    let line = log.split('\n').find(|line| reason.is_match(line.as_bytes()).expect("reason match"))?;
    let start = prefix.find(line.as_bytes()).expect("prefix match").map_or(0, |span| span.end());
    Some(js::trim(&line[start..])).filter(|line| !line.is_empty())
}

/// Read the stderr log and fitted arguments from stdout and write the plan, including elapsed milliseconds, as JSON.
pub fn parse_fit(log: &str, stdout: &str, ms: f64) -> String {
    let log = log.replace('\r', "");
    let devices = devices(&log);
    let args: Vec<_> = stdout.split(js::js_space).filter(|arg| !arg.is_empty()).collect();
    let layers = pattern(r"n_layer{S}*={S}*([0-9]+)");
    let mut groups = layers.new_captures().expect("layer captures");
    let total_layers = if layers.captures(log.as_bytes(), &mut groups).expect("layer match") {
        decimal(capture(&groups, 1, &log))
    } else {
        0.0
    };
    let gpu_layers = if devices.is_empty() {
        let ngl = arg_number(&args, &["-ngl", "--n-gpu-layers", "--gpu-layers"]);
        if ngl.is_finite() { ngl } else { 0.0 }
    } else {
        devices.iter().map(|d| d.layers).sum()
    };
    let context = arg_number(&args, &["-c", "--ctx-size"]);
    let fit = |source| pattern(source).is_match(log.as_bytes()).expect("fit status match");
    let ok = (!args.is_empty() || fit(r"(?i-u:successfully fit params)")) && !fit(r"(?i-u:failed to fit)");
    let in_system_memory = args.iter().any(|arg| {
        matches!(*arg, "-ot" | "--override-tensor" | "-ncmoe" | "--n-cpu-moe" | "-cmoe" | "--cpu-moe")
    });
    let error = if !ok && args.is_empty() { error_line(&log) } else { None };
    let mut plan = vec![
        ("ok".into(), Value::Bool(ok)),
        ("devices".into(), Value::Arr(devices.into_iter().map(Device::into_json).collect())),
    ];
    if total_layers != 0.0 {
        plan.push(("totalLayers".into(), Value::number(total_layers + 1.0)));
    }
    plan.push(("gpuLayers".into(), Value::number(gpu_layers)));
    if context.is_finite() {
        plan.push(("context".into(), Value::number(context)));
    }
    plan.extend([
        ("inSystemMemory".into(), Value::Bool(in_system_memory)),
        ("args".into(), Value::Arr(args.into_iter().map(Value::text).collect())),
        ("ms".into(), Value::number(ms)),
    ]);
    let mut surrogate = None;
    if let Some(error) = error {
        let head = js::head(error, 300);
        // JavaScript can keep the first half of a pair when the cut falls inside it.
        if js::len(head) == 299 {
            surrogate = error[head.len()..].encode_utf16().next();
        }
        plan.push(("error".into(), Value::text(head)));
    }
    let mut json = Value::Obj(plan).write();
    if let Some(unit) = surrogate {
        // The error is the last field, so insert the escape before its closing quote.
        json.insert_str(json.len() - 2, &format!(r"\u{unit:04x}"));
    }
    json
}
