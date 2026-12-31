//! Parses plugin dependencies, checks their versions, and orders marketplace installs.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

const MAX_DEPS: usize = 20;
const MAX_PLAN: usize = 10;

/// A dependency declared by a plugin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginDependency {
    pub name: String,
    pub range: String,
    pub market: Option<String>,
}

pub(crate) fn normalize_name(text: &str) -> String {
    let mut result = String::new();
    let mut in_gap = false;
    for c in text.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            result.push(c);
            in_gap = false;
        } else if !in_gap {
            result.push('-');
            in_gap = true;
        }
    }
    result
}

/// Reads the manifest's dependency list, dropping malformed items and keeping the first entry per name.
pub fn parse_dependencies(raw: &Value) -> Vec<PluginDependency> {
    let Value::Arr(items) = raw else {
        return Vec::new();
    };
    let mut deps = Vec::new();
    let mut seen = HashSet::new();
    for item in items.iter().take(MAX_DEPS * 2) {
        let text = item.as_str().or_else(|| item.get("name").and_then(Value::as_str)).unwrap_or("");
        let mut parts = js::trim(text).split('@');
        let name = normalize_name(parts.next().unwrap_or(""));
        let name = js::head(name.trim_matches('-'), 60).to_owned();
        if name.is_empty() || !seen.insert(name.clone()) {
            continue;
        }
        let range = item.get("version").and_then(Value::as_str).unwrap_or("");
        let market = parts.next().map(normalize_name)
            .map(|market| js::head(&market, 60).to_owned())
            .filter(|market| !market.is_empty());
        deps.push(PluginDependency { name, range: js::head(js::trim(range), 40).to_owned(), market });
        if deps.len() == MAX_DEPS {
            break;
        }
    }
    deps
}

static VERSION: LazyLock<RegexMatcher> = LazyLock::new(|| {
    js::pattern(r"^[vV]?[0-9]+(?:\.(?:[0-9]+|[xX*]))?(?:\.(?:[0-9]+|[xX*]))?", false)
});

fn nums(version: &str) -> Option<[f64; 3]> {
    let version = js::trim(version);
    let prefix = VERSION.find(version.as_bytes()).expect("fixed version pattern")?;
    let mut parts = version[..prefix.end()].trim_start_matches(['v', 'V']).split('.');
    Some(std::array::from_fn(|_| parts.next().and_then(|p| p.parse().ok()).unwrap_or(0.0)))
}

fn wildcard(part: &str) -> bool {
    matches!(part, "x" | "X" | "*")
}

/// Checks the supported version range syntax. Unreadable versions and range terms are accepted.
pub fn satisfies(version: Option<&str>, range: &str) -> bool {
    let range = js::trim(range);
    if matches!(range, "" | "*" | "latest") {
        return true;
    }
    let Some(have) = version.and_then(nums) else {
        return true;
    };
    for part in range.split(js::js_space).filter(|part| !part.is_empty()) {
        let op = [">=", "<=", "^", "~", ">", "<", "="].into_iter()
            .find(|&op| part.starts_with(op)).unwrap_or("");
        let text = &part[op.len()..];
        let Some(want) = nums(text) else {
            continue;
        };
        let cmp = have.partial_cmp(&want).expect("version parts are never NaN");
        let major = have[0] == want[0];
        let minor = have[1] == want[1];
        let mut parts = text.split('.');
        let first = parts.next().unwrap_or("");
        let second = parts.next();
        let wild = wildcard(first) || second.is_some_and(wildcard) || parts.clone().any(wildcard)
            || parts.next().is_none();
        let ok = match op {
            "^" => cmp != Ordering::Less && major && (want[0] != 0.0 || minor || second.is_none()),
            "~" => cmp != Ordering::Less && major && minor,
            ">=" => cmp != Ordering::Less,
            ">" => cmp == Ordering::Greater,
            "<=" => cmp != Ordering::Greater,
            "<" => cmp == Ordering::Less,
            _ if wild => major && (minor || second.is_none_or(wildcard)),
            _ => cmp == Ordering::Equal,
        };
        if !ok {
            return false;
        }
    }
    true
}

/// The installed version and enabled state of a plugin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledPlugin {
    pub name: String,
    pub version: Option<String>,
    pub enabled: bool,
}

/// How one dependency stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DependencyState {
    Ok,
    Missing,
    Disabled,
    Version,
}

impl DependencyState {
    /// The state name used by the TypeScript dependency rows.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Missing => "missing",
            Self::Disabled => "disabled",
            Self::Version => "version",
        }
    }
}

/// A dependency with its state and any installed version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DependencyRow {
    pub dependency: PluginDependency,
    pub state: DependencyState,
    pub have: Option<String>,
}

/// Produces one status row per dependency, using the first installed plugin with a matching name.
pub fn check_dependencies(deps: &[PluginDependency], installed: &[InstalledPlugin]) -> Vec<DependencyRow> {
    deps.iter().map(|dependency| {
        let plugin = installed.iter().find(|p| p.name == dependency.name);
        let state = match plugin {
            None => DependencyState::Missing,
            Some(p) if !satisfies(p.version.as_deref(), &dependency.range) => DependencyState::Version,
            Some(p) if !p.enabled => DependencyState::Disabled,
            Some(_) => DependencyState::Ok,
        };
        let have = plugin.and_then(|p| p.version.as_ref()).filter(|v| !v.is_empty()).cloned();
        DependencyRow { dependency: dependency.clone(), state, have }
    }).collect()
}

/// A marketplace plugin and the dependencies it declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanEntry {
    pub name: String,
    pub dependencies: Vec<PluginDependency>,
}

/// The dependency-first install order, unavailable names, and any cycle or oversized-plan marker.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct InstallPlan {
    pub order: Vec<String>,
    pub unavailable: Vec<String>,
    pub cycle: Option<Vec<String>>,
}

/// Plans a marketplace install, skipping installed entries and refusing cycles or more than ten installs.
pub fn plan_install(wanted: &str, entries: &[PlanEntry], installed: &HashSet<String>) -> InstallPlan {
    enum Step<'a> {
        Visit(&'a str),
        Finish(&'a str),
    }
    let by_name: HashMap<_, _> = entries.iter().map(|e| (e.name.as_str(), e)).collect();
    let mut plan = InstallPlan::default();
    let mut visiting = Vec::new();
    let mut done = HashSet::new();
    let mut steps = vec![Step::Visit(wanted)];
    while let Some(step) = steps.pop() {
        let name = match step {
            Step::Visit(name) => name,
            Step::Finish(name) => {
                visiting.pop();
                done.insert(name);
                plan.order.push(name.to_owned());
                continue;
            }
        };
        if done.contains(name) || installed.contains(name) {
            continue;
        }
        if let Some(at) = visiting.iter().position(|active| *active == name) {
            plan.cycle = Some(visiting[at..].iter().copied().chain([name]).map(str::to_owned).collect());
            plan.order.clear();
            return plan;
        }
        let Some(entry) = by_name.get(name) else {
            done.insert(name);
            plan.unavailable.push(name.to_owned());
            continue;
        };
        visiting.push(name);
        steps.push(Step::Finish(name));
        steps.extend(entry.dependencies.iter().rev().map(|dep| Step::Visit(&dep.name)));
    }
    if plan.order.len() > MAX_PLAN {
        plan.cycle = Some(plan.order.drain(..3).collect());
        plan.order.clear();
    }
    plan
}
