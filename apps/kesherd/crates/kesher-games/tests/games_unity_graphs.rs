use std::cell::Cell;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_games::unity_graphs::UnityGraphs;
use kesher_games::unreal_bridge::file_for;

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn queues_undoes_and_redoes_an_offline_graph_edit() {
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let root = std::env::temp_dir().join(format!("kesher-unity-graphs-{}-{nonce}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let root = TempDir(root);
    let project = root.0.join("Project");
    let folder = project.to_str().unwrap();
    let path = "Assets/Door.asset";
    let data = root.0.join("unity");
    let make_graphs = || {
        let next = Cell::new(0_u32);
        let id = move || {
            next.set(next.get() + 1);
            format!("edit-{}", next.get())
        };
        UnityGraphs::new(data.clone(), Box::new(id), Box::new(|| 1_769_731_200_000.0))
    };
    let mut graphs = make_graphs();

    assert!(graphs.queue().is_empty());
    assert!(graphs.offline_graph(folder, path).is_none());
    let cache = graphs.cache_dir(folder);
    assert_eq!(cache.parent(), Some(data.as_path()));

    let saved = cache.join("graphs");
    fs::create_dir_all(&saved).unwrap();
    fs::write(
        saved.join(file_for(path)),
        r#"{"savedAt":"2026-01-30T00:00:00.000Z","graph":{"graphs":[{"name":"Flow","nodes":[{"id":"door","x":0}]}]}}"#,
    )
    .unwrap();
    let ops = [Value::parse(r#"{"op":"move","node":"door","x":12}"#).unwrap()];
    let result = graphs.enqueue_edit(folder, path, "Flow", &ops).unwrap();
    assert_eq!(result.get("queued"), Some(&Value::Bool(true)));

    let queue = graphs.queue();
    let [entry] = queue.as_slice() else {
        panic!("expected one queued edit, got {}", queue.len());
    };
    for (field, expected) in [("project", folder), ("path", path), ("graph", "Flow"), ("id", "edit-1")] {
        assert_eq!(entry.get(field).and_then(Value::as_str), Some(expected));
    }
    assert_eq!(entry.get("ops"), Some(&Value::Arr(ops.to_vec())));

    assert!(graphs.undo_queued(folder, path, false).unwrap());
    assert!(graphs.queue().is_empty());
    assert!(!graphs.undo_queued(folder, path, false).unwrap());
    let redo = graphs.into_redo();
    assert_eq!(redo, vec![(format!("{folder}|{path}"), queue.clone())]);
    assert!(make_graphs().with_redo(redo.clone()).into_redo() == redo);

    let mut graphs = make_graphs().with_redo(redo);
    assert!(graphs.undo_queued(folder, path, true).unwrap());
    assert!(graphs.queue() == queue);
    assert!(!graphs.undo_queued(folder, path, true).unwrap());
}
