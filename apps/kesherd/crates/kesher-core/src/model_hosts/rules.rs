//! A project's path rules (`docs/rules` and the like) in a hosted run: a rule is added to the first result of a call
//! whose `path` it covers, as session.ts does. Told once per run.

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;

use crate::agent::acp::sanitize_instruction_text;
use crate::agent::api::{ToolCall, ToolOutput, ToolSpec};
use crate::agent::execute::CallInfo;
use crate::agent::prompt::PathRules;
use crate::json::Value;
use crate::turns::chat_run::RunTools;

/// `tools` of a project, with its rules.
pub struct WithRules {
    tools: Box<dyn RunTools>,
    folder: PathBuf,
    rules: PathRules,
}

impl WithRules {
    /// Reads the rules of `folder`.
    pub fn new(tools: Box<dyn RunTools>, folder: &str) -> WithRules {
        let folder = PathBuf::from(folder);
        let rules = PathRules::load(&folder, &sanitize_instruction_text);
        WithRules { tools, folder, rules }
    }
}

/// `path` as it lies in `folder`, with `/` between its parts; empty when it is not inside.
fn inside(folder: &Path, path: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let path = Path::new(path);
    let path = if path.is_absolute() { path.strip_prefix(folder).ok() } else { Some(path) };
    for part in path.into_iter().flat_map(Path::components) {
        match part {
            Component::Normal(name) => parts.push(name.to_string_lossy().into_owned()),
            Component::CurDir => {}
            Component::ParentDir if parts.pop().is_some() => {}
            _ => return String::new(),
        }
    }
    parts.join("/")
}

impl RunTools for WithRules {
    fn specs(&self) -> Vec<ToolSpec> {
        self.tools.specs()
    }
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        self.tools.info(call)
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let mut done = self.tools.run(call, stop)?;
        if let Some(path) = call.arguments.get("path").and_then(Value::as_str) {
            let rules = self.rules.note_for(&inside(&self.folder, path));
            if !rules.is_empty() {
                done.output = format!("{}\n\n{rules}", done.output);
            }
        }
        Ok(done)
    }
    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        self.tools.receipt()
    }
    fn asks_every_change(&self) -> bool {
        self.tools.asks_every_change()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_path_inside_the_folder_meets_a_rule() {
        let folder = Path::new("/made-up/work");
        assert_eq!(inside(folder, "src/a.rs"), "src/a.rs");
        assert_eq!(inside(folder, "./src/../docs/a.md"), "docs/a.md");
        for outside in ["../x", "src/../../x", "/elsewhere/x", ""] {
            assert_eq!(inside(folder, outside), "", "{outside}");
        }
    }
}
