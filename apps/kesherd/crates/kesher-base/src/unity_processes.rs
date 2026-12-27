//! The running Unity editors, read from their command lines: the games tools and the PC watch route both use it.

use crate::json::Value;

/// The running Unity editors.
#[derive(Debug, Default, PartialEq)]
pub struct Processes {
    /// The projects named by `-projectPath`.
    pub projects: Vec<String>,
    /// An editor runs that named none.
    pub unnamed: bool,
}

impl Processes {
    /// As JSON.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("projects".into(), Value::Arr(self.projects.iter().cloned().map(Value::Str).collect())), ("unnamed".into(), Value::Bool(self.unnamed))])
    }
}

fn project_argument(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    lower.match_indices("-projectpath").find_map(|(at, flag)| {
        let rest = &line[at + flag.len()..];
        let value = match rest.strip_prefix('=') {
            Some(v) => v,
            None => Some(rest.trim_start()).filter(|v| v.len() < rest.len())?,
        };
        if let Some(quoted) = value.strip_prefix('"') {
            if let Some(end) = quoted.find('"').filter(|&e| e > 0) {
                return Some(quoted[..end].to_string());
            }
        }
        value.split_whitespace().next().filter(|_| !value.starts_with(char::is_whitespace)).map(str::to_string)
    })
}

/// Reads the editors' command lines, one per process.
pub fn parse_processes(lines: &[&str]) -> Processes {
    let mut out = Processes::default();
    for line in lines {
        match project_argument(line) {
            Some(p) => out.projects.push(p),
            None => out.unnamed = true,
        }
    }
    out
}
