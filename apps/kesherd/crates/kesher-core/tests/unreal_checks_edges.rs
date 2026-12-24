//! Edge cases captured from the TypeScript Unreal checks. Together with the
//! existing golden cases, these cover:
//! - Project module and map discovery, missing files, bounded reads and reports,
//!   UE4.27 plugin and remote-execution preflight, patching and backups.
//! - MSVC, Clang and linker diagnostics, ordering, deduplication, formatting and
//!   raw-log error filtering, including both display and input limits.
//! - C++ reflection, generated includes and bodies, A/U/F prefixes, engine
//!   symbol conflicts and missing Build.cs modules.
//! - Niagara parameter types, names, duplicates and limits, scalability validation
//!   and advice, and phone budget reports including all seven over-budget fixes.
//! - Package names, header freshness, cloud retry, cache eviction and asset users.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::games::unreal_checks::*;
use kesher_core::json::Value;

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

struct Project(PathBuf);

impl Project {
    fn new(case: &str) -> Self {
        let root = std::env::temp_dir().join(format!("kesher-unreal-edges-{}-{case}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let project = Self(root);
        fs::create_dir(project.0.join("Config")).unwrap();
        fs::create_dir(project.0.join("Content")).unwrap();
        project
    }

    fn write(&self, file: &str, text: &str) {
        fs::write(self.0.join(file), text).unwrap();
    }

    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.0.join(file)).unwrap()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn project_counts_unique_maps_and_caps_the_report_at_40_faults() {
    let project = Project::new("report");
    let modules = (0..41).map(|i| format!(r#"{{"Name":"M{i}"}}"#)).collect::<Vec<_>>().join(",");
    project.write("P.UPROJECT", &format!(r#"{{"Modules":[{modules}]}}"#));
    project.write(
        "Config/DefaultEngine.ini",
        "ServerDefaultMap=/Game/L.L\u{2028}TransitionMap=/Game//Bad\u{2029}GameDefaultMap=/Game/L.L\n",
    );
    project.write("Config/DefaultGame.ini", r#"+MapsToCook=(FilePath="/Game/L.L"),(FilePath="/Game/Other")"#);
    project.write("Content/L.umap", "");

    let got = check_unreal_project(&project.0);
    let mut expected_faults = (0..41)
        .map(|i| format!(r#"{{"kind":"module","from":"P.UPROJECT","what":"M{i}"}}"#))
        .collect::<Vec<_>>();
    expected_faults.extend([
        r#"{"kind":"map","from":"Config/DefaultEngine.ini","what":"/Game//Bad"}"#.into(),
        r#"{"kind":"map","from":"Config/DefaultGame.ini","what":"/Game/Other"}"#.into(),
    ]);
    assert_eq!(got.write(), format!(r#"{{"modules":41,"maps":3,"faults":[{}]}}"#, expected_faults.join(",")));
    let mut expected = vec!["Checked 41 module(s) and 3 map setting(s). 43 fault(s):".into()];
    expected.extend((0..40).map(|i| format!("- P.UPROJECT: module without Source/<name>/<name>.Build.cs: M{i}")));
    expected.push("…and 3 more".into());
    assert_eq!(describe_unreal_check(&got), expected.join("\n"));
}

#[test]
fn project_reads_exactly_two_mib_and_ignores_larger_inputs() {
    let project = Project::new("limit");
    let descriptor = r#"{"Modules":[{"Name":"M0"},{"Name":"M0"}]}"#;
    let config = "GameDefaultMap=/Game/L\n";
    let limit = 2 * 1024 * 1024;
    let descriptor = format!("{descriptor}{}", " ".repeat(limit - descriptor.len()));
    let config = format!("{config}{}", " ".repeat(limit - config.len()));
    project.write("P.uproject", &descriptor);
    project.write("Config/DefaultEngine.ini", &config);
    assert_eq!(
        check_unreal_project(&project.0).write(),
        concat!(
            r#"{"modules":2,"maps":1,"faults":["#,
            r#"{"kind":"module","from":"P.uproject","what":"M0"},"#,
            r#"{"kind":"module","from":"P.uproject","what":"M0"},"#,
            r#"{"kind":"map","from":"Config/DefaultEngine.ini","what":"/Game/L"}]}"#,
        )
    );
    project.write("P.uproject", &(descriptor + " "));
    project.write("Config/DefaultEngine.ini", &(config + " "));
    assert_eq!(check_unreal_project(&project.0).write(), r#"{"modules":0,"maps":0,"faults":[]}"#);
    project.write("P.uproject", "{");
    assert_eq!(
        check_ue4_preflight(&project.0).write(),
        r#"{"pythonPlugin":false,"editorUtils":false,"remoteExec":false,"ok":false}"#
    );
    assert!(patch_ue4_preflight(&project.0).is_err());
}

const REMOTE: &str = "[/Script/PythonScript.PythonScriptPluginSettings]";
const PATCHED: &str = "UE4.27 preflight patched in P.UPROJECT and Config/DefaultEngine.ini (backups beside each).";

#[test]
fn preflight_numeric_true_and_existing_backup() {
    let project = Project::new("preflight");
    let descriptor = r#"{"Plugins":[null,{"Name":"PythonScriptPlugin","Enabled":true},{"Name":"EditorScriptingUtilities","Enabled":true}]}"#;
    let ini = format!("{REMOTE}\r\n+bEnableRemoteExecution=True\r\nbEnableRemoteExecution=\r\nbEnableRemoteExecution=1\r\n");
    project.write("P.UPROJECT", descriptor);
    project.write("Config/DefaultEngine.ini", &ini);
    assert_eq!(
        describe_ue4_preflight(&check_ue4_preflight(&project.0)),
        "UE4.27 preflight passed: PythonScriptPlugin and EditorScriptingUtilities are enabled, and bEnableRemoteExecution=True is set."
    );
    assert_eq!(patch_ue4_preflight(&project.0).unwrap(), PATCHED);
    assert_eq!(project.read("Config/DefaultEngine.ini"), ini);
    assert!(!project.0.join("Config/DefaultEngine.ini.kesher-backup").exists());

    project.write("Config/DefaultEngine.ini", &ini.replace("=1", "=True ; comment"));
    project.write("Config/DefaultEngine.ini.kesher-backup", "first original");
    assert_eq!(
        describe_ue4_preflight(&check_ue4_preflight(&project.0)),
        format!("UE4.27 preflight failed:\n- bEnableRemoteExecution=True missing under {REMOTE} in DefaultEngine.ini")
    );
    assert_eq!(patch_ue4_preflight(&project.0).unwrap(), PATCHED);
    assert_eq!(project.read("P.UPROJECT"), descriptor);
    assert_eq!(project.read("Config/DefaultEngine.ini.kesher-backup"), "first original");
    assert_eq!(
        project.read("Config/DefaultEngine.ini"),
        format!("{REMOTE}\n+bEnableRemoteExecution=True\nbEnableRemoteExecution=True\nbEnableRemoteExecution=True ; comment\n")
    );

    project.write("P.UPROJECT", "[]");
    assert_eq!(
        patch_ue4_preflight(&project.0).unwrap(),
        "UE4.27 preflight failed:\n- PythonScriptPlugin not enabled in .uproject\n- EditorScriptingUtilities not enabled in .uproject"
    );
    assert_eq!(project.read("P.UPROJECT"), "[]\n");
    assert_eq!(project.read("P.UPROJECT.kesher-backup"), "[]");
}

#[test]
fn preflight_skips_malformed_ini_headers_and_assignments() {
    let project = Project::new("ini");
    project.write(
        "Config/DefaultEngine.ini",
        &format!("{REMOTE}\n[not\u{2028}a section]\nbEnableRemoteExecution=False\u{2028}junk\nbEnableRemoteExecution=TrUe\n"),
    );
    assert_eq!(
        check_ue4_preflight(&project.0).write(),
        r#"{"pythonPlugin":false,"editorUtils":false,"remoteExec":true,"ok":false}"#
    );
}

#[test]
fn ubt_handles_short_names_empty_messages_flags_and_both_length_caps() {
    let log = format!(
        "a:1: warning: unused [-wfoo]\r\nSource/A.cpp:0:0: error:   \r\n\
         D:/P/Config/A.ini(2): Error ab123: bad\r\n7>  link : ErRoR lnk1000: fail\r\n\
         Source/B.cpp:1: fatal error: {}",
        "x".repeat(2100)
    );
    let found = parse_ubt_diagnostics(&log, 50);
    assert_eq!(
        format_ubt_diagnostics(&found),
        [
            "Source/A.cpp: ".into(),
            "Config/A.ini(2) AB123: bad".into(),
            "link LNK1000: fail".into(),
            format!("Source/B.cpp(1): {}", "x".repeat(383)),
            "warning a(1): unused".into(),
        ]
    );
    let truncated = found[3].to_value();
    assert_eq!(truncated.get("message").unwrap().as_str().unwrap(), "x".repeat(1971));
    assert!(parse_ubt_diagnostics(&log, 0).is_empty());
}

#[test]
fn lint_covers_reflected_interfaces_module_dependencies_and_remaining_name_clashes() {
    let source = concat!(
        "#include\n<Mixed.generated.h>\nUINTERFACE()\nclass UMarker { GENERATED_IINTERFACE_BODY() };\n",
        "UCLASS()\nclass AController : public UWorldSubsystem { GENERATED_UCLASS_BODY() };\n",
        "void MakeError() {}\nvoid MakeValue() {}\nvoid Exchange() {}\nvoid Align() {}\nvoid Lex() {}\n",
        "#include \"Components/Button.h\"\n#include \"InputAction.h\"\n#include \"NiagaraSystem.h\"\n",
        "#include \"Navigation/PathFollowingComponent.h\"\n#include \"Kismet/GameplayStatics.h\"\n#include \"Widgets/Widget.h\"",
    );
    let mut expected = vec![
        "Mixed.HPP: \"Mixed.generated.h\" must be the LAST #include (after \"Widgets/Widget.h\").".into(),
        "Mixed.HPP: AController derives from UWorldSubsystem, so Unreal needs its name to start with \"U\" (e.g. UController).".into(),
    ];
    expected.extend(["MakeError", "MakeValue", "Exchange", "Align", "Lex"].map(|name| {
        format!("Mixed.HPP: a function named {name}() clashes with Unreal's own {name} (ambiguous symbol): give it another name.")
    }));
    expected.extend(["UMG", "EnhancedInput", "Niagara", "AIModule", "Engine", "Slate"].map(|module| {
        format!("Mixed.HPP: it uses the {module} module, which the .Build.cs does not list: add \"{module}\" to PublicDependencyModuleNames, or the link fails.")
    }));
    assert_eq!(lint_unreal_source("Source/Mixed.HPP", source, Some("")), expected);
    let good = "UINTERFACE()\nclass UMarker { GENERATED_IINTERFACE_BODY() };\n#include\n<MIXED.GENERATED.H>";
    assert!(lint_unreal_source("Source/Mixed.HPP", good, None).is_empty());
}

#[test]
fn niagara_checks_parameter_limits_values_and_both_failure_messages() {
    assert_eq!(check_niagara_params(&Value::Arr(vec![Value::Null; 65])).unwrap_err(), "At most 64 parameters per call.");
    assert_eq!(
        check_niagara_param(&json(r#"{"name":"Tint","type":"color","value":[1,2,3]}"#)).unwrap_err(),
        "Parameter Tint: a color is [r, g, b, a] in linear 0-1."
    );
    let params = json(concat!(
        r#"[{"name":"On","type":"bool","value":false},{"name":"Offset","type":"vector","value":[1,-2,3]},"#,
        r#"{"name":"T","type":"texture","value":" /Engine/T "},{"name":"O","type":"object","value":"/Niagara/NS"},"#,
        r#"{"name":"Hdr","type":"color","value":[2,0,0,0]}]"#,
    ));
    assert_eq!(Value::Arr(check_niagara_params(&params).unwrap()).write(), params.write().replace(" /Engine/T ", "/Engine/T"));
    assert_eq!(check_niagara_scalability(&json("[]")).unwrap().write(), "{}");
    assert_eq!(check_niagara_scalability(&json("[0]")).unwrap_err(), "Unknown scalability setting \"0\".");
    let valid = json(r#"{"gpu":false,"significance":"medium","maxParticles":1,"cullDistance":1000000}"#);
    assert_eq!(
        check_niagara_scalability(&valid).unwrap().write(),
        r#"{"cullDistance":1000000,"maxParticles":1,"significance":"medium","gpu":false}"#
    );
    assert_eq!(
        niagara_check(&json(r#"{"params":[],"scalability":null}"#), &[]),
        "Parameters: Give at least one parameter.\nScalability: Scalability is an object, e.g. {cullDistance, maxParticles}.\nFix what is flagged, then check again."
    );
    assert_eq!(
        niagara_check(&json(r#"{"params":[{"name":"Visible","type":"bool","value":false}],"scalability":{}}"#), &[]),
        concat!(
            "1 parameter(s) valid: User.Visible (bool).\n",
            "Against a mid-tier phone (no target phones are chosen in Settings > For developers > Target phones):\n",
            "No maxParticles: set a cap (up to 2000 for a mid-tier phone).\n",
            "No cullDistance: set one (up to 6000 cm) so far-away effects stop.\n",
            "A guideline, not a measurement: the real cost comes from a build run on the phone.",
        )
    );
}

#[test]
fn phone_profile_reports_all_seven_budget_fixes() {
    let materials = (0..51).map(|i| format!(r#"{{"material":"/Game/M{i}"}}"#)).collect::<Vec<_>>().join(",");
    let mut actors = vec![json(&format!(r#"{{"class":"SkeletalMeshActor","slots":[{{"materials":[{materials}]}}]}}"#))];
    actors.extend(vec![json(r#"{"class":"SkeletalMeshActor"}"#); 8]);
    actors.extend(vec![json(r#"{"class":"InstancedStaticMeshActor"}"#); 142]);
    actors.extend(
        ["RectLightActor", "NiagaraFluidSimulation", "Emitter", "EmitterActor", "ParticleEventManager", "PostProcessVolume"]
            .map(|class| json(&format!(r#"{{"class":"{class}"}}"#))),
    );
    let phones = [Phone { name: "Tiny".into(), tier: Tier::Low, hz: 24.0 }];
    assert_eq!(
        profile_text("/Game/L", &profile_level(&actors, &phones, &[])),
        concat!(
            "/Game/L against Tiny (weakest: low, aim 30 fps):\n",
            "OVER Local lights (point, spot, rect): 1 / 0\n",
            "OVER Mesh actors: 151 / 150\n",
            "OVER Draw calls (mesh slots): 201 / 200\n",
            "OVER Skeletal meshes: 9 / 8\n",
            "OVER Particle systems: 4 / 3\n",
            "OVER Post-process volumes: 1 / 0\n",
            "OVER Different materials: 51 / 40\n",
            "Over budget (7):\n",
            "- Local lights (point, spot, rect): bake the lights (Static mobility) or keep one dynamic light with simple shadows\n",
            "- Mesh actors: merge static meshes (Merge Actors) or use instanced meshes for repeats\n",
            "- Draw calls (mesh slots): fewer material slots per mesh; share one material across meshes; instancing\n",
            "- Skeletal meshes: swap far characters for static poses or lower the update rate (Animation Budget Allocator)\n",
            "- Particle systems: cap the spawn rate and lifetime, or play them only near the player\n",
            "- Post-process volumes: fold the volumes into one and drop bloom, depth of field and motion blur\n",
            "- Different materials: use material instances of a few parent materials (fewer shader permutations)\n",
            "Suggested device profile Android_Low (Config/DefaultDeviceProfiles.ini), screen ~70%: t.MaxFPS=30, ",
            "r.MobileContentScaleFactor=0.7, r.Shadow.MaxResolution=512, r.Mobile.AntiAliasing=0.\n",
            "This is a guideline count, not a measurement: confirm on a phone (Unreal Insights, stat unit) before trusting the fps.",
        )
    );
    let empty = profile_level(&[], &[], &[]);
    assert_eq!(empty.get("tier"), Some(&Value::text("mid")));
    assert_eq!(empty.get("fps").and_then(Value::as_f64), Some(60.0));
    assert_eq!(empty.get("coarse"), Some(&Value::Bool(true)));
}

#[test]
fn asset_users_cover_soft_references_unknown_headers_and_the_cap() {
    let root = Path::new("project");
    let door = "Content/BP_Door.uasset".to_string();
    let mesh = "/Game/Props/SM_Door";
    let sound = "/Game/Audio/S_Creak";
    let mut cache = AssetCache::default();
    let info = cache.info(&root.join(&door), Stamp { mtime: 1.0, size: 2, cloud_only: false }, 0, &mut |_| {
        Some(AssetInfo {
            class_name: Some("Blueprint".into()),
            kind: Some("Blueprint".into()),
            parent: Some("Actor".into()),
            uses: vec!["/Script/Engine".into(), mesh.into()],
            soft: vec![sound.into()],
            cloud_only: false,
        })
    });
    assert_eq!(info.uses, [mesh]);
    assert_eq!(info.soft, [sound]);
    let unknown = "Content/Unknown.umap".to_string();
    let paths = [door.clone(), "Content/Props/SM_Door.uasset".into(), unknown.clone(), "Other.txt".into()];
    assert_eq!(cache.users_of(root, &paths, mesh), (vec![(door.clone(), false)], false));
    assert_eq!(cache.users_of(root, &paths, sound), (vec![(door.clone(), true)], false));
    assert_eq!(cache.users_of(root, std::slice::from_ref(&door), "/Game/BP_Door"), (vec![], true));
    let mut copies = vec![door.clone(); 201];
    copies.push(unknown);
    assert_eq!(cache.users_of(root, &copies, mesh), (vec![(door.clone(), false); 200], true));
    cache.clear();
    assert_eq!(cache.users_of(root, &[door], mesh), (vec![], false));
    assert_eq!(package_name_of("Content/A\nB.uasset"), None);
}

#[test]
fn asset_cache_retries_cloud_reads_at_ten_minutes() {
    let mut cache = AssetCache::default();
    let path = Path::new("Content/Door.uasset");
    let stamp = Stamp { mtime: 1.0, size: 2, cloud_only: false };
    let cloud = cache.info(path, stamp, 0, &mut |_| None);
    assert!(cloud.cloud_only);
    let paths = ["Content/Door.uasset".into()];
    assert_eq!(cache.users_of(Path::new(""), &paths, "/Game/Props/SM_Door"), (vec![], false));

    let mut calls = 0;
    let mut read = |_: &Path| {
        calls += 1;
        Some(AssetInfo { uses: vec!["/Game/Props/SM_Door".into()], ..AssetInfo::default() })
    };
    assert_eq!(cache.info(path, stamp, 599_999, &mut read), cloud);
    assert!(!cache.info(path, stamp, 600_000, &mut read).cloud_only);
    assert_eq!(calls, 1);
}

#[test]
fn asset_cache_only_evicts_at_capacity_on_a_local_header() {
    let mut cache = AssetCache::default();
    let root = Path::new("");
    let stamp = Stamp { mtime: 1.0, size: 0, cloud_only: false };
    let first = ["0.uasset".into()];
    let package = "/Game/X";
    let mut read = |_: &Path| Some(AssetInfo::default());
    for i in 0..200_000 {
        cache.info(&root.join(format!("{i}.uasset")), stamp, 0, &mut read);
    }
    assert_eq!(cache.users_of(root, &first, package), (vec![], true));
    let cloud = cache.info(&root.join("cloud.uasset"), Stamp { size: 1, ..stamp }, 0, &mut |_| None);
    assert!(cloud.cloud_only);
    assert_eq!(cache.users_of(root, &first, package), (vec![], true));
    cache.info(&root.join("local.uasset"), stamp, 0, &mut read);
    assert_eq!(cache.users_of(root, &first, package), (vec![], false));
}

#[test]
fn short_errors_filters_trace_deduplicates_locations_and_truncates() {
    let log = format!(
        "Trace file: fatal\r\nTotal execution time: error\r\nResult: error\r\n\
         C:\\P\\Plugins\\Demo\\A.cpp(1,2): fatal error C1\r\n\
         C:/P/Plugins/Demo\\A.cpp(3): fatal error C1\r\nE: error {}",
        "x".repeat(410)
    );
    let first = "Plugins/Demo\\A.cpp(1,2): fatal error C1".to_string();
    assert_eq!(short_errors(&log, 1), (vec![first.clone()], 2));
    assert_eq!(short_errors(&log, 3), (vec![first, format!("E: error {}", "x".repeat(391))], 2));
}
