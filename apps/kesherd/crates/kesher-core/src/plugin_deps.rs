//! Plugin dependencies (`dependencies` in a plugin's `plugin.json`), ported from `packages/core/src/plugin-deps.ts`:
//! the list a plugin declares, the version range check, the state of each dependency and the install order.
//! Pure: no files, no network. A small semver subset is read (exact, `^`, `~`, `>=`, `>`, `<=`, `<`, `=`, `x`
//! wildcards, ranges joined by spaces); anything else counts as "any version", never as a failure.
//! Library only, nothing calls it yet.

use std::collections::{HashMap, HashSet};

use kesher_base::json::Value;

/// One dependency a plugin declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginDependency {
    /// The plugin's name.
    pub name: String,
    /// The version range as written (`^1.2.0`); empty = any.
    pub range: String,
    /// The marketplace named after `@` in `name@market`, if any.
    pub market: Option<String>,
}

/// How one dependency stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DependencyState {
    /// Installed, in range and on.
    Ok,
    /// Not installed.
    Missing,
    /// Installed and in range, but off.
    Disabled,
    /// Installed, but its version is outside the range.
    Version,
}

impl DependencyState {
    /// The word the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            DependencyState::Ok => "ok",
            DependencyState::Missing => "missing",
            DependencyState::Disabled => "disabled",
            DependencyState::Version => "version",
        }
    }
}

/// A dependency with its state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DependencyRow {
    /// The dependency.
    pub dep: PluginDependency,
    /// How it stands.
    pub state: DependencyState,
    /// The installed version, when there is one.
    pub have: Option<String>,
}

/// An installed plugin, for [`check_dependencies`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledPlugin {
    /// The plugin's name.
    pub name: String,
    /// Its version, when known.
    pub version: Option<String>,
    /// On or off.
    pub enabled: bool,
}

/// What a marketplace entry says about dependencies, for [`plan_install`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanEntry {
    /// The plugin's name.
    pub name: String,
    /// What it needs.
    pub dependencies: Vec<PluginDependency>,
}

/// The result of [`plan_install`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct InstallPlan {
    /// Plugin names to add, dependencies first, the wanted plugin last (installed ones left out).
    pub order: Vec<String>,
    /// Dependencies no listed plugin provides.
    pub unavailable: Vec<String>,
    /// Set when plugins need each other in a circle (nothing is planned then).
    pub cycle: Option<Vec<String>>,
}

/// The most dependencies read from one plugin.
const MAX_DEPS: usize = 20;
/// The most plugins one install may pull in.
const MAX_PLAN: usize = 10;

/// JavaScript's whitespace (`String.prototype.trim`, `\s`).
fn js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// Lower case, every run of characters outside `[a-z0-9._-]` made one `-`.
fn slug(s: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in s.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-') {
            out.push(c);
            gap = false;
        } else if !gap {
            out.push('-');
            gap = true;
        }
    }
    out
}

/// The first `n` UTF-16 units of `s` (a pair cut in half is dropped).
fn take_units(s: &str, n: usize) -> String {
    let mut used = 0;
    let mut out = String::new();
    for c in s.chars() {
        used += c.len_utf16();
        if used > n {
            break;
        }
        out.push(c);
    }
    out
}

/// Reads the `dependencies` field: a list of names, `name@market`, or `{ name, version }`.
/// Bad entries are dropped and duplicates merged (the first wins).
pub fn parse_dependencies(raw: &Value) -> Vec<PluginDependency> {
    let Value::Arr(items) = raw else { return Vec::new() };
    let mut out: Vec<PluginDependency> = Vec::new();
    for item in items.iter().take(MAX_DEPS * 2) {
        let text = match item {
            Value::Str(s) => s.as_str(),
            Value::Obj(_) => item.get("name").and_then(Value::as_str).unwrap_or(""),
            _ => "",
        };
        let mut parts = js_trim(text).split('@');
        let name_part = parts.next().unwrap_or("");
        let market = parts.next();
        let name: String = slug(name_part).trim_matches('-').chars().take(60).collect();
        if name.is_empty() {
            continue;
        }
        let range = match item.get("version") {
            Some(Value::Str(v)) => take_units(js_trim(v), 40),
            _ => String::new(),
        };
        let market = market.map(|m| slug(m).chars().take(60).collect::<String>()).filter(|m| !m.is_empty());
        if !out.iter().any(|d| d.name == name) && out.len() < MAX_DEPS {
            out.push(PluginDependency { name, range, market });
        }
    }
    out
}

/// `1.2.3-beta` → `[1, 2, 3]`; `None` when it does not start with a number.
fn nums(v: &str) -> Option<[f64; 3]> {
    let v = js_trim(v);
    let v = v.strip_prefix(['v', 'V']).unwrap_or(v);
    let digits = v.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let mut out = [v[..digits].parse().ok()?, 0.0, 0.0];
    let mut rest = &v[digits..];
    for slot in out.iter_mut().skip(1) {
        let Some(after) = rest.strip_prefix('.') else { break };
        let n = after.bytes().take_while(u8::is_ascii_digit).count();
        if n > 0 {
            *slot = after[..n].parse().ok()?;
            rest = &after[n..];
        } else if after.starts_with(['x', 'X', '*']) {
            rest = &after[1..];
        } else {
            break;
        }
    }
    Some(out)
}

