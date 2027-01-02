//! What llama-server may be given. A flag that is not listed is refused, and so is a file outside the folders it may
//! come from. [`user`] is for arguments a setting or a request holds (the list of `LOAD_FLAGS` in
//! packages/shared/src/model-args.ts: change both together); [`check`] is the last look at everything a server is started
//! with, the engine's own arguments included ([`super::llama_server`]).

use std::path::{Component, Path, PathBuf};

use crate::engines::gguf::inside_any;

/// Where the files an argument names may come from. Nothing by default: every argument that names a file is refused.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Files {
    /// The model folders: a vision file or a draft model.
    pub models: Vec<PathBuf>,
    /// The folder the chat slots are saved in.
    pub slots: Option<PathBuf>,
}

/// Loading and sampling flags that take one value.
const VALUED: &[&str] = &[
    "-c", "--ctx-size", "-ngl", "--n-gpu-layers", "--gpu-layers", "-t", "--threads", "-tb", "--threads-batch", "-b",
    "--batch-size", "-ub", "--ubatch-size", "-ctk", "--cache-type-k", "-ctv", "--cache-type-v", "-fa", "--flash-attn",
    "-ncmoe", "--n-cpu-moe", "--moe-cache-mib", "-ot", "--override-tensor", "-sm", "--split-mode", "-ts", "--tensor-split",
    "-mg", "--main-gpu", "--temp", "--top-k", "--top-p", "--min-p", "--repeat-penalty", "--presence-penalty",
    "--frequency-penalty", "--seed", "-n", "--n-predict", "--rope-scaling", "--rope-freq-base", "--rope-freq-scale",
    "--yarn-orig-ctx", "--reasoning-budget", "--reasoning-format", "--spec-type", "--spec-draft-n-max", "--draft-max",
    "--draft-min",
];

/// Loading flags without a value.
const BARE: &[&str] = &["--no-mmap", "--mlock", "-nkvo", "--no-kv-offload", "--swa-full", "--no-context-shift", "--context-shift", "--no-warmup"];

/// Flags only the engine's own code adds.
const ENGINE_VALUED: &[&str] = &["-np", "--parallel", "--fit-ctx", "-fitt", "--fit-target", "--cache-reuse", "-cram", "--cache-ram", "-cms", "--checkpoint-min-step"];
const ENGINE_BARE: &[&str] = &["--jinja", "-kvu", "--kv-unified", "--no-kv-unified", "--cache-idle-slots", "--no-mmproj"];

/// A value as the app takes one.
fn value_ok(flag: &str, value: Option<&String>) -> Result<(), String> {
    let negative = |v: &str| v.len() > 1 && v.as_bytes()[1].is_ascii_digit();
    let Some(value) = value.filter(|v| !v.starts_with('-') || negative(v)) else { return Err(format!("{flag} needs a value.")) };
    if value.encode_utf16().count() > 200 || value.contains(['\r', '\n', '\0']) {
        return Err(format!("The value of {flag} is too long."));
    }
    Ok(())
}

fn refused(flag: &str) -> String {
    format!("{} is not one of the load or sampling settings KesherAI allows here.", flag.chars().take(40).collect::<String>())
}

/// Arguments from a setting or a request: loading and sampling only, nothing that names a file, a port, an address or a
/// key (`checkExtraArgs`, the same words).
pub fn user(args: &[String]) -> Result<(), String> {
    if args.len() > 40 {
        return Err("Too many arguments (at most 40).".into());
    }
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        if VALUED.contains(&flag.as_str()) {
            value_ok(flag, rest.next())?;
        } else if !BARE.contains(&flag.as_str()) {
            return Err(refused(flag));
        }
    }
    Ok(())
}

/// Inside a model folder, named in full and without a way back up.
pub(crate) fn in_folders(path: &str, folders: &[PathBuf]) -> bool {
    let file = Path::new(path);
    file.is_absolute() && file.components().all(|c| c != Component::ParentDir) && inside_any(file, folders)
}

/// A `.gguf` file [`in_folders`].
fn model_file(path: &str, folders: &[PathBuf]) -> bool {
    Path::new(path).extension().is_some_and(|e| e.eq_ignore_ascii_case("gguf")) && in_folders(path, folders)
}

