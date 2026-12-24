//! Edge cases checked against the TypeScript Unity checks on synthetic projects.

use std::fs;
use std::path::PathBuf;

use kesher_core::games::unity_checks::*;

struct Project(PathBuf);

impl Project {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("kesher-unity-edges-{}-{name}", std::process::id()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let file = self.0.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const GUID: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SETTINGS: &str = "ProjectSettings/EditorBuildSettings.asset";
const VERSION: &str = "ProjectSettings/ProjectVersion.txt";

fn settings(paths: &[&str], enabled: u8) -> String {
    let mut text = "  m_Scenes:\n".to_string();
    for path in paths {
        text.push_str(&format!("  - enabled: {enabled}\n    path: {path}\n"));
    }
    text
}

#[test]
fn reference_scan_reports_scene_and_meta_size_limits() {
    let p = Project::new("refs");
    p.write("Assets/01.PREFAB", format!("%YAML\n  m_Script: {{guid: {GUID}}}\n"));
    let meta = format!("guid: {GUID}\n");
    p.write("Packages/a.meta", format!("{meta}{}", "x".repeat(65_536 - meta.len())));
    p.write("Assets/02.unity", format!("%YAML{}", " ".repeat(8 * 1024 * 1024 - 5)));
    p.write("Assets/03.unity", format!("%YAML{}", " ".repeat(8 * 1024 * 1024 - 4)));

    let at_limit = check_unity_project(&p.0).unwrap();
    assert_eq!((at_limit.scanned, at_limit.skipped, at_limit.truncated), (2.0, 1.0, false));
    assert!(at_limit.missing.is_empty());
    assert_eq!(
        describe_unity_check(&at_limit),
        "Checked 2 scene/prefab file(s), 1 not read (binary or too big). No references to missing assets."
    );

    p.write("Packages/a.meta", format!("{meta}{}", "x".repeat(65_537 - meta.len())));
    for i in 0..2998 {
        p.write(&format!("Assets/trailing/{i:04}.unity"), "");
    }
    let over_limit = check_unity_project(&p.0).unwrap();
    assert_eq!((over_limit.scanned, over_limit.skipped, over_limit.truncated), (2.0, 2998.0, true));
    assert_eq!(over_limit.missing.len(), 1);
    assert_eq!(over_limit.missing[0].count, 1.0);
    assert_eq!(
        describe_unity_check(&over_limit),
        format!("Checked 2 scene/prefab file(s), 2998 not read (binary or too big), stopped at a size limit. 1 missing reference(s), 1 of them scripts:\n- Assets/01.PREFAB: missing script {GUID}")
    );
}

#[test]
fn meta_head_and_report_limits() {
    let p = Project::new("meta");
    for path in [
        "Assets/ok",
        "Assets/CVS/ignored",
        "Assets/.hidden.meta",
        "Assets/backup~.meta",
        "Assets/stale.TMP.meta",
        "Packages/.ignore/no-meta",
    ] {
        p.write(path, "");
    }
    fs::create_dir(p.0.join("Assets/folder.meta")).unwrap();
    p.write("Assets/ok.meta", format!("{}\nguid: {GUID}", "x".repeat(512)));
    let clean = check_meta_files(&p.0).unwrap();
    assert_eq!(clean.scanned, 7.0);
    assert!(clean.no_meta.is_empty() && clean.orphans.is_empty() && clean.duplicates.is_empty());
    assert!(!clean.truncated);
    assert_eq!(
        describe_meta_check(&clean),
        "Looked at 7 file(s) and folder(s). Every asset has its .meta, no .meta is left over, and no GUID is used twice."
    );

    p.write("Assets/other", "");
    let head = format!("{}\nguid: {GUID}", "x".repeat(473));
    p.write("Assets/other.meta", &head);
    p.write("Assets/ok.meta", format!("{head}x"));
    let missing: Vec<_> = (0..16).map(|i| format!("Packages/embedded/item{i:02}")).collect();
    for path in &missing {
        p.write(path, "");
    }
    let many = check_meta_files(&p.0).unwrap();
    assert_eq!(many.scanned, 25.0);
    assert_eq!(many.no_meta, missing);
    assert_eq!(many.duplicates.len(), 1);
    assert_eq!(many.duplicates[0].guid, GUID);
    assert_eq!(many.duplicates[0].files, ["Assets/ok.meta", "Assets/other.meta"]);
    assert!(many.orphans.is_empty() && !many.truncated);
    let shown = many.no_meta[..15].join("\n- ");
    assert_eq!(
        describe_meta_check(&many),
        format!("Looked at 25 file(s) and folder(s).\nNo .meta (Unity will invent a new GUID on import, so scenes lose the asset; add the .meta to version control or let the editor make it before anything uses the file) (16):\n- {shown}\n…and 1 more\nSame GUID in two .meta files (Unity keeps one; change the GUID of the copy) (1):\n- {GUID}: Assets/ok.meta, Assets/other.meta")
    );
}

#[test]
fn build_paths_and_unlisted_scene_filters() {
    let p = Project::new("paths");
    p.write(VERSION, "v");
    for path in ["Assets/real.unity", "..odd.unity", "Assets/.hidden/h.unity", "Assets/.hidden.unity", "Assets/CVS/x.unity", "Assets/x.tmp/y.unity", "Assets/upper.UNITY"] {
        p.write(path, "");
    }
    let paths = [
        "./Assets/real.unity", "Assets/missing-dir/../real.unity", "..odd.unity", "Assets",
        "Assets/real.unity", "Assets/real.unity", "Assets/real.unity",
    ];
    p.write(SETTINGS, settings(&paths, 0));
    let root = p.0.join("Assets/..");
    let got = check_build_scenes(&root).unwrap();
    assert!(got.has_settings);
    assert_eq!(got.listed.iter().map(|s| s.path.as_str()).collect::<Vec<_>>(), paths);
    assert!(got.listed.iter().all(|s| !s.enabled));
    assert_eq!(got.missing, ["..odd.unity", "Assets"]);
    assert_eq!(got.duplicates, ["Assets/real.unity"]);
    assert_eq!(got.unlisted, ["Assets/.hidden.unity", "Assets/CVS/x.unity", "Assets/x.tmp/y.unity"]);
    assert_eq!(
        describe_build_scenes(&got),
        format!("The build lists 7 scene(s), 0 enabled.\nProblem: no scene is enabled, so a build would open nothing (add scenes in Build Profiles > Scene List).\nProblem: listed but the file is missing (the build stops with an error) (2):\n- ..odd.unity\n- Assets\nListed more than once (1):\n- Assets/real.unity\nListed but switched off (left out of the build) (7):\n- {}\nNot in the build (3; tests and samples are normal, a missing game level is not): Assets/.hidden.unity, Assets/CVS/x.unity, Assets/x.tmp/y.unity", paths.join("\n- "))
    );
}

#[cfg(windows)]
#[test]
fn windows_build_paths_follow_node_resolution() {
    let p = Project::new("windows");
    p.write(VERSION, "v");
    p.write("Assets/real.unity", "");
    let root = p.0.to_str().unwrap();
    let different_case = format!("{}/Assets/real.unity", root.to_uppercase().replace('\\', "/"));
    let drive_relative = format!("{}Assets/real.unity", &root[..2]);
    for path in [&different_case, &drive_relative] {
        p.write(SETTINGS, settings(&[path], 1));
        let got = check_build_scenes(&p.0).unwrap();
        assert!(got.missing.is_empty(), "{}", describe_build_scenes(&got));
        assert_eq!(got.unlisted, ["Assets/real.unity"]);
    }
}

#[test]
fn each_scan_honors_its_directory_depth_limit() {
    let p = Project::new("depth");
    let nested = |depth, name| format!("Assets/{}{name}", "x/".repeat(depth));
    let at_scene = nested(20, "at.unity");
    let past_scene = nested(21, "past.unity");
    let at_asset = nested(30, "at.txt");
    p.write(VERSION, "v");
    p.write(&at_scene, "%YAML");
    p.write(&past_scene, "%YAML");
    p.write(&at_asset, "");
    p.write(&nested(31, "past.txt"), "");
    p.write(SETTINGS, settings(&[&past_scene], 1));

    let refs = check_unity_project(&p.0).unwrap();
    assert_eq!((refs.scanned, refs.skipped, refs.truncated), (1.0, 0.0, false));
    assert!(refs.missing.is_empty());

    let meta = check_meta_files(&p.0).unwrap();
    assert_eq!(meta.scanned, 34.0);
    assert_eq!(meta.no_meta.len(), 34);
    assert_eq!(meta.no_meta.iter().filter(|p| p.ends_with(".txt")).collect::<Vec<_>>(), [&at_asset]);
    assert!(!meta.truncated);

    let build = check_build_scenes(&p.0).unwrap();
    assert_eq!(build.unlisted, [at_scene.as_str()]);
    assert!(build.missing.is_empty());
    assert_eq!(
        describe_build_scenes(&build),
        format!("The build lists 1 scene(s), 1 enabled.\nNot in the build (1; tests and samples are normal, a missing game level is not): {at_scene}\nNo problems found in the list.")
    );
}

#[test]
fn build_reports_overflow_and_rejects_oversize_settings() {
    let p = Project::new("build-limit");
    p.write(VERSION, "v");
    let samples: Vec<_> = (0..16).map(|i| format!("Assets/Samples/s{i:02}.unity")).collect();
    for path in &samples {
        p.write(path, "");
    }
    let missing: Vec<_> = (0..16).map(|i| format!("Assets/missing{i:02}.unity")).collect();
    p.write(SETTINGS, settings(&missing.iter().map(String::as_str).collect::<Vec<_>>(), 0));
    let got = check_build_scenes(&p.0).unwrap();
    assert_eq!(got.missing, missing);
    assert_eq!(got.unlisted, samples);
    let shown = missing[..15].join("\n- ");
    let unlisted = samples[..15].join(", ");
    assert_eq!(
        describe_build_scenes(&got),
        format!("The build lists 16 scene(s), 0 enabled.\nProblem: no scene is enabled, so a build would open nothing (add scenes in Build Profiles > Scene List).\nProblem: listed but the file is missing (the build stops with an error) (16):\n- {shown}\n…and 1 more\nListed but switched off (left out of the build) (16):\n- {shown}\n…and 1 more\nNot in the build (16; tests and samples are normal, a missing game level is not): {unlisted}, …")
    );
    p.write(SETTINGS, vec![b' '; 1024 * 1024]);
    let at_limit = check_build_scenes(&p.0).unwrap();
    assert!(at_limit.has_settings && at_limit.listed.is_empty());
    p.write(SETTINGS, vec![b' '; 1024 * 1024 + 1]);
    assert_eq!(check_build_scenes(&p.0).err().unwrap(), "EditorBuildSettings.asset is too large to read.");
}

#[test]
fn build_parser_reads_crlf_and_defaults_enabled() {
    let p = Project::new("parser");
    p.write(VERSION, "v");
    p.write(
        SETTINGS,
        "  m_Scenes:\r\n  - path: 'Assets/example.unity'\r\n    enabled: unknown\r\n    enabled: 00\r\n  - path: Assets/default.unity\r\n  config: {}\r\n  - path: Assets/after.unity\r\n",
    );
    let got = check_build_scenes(&p.0).unwrap();
    assert_eq!(
        got.listed.iter().map(|s| (s.path.as_str(), s.enabled)).collect::<Vec<_>>(),
        [("Assets/example.unity", false), ("Assets/default.unity", true), ("Assets/after.unity", true)]
    );
    assert_eq!(got.missing, ["Assets/example.unity", "Assets/default.unity", "Assets/after.unity"]);
}