fn cmp(a: &[f64; 3], b: &[f64; 3]) -> i32 {
    for i in 0..3 {
        if a[i] != b[i] {
            return if a[i] < b[i] { -1 } else { 1 };
        }
    }
    0
}

fn is_wild_part(s: &str) -> bool {
    matches!(s, "x" | "X" | "*")
}

/// Whether a version satisfies a range. True too when the range or version cannot be read (nothing is refused).
pub fn satisfies(version: Option<&str>, range: &str) -> bool {
    let r = js_trim(range);
    if r.is_empty() || r == "*" || r == "latest" {
        return true;
    }
    let Some(have) = version.filter(|v| !v.is_empty()).and_then(nums) else { return true };
    for part in r.split(js_space).filter(|p| !p.is_empty()) {
        let (op, text) = ["^", "~", ">=", "<=", ">", "<", "="].iter().find_map(|op| part.strip_prefix(op).map(|t| (*op, t))).unwrap_or(("", part));
        if text.is_empty() {
            continue;
        }
        let Some(want) = nums(text) else { continue };
        let segments: Vec<&str> = text.split('.').collect();
        let wild = segments.iter().any(|s| is_wild_part(s)) || segments.len() < 3;
        let ok = match op {
            "^" => cmp(&have, &want) >= 0 && have[0] == want[0] && (want[0] != 0.0 || have[1] == want[1] || segments.len() < 2),
            "~" => cmp(&have, &want) >= 0 && have[0] == want[0] && have[1] == want[1],
            ">=" => cmp(&have, &want) >= 0,
            ">" => cmp(&have, &want) > 0,
            "<=" => cmp(&have, &want) <= 0,
            "<" => cmp(&have, &want) < 0,
            _ if wild => have[0] == want[0] && (segments.len() < 2 || is_wild_part(segments[1]) || have[1] == want[1]),
            _ => cmp(&have, &want) == 0,
        };
        if !ok {
            return false;
        }
    }
    true
}

/// Checks each dependency against what is installed: one row per dependency.
pub fn check_dependencies(deps: &[PluginDependency], installed: &[InstalledPlugin]) -> Vec<DependencyRow> {
    deps.iter()
        .map(|d| {
            let Some(p) = installed.iter().find(|p| p.name == d.name) else {
                return DependencyRow { dep: d.clone(), state: DependencyState::Missing, have: None };
            };
            let state = if !satisfies(p.version.as_deref(), &d.range) {
                DependencyState::Version
            } else if p.enabled {
                DependencyState::Ok
            } else {
                DependencyState::Disabled
            };
            DependencyRow { dep: d.clone(), state, have: p.version.clone().filter(|v| !v.is_empty()) }
        })
        .collect()
}

struct Walk<'a> {
    by_name: HashMap<&'a str, &'a PlanEntry>,
    installed: &'a HashSet<String>,
    order: Vec<String>,
    unavailable: Vec<String>,
    visiting: Vec<String>,
    done: HashSet<String>,
    cycle: Option<Vec<String>>,
}

impl Walk<'_> {
    fn visit(&mut self, name: &str) {
        if self.cycle.is_some() || self.done.contains(name) || self.installed.contains(name) {
            return;
        }
        if let Some(at) = self.visiting.iter().position(|v| v == name) {
            let mut c = self.visiting[at..].to_vec();
            c.push(name.to_string());
            self.cycle = Some(c);
            return;
        }
        let Some(entry) = self.by_name.get(name).copied() else {
            if !self.unavailable.iter().any(|u| u == name) {
                self.unavailable.push(name.to_string());
            }
            return;
        };
        self.visiting.push(name.to_string());
        for d in &entry.dependencies {
            self.visit(&d.name);
        }
        self.visiting.pop();
        self.done.insert(name.to_string());
        if self.cycle.is_none() {
            self.order.push(name.to_string());
        }
    }
}

/// Orders the plugins to install so every dependency comes before what needs it. More than 10 plugins in one go is
/// refused as a cycle-like runaway.
pub fn plan_install(wanted: &str, entries: &[PlanEntry], installed: &HashSet<String>) -> InstallPlan {
    let mut walk = Walk {
        by_name: entries.iter().map(|e| (e.name.as_str(), e)).collect(),
        installed,
        order: Vec::new(),
        unavailable: Vec::new(),
        visiting: Vec::new(),
        done: HashSet::new(),
        cycle: None,
    };
    walk.visit(wanted);
    if let Some(cycle) = walk.cycle {
        return InstallPlan { order: Vec::new(), unavailable: walk.unavailable, cycle: Some(cycle) };
    }
    if walk.order.len() > MAX_PLAN {
        return InstallPlan { order: Vec::new(), unavailable: walk.unavailable, cycle: Some(walk.order[..3].to_vec()) };
    }
    InstallPlan { order: walk.order, unavailable: walk.unavailable, cycle: None }
}
