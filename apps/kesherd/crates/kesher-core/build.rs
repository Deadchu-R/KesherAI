//! Writes the module lists and tables of `src/endpoints/`, `src/port/` and `src/guard_rules/`, so that adding one edits no
//! shared line.

use std::{env, fs, path::Path};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // `src/endpoints/`: one `ENDPOINT` per module. `src/port/`: a list of `ROUTES` per module.
    collect("endpoints", "endpoints.rs", "/// Every endpoint, by module name.\npub(crate) static ENDPOINTS: &[&crate::routing::Endpoint]", "ENDPOINT");
    collect("port", "port.rs", "/// Every moved route, a list per module.\npub(crate) static ROUTES: &[&[Route]]", "ROUTES");
    // `src/guard_rules/`: one `GROUP` per group, with its file's name.
    collect("guard_rules", "guard_rules.rs", "/// Every group's access rules, by module name.\npub(super) static GROUPS: &[(&str, &super::Group)]", "GROUP");
}

fn collect(folder: &str, target: &str, head: &str, item: &str) {
    let dir = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("set by cargo")).join("src").join(folder);
    println!("cargo:rerun-if-changed=src/{folder}");
    let mut names: Vec<String> = fs::read_dir(&dir)
        .expect("a module folder")
        .filter_map(|entry| entry.expect("a module folder").file_name().into_string().ok())
        .filter_map(|file| file.strip_suffix(".rs").map(str::to_string))
        .filter(|name| name != "mod" && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .collect();
    names.sort();
    let mut out = String::new();
    for name in &names {
        let file = dir.join(format!("{name}.rs"));
        out.push_str(&format!("#[path = {:?}]\nmod {name};\n", file.display().to_string()));
    }
    out.push_str(&format!("{head} = &[\n"));
    for name in &names {
        out.push_str(&match item {
            "ENDPOINT" => format!("    &{name}::{item},\n"),
            "GROUP" => format!("    ({name:?}, &{name}::{item}),\n"),
            _ => format!("    {name}::{item},\n"),
        });
    }
    out.push_str("];\n");
    let target = Path::new(&env::var("OUT_DIR").expect("set by cargo")).join(target);
    fs::write(target, out).expect("write the module list");
}
