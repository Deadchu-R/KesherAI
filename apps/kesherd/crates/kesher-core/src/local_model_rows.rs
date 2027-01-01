//! The rows of `GET /api/models/local` (`core/routes/models.ts`): the models KesherAI downloaded and those found in the
//! added folders, each with its speed estimate and measured speed, and split models joined. The file lists, the
//! hardware, the mixture-of-experts fraction and the measured speeds are the host's to give. The route is not built.

use crate::estimate_performance::{estimate_performance, Hardware};
use crate::json::Value;
use crate::model_file_rules::{join_split_models, ModelRow};

/// A file in KesherAI's own models folder.
#[derive(Debug, Clone)]
pub struct OwnModel {
    pub path: String,
    /// The path under the models folder.
    pub name: String,
    pub size: u64,
    /// `activeFractionOf` the file.
    pub active_fraction: Option<f64>,
    /// `speeds.get` of the file's name: tokens per second and how many answers.
    pub measured: Option<(f64, f64)>,
}

/// A model found in an added folder.
#[derive(Debug, Clone)]
pub struct FolderModel {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub source: String,
    /// `format === "gguf"`.
    pub gguf: bool,
    /// Read for `gguf` files only.
    pub active_fraction: Option<f64>,
    pub measured: Option<(f64, f64)>,
}

struct Row {
    file: ModelRow,
    source: String,
    gguf: bool,
    active_fraction: Option<f64>,
    measured: Option<(f64, f64)>,
}

/// The answer: one object per model, in the TypeScript's key order.
pub fn local_model_rows(own: &[OwnModel], found: &[FolderModel], hardware: &Hardware) -> Value {
    let row = |path: &str, name: &str, size: u64| ModelRow { path: path.into(), name: name.into(), size, parts: None };
    let rows: Vec<Row> = own
        .iter()
        .map(|m| Row {
            file: row(&m.path, &m.name, m.size),
            source: "KesherAI".into(),
            gguf: m.path.to_lowercase().ends_with(".gguf"),
            active_fraction: m.active_fraction,
            measured: m.measured,
        })
        .chain(found.iter().map(|m| Row {
            file: row(&m.path, &m.name, m.size),
            source: m.source.clone(),
            gguf: m.gguf,
            active_fraction: m.active_fraction.filter(|_| m.gguf),
            measured: m.measured,
        }))
        .collect();
    let joined = join_split_models(rows.iter().map(|r| r.file.clone()).collect());
    // A file that is not a part passes through `join_split_models` in order, so those are taken one by one.
    let mut whole = rows.iter().filter(|r| !is_part(&r.file.path));
    let answer = joined.into_iter().map(|shown| {
        let original = match shown.parts {
            None => whole.next(),
            // The TypeScript shows the last first part listed, or else the first part listed of any number.
            Some(_) if is_first_part(&shown.path) => rows.iter().rfind(|r| r.file.path == shown.path),
            Some(_) => rows.iter().find(|r| r.file.path == shown.path),
        }
        .expect("a joined row comes from a file");
        object(original, &shown, hardware)
    });
    Value::Arr(answer.collect())
}

/// `/-\d{5}-of-\d{5}\.gguf$/i`.
fn is_part(path: &str) -> bool {
    let bytes = path.as_bytes();
    let Some(tail) = bytes.len().checked_sub("-00001-of-00001.gguf".len()).map(|at| &bytes[at..]) else { return false };
    let digits = |from: usize| tail[from..from + 5].iter().all(u8::is_ascii_digit);
    tail[0] == b'-' && digits(1) && tail[6..10].eq_ignore_ascii_case(b"-of-") && digits(10) && tail[15..].eq_ignore_ascii_case(b".gguf")
}

fn is_first_part(path: &str) -> bool {
    is_part(path) && path[path.len() - "00001-of-00001.gguf".len()..].starts_with("00001")
}

fn object(original: &Row, shown: &ModelRow, hardware: &Hardware) -> Value {
    // A split model's estimate is for all its parts together, without the fraction.
    let fraction = match shown.parts {
        Some(_) => None,
        None => original.active_fraction.filter(|f| *f != 0.0 && !f.is_nan()),
    };
    let size = shown.size as f64;
    let mut members = vec![
        ("path".to_string(), Value::text(shown.path.as_str())),
        ("name".to_string(), Value::text(shown.name.as_str())),
        ("size".to_string(), Value::number(size)),
        ("source".to_string(), Value::text(original.source.as_str())),
        ("gguf".to_string(), Value::Bool(original.gguf)),
        ("estimate".to_string(), estimate_performance(size, hardware, fraction).to_value()),
    ];
    if let Some((tps, n)) = original.measured {
        members.push(("measured".into(), Value::Obj(vec![("tps".into(), Value::number(tps)), ("n".into(), Value::number(n))])));
    }
    if let Some((have, of)) = shown.parts {
        members.push(("parts".into(), Value::Obj(vec![("have".into(), Value::number(have as f64)), ("of".into(), Value::number(f64::from(of)))])));
    }
    Value::Obj(members)
}
