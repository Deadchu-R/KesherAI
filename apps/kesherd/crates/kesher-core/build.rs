//! Writes the module list and routing table of `src/endpoints/`, so that adding an endpoint edits no shared line.

use std::{env, fs, path::Path};

fn main() {
    let dir = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("set by cargo")).join("src/endpoints");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/endpoints");
    let mut names: Vec<String> = fs::read_dir(&dir)
        .expect("src/endpoints")
        .filter_map(|entry| entry.expect("src/endpoints").file_name().into_string().ok())
        .filter_map(|file| file.strip_suffix(".rs").map(str::to_string))
        .filter(|name| name != "mod" && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .collect();
    names.sort();
    let mut out = String::new();
    for name in &names {
        let file = dir.join(format!("{name}.rs"));
        out.push_str(&format!("#[path = {:?}]\nmod {name};\n", file.display().to_string()));
    }
    out.push_str("/// Every endpoint, by module name.\npub(crate) static ENDPOINTS: &[&crate::routing::Endpoint] = &[\n");
    for name in &names {
        out.push_str(&format!("    &{name}::ENDPOINT,\n"));
    }
    out.push_str("];\n");
    let target = Path::new(&env::var("OUT_DIR").expect("set by cargo")).join("endpoints.rs");
    fs::write(target, out).expect("write endpoints.rs");
}
