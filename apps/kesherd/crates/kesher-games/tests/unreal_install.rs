//! Unreal install and plugin finding against unreal-install.ts, engine-support.ts and unreal-plugins.ts (K142).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::path::PathBuf;

use kesher_games::unreal_install::*;
use kesher_core::json::{Value, Wire};

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-install-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write(root: &std::path::Path, path: &str, text: &str) {
    fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
    fs::write(root.join(path), text).unwrap();
}

const PLATFORM: &str = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };

#[test]
fn matches_typescript() {
    for (number, (line, case)) in golden::cases("unreal-install").into_iter().enumerate() {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
        let engines = |list: Vec<Engine>| Value::Arr(list.iter().map(Engine::to_value).collect());
        let n = |x: u64| Value::number(x as f64);
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "launcher" => engines(launcher_engines(text("text"))),
            "manifests" => engines(manifest_engines(&input.get("texts").and_then(Vec::<String>::from_value).unwrap())),
            "logged" => engines(logged_engines(text("log"))),
            "support" => {
                let v = text("version");
                let (supported, full) = unreal_support(v);
                let known = major_minor(v).is_some();
                let support = Value::Obj(vec![("supported".into(), Value::Bool(supported)), ("known".into(), Value::Bool(known)), ("full".into(), Value::Bool(full))]);
                Value::Arr(vec![major_minor(v).map_or(Value::Null, |(a, b)| Value::Arr(vec![n(a), n(b)])), support])
            }
            "plugin" => {
                let (base, converted) = split_plugin_version(text("version"));
                let mut members = vec![("base".to_string(), Value::text(base))];
                members.extend(converted.map(|c| ("convertedFor".to_string(), Value::text(c))));
                Value::Obj(members)
            }
            "batch" => Value::text(batch_state_of(text("engine"), input.get("plugin").and_then(Value::as_str), text("latest"))),
            "errors" => compile_errors(text("log"), 12).to_value(),
            name @ ("keep" | "enable" | "mcp") => {
                let root = temp(&number.to_string());
                let editor = match PLATFORM {
                    "win32" => "WindowsEditor",
                    "darwin" => "MacEditor",
                    _ => "LinuxEditor",
                };
                let ini = format!("Saved/Config/{editor}/EditorPerProjectUserSettings.ini");
                write(&root, "P.uproject", text("project"));
                if !text("ini").is_empty() {
                    write(&root, &ini, text("ini"));
                }
                let said = match name {
                    "keep" => keep_editor_plugins_out_of_game(&root),
                    "enable" => enable_bridge_in_project(&root, None),
                    _ => enable_unreal_mcp(&root, PLATFORM),
                }
                .unwrap();
                let said = said.replace(root.to_str().unwrap(), "ROOT").replace('\\', "/");
                let read = |p: &str| fs::read_to_string(root.join(p)).map_or(Value::Null, Value::text);
                let after = if name == "mcp" { read(&ini) } else { Value::Null };
                let out = Value::Arr(vec![Value::text(said), read("P.uproject"), read("P.uproject.kesher-backup"), after]);
                fs::remove_dir_all(&root).unwrap();
                out
            }
            "plugins" => {
                let root = temp(&number.to_string());
                let Some(Value::Obj(files)) = input.get("files") else { panic!("files") };
                files.iter().for_each(|(path, body)| write(&root, path, body.as_str().unwrap()));
                let include = input.get("includeEngine") == Some(&Value::Bool(true));
                let found = list_plugins(Some(&root.join("P")), Some(&root.join("P/P.uproject")), Some(&root.join("E")), include);
                let said = describe_plugins(&found, Some("5.4")).replace(root.to_str().unwrap(), "ROOT").replace('\\', "/");
                fs::remove_dir_all(&root).unwrap();
                Value::text(said)
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}

#[test]
fn engines_are_found_built_and_installed() {
    let root = temp("engines");
    write(&root, "UE_5.3/Engine/Build/BatchFiles/RunUAT.bat", "");
    write(&root, "UE_5.10/UE_5.10/Engine/Build/BatchFiles/RunUAT.bat", "");
    write(&root, "UE_5.1/readme", "");
    let parent = root.to_string_lossy().into_owned();
    let found = folder_engines(&[parent.clone(), parent]);
    let usable = usable_engines(found);
    assert_eq!(usable.iter().map(|e| e.version.as_str()).collect::<Vec<_>>(), ["5.10", "5.3"]);

    let reg = "HKEY_LOCAL_MACHINE\\SOFTWARE\\EpicGames\\Unreal Engine\\5.4\r\n    InstalledDirectory    REG_SZ    C:\\UE 5.4\r\n";
    assert_eq!(registered_engines(reg)[0].path, "C:\\UE 5.4");
    assert_eq!(source_engines("    {abc}    REG_SZ    D:\\src\r\n")[0].version, "{abc}");
    assert!(build_plugin_args("E", "S", "B")[3].starts_with("\"\""));
    assert!(build_root(&root, "5.4", None, Some("a b")).ends_with("5.4-0-ai-a_b"));
    let mut waits = 0;
    let locked = prepare_build_folder("r", 2, &mut |p| p != "r", &|_| true, &mut || waits += 1);
    assert_eq!((locked.as_deref(), waits), (Ok("r-b2"), 1));
    assert!(build_failure("5.4", 6, "error: MSVC toolchain not found").starts_with("The plugin did not compile"));
    assert!(build_failure("5.4", 6, "the MSVC toolchain is not installed").starts_with("Building needs"));

    write(&root, "built/Binaries/a.dll", "");
    write(&root, "built/Source/a.cpp", "");
    write(&root, "built/KesherAIBridge.uplugin", "{}");
    let dest = copy_bridge(&root.join("built"), &root.join("game")).unwrap();
    assert!(dest.join("Binaries/a.dll").exists() && !dest.join("Source").exists());
    let backup = install_built_plugin(&root.join("built"), &dest, true, "2026-01-01T00-00-00").unwrap().unwrap();
    assert!(backup.exists() && dest.join("Source/a.cpp").exists());
    assert_eq!(editor_exe(&root, false, "win32").file_name().unwrap(), "UnrealEditor.exe");
    fs::remove_dir_all(&root).unwrap();
}
