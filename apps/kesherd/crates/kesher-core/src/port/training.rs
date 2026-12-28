//! `GET /api/training/datasets` (K101), as `Training.datasets` (packages/core/src/training.ts) reads the datasets
//! folder; read-only. Change both sides together. The rest of the training routes asks running programs and stays in
//! the app; a folder entry it would fail on, or names it might order otherwise, are declined.

use std::fs;

use crate::api::{Host, Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/training/datasets", handle: |_, host| datasets(host).unwrap_or_else(Response::declined) }];

fn datasets(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("training").join("datasets");
    let mut names = Vec::new();
    match fs::read_dir(&dir) {
        Ok(entries) => {
            for entry in entries {
                // Node's order of names beyond ASCII differs between systems.
                let name = entry.ok()?.file_name().into_string().ok().filter(|n| n.is_ascii())?;
                if name.ends_with(".jsonl") {
                    names.push(name);
                }
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    // Node sorts by bytes on Linux; NTFS, which Windows lists from, ignores case.
    if cfg!(windows) {
        names.sort_by_key(|n| n.to_ascii_uppercase());
    } else {
        names.sort();
    }
    let mut out = Vec::new();
    for name in names {
        let file = dir.join(&name);
        let meta = fs::metadata(&file).ok().filter(|m| m.is_file())?;
        let examples = fs::read(&file).ok()?.split(|b| *b == b'\n').filter(|line| !line.is_empty()).count();
        out.push(Json::Obj(vec![
            ("name".into(), Json::text(name.strip_suffix(".jsonl")?)),
            ("file".into(), Json::text(file.to_str()?)),
            ("examples".into(), Json::number(examples as f64)),
            ("bytes".into(), Json::number(meta.len() as f64)),
        ]));
    }
    Some(Response::ok(&Json::Arr(out)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use std::path::{Path, PathBuf};

    /// A fresh data folder under the temp dir, and a host pointing at it.
    fn folder(name: &str) -> (PathBuf, FakeHost) {
        let dir = std::env::temp_dir().join(format!("kesherd-training-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        (dir, host)
    }

    /// The `training/datasets` folder of a data folder, created.
    fn datasets_dir(data: &Path) -> PathBuf {
        let dir = data.join("training").join("datasets");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn no_data_folder_is_none() {
        assert_eq!(datasets(&FakeHost::default()), None);
    }

    #[test]
    fn no_datasets_folder_is_an_empty_list() {
        let (dir, host) = folder("no-datasets");
        let response = datasets(&host).expect("a data folder with no datasets folder still answers");
        assert_eq!(response.status, 200);
        assert_eq!(response.body, "[]");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_empty_datasets_folder_is_an_empty_list() {
        let (dir, host) = folder("empty");
        datasets_dir(&dir);
        let response = datasets(&host).expect("an empty datasets folder answers");
        assert_eq!(response.status, 200);
        assert_eq!(response.body, "[]");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn lists_jsonl_files_sorted_with_counts() {
        let (dir, host) = folder("listed");
        let datasets_dir = datasets_dir(&dir);
        // Written out of order on purpose: the answer must come back sorted.
        fs::write(datasets_dir.join("zeta.jsonl"), "one\ntwo\n").unwrap();
        fs::write(datasets_dir.join("alpha.jsonl"), "only").unwrap();
        fs::write(datasets_dir.join("empty.jsonl"), "").unwrap();
        // Not a dataset: ignored.
        fs::write(datasets_dir.join("notes.txt"), "ignored\n").unwrap();

        let response = datasets(&host).expect("a datasets folder answers");
        assert_eq!(response.status, 200);
        // The answer writes paths as JSON, so its backslashes are doubled.
        let file = |name: &str| datasets_dir.join(name).to_str().unwrap().replace('\\', "\\\\");
        let expected = format!(
            r#"[{{"name":"alpha","file":"{a}","examples":1,"bytes":4}},"#,
            a = file("alpha.jsonl")
        );
        assert!(response.body.starts_with(&expected), "{}", response.body);
        assert!(response.body.contains(&format!(r#"{{"name":"empty","file":"{}","examples":0,"bytes":0}}"#, file("empty.jsonl"))), "{}", response.body);
        assert!(response.body.contains(&format!(r#"{{"name":"zeta","file":"{}","examples":2,"bytes":8}}"#, file("zeta.jsonl"))), "{}", response.body);
        assert!(!response.body.contains("notes"), "{}", response.body);
        // Sorted: alpha, then empty, then zeta.
        let alpha = response.body.find(r#""name":"alpha""#).unwrap();
        let empty = response.body.find(r#""name":"empty""#).unwrap();
        let zeta = response.body.find(r#""name":"zeta""#).unwrap();
        assert!(alpha < empty && empty < zeta, "{}", response.body);
        fs::remove_dir_all(&dir).unwrap();
    }
}
