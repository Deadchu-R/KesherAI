//! agent/tools_write.rs against what tools.ts does (tools/identity/fixtures/agent-write.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_tools::tools_write::{preview, run};
use kesher_core::agent_files::Roots;
use kesher_base::json::{Value, Wire};

#[test]
fn same_as_typescript() {
    let base = std::env::temp_dir().join(format!("kesher-write-{}", std::process::id()));
    let (root, outside) = (base.join("project"), base.join("outside"));
    std::fs::create_dir_all(root.join("new")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.join("later.txt"), root.join("dangling")).unwrap();
    }
    let roots = Roots { workspace: Some(root.clone()), extra: vec![] };
    for (line, case) in golden::cases("agent-write") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        if name == "files" {
            let Value::Arr(files) = input else { panic!("not a list") };
            for f in files {
                let pair = Vec::<String>::from_value(f).unwrap();
                std::fs::write(root.join(&pair[0]), &pair[1]).unwrap();
            }
            continue;
        }
        let path = input.get("path").and_then(Value::as_str).unwrap();
        // The links are made on Unix only.
        if cfg!(not(unix)) && (path.starts_with("link") || path == "dangling" || path.starts_with('/')) {
            continue;
        }
        let card = preview(&roots, name, input);
        match (run(&roots, name, input), out.get("refused")) {
            (Ok(done), None) => {
                let wire = done.output.to_value();
                assert_eq!(wire.get("output"), out.get("output"), "{line}");
                assert_eq!(wire.get("diff"), out.get("diff"), "{line}");
                assert_eq!(card.ok().as_deref(), out.get("diff").and_then(Value::as_str), "{line}");
                assert_eq!(Some(std::fs::read_to_string(&done.path).unwrap().as_str()), out.get("file").and_then(Value::as_str), "{line}");
            }
            (Err(e), Some(why)) if why.as_str() == Some("outside") => assert!(e.contains("outside"), "{line}: {e}"),
            (Err(e), Some(why)) => assert_eq!(Some(e.as_str()), why.as_str(), "{line}"),
            (got, _) => panic!("{line}: {got:?}"),
        }
    }
    assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0, "nothing is written outside");
    std::fs::remove_dir_all(&base).unwrap();
}
