//! `git_reads.rs` over a real temporary repository: the branches list, the diff of an uncommitted change, and the
//! error statuses for a missing folder and a folder that is not a repository.

use std::path::{Path, PathBuf};
use std::process::Command;

use kesher_core::git_reads::{git_branches_reply, git_diff_reply, GitReadRequest};
use kesher_core::protocol::Request;

fn run_git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.com")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.com")
        .output()
        .unwrap_or_else(|e| panic!("git {args:?} in {}: {e}", dir.display()));
    assert!(out.status.success(), "git {args:?} in {} failed: {}", dir.display(), String::from_utf8_lossy(&out.stderr));
}

/// A fresh repository with one commit on `main` and a second branch `feature`, plus an uncommitted change.
fn make_repo() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-git-reads-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    run_git(&dir, &["init", "-b", "main"]);
    std::fs::write(dir.join("file.txt"), "first line\n").unwrap();
    run_git(&dir, &["add", "."]);
    run_git(&dir, &["commit", "-m", "first"]);
    run_git(&dir, &["branch", "feature"]);
    std::fs::write(dir.join("file.txt"), "first line\nsecond line\n").unwrap();
    dir
}

fn request(query: &str) -> Request {
    Request { method: "GET".to_string(), path: "/v1/git-diff".to_string(), query: query.to_string(), headers: Vec::new() }
}

#[test]
fn branches_list_both_and_diff_shows_the_change() {
    let dir = make_repo();
    let req = GitReadRequest::from_request(&request(&format!("repo={}", dir.display()))).unwrap();
    assert_eq!(req.repo, dir);
    assert_eq!(req.path, "");

    let (status, body) = git_branches_reply(&req);
    assert_eq!(status, 200, "branches body: {body}");
    assert!(body.contains("refs/heads/main"), "branches body: {body}");
    assert!(body.contains("refs/heads/feature"), "branches body: {body}");
    assert!(body.contains("main"), "branches body: {body}");

    let (status, body) = git_diff_reply(&req);
    assert_eq!(status, 200, "diff body: {body}");
    assert!(body.contains("second line"), "diff body: {body}");
    assert!(body.contains("file.txt"), "diff body: {body}");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn missing_or_relative_repo_is_an_error() {
    assert_eq!(GitReadRequest::from_request(&request("")).unwrap_err(), "repo must be a full path");
    assert_eq!(GitReadRequest::from_request(&request("repo=relative/path")).unwrap_err(), "repo must be a full path");
}

#[test]
fn a_folder_that_is_not_a_repo_is_declined() {
    let dir = std::env::temp_dir().join(format!("kesher-git-reads-plain-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let req = GitReadRequest::from_request(&request(&format!("repo={}", dir.display()))).unwrap();
    assert_eq!(git_diff_reply(&req).0, 404);
    assert_eq!(git_branches_reply(&req).0, 404);
    let _ = std::fs::remove_dir_all(&dir);
}
