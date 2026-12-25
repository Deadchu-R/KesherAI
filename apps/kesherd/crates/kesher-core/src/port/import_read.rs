//! `POST /api/import/read` (K51, part): the slides of a PowerPoint or the first sheet of a workbook brought in through
//! `POST /api/import` (packages/core/src/routes/imports.ts). The app saves the upload (too big for a request body) in
//! `import-tmp` of its data folder, names it, and removes it after. The app shapes the slides and cells and writes the
//! deck or sheet. Word, PDF and damaged files stay the app's.

use std::io::Read;

use crate::agent::documents::{pptx_slides, xlsx_sheets};
use crate::api::{Host, Json, Request, Response};
use crate::store_files::is_id;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/import/read", handle: |req, host| read(req, host).unwrap_or_else(Response::declined) }];

/// The largest upload `/api/import` takes.
const MAX_FILE: u64 = 30 * 1024 * 1024;
/// `MAX_ROWS` of packages/shared/src/sheet.ts.
const MAX_ROWS: usize = 2000;

fn read(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let id = body.get("id")?.as_str()?;
    if !is_id(id, 64) {
        return None;
    }
    let mut data = Vec::new();
    std::fs::File::open(host.data_dir()?.join("import-tmp").join(id)).ok()?.take(MAX_FILE + 1).read_to_end(&mut data).ok()?;
    if data.len() as u64 > MAX_FILE {
        return None;
    }
    let texts = |list: Vec<String>| Json::Arr(list.into_iter().map(Json::text).collect());
    let answer = match body.get("kind")?.as_str()? {
        "pptx" => ("slides", texts(pptx_slides(&data).ok()?)),
        // A book without a sheet is refused by the app, in its own words.
        "xlsx" => ("rows", Json::Arr(xlsx_sheets(&data, MAX_ROWS).ok()?.into_iter().next()?.rows.into_iter().map(texts).collect())),
        _ => return None,
    };
    Some(Response::ok(&Json::Obj(vec![(answer.0.into(), answer.1)])))
}
