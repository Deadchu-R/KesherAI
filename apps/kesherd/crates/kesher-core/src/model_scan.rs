//! The run `model-scan` (design D5): the model files in the folders the app names, as `scanFolder` of
//! packages/core/src/model-scan.ts finds them ([`crate::engines::gguf`]). Reads names, sizes and Ollama's manifests.

use std::path::PathBuf;

use crate::engines::gguf::{scan_folder, ModelFolder, ModelFormat, DEFAULT_MODEL_DEPTH};
use crate::json::Value;
use crate::runs::{Control, Progress};

/// The most folders of one scan.
const MAX_FOLDERS: usize = 256;
/// The most models of one answer; more fails the run, and the app scans itself.
const MAX_MODELS: usize = 20_000;

/// The folders of a request: `[{"folder": <full path>, "source": …}]`.
pub fn parse_folders(body: &Value) -> Result<Vec<ModelFolder>, &'static str> {
    const BAD: &str = "folders is a list of {folder, source}, each folder a full path";
    let Some(Value::Arr(items)) = body.get("folders") else { return Err(BAD) };
    if items.len() > MAX_FOLDERS {
        return Err("too many folders");
    }
    items
        .iter()
        .map(|item| {
            let folder = PathBuf::from(item.get("folder").and_then(Value::as_str).ok_or(BAD)?);
            let source = item.get("source").and_then(Value::as_str).ok_or(BAD)?.to_string();
            folder.is_absolute().then_some(ModelFolder { folder, source }).ok_or(BAD)
        })
        .collect()
}

/// The models of every folder, in the folders' order; `None` for too many, a path that is not UTF-8, or a cancel.
/// Progress counts the named folders done and the bytes of their models; a cancel is seen between folders.
pub fn scan(folders: &[ModelFolder], control: &Control) -> Option<Value> {
    let mut out = Vec::new();
    let mut bytes = 0;
    for (done, folder) in folders.iter().enumerate() {
        if control.cancelled() {
            return None;
        }
        control.progress(Progress { folders: done as u64, bytes, step: "" });
        for model in scan_folder(folder, DEFAULT_MODEL_DEPTH) {
            if out.len() >= MAX_MODELS {
                return None;
            }
            bytes += model.size;
            let format = match model.format {
                ModelFormat::Gguf => "gguf",
                ModelFormat::Safetensors => "safetensors",
                ModelFormat::Other => "other",
            };
            out.push(Value::Obj(vec![
                ("path".into(), Value::text(model.path.to_str()?)),
                ("name".into(), Value::text(model.name)),
                ("size".into(), Value::number(model.size as f64)),
                ("source".into(), Value::text(model.source)),
                ("folder".into(), Value::text(model.folder.to_str()?)),
                ("format".into(), Value::text(format)),
            ]));
        }
    }
    Some(Value::Arr(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_are_full_paths_with_a_source() {
        let here = Value::text(std::env::temp_dir().to_str().unwrap()).write();
        let parsed = |folders: String| parse_folders(&Value::parse(&format!(r#"{{"folders":{folders}}}"#)).unwrap()).map(|f| f.len());
        assert_eq!(parsed(format!(r#"[{{"folder":{here},"source":"Folder"}}]"#)), Ok(1));
        for bad in [r#"[{"folder":"models","source":"Folder"}]"#.to_string(), format!(r#"[{{"folder":{here}}}]"#), "{}".to_string()] {
            assert!(parsed(bad.clone()).is_err(), "{bad}");
        }
    }
}
