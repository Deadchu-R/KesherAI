//! MC4.2: the real program runner, with fake programs (shell scripts written here) and nothing else.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use kesher_core::machine::{this_computer, Programs, RealPrograms};

struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    /// A fake program: a script run by `/bin/sh`.
    fn script(&self, body: &str) -> Vec<String> {
        let file = self.0.join("fake.sh");
        fs::write(&file, body).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
        vec![file.to_str().unwrap().to_string()]
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sh(dir: &Temp, body: &str, limit: u64) -> (i32, String) {
    RealPrograms.run("/bin/sh", &dir.script(body), Duration::from_millis(limit))
}

#[test]
fn gives_the_code_and_both_streams_without_the_token() {
    let dir = Temp::new("kesher-programs");
    std::env::set_var("KESHERD_TOKEN", "made-up-token-0123456789");
    let (code, out) = sh(&dir, "printf 'out %s;' \"${KESHERD_TOKEN:-none}\"; echo err >&2; exit 3", 10_000);
    assert_eq!((code, out.as_str()), (3, "out none;err\n"));
    assert_eq!(RealPrograms.run("/no/such/program", &[], Duration::from_secs(1)), (1, String::new()));
}

#[test]
fn a_program_past_its_limit_is_ended_with_what_it_started() {
    let dir = Temp::new("kesher-programs-slow");
    let started = Instant::now();
    let (code, out) = sh(&dir, "echo one; sleep 30 & sleep 30", 300);
    assert_eq!((code, out.as_str()), (1, "one\n"));
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn something_left_running_does_not_hold_the_answer_and_only_the_end_is_kept() {
    let dir = Temp::new("kesher-programs-left");
    let started = Instant::now();
    let (code, out) = sh(&dir, "sleep 30 & i=0; while [ $i -lt 3000 ]; do echo 0123456789012345678901234567890123456789; i=$((i+1)); done; echo last", 20_000);
    assert_eq!(code, 0);
    assert!(out.len() <= 64 * 1024 && out.ends_with("last\n"));
    assert!(started.elapsed() < Duration::from_secs(15));
}

#[test]
fn a_started_program_is_not_waited_for() {
    let dir = Temp::new("kesher-programs-start");
    let mark = dir.0.join("mark");
    let started = Instant::now();
    RealPrograms.start("/bin/sh", &dir.script(&format!("sleep 0.3; echo ran > '{}'", mark.display())));
    assert!(started.elapsed() < Duration::from_millis(250));
    while !mark.exists() && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(mark.exists());
    this_computer(|m| assert!(m.home.is_absolute() && (m.exists)(&dir.0)));
}
