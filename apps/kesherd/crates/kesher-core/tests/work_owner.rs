//! UA-28: the app and kesherd never feed at once. Made-up loop names and a temporary folder.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use kesher_core::work::loops::Loops;
use kesher_core::work::owner::{FileLock, Lock, Owner, LEASE_MS, LOCK_FILE};

fn folder(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-work-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn the_lock_has_one_holder_and_a_file_left_behind_is_not_a_holder() {
    let dir = folder("lock");
    std::fs::write(dir.join(LOCK_FILE), "left by a kesherd that crashed").unwrap();
    let (mut first, mut second) = (FileLock::new(&dir), FileLock::new(&dir));
    assert!(first.hold() && first.hold());
    assert!(!second.hold());
    first.let_go();
    assert!(second.hold());
    drop(second);
    assert!(first.hold());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn only_the_holder_of_the_lock_offers_and_runs_its_loops() {
    let dir = folder("two");
    let own = || Owner::new(Box::new(FileLock::new(&dir)), vec!["night", "dog"]);
    let (mut first, mut second) = (own(), own());
    assert_eq!(first.release(&["night", "other"], 0.0), ["night"]);
    assert!(first.may_run("night", 1.0) && !first.may_run("dog", 1.0));
    assert!(second.offer().is_empty() && second.release(&["night", "dog"], 0.0).is_empty());
    assert!(!second.may_run("night", 1.0));
    first.give_back();
    assert!(!first.may_run("night", 1.0));
    assert_eq!(second.release(&["dog"], 0.0), ["dog"]);
    assert!(first.offer().is_empty());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_loop_runs_only_while_the_app_renews_the_hand_over() {
    let dir = folder("loops");
    let runs = Arc::new(AtomicU32::new(0));
    let mut loops = Loops::default();
    let count = Arc::clone(&runs);
    loops.add("night", 1000, Box::new(move || {
        count.fetch_add(1, Ordering::SeqCst);
    }));
    let mut owner = Owner::new(Box::new(FileLock::new(&dir)), loops.names());
    let ran = || runs.load(Ordering::SeqCst);

    // The app keeps it: nothing, however long.
    loops.tick(&owner, 0.0);
    loops.tick(&owner, 1_000_000.0);
    assert_eq!(ran(), 0);
    // Handed over: the first run is one interval later.
    owner.release(&["night"], 0.0);
    loops.tick(&owner, 0.0);
    loops.tick(&owner, 999.0);
    assert_eq!(ran(), 0);
    loops.tick(&owner, 1000.0);
    assert_eq!(ran(), 1);
    // The app went quiet: the lease ends, and a new one starts a new interval.
    loops.tick(&owner, LEASE_MS);
    assert_eq!(ran(), 1);
    owner.release(&["night"], LEASE_MS);
    loops.tick(&owner, LEASE_MS);
    assert_eq!(ran(), 1);
    loops.tick(&owner, LEASE_MS + 1000.0);
    assert_eq!(ran(), 2);
    std::fs::remove_dir_all(&dir).unwrap();
}
