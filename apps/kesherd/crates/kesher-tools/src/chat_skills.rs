//! `use_skill` for a hosted chat: the user's skills (the app data folder's) and the chat's project's, read only. A
//! skill's files are read only while their real place is inside one of those two folders, whatever a link says. Skills
//! that plugins bring stay with the app, which leaves them out of the hosted chat's prompt.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent::execute::CallInfo;
use kesher_core::model_hosts::tools::{HostedTool, Runners};
use kesher_core::skill_store::{tool_spec, DirEntry, Host, SkillStore, Stat};

const USE_SKILL: &str = "use_skill";
const READ_ONLY: &str = "Skills are only read here.";

/// The files of the two folders, and nothing outside them.
struct Reading {
    inside: Vec<PathBuf>,
}

impl Reading {
    fn real(&self, path: &Path) -> Result<PathBuf, String> {
        let real = fs::canonicalize(path).map_err(|e| e.to_string())?;
        if !self.inside.iter().any(|root| real.starts_with(root)) {
            return Err("That file leads outside the skills folders.".to_string());
        }
        Ok(real)
    }
}

impl Host for Reading {
    fn now_ms(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
    }
    fn list_dir(&self, dir: &Path) -> Vec<DirEntry> {
        let Ok(entries) = self.real(dir).and_then(|real| fs::read_dir(real).map_err(|e| e.to_string())) else { return Vec::new() };
        let mut all: Vec<DirEntry> = entries
            .flatten()
            .filter_map(|e| {
                let kind = e.file_type().ok()?;
                Some(DirEntry { name: e.file_name().to_string_lossy().into_owned(), is_dir: kind.is_dir(), is_file: kind.is_file() })
            })
            .collect();
        all.sort_by(|a, b| a.name.cmp(&b.name));
        all
    }
    fn stat(&self, path: &Path) -> Result<Stat, String> {
        let meta = fs::metadata(self.real(path)?).map_err(|e| e.to_string())?;
        Ok(Stat { is_file: meta.is_file(), size: meta.len() })
    }
    fn read(&self, path: &Path) -> Result<Vec<u8>, String> {
        fs::read(self.real(path)?).map_err(|e| e.to_string())
    }
    fn create_dirs(&mut self, _: &Path) -> Result<(), String> {
        Err(READ_ONLY.to_string())
    }
    fn write(&mut self, _: &Path, _: &[u8]) -> Result<(), String> {
        Err(READ_ONLY.to_string())
    }
    fn write_safe(&mut self, _: &Path, _: &[u8]) -> Result<(), String> {
        Err(READ_ONLY.to_string())
    }
    fn remove_all(&mut self, _: &Path) -> Result<(), String> {
        Err(READ_ONLY.to_string())
    }
    fn fetch(&mut self, _: &str, _: &[(&str, &str)], _: u64) -> Result<(u16, Vec<u8>), String> {
        Err(READ_ONLY.to_string())
    }
    fn warn(&mut self, line: &str) {
        eprintln!("{line}");
    }
}

/// `use_skill` of one run.
struct Skills {
    own: PathBuf,
    folder: Option<PathBuf>,
}

impl Skills {
    fn store(&self) -> SkillStore<Reading> {
        let inside = [Some(&self.own), self.folder.as_ref()].into_iter().flatten().filter_map(|p| fs::canonicalize(p).ok()).collect();
        SkillStore::new(self.own.clone(), Reading { inside })
    }

    fn any(&self) -> bool {
        !self.store().list(self.folder.as_deref()).is_empty()
    }
}

impl ToolRunner for Skills {
    fn specs(&self) -> Vec<ToolSpec> {
        let tool = tool_spec();
        let spec = tool.get("spec").and_then(|spec| {
            let text = |key: &str| spec.get(key).and_then(kesher_core::json::Value::as_str).map(str::to_string);
            Some(ToolSpec { name: text("name")?, description: text("description")?, input_schema: spec.get("inputSchema")?.clone(), defer_loading: None })
        });
        spec.into_iter().collect()
    }
    fn run(&mut self, call: &ToolCall, _: &AtomicBool) -> Result<ToolOutput, String> {
        let output = self.store().use_skill(&call.arguments, self.folder.as_deref())?;
        Ok(ToolOutput { output, diff: None, asset_ids: None, video_ids: None, prompt_used: None, audio_ids: None, files: None, cards: None, images: None })
    }
}

impl HostedTool for Skills {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        (call.name == USE_SKILL).then(|| CallInfo { risk: "read".to_string(), ..CallInfo::default() })
    }
}

/// `runners` of the app data folder `data`, with `use_skill` where there is a skill to load.
pub fn with_skills(runners: Box<Runners>, data: PathBuf) -> Box<Runners> {
    Box::new(move |chat, folder| {
        let mut all = runners(chat, folder);
        let skills = Skills { own: data.join("skills"), folder: folder.map(PathBuf::from) };
        if skills.any() {
            all.push(Box::new(skills));
        }
        all
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use kesher_core::json::Value;

    #[test]
    fn skills_of_the_two_folders_are_loaded_and_nothing_outside_them() {
        let root = std::env::temp_dir().join(format!("kesher-chat-skills-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (data, project, outside) = (root.join("app"), root.join("work"), root.join("outside"));
        for dir in [data.join("skills/mine"), project.join("docs/skills/theirs"), outside.join("far")] {
            fs::create_dir_all(&dir).unwrap();
        }
        fs::write(data.join("skills/mine/SKILL.md"), "---\nname: mine\ndescription: made up\n---\nDo this.\n").unwrap();
        fs::write(project.join("docs/skills/theirs/SKILL.md"), "---\nname: theirs\ndescription: made up\n---\nDo that.\n").unwrap();
        fs::write(outside.join("far/SKILL.md"), "---\nname: far\ndescription: made up\n---\nFar.\n").unwrap();
        let none = with_skills(Box::new(|_, _| Vec::new()), root.join("empty"));
        assert!(none("c", None).is_empty(), "no skill, no tool");
        let make = with_skills(Box::new(|_, _| Vec::new()), data.clone());
        let mut runners = make("c", project.to_str());
        let stop = AtomicBool::new(false);
        let mut load = |args: &str| {
            let call = ToolCall { id: "1".into(), name: USE_SKILL.into(), arguments: Value::parse(args).unwrap() };
            runners[0].run(&call, &stop).map(|o| o.output)
        };
        assert!(load(r#"{"name":"mine"}"#).unwrap().contains("Do this."));
        assert!(load(r#"{"name":"theirs"}"#).unwrap().contains("Do that."));
        assert!(load(r#"{"name":"mine","file":"../../../outside/far/SKILL.md"}"#).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("far"), project.join("docs/skills/linked")).unwrap();
            std::os::unix::fs::symlink(outside.join("far/SKILL.md"), data.join("skills/mine/link.md")).unwrap();
            assert!(!load(r#"{"name":"far"}"#).unwrap().contains("Far."));
            assert!(load(r#"{"name":"mine","file":"link.md"}"#).is_err());
        }
        let _ = fs::remove_dir_all(&root);
    }
}