/// Every argument a server is started with.
pub fn check(args: &[String], files: &Files) -> Result<(), String> {
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        let name = flag.as_str();
        if VALUED.contains(&name) || ENGINE_VALUED.contains(&name) {
            value_ok(flag, rest.next())?;
        } else if matches!(name, "--mmproj" | "-md" | "--model-draft") {
            if !rest.next().is_some_and(|path| model_file(path, &files.models)) {
                return Err(format!("{flag}: only a .gguf file in KesherAI's models folder or a folder you added."));
            }
        } else if name == "--slot-save-path" {
            if files.slots.is_none() || rest.next().map(PathBuf::from) != files.slots {
                return Err("--slot-save-path: only the engines folder's own slots.".into());
            }
        } else if !BARE.contains(&name) && !ENGINE_BARE.contains(&name) {
            return Err(refused(flag));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<String> {
        text.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn the_user_list_is_the_apps() {
        let source = include_str!("../../../../../../packages/shared/src/model-args.ts").replace('\r', "");
        let list = source.split("export const LOAD_FLAGS").nth(1).and_then(|l| l.split("\n];").next()).expect("LOAD_FLAGS");
        let (mut valued, mut bare) = (Vec::new(), Vec::new());
        for line in list.lines().filter(|l| l.contains("names: [")) {
            let names = line.split("names: [").nth(1).and_then(|l| l.split(']').next()).unwrap();
            let into = if line.contains("value: true") { &mut valued } else { &mut bare };
            into.extend(names.split(',').map(|n| n.trim().trim_matches('"').to_string()));
        }
        assert_eq!(valued, VALUED);
        assert_eq!(bare, BARE);
    }

    #[test]
    fn a_setting_names_no_file_port_address_or_key() {
        assert_eq!(user(&words("--temp 0.7 --no-mmap --seed -1")), Ok(()));
        for bad in ["--host 0.0.0.0", "--port 9", "--api-key k", "--api-key-file k", "--log-file x", "--mmproj /m/p.gguf", "-md /m/d.gguf", "--slot-save-path /x", "-m /x", "--path /x", "-hf a/b", "--model-url u", "--rpc a:1", "--grammar-file x", "--lora x", "--chat-template-file x", "--temp=1", "--jinja", "--temp", "--temp --top-k"] {
            assert!(user(&words(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_file_of_a_start_comes_from_its_folder() {
        let root = std::env::temp_dir().join("kesher-engine-args");
        let models = root.join("models");
        let files = Files { models: vec![models.clone()], slots: Some(root.join("engines").join("slots")) };
        let with = |flag: &str, path: PathBuf| check(&[flag.to_string(), path.to_string_lossy().into_owned()], &files);
        for flag in ["--mmproj", "-md", "--model-draft"] {
            assert_eq!(with(flag, models.join("p.gguf")), Ok(()), "{flag}");
            assert!(with(flag, models.join("p.txt")).is_err());
            assert!(with(flag, root.join("p.gguf")).is_err());
            assert!(with(flag, models.join("..").join("p.gguf")).is_err());
            assert!(check(&[flag.to_string(), "p.gguf".into()], &files).is_err());
            assert!(check(&[flag.to_string()], &files).is_err());
            assert!(check(&[flag.to_string(), models.join("p.gguf").to_string_lossy().into_owned()], &Files::default()).is_err());
        }
        assert_eq!(with("--slot-save-path", root.join("engines").join("slots")), Ok(()));
        assert!(with("--slot-save-path", root.clone()).is_err());
        assert!(check(&words("--slot-save-path"), &Files::default()).is_err());
        assert_eq!(check(&words("--jinja -np 2 --fit-ctx 32768 --fit-target 2048 --cache-type-k q8_0 --spec-type ngram-simple --cache-idle-slots"), &files), Ok(()));
        for bad in ["--host 0.0.0.0", "--port 1", "--api-key k", "--log-file x", "-m x", "--grammar-file x", "--jinja extra"] {
            assert!(check(&words(bad), &files).is_err(), "{bad}");
        }
    }
}
