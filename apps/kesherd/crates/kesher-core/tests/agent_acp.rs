//! agent/acp.rs against acp-server.ts (tools/identity/fixtures/agent-acp.ts).

mod golden;

use std::fs;

use kesher_core::agent::acp::project_context;
use kesher_core::json::Value;

#[test]
fn same_as_typescript() {
    for (n, (line, case)) in golden::cases("agent-acp").into_iter().enumerate() {
        let workspace = std::env::temp_dir().join(format!("kesher-acp-{}-{n}", std::process::id()));
        fs::create_dir_all(&workspace).unwrap();
        let Some(Value::Obj(files)) = case.get("in") else { panic!("no files") };
        for (path, text) in files {
            fs::create_dir_all(workspace.join(path).parent().unwrap()).unwrap();
            fs::write(workspace.join(path), text.as_str().unwrap()).unwrap();
        }
        let Value::Obj(mut members) = project_context(&workspace, &[]) else { panic!("not an object") };
        members[0].1 = Value::text("ws");
        assert_eq!(&Value::Obj(members), case.get("out").unwrap(), "{line}");
        fs::remove_dir_all(&workspace).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_project_is_not_read() {
    let top = std::env::temp_dir().join(format!("kesher-acp-link-{}", std::process::id()));
    let workspace = top.join("project");
    fs::create_dir_all(&workspace).unwrap();
    fs::write(top.join("secret"), "secret").unwrap();
    std::os::unix::fs::symlink(top.join("secret"), workspace.join("AGENTS.md")).unwrap();
    assert!(project_context(&workspace, &[]).get("agentsMd").is_none());
    fs::remove_dir_all(&top).unwrap();
}
