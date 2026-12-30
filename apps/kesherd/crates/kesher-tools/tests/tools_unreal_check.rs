use kesher_tools::unreal_check::{check_unreal_folder, unreal_cpp_problems};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const CLEAN_HEADER: &str = r#"#pragma once
#include "CoreMinimal.h"
#include "Health.generated.h"

USTRUCT()
struct FHealth {
    GENERATED_BODY()
    int Value;
};
"#;

#[test]
fn clean_header_has_no_problems() {
    let files = [("Health.h".to_owned(), CLEAN_HEADER.to_owned())];

    assert_eq!(unreal_cpp_problems(&files, &[]), Vec::<String>::new());
}

#[test]
fn blueprint_assignable_requires_a_multicast_delegate() {
    let single = "DECLARE_DYNAMIC_DELEGATE(FOnChanged);\n\
                  UPROPERTY(BlueprintAssignable) FOnChanged OnChanged;\n";
    let multicast = single.replace("DECLARE_DYNAMIC_DELEGATE", "DECLARE_DYNAMIC_MULTICAST_DELEGATE");
    let files = [("Health.h".to_owned(), single.to_owned())];

    let problems = unreal_cpp_problems(&files, &[]);
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(
        problems[0].starts_with("Health.h:2: error: FOnChanged is used with BlueprintAssignable")
            && problems[0].contains("DECLARE_DYNAMIC_MULTICAST_DELEGATE"),
        "{problems:?}"
    );

    let files = [("Health.h".to_owned(), multicast)];
    assert_eq!(unreal_cpp_problems(&files, &[]), Vec::<String>::new());
}

#[test]
fn quoted_project_include_requires_a_known_header() {
    let files = [("Health.cpp".to_owned(), "#include \"Health.h\"\n".to_owned())];

    let problems = unreal_cpp_problems(&files, &[]);
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(
        problems[0].starts_with("Health.cpp:1: error: #include \"Health.h\"")
            && problems[0].contains("no such file in the project"),
        "{problems:?}"
    );

    assert_eq!(
        unreal_cpp_problems(&files, &["health.h".to_owned()]),
        Vec::<String>::new()
    );
}

struct TempFolder(PathBuf);

impl Drop for TempFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn folder_check_distinguishes_no_cpp_from_clean_cpp() {
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let root = std::env::temp_dir().join(format!("kesher-unreal-{}-{timestamp}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let root = TempFolder(root);

    fs::write(root.0.join("README.txt"), "Unreal test project").unwrap();
    assert_eq!(check_unreal_folder(&root.0), None);

    fs::write(root.0.join("Health.h"), CLEAN_HEADER).unwrap();
    assert_eq!(check_unreal_folder(&root.0), Some(vec![]));
}
