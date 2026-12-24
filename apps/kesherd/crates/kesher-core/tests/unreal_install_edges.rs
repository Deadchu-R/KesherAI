use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::games::unreal_install::{
    batch_state_of, describe_plugins, enable_bridge_in_project, folder_engines, list_plugins,
    read_project, registered_engines, source_engines, split_plugin_version, usable_engines,
};

// Expectations captured from the TypeScript with synthetic files and stubbed registry output.
struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("unreal-install-edges-{}-{name}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn write(&self, name: &str, content: &str) -> PathBuf {
        let file = self.0.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, content).unwrap();
        file
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn registry_output_preserves_paths_and_ignores_other_value_types() {
    let path = r"C:\Program Files\מנוע Unreal";
    let values = format!(
        "InstalledDirectory REG_SZ unindented\r\n\
         \tInstalledDirectory REG_EXPAND_SZ ignored\r\n\
         \tInstalledDirectory\tREG_SZ\t{path}  \r\n\
         \u{feff}InstalledDirectory REG_SZ {path} (BOM)\r\n\
         \u{0085}InstalledDirectory REG_SZ ignored\r\n\
         \tInstalledDirectory REG_SZ  \r\n"
    );
    let registered = registered_engines(&format!(
        "\tInstalledDirectory REG_SZ before-version\r\n\
         HKEY_LOCAL_MACHINE\\Software\\EpicGames\\uNrEaL eNgInE\\5.4  \r\n{values}"
    ));
    let source = source_engines(&values);

    let bom_path = format!("{path} (BOM)");
    let paths = [path, &bom_path, ""];
    for (engines, version, is_source) in [
        (registered, "5.4", false),
        (source, "InstalledDirectory", true),
    ] {
        let entries: Vec<_> = engines
            .iter()
            .map(|e| (e.version.as_str(), e.path.as_str(), e.source))
            .collect();
        assert_eq!(entries, paths.map(|p| (version, p, is_source)));
    }
}

#[test]
fn engines_under_a_folder_with_spaces_and_hebrew() {
    let fixture = Fixture::new("engines");
    for engine in ["UE_5.4", "UE_5.10/UE_5.10"] {
        fixture.write(
            &format!("Epic Games מנוע/{engine}/Engine/Build/BatchFiles/RunUAT.bat"),
            "",
        );
    }
    fixture.write("Epic Games מנוע/UE_5.9/Engine/Build/Build.version", "{}");
    let parent = fixture.0.join("Epic Games מנוע");
    let own = parent.join("UE_5.4");
    let found = usable_engines(folder_engines(&[
        parent.to_str().unwrap(),
        own.to_str().unwrap(),
    ]));

    let entries: Vec<_> = found
        .iter()
        .map(|e| (e.version.as_str(), PathBuf::from(&e.path), e.source))
        .collect();
    assert_eq!(
        entries,
        [("5.10", parent.join("UE_5.10").join("UE_5.10"), false), ("5.4", own, false)]
    );
}

