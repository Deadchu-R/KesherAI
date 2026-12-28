//! CP6.1: "Import from Claude" gives what the TypeScript gives (tools/identity/fixtures/claude-import.ts writes the
//! fixture). A made-up home folder and recording stores only.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::claude_import as c;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list: {}", v.write()),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// Recording stores, as the generator's.
struct Fake {
    home: String,
    personas: bool,
    servers: Vec<Value>,
    saved: Vec<String>,
    calls: Vec<(String, Value)>,
    skills: Vec<(String, Value)>,
}

impl Fake {
    fn new(home: &Path, personas: bool) -> Fake {
        let servers = [r#"{"id":"linear","url":"https://other.example.test/mcp"}"#, r#"{"id":"s","command":"node","args":["same.js"]}"#, r#"{"id":"t","command":"tool"}"#];
        Fake {
            home: home.to_string_lossy().replace('\\', "/"),
            personas,
            servers: servers.iter().map(|s| Value::parse(s).expect("a server")).collect(),
            saved: vec!["Taken Persona".to_string()],
            calls: Vec::new(),
            skills: Vec::new(),
        }
    }

    fn say(&mut self, name: &str, value: Value) {
        self.calls.push((name.to_string(), value));
    }

    fn clean(&self, path: &Path) -> String {
        path.to_string_lossy().replace('\\', "/").replace(&self.home, "<home>")
    }
}

impl c::Stores for Fake {
    fn mcp_servers(&mut self) -> Vec<Value> {
        self.servers.clone()
    }
    fn add_mcp_server(&mut self, config: Value) -> Result<(), String> {
        self.say("mcp", config.clone());
        self.servers.push(config);
        Ok(())
    }
    fn extension_ids(&mut self) -> Vec<String> {
        vec![c::extension_id("store-ext")]
    }
    fn install_extension(&mut self, files: Vec<(String, Vec<u8>)>, settings: Value) -> Result<c::Installed, String> {
        let mut names: Vec<String> = files.into_iter().map(|(n, _)| n).collect();
        names.sort();
        let ready = names.len() > 1;
        self.say("extension", object(vec![("files", Value::Arr(names.into_iter().map(Value::Str).collect())), ("settings", settings)]));
        // The generator counts the calls of the scan's and the import's run together.
        Ok(c::Installed { approved: self.calls.len().is_multiple_of(2), ready })
    }
    fn plugin_names(&mut self) -> Vec<String> {
        vec!["older".to_string()]
    }
    fn marketplace_names(&mut self) -> Vec<String> {
        vec!["have".to_string()]
    }
    fn add_marketplace(&mut self, source: &str) -> Result<(), String> {
        self.say("marketplace", Value::text(source));
        if source.contains("git.example") {
            return Err("Could not clone it.".to_string());
        }
        Ok(())
    }
    fn install_plugin(&mut self, folder: &Path) -> Result<bool, String> {
        let shown = self.clean(folder);
        self.say("plugin", Value::text(shown.as_str()));
        Ok(shown.ends_with("old"))
    }
    fn copy_skill(&mut self, from: &Path, name: &str) -> Result<(), String> {
        let from = self.clean(from).replace("<home>/", "");
        self.skills.push((name.to_string(), object(vec![("from", Value::Str(from)), ("name", Value::text(name))])));
        Ok(())
    }
    fn prompt_commands(&mut self) -> Vec<String> {
        vec!["review".to_string()]
    }
    fn save_prompt(&mut self, command: &str, title: &str, body: &str) -> Result<(), String> {
        self.say("prompt", object(vec![("command", Value::text(command)), ("title", Value::text(title)), ("text", Value::text(body))]));
        if command == "פקודה" {
            return Err("Not saved.".to_string());
        }
        Ok(())
    }
    fn persona_names(&mut self) -> Option<Vec<String>> {
        self.personas.then(|| self.saved.clone())
    }
    fn save_persona(&mut self, persona: Value) -> Result<(), String> {
        self.saved.push(text(&persona, "name").to_string());
        self.say("persona", persona);
        Ok(())
    }
}

struct Home(PathBuf);

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn the_scan_and_the_import_match_the_typescript() {
    let home = Home(std::env::temp_dir().join(format!("kesherd-claude-import-{}", std::process::id())));
    let _ = fs::remove_dir_all(&home.0);
    let slashed = home.0.to_string_lossy().replace('\\', "/");
    let places = c::Places {
        home: home.0.clone(),
        appdata: Some(home.0.join("AppData").join("Roaming")),
        local_appdata: None,
        xdg_config: None,
        skills_dir: home.0.join("skills-kept"),
    };
    let mut checked = 0;
    for (line, case) in golden::cases("claude-import") {
        let name = text(&case, "fn");
        if name == "files" {
            let Some(Value::Obj(files)) = case.get("files") else { panic!("files") };
            for (path, body) in files {
                let at = home.0.join(path);
                fs::create_dir_all(at.parent().expect("a folder")).expect("folders");
                fs::write(at, body.as_str().expect("text").replace("<home>", &slashed)).expect("a file");
            }
            continue;
        }
        let personas = case.get("personas") == Some(&Value::Bool(true));
        let mut stores = Fake::new(&home.0, personas);
        if name == "scan" {
            let got = Value::Arr(c::scan(&places, &mut stores));
            assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        } else {
            let ids: Vec<String> = list(case.get("ids").expect("ids")).iter().map(|v| v.as_str().expect("an id").to_string()).collect();
            let got = Value::Arr(c::import(&places, &mut stores, &ids));
            assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
            stores.skills.sort_by(|a, b| a.0.cmp(&b.0));
            stores.calls.extend(stores.skills.drain(..).map(|(_, v)| ("skill".to_string(), v)));
            let calls = Value::Arr(stores.calls.into_iter().map(|(n, v)| Value::Arr(vec![Value::Str(n), v])).collect());
            assert_eq!(calls.write(), case.get("calls").expect("calls").write(), "{line}");
        }
        checked += 1;
    }
    assert_eq!(checked, 4);
}
