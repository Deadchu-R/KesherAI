//! JSH-02: the checks before a start and on every call. The refusals of `plugins.ts` are held to the recording in
//! `fixtures/plugins.jsonl`. Made-up plugins in a temporary folder; nothing runs.

mod golden;

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::plugins::host::Registered;
use kesher_core::plugins::permits::{gate, read_manifest, Approval, Gate, Permit};

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-plugin-permits-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn plugin(root: &Path, folder: &str, manifest: &str) -> (PathBuf, Value) {
    let dir = root.join(folder);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("kesher-plugin.json"), manifest).unwrap();
    fs::write(dir.join("main.mjs"), "export default {};").unwrap();
    let manifest = read_manifest(&dir).unwrap().unwrap();
    (dir, manifest)
}

fn manifest(id: &str, api: u8, permissions: &str) -> String {
    format!(r#"{{"id":"{id}","name":"Made up","version":"1.0.0","main":"main.mjs","kesher":{{"apiVersion":{api}}},"permissions":[{permissions}]}}"#)
}

/// The recorded reason a plugin of this id did not load (the last one with the id), or its status.
fn recorded(id: &str) -> String {
    let (_, host) = golden::cases("plugins").into_iter().find(|(_, c)| c.get("t").and_then(Value::as_str) == Some("host")).unwrap();
    let Some(Value::Arr(loaded)) = host.get("loaded") else { panic!("no list") };
    let found = loaded.iter().rev().find(|p| p.get("id").and_then(Value::as_str) == Some(id)).unwrap();
    found.get("error").or_else(|| found.get("status")).and_then(Value::as_str).unwrap().to_string()
}

#[test]
fn refuses_as_the_app_does_before_a_start() {
    let root = folder("gate");
    let mut seen = HashSet::new();
    let mut of = |folder: &str, text: String, enabled| {
        let (dir, manifest) = plugin(&root, folder, &text);
        gate(&manifest, &dir, enabled, &mut seen)
    };
    assert_eq!(of("bare", manifest("bare", 1, ""), None), Ok(Gate::Run("main.mjs".into())));
    assert_eq!(of("again", manifest("bare", 1, ""), None).unwrap_err(), recorded("bare"));
    assert_eq!(of("newer", manifest("newer", 99, ""), None).unwrap_err(), recorded("newer"));
    assert_eq!(of("example-off", manifest("example-off", 1, ""), None), Ok(Gate::Off));
    assert_eq!(recorded("example-off"), "disabled");
    assert_eq!(of("example-on", manifest("example-on", 1, ""), Some(true)), Ok(Gate::Run("main.mjs".into())));
    assert_eq!(of("off", manifest("off", 1, ""), Some(false)), Ok(Gate::Off));
    let ui = r#"{"id":"ui","name":"Made up","version":"1.0.0","kesher":{"apiVersion":1}}"#;
    assert_eq!(of("ui", ui.to_string(), None), Ok(Gate::Mod));
    let out = manifest("out", 1, "").replace("main.mjs", "../bare/main.mjs");
    assert!(of("out", out, None).unwrap_err().contains("outside its folder"));
    assert_eq!(read_manifest(&root), Ok(None));
    fs::write(root.join("kesher-plugin.json"), "{").unwrap();
    assert_eq!(read_manifest(&root).unwrap_err(), "kesher-plugin.json: not JSON");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_changed_file_or_a_new_permission_is_refused() {
    let root = folder("changed");
    let (dir, m) = plugin(&root, "p", &manifest("p", 1, r#""network""#));
    assert!(Permit::before_start(&m, &dir, None).unwrap_err().contains("not approved"));
    let approval = Approval::of(&dir, &m).unwrap();
    assert_eq!(Permit::before_start(&m, &dir, Some(&approval)).unwrap().permissions(), ["network"]);
    let less = Approval { permissions: vec![], ..approval.clone() };
    assert!(Permit::before_start(&m, &dir, Some(&less)).unwrap_err().contains("\"network\" permission"));

    fs::write(dir.join("main.mjs"), "export default {}!").unwrap();
    assert!(Permit::before_start(&m, &dir, Some(&approval)).unwrap_err().contains("changed"));
    fs::write(dir.join("main.mjs"), "export default {};").unwrap();
    assert!(Permit::before_start(&m, &dir, Some(&approval)).is_ok());
    fs::write(dir.join("extra.js"), "").unwrap();
    assert!(Permit::before_start(&m, &dir, Some(&approval)).unwrap_err().contains("changed"));
    #[cfg(unix)]
    {
        fs::remove_file(dir.join("extra.js")).unwrap();
        std::os::unix::fs::symlink("/etc", dir.join("out")).unwrap();
        assert!(Permit::before_start(&m, &dir, Some(&approval)).unwrap_err().contains("leaves its folder"));
    }
    let _ = fs::remove_dir_all(root);
}

#[test]
fn every_call_is_checked() {
    let root = folder("calls");
    let (dir, m) = plugin(&root, "p", &manifest("p", 1, ""));
    let mut permit = Permit::before_start(&m, &dir, Some(&Approval::of(&dir, &m).unwrap())).unwrap();
    let parts = Registered {
        tools: vec![Value::parse(r#"{"t":"tool","name":"one"}"#).unwrap()],
        factories: vec![Value::parse(r#"{"t":"factory","type":"kind"}"#).unwrap()],
        ..Registered::default()
    };
    let mut taken: HashSet<String> = ["one".to_string()].into();
    assert_eq!(permit.registered(&parts, &mut taken).unwrap_err(), "Tool \"one\" is already registered");
    let mut taken = HashSet::new();
    // A file changed while the plugin started.
    fs::write(dir.join("main.mjs"), "export default {};;").unwrap();
    assert!(permit.registered(&parts, &mut taken).unwrap_err().contains("changed"));
    fs::write(dir.join("main.mjs"), "export default {};").unwrap();
    permit.registered(&parts, &mut taken).unwrap();
    assert!(taken.contains("one"));

    let mut call = |text: &str, enabled| {
        let Some(Value::Obj(message)) = Value::parse(text) else { panic!() };
        permit.before_call(&message, enabled)
    };
    assert_eq!(call(r#"{"t":"tool","name":"one"}"#, None), Ok(()));
    assert_eq!(call(r#"{"t":"create","type":"kind"}"#, Some(true)), Ok(()));
    assert_eq!(call(r#"{"t":"method","method":"chat"}"#, None), Ok(()));
    assert_eq!(call(r#"{"t":"tool","name":"two"}"#, None).unwrap_err(), "No tool two");
    assert_eq!(call(r#"{"t":"create","type":"x"}"#, None).unwrap_err(), "No provider type x");
    assert_eq!(call(r#"{"t":"method","method":"constructor"}"#, None).unwrap_err(), "The provider has no constructor");
    assert_eq!(call(r#"{"t":"deactivate"}"#, None).unwrap_err(), "Unknown call deactivate");
    assert_eq!(call(r#"{"t":"tool","name":"one"}"#, Some(false)).unwrap_err(), "The plugin p is turned off.");
    // Written again with the same content: still the approved files.
    fs::write(dir.join("main.mjs"), "export default {};").unwrap();
    assert_eq!(call(r#"{"t":"tool","name":"one"}"#, None), Ok(()));
    fs::write(dir.join("main.mjs"), "export default {}?").unwrap();
    assert!(call(r#"{"t":"tool","name":"one"}"#, None).unwrap_err().contains("changed"));
    let _ = fs::remove_dir_all(root);
}
