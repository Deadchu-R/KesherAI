//! The reading routes of the updates area (K42), from `routes/library.ts`: `/api/version`, the answer of `/api/updates`
//! (the update check) and `/api/jobs`. Read-only: installing an update, the progress, the feed and quick-install stay in
//! the app, and no route here starts anything.
//!
//! What lives in the app's memory (the updater's version and last check, the running jobs) is sent in the body (D4 of
//! docs/KESHERD.md), so these are `POST`s on the app's own paths; kesherd checks it, writes the answer as the app would
//! and holds no state. A body that is not what the app sends is declined, and the app answers itself. The check's error
//! (the app's 503) and the release list's network read stay in the app: it takes only a 200. Change both sides together.

use crate::api::{Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/version", handle: |req, _| answer(req, version).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/updates", handle: |req, _| answer(req, update_check).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/jobs", handle: |req, _| answer(req, jobs).unwrap_or_else(Response::declined) },
];

/// Reads the body as JSON and turns it into the route's answer; `None` declines.
fn answer(req: &Request<'_>, build: fn(&Json) -> Option<Json>) -> Option<Response> {
    Some(Response::ok(&build(&req.json()?)?))
}

/// A string member.
fn text<'a>(o: &'a Json, key: &str) -> Option<&'a str> {
    o.get(key)?.as_str()
}

/// `VersionInfo` (`updates.ts`): `version`, an optional `commit`, and `install` (`git` or `package`).
fn version_info(o: &Json) -> Option<Vec<(String, Json)>> {
    let install = text(o, "install").filter(|i| matches!(*i, "git" | "package"))?;
    let mut out = vec![("version".to_string(), Json::text(text(o, "version")?))];
    if let Some(commit) = o.get("commit").filter(|c| !matches!(c, Json::Null)) {
        out.push(("commit".into(), Json::text(commit.as_str()?)));
    }
    out.push(("install".into(), Json::text(install)));
    Some(out)
}

/// `GET /api/version`: `s.updater.version()`.
fn version(body: &Json) -> Option<Json> {
    Some(Json::Obj(version_info(body.get("version")?)?))
}

/// `GET /api/updates`, the 200: `{ ...check, lastAttempts }`. The check keeps the order the app wrote it in; a
/// `lastAttempts` inside it is replaced, as the spread does.
fn update_check(body: &Json) -> Option<Json> {
    let (Json::Obj(check), Json::Arr(attempts)) = (body.get("check")?, body.get("lastAttempts")?) else { return None };
    text(body.get("check")?, "version")?;
    let strings = |key: &str| match body.get("check")?.get(key)? {
        Json::Arr(items) => items.iter().all(|i| i.as_str().is_some()).then_some(()),
        _ => None,
    };
    strings("localChanges")?;
    text(body.get("check")?, "checkedAt")?;
    let Json::Arr(commits) = body.get("check")?.get("newCommits")? else { return None };
    if !commits.iter().all(|c| text(c, "hash").is_some() && text(c, "subject").is_some()) {
        return None;
    }
    if !attempts.iter().all(|a| text(a, "at").is_some() && matches!(a.get("ok"), Some(Json::Bool(_)))) {
        return None;
    }
    let mut out: Vec<(String, Json)> = check.iter().filter(|(k, _)| k != "lastAttempts").cloned().collect();
    out.push(("lastAttempts".into(), Json::Arr(attempts.clone())));
    Some(Json::Obj(out))
}

/// `GET /api/jobs`: `{ running: [{ id, key, startedAt }] }`, only those three members of each job.
fn jobs(body: &Json) -> Option<Json> {
    let Json::Arr(running) = body.get("running")? else { return None };
    let mut out = Vec::new();
    for job in running {
        let started = job.get("startedAt")?;
        if !matches!(started, Json::Num(_)) {
            return None;
        }
        out.push(Json::Obj(vec![
            ("id".into(), Json::text(text(job, "id")?)),
            ("key".into(), Json::text(text(job, "key")?)),
            ("startedAt".into(), started.clone()),
        ]));
    }
    Some(Json::Obj(vec![("running".into(), Json::Arr(out))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(build: fn(&Json) -> Option<Json>, body: &str) -> Option<String> {
        build(&Json::parse(body)?).map(|j| j.write())
    }

    #[test]
    fn the_version_is_written_as_the_app_writes_it() {
        assert_eq!(run(version, r#"{"version":{"version":"0.6.688","commit":"abc","install":"git"}}"#).unwrap(), r#"{"version":"0.6.688","commit":"abc","install":"git"}"#);
        assert_eq!(run(version, r#"{"version":{"version":"0.6.688","install":"package","extra":1}}"#).unwrap(), r#"{"version":"0.6.688","install":"package"}"#);
        assert!(run(version, r#"{"version":{"version":"1","install":"zip"}}"#).is_none());
        assert!(run(version, "{}").is_none());
    }

    #[test]
    fn the_check_gets_its_last_attempts() {
        let check = r#"{"version":"1.0.0","install":"package","newCommits":[{"hash":"v1.1.0","subject":"s"}],"latestVersion":"1.1.0","localChanges":[],"checkedAt":"t"}"#;
        let attempt = r#"{"at":"t","from":"1.0.0","to":"1.1.0","exitCode":null,"ok":false,"reason":"r"}"#;
        let got = run(update_check, &format!(r#"{{"check":{check},"lastAttempts":[{attempt}]}}"#)).unwrap();
        assert_eq!(got, format!("{},\"lastAttempts\":[{attempt}]}}", &check[..check.len() - 1]));
        assert!(run(update_check, &format!(r#"{{"check":{check}}}"#)).is_none());
        assert!(run(update_check, r#"{"check":{"version":"1"},"lastAttempts":[]}"#).is_none());
    }

    #[test]
    fn a_job_shows_three_members() {
        let body = r#"{"running":[{"id":"j1","key":"k","startedAt":5,"secret":"x"}]}"#;
        assert_eq!(run(jobs, body).unwrap(), r#"{"running":[{"id":"j1","key":"k","startedAt":5}]}"#);
        assert_eq!(run(jobs, r#"{"running":[]}"#).unwrap(), r#"{"running":[]}"#);
        assert!(run(jobs, r#"{"running":[{"id":"j1","key":"k","startedAt":"5"}]}"#).is_none());
    }
}
