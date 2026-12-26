//! `POST /v1/model-jobs`: the "Models per job" card (K136) from facts the app gathered. The body is
//! `{"facts": {...}, "models": [...], "router": {...}, "image": {"name", "sizeGb"}}`; the answer is
//! `{"jobs": [...], "plan": {"ids": [...], "totalGb": n}}`, as `routes/model-jobs.ts` makes it (it adds `freeGb`).
//! Nothing is read, written or started here: the picking is [`crate::engines::jobs`], and a tap on a job posts that
//! job's own setup route, so the download goes into the list kesherd already owns.

use crate::engines::jobs::{build_model_jobs, setup_all_plan};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/model-jobs", accept);

/// The largest request body.
const MAX_BODY: usize = 256 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| answer(body)),
        _ => error_json(400, "a Content-Length of at most 262144 bytes is required"),
    }
}

/// The jobs and the plan for a body, or the reason it is refused.
fn answer(body: &[u8]) -> (u16, String) {
    const BAD: &str = "the body is {facts, models, router, image: {name, sizeGb}}";
    let Some(Value::Obj(keys)) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body(BAD)) };
    let get = |k: &str| keys.iter().find(|(name, _)| name == k).map(|(_, v)| v);
    let (Some(facts @ Value::Obj(_)), Some(Value::Arr(models)), Some(router @ Value::Obj(_)), Some(image @ Value::Obj(_))) = (get("facts"), get("models"), get("router"), get("image")) else {
        return (400, error_body(BAD));
    };
    // The app chose the picture model for this card size already (`imagePickFor`), so the size is not looked at here.
    let (Some(name), Some(size)) = (image.get("name").and_then(Value::as_str), image.get("sizeGb").and_then(Value::as_f64)) else { return (400, error_body(BAD)) };
    let pick = (name.to_string(), size);
    let jobs = build_model_jobs(facts, models, router, &|_| pick.clone());
    let (list, total) = setup_all_plan(&jobs);
    let ids = list.iter().filter_map(|j| j.get("id").and_then(Value::as_str)).map(Value::text).collect();
    let plan = Value::Obj(vec![("ids".into(), Value::Arr(ids)), ("totalGb".into(), Value::number(total))]);
    (200, Value::Obj(vec![("jobs".into(), Value::Arr(jobs)), ("plan".into(), plan)]).write())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_body_without_its_parts_is_refused() {
        for bad in ["", "[]", "{}", r#"{"facts":{},"models":[],"router":{}}"#, r#"{"facts":{},"models":[],"router":{},"image":{"name":"x"}}"#] {
            assert_eq!(answer(bad.as_bytes()).0, 400, "{bad}");
        }
    }

    #[test]
    fn made_up_facts_give_the_rows_and_the_plan() {
        let body = r#"{"facts":{"active":{},"hebrew":false,"local":true,"chatFiles":[],"engineBusy":false,"engineInstalled":true,
            "image":{"fileMissing":false,"busy":false},"video":{"ready":true,"busy":false,"name":"V","sizeGb":7.2},
            "stt":{"ready":true,"busy":false,"possible":true,"label":"S","sizeGb":1},"tts":{"ready":true,"busy":false,"sizeGb":0.3},
            "hebrewTts":{"engine":"x","installed":true,"busy":false,"sizeGb":1},"embedding":{"ready":true,"busy":false,"name":"E","sizeGb":0.1},
            "translator":"main"},"models":[],"router":{"name":"R","sizeGb":1,"memoryGb":2},"image":{"name":"Small picture model","sizeGb":2.6}}"#;
        let (status, text) = answer(body.as_bytes());
        assert_eq!(status, 200, "{text}");
        let reply = Value::parse(&text).unwrap();
        let Some(Value::Arr(jobs)) = reply.get("jobs") else { panic!("jobs") };
        assert!(jobs.iter().any(|j| j.get("id").and_then(Value::as_str) == Some("router")));
        assert!(reply.get("plan").and_then(|p| p.get("ids")).is_some());
    }
}