#[test]
fn broken_descriptors_leave_only_the_valid_plugin_with_a_version_warning() {
    let fixture = Fixture::new("broken");
    fixture.write("Game/Plugins/Null/Null.uplugin", "null");
    fixture.write("Game/Plugins/Truncated/Truncated.uplugin", r#"{"VersionName":"#);
    fixture.write(
        "Game/Plugins/Tool/Tool.UPLUGIN",
        "\u{feff}{\"FriendlyName\":\"Tool Set\",\"VersionName\":\"1.2\",\"EngineVersion\":\"5.3.2\"}",
    );
    fixture.write("Game/Plugins/Tool/Binaries/Win64/stub.dll", "");
    let dir = fixture.0.join("Game");
    let plugin_dir = dir.join("Plugins").join("Tool");
    let backup = dir.join("Game.uproject.kesher-backup");

    for (broken, association) in [(r#"{"Plugins":["#, None), ("null", None), ("true", Some(""))] {
        let file = fixture.write("Game/Game.uproject", broken);
        assert_eq!(
            read_project(&file).ok().map(|project| project.engine).as_deref(),
            association,
            "{broken}"
        );
        assert!(enable_bridge_in_project(&file, None).is_err(), "{broken}");
        assert_eq!(fs::read_to_string(&file).unwrap(), broken);
        assert!(!backup.exists());

        let plugins = list_plugins(Some(&dir), Some(&file), Some(&fixture.0), true);
        assert_eq!(plugins.len(), 1, "{broken}");
        assert_eq!(plugins[0].enabled, None);
        assert_eq!(
            describe_plugins(&plugins, Some("5.4.1")),
            format!(
                "In the project's Plugins folder:\n- Tool Set (Tool) — v1.2, built for UE 5.3.2 ⚠ not 5.4.1, built only (no source)\n  {}",
                plugin_dir.display()
            )
        );
    }
}

#[test]
fn existing_bridge_entry_keeps_its_settings_and_the_first_backup() {
    let fixture = Fixture::new("existing");
    let original = concat!(
        "\u{feff}{\r\n\t\"EngineAssociation\": \"4.27\",\r\n",
        "\t\"Plugins\": [{\"Name\":\"KesherAIBridge\",\"Enabled\":false,",
        "\"WhitelistTargets\":[\"Editor\"],\"Optional\":true}]\r\n}\r\n"
    );
    let enabled = original.replace("false", "true");
    let file = fixture.write("Game.uproject", &enabled);
    let backup = fixture.0.join("Game.uproject.kesher-backup");
    assert_eq!(enable_bridge_in_project(&file, Some("5.4")).unwrap(), "");
    assert_eq!(fs::read_to_string(&file).unwrap(), enabled);
    assert!(!backup.exists());

    fs::write(&file, original).unwrap();
    assert_eq!(
        enable_bridge_in_project(&file, Some("5.4")).unwrap(),
        "KesherAI Bridge is now on in Game.uproject (the old file is Game.uproject.kesher-backup)."
    );
    let expected = concat!(
        "\u{feff}{\r\n\t\"EngineAssociation\": \"4.27\",\r\n\t\"Plugins\": [\r\n",
        "\t\t{\r\n\t\t\t\"Name\": \"KesherAIBridge\",\r\n\t\t\t\"Enabled\": true,\r\n",
        "\t\t\t\"WhitelistTargets\": [\r\n\t\t\t\t\"Editor\"\r\n\t\t\t],\r\n",
        "\t\t\t\"Optional\": true\r\n\t\t}\r\n\t]\r\n}\r\n"
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), expected);
    assert_eq!(fs::read_to_string(&backup).unwrap(), original);
    assert_eq!(enable_bridge_in_project(&file, None).unwrap(), "");
    assert_eq!(fs::read_to_string(&file).unwrap(), expected);
    assert_eq!(fs::read_to_string(&backup).unwrap(), original);
}

#[test]
fn batch_state_uses_the_release_and_a_valid_converted_version_suffix() {
    for (plugin, base, converted, ue4, ue5) in [
        (Some("0.1.9-ue4.27"), "0.1.9", Some("4.27"), "unsupported", "queued"),
        (Some("0.1.33-ue4.27"), "0.1.33", Some("4.27"), "skipped", "skipped"),
        (Some("0.1.33-ue4-preview5.4"), "0.1.33", None, "unsupported", "queued"),
        (Some("\u{feff}V0.1.33-UE04.027"), "0.1.33", Some("04.027"), "skipped", "skipped"),
        (Some("0.1.34"), "0.1.34", None, "unsupported", "queued"),
        (None, "", None, "unsupported", "queued"),
    ] {
        let (actual_base, actual_converted) = split_plugin_version(plugin.unwrap_or_default());
        assert_eq!((actual_base.as_str(), actual_converted.as_deref()), (base, converted));
        assert_eq!(batch_state_of("4.27", plugin, "0.1.33"), ue4);
        assert_eq!(batch_state_of("5.4", plugin, "0.1.33"), ue5);
    }
}
