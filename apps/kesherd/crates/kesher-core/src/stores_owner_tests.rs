//! Tests of `port/stores_owner.rs`, on made-up data folders.

use std::fs::{self, File};
use std::path::{Path, PathBuf};

use super::*;
use crate::api::FakeHost;

/// A data folder of one test, removed when it ends.
struct Data(PathBuf);

impl Data {
    fn new(name: &str) -> Data {
        let dir = std::env::temp_dir().join(format!("kesherd-owners-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Data(dir)
    }

    fn settings(&self, enabled: bool, stores: &[&str]) {
        let owners: Vec<String> = stores.iter().map(|s| format!(r#""{s}":"kesherd""#)).collect();
        fs::write(self.0.join("config.json"), format!(r#"{{"kesherd":{{"enabled":{enabled},"owners":{{{}}}}}}}"#, owners.join(","))).unwrap();
    }

    fn ask(&self, take: bool) -> Response {
        answer(&FakeHost { data: Some(self.0.clone()), ..FakeHost::default() }, take)
    }

    /// `(owner, held)` of one store in the answer.
    fn store(&self, take: bool, id: &str) -> (String, bool) {
        let said = self.ask(take);
        assert_eq!(said.status, 200, "{}", said.body);
        let Some(Json::Arr(stores)) = Json::parse(&said.body).unwrap().get("stores").cloned() else { panic!("{}", said.body) };
        let one = stores.iter().find(|s| s.get("id").and_then(Json::as_str) == Some(id)).unwrap();
        (one.get("owner").and_then(Json::as_str).unwrap().to_string(), matches!(one.get("held"), Some(Json::Bool(true))))
    }
}

impl Drop for Data {
    fn drop(&mut self) {
        held().retain(|file, _| !file.starts_with(&self.0));
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Whether someone else could take the lock now.
fn free(file: &Path) -> bool {
    File::options().write(true).open(file).unwrap().try_lock().is_ok()
}

fn state(owner: &str, held: bool) -> (String, bool) {
    (owner.to_string(), held)
}

#[test]
fn with_the_settings_as_they_are_nothing_is_owned_or_made() {
    let data = Data::new("off");
    for (i, config) in [None, Some("{}"), Some(r#"{"kesherd":{"enabled":true}}"#), Some(r#"{"kesherd":{"enabled":false,"owners":{"sd-sheets":"kesherd"}}}"#), Some(r#"{"kesherd":{"enabled":true,"owners":{"sd-sheets":"app","sd-other":"kesherd"}}}"#)].into_iter().enumerate() {
        if let Some(config) = config {
            fs::write(data.0.join("config.json"), config).unwrap();
        }
        assert_eq!(data.store(true, "sd-sheets"), state("app", false), "case {i}");
        assert!(!data.0.join("owners").exists(), "case {i}");
    }
}

#[test]
fn the_app_start_takes_the_lock_and_turning_off_lets_it_go() {
    let data = Data::new("on");
    let file = data.0.join("owners/sd-sheets.lock");
    data.settings(true, &["sd-sheets"]);
    assert_eq!(data.store(false, "sd-sheets"), state("kesherd", false), "asking takes nothing");
    assert!(!data.0.join("owners").exists());
    assert_eq!(data.store(true, "sd-sheets"), state("kesherd", true));
    assert_eq!(data.store(true, "sd-sheets"), state("kesherd", true), "asked twice");
    assert!(!free(&file));
    assert_eq!(data.store(false, "sd-decks"), state("app", false), "one setting a store");
    for off in [(false, &["sd-sheets"][..]), (true, &[][..])] {
        data.settings(true, &["sd-sheets"]);
        data.ask(true);
        data.settings(off.0, off.1);
        assert_eq!(data.store(false, "sd-sheets"), state("app", false));
        assert!(free(&file));
    }
}

#[test]
fn a_store_that_is_not_ready_stays_with_the_app() {
    let data = Data::new("waits");
    data.settings(true, &["sd-docs", "sd-journal", "sd-knowledge"]);
    for id in ["sd-docs", "sd-journal", "sd-knowledge"] {
        assert_eq!(data.store(true, id), state("app", false));
    }
    assert!(!data.0.join("owners").exists());
}

#[test]
fn a_lock_another_holds_is_not_taken() {
    let data = Data::new("taken");
    data.settings(true, &["sd-pages"]);
    fs::create_dir_all(data.0.join("owners")).unwrap();
    let other = File::create(data.0.join("owners/sd-pages.lock")).unwrap();
    other.try_lock().unwrap();
    assert_eq!(data.store(true, "sd-pages"), state("kesherd", false));
    // The other one stopped: the next start takes it.
    drop(other);
    assert_eq!(data.store(true, "sd-pages"), state("kesherd", true));
}

#[test]
fn settings_that_cannot_be_read_change_nothing() {
    let data = Data::new("damaged");
    data.settings(true, &["sd-ideas"]);
    data.ask(true);
    fs::write(data.0.join("config.json"), "{\"kesherd\":").unwrap();
    assert_eq!(data.ask(false).status, 503);
    assert!(!free(&data.0.join("owners/sd-ideas.lock")));
    assert_eq!(answer(&FakeHost::default(), true).status, 503, "no data folder");
}

#[cfg(unix)]
#[test]
fn a_lock_is_never_made_through_a_link() {
    let (data, outside) = (Data::new("link"), Data::new("link-outside"));
    data.settings(true, &["sd-decks"]);
    std::os::unix::fs::symlink(&outside.0, data.0.join("owners")).unwrap();
    assert_eq!(data.store(true, "sd-decks"), state("kesherd", false));
    assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 0);
    fs::remove_file(data.0.join("owners")).unwrap();
    fs::create_dir(data.0.join("owners")).unwrap();
    std::os::unix::fs::symlink(outside.0.join("made"), data.0.join("owners/sd-decks.lock")).unwrap();
    assert_eq!(data.store(true, "sd-decks"), state("kesherd", false));
    assert!(!outside.0.join("made").exists());
}
