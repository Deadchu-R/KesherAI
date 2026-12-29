//! The port of `claude-settings-hooks.ts` gives the TypeScript's result for every case of its identity test.

use std::path::{Path, PathBuf};

use kesher_core::claude_settings_hooks::{
    import_settings_hooks, mask_secrets, scan_settings_hooks, HookPlugins, InstallError, SavedHook, SavedPlugin, SETTINGS_HOOKS_PLUGIN,
};
use kesher_core::json::Value;

/// A store that keeps what the folder held when it was installed.
#[derive(Default)]
struct Store {
    saved: Vec<SavedPlugin>,
    fail: String,
    files: Vec<String>,
}

impl HookPlugins for Store {
    fn list(&mut self) -> Result<Vec<SavedPlugin>, String> {
        Ok(self.saved.clone())
    }

    fn install_folder(&mut self, folder: &Path) -> Result<(), InstallError> {
        for file in [[".claude-plugin", "plugin.json"], ["hooks", "hooks.json"]] {
            self.files.push(std::fs::read_to_string(folder.join(file[0]).join(file[1])).map_err(|_| InstallError::Other)?);
        }
        match self.fail.as_str() {
            "plugin" => Err(InstallError::Plugin("That folder does not exist.".to_string())),
            "other" => Err(InstallError::Other),
            _ => Ok(()),
        }
    }
}

/// A folder of this test alone, removed when dropped.
struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("kesher-settings-hooks-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    fn home(&self, name: &str, settings: Option<&str>) -> PathBuf {
        let home = self.0.join(name);
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        if let Some(text) = settings {
            std::fs::write(home.join(".claude").join("settings.json"), text).unwrap();
        }
        home
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn saved(v: &Value) -> Vec<SavedPlugin> {
    items(v, "saved")
        .iter()
        .map(|p| SavedPlugin {
            name: text(p, "name").to_string(),
            hooks: items(p, "hooks")
                .iter()
                .map(|h| SavedHook {
                    used: h.get("used") == Some(&Value::Bool(true)),
                    event: text(h, "event").to_string(),
                    matcher: h.get("matcher").and_then(Value::as_str).map(str::to_string),
                    command: text(h, "command").to_string(),
                    prompt: text(h, "type") == "prompt",
                    timeout_ms: h.get("timeoutMs").and_then(Value::as_f64).unwrap(),
                })
                .collect(),
        })
        .collect()
}

#[test]
fn same_as_the_typescript() {
    let temp = Temp::new("golden");
    let mut count = 0;
    for (n, line) in include_str!("fixtures/claude_settings_hooks.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let want = case.get("out").unwrap().write();
        let home = |settings: Option<&str>| temp.home(&format!("h{n}"), settings);
        let settings = case.get("settings").and_then(Value::as_str);
        let got = match text(&case, "fn") {
            "plugin" => Value::text(SETTINGS_HOOKS_PLUGIN),
            "mask" => {
                let m = mask_secrets(text(&case, "in"));
                Value::Obj(vec![("secret".to_string(), Value::Bool(m.secret)), ("masked".to_string(), Value::text(m.masked))])
            }
            kind @ ("scan" | "size") => {
                let padded = (kind == "size").then(|| {
                    let size = case.get("size").and_then(Value::as_f64).unwrap() as usize;
                    let settings = settings.unwrap();
                    format!("{settings}{}", " ".repeat(size - settings.len()))
                });
                let mut store = Store { saved: saved(&case), ..Store::default() };
                let rows = scan_settings_hooks(&mut store, &home(padded.as_deref().or(settings))).unwrap();
                Value::Arr(rows.iter().map(|r| r.to_value()).collect())
            }
            "import" => {
                let home = home(settings);
                let work = home.join("work");
                let ids: Vec<String> = items(&case, "ids").iter().map(|i| i.as_str().unwrap().to_string()).collect();
                let mut store = Store { saved: saved(&case), fail: text(&case, "fail").to_string(), files: Vec::new() };
                let results = import_settings_hooks(&mut store, &work, &home, &ids).unwrap();
                assert!(!work.join("claude-settings-hooks-import").exists(), "the work folder is cleaned (case {n})");
                let files = Value::Arr(store.files.iter().map(Value::text).collect());
                assert_eq!(files.write(), case.get("files").unwrap().write(), "the files of case {n}");
                Value::Arr(results.iter().map(|r| r.to_value()).collect())
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want, "case {n}");
        count += 1;
    }
    assert!(count > 90, "{count}");
}

#[cfg(unix)]
#[test]
fn links_are_neither_read_nor_followed() {
    let temp = Temp::new("links");
    let settings = r#"{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"x"}]}]}}"#;
    let real = temp.home("real", Some(settings));
    let linked = temp.home("linked", None);
    std::os::unix::fs::symlink(real.join(".claude/settings.json"), linked.join(".claude/settings.json")).unwrap();
    let mut store = Store::default();
    assert!(scan_settings_hooks(&mut store, &linked).unwrap().is_empty());

    let outside = temp.home("outside", Some("kept"));
    let work = temp.0.join("work");
    std::fs::create_dir_all(&work).unwrap();
    std::os::unix::fs::symlink(&outside, work.join("claude-settings-hooks-import")).unwrap();
    let id = scan_settings_hooks(&mut store, &real).unwrap()[0].id.clone();
    let results = import_settings_hooks(&mut store, &work, &real, &[id]).unwrap();
    assert!(results[0].imported);
    assert_eq!(std::fs::read_to_string(outside.join(".claude/settings.json")).unwrap(), "kept");
    assert!(!outside.join("hooks").exists());
}
