use kesher_base::json::Value;
use kesher_core::ideas_audio::{AudioFiles, AudioMode, AudioPolicy, AudioStat, IdeaAudio, audio_until};
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};

const GOLDEN: &str = include_str!("fixtures/ideas_audio.jsonl");
const NOW: f64 = 1_700_000_000_000.0;
const KEPT: &str = "kept";
const SOURCE: &str = "source";

struct File {
    path: PathBuf,
    stat: AudioStat,
}

#[derive(Default)]
struct FakeFiles {
    files: Vec<File>,
    kept_exists: bool,
    rename_fails: bool,
    copy_fails: bool,
    removed: Vec<PathBuf>,
}

impl FakeFiles {
    fn insert(&mut self, path: PathBuf, is_file: bool, bytes: f64, mtime_ms: f64) {
        self.files.push(File { path, stat: AudioStat { is_file, bytes, mtime_ms } });
    }

    fn index(&self, path: &Path) -> io::Result<usize> {
        self.files.iter().position(|file| file.path == path).ok_or(io::ErrorKind::NotFound.into())
    }
}

impl AudioFiles for FakeFiles {
    fn create_dir_all(&mut self, dir: &Path) -> io::Result<()> {
        assert_eq!(dir, Path::new(KEPT));
        self.kept_exists = true;
        Ok(())
    }

    fn read_dir(&mut self, dir: &Path) -> io::Result<Vec<String>> {
        assert_eq!(dir, Path::new(KEPT));
        if !self.kept_exists {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(self
            .files
            .iter()
            .filter(|file| file.path.parent() == Some(dir))
            .map(|file| file.path.file_name().unwrap().to_str().unwrap().to_owned())
            .collect())
    }

    fn stat(&mut self, path: &Path) -> io::Result<AudioStat> {
        let stat = &self.files[self.index(path)?].stat;
        Ok(AudioStat { ..*stat })
    }

    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        assert_eq!(from.parent(), Some(Path::new(SOURCE)));
        assert_eq!(to.parent(), Some(Path::new(KEPT)));
        if self.rename_fails {
            return Err(io::ErrorKind::CrossesDevices.into());
        }
        let index = self.index(from)?;
        self.files[index].path = to.to_owned();
        Ok(())
    }

    fn copy_file(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        assert_eq!(from.parent(), Some(Path::new(SOURCE)));
        assert_eq!(to.parent(), Some(Path::new(KEPT)));
        if self.copy_fails {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let stat = self.stat(from)?;
        self.insert(to.to_owned(), stat.is_file, stat.bytes, stat.mtime_ms);
        Ok(())
    }

    fn remove_file(&mut self, dir: &Path, name: &OsStr) -> io::Result<()> {
        assert!(dir == Path::new(KEPT) || dir == Path::new(SOURCE));
        let path = dir.join(name);
        assert_eq!(path.parent(), Some(dir));
        assert_eq!(path.file_name(), Some(name));
        if let Ok(index) = self.index(&path) {
            self.files.remove(index);
        }
        self.removed.push(path);
        Ok(())
    }
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap()
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap()
}

fn number(value: &Value, key: &str) -> f64 {
    field(value, key).as_f64().unwrap()
}

fn array<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    let Value::Arr(items) = field(value, key) else { panic!("expected array at {key}") };
    items
}

fn policy(step: &Value) -> AudioPolicy {
    let policy = field(step, "policy");
    let mode = match string(policy, "mode") {
        "days" => AudioMode::Days,
        "forever" => AudioMode::Forever,
        "off" => AudioMode::Off,
        mode => panic!("unknown policy {mode}"),
    };
    AudioPolicy { mode, days: number(policy, "days"), cap_bytes: number(policy, "capBytes") }
}

fn kept_name(path: &Path) -> Value {
    assert_eq!(path.parent(), Some(Path::new(KEPT)));
    Value::Str(path.file_name().unwrap().to_str().unwrap().to_owned())
}

fn run_step(files: &mut FakeFiles, step: &Value) -> Value {
    let op = string(step, "op");
    if op == "adopt" {
        let source = Path::new(SOURCE).join(string(step, "name"));
        files.insert(source.clone(), true, number(step, "bytes"), NOW);
        return match IdeaAudio::new(KEPT, files, &|| NOW).adopt(string(step, "id"), &source) {
            Ok(path) => {
                assert!(files.index(&source).is_err());
                kept_name(&path)
            }
            Err(error) => {
                let index = files.index(&source).unwrap();
                files.files.remove(index);
                Value::Obj(vec![("error".into(), Value::Str(error.to_string()))])
            }
        };
    }

    let mut audio = IdeaAudio::new(KEPT, files, &|| NOW);
    match op {
        "find" => audio.find(string(step, "id")).map_or(Value::Null, |kept| {
            Value::Obj(vec![
                ("path".into(), kept_name(&kept.path)),
                ("bytes".into(), Value::number(kept.bytes)),
                ("t".into(), Value::number(kept.t)),
            ])
        }),
        "remove" => {
            audio.remove(string(step, "id")).unwrap();
            Value::Null
        }
        "cleanup" => {
            let sessions = array(step, "sessions").iter().map(|id| id.as_str().unwrap().to_owned()).collect();
            Value::Arr(audio.cleanup(&policy(step), &sessions).unwrap().into_iter().map(Value::Str).collect())
        }
        "until" => audio_until(&policy(step), number(step, "t")).map_or(Value::Null, Value::number),
        op => panic!("unknown operation {op}"),
    }
}

#[test]
fn matches_typescript() {
    for line in GOLDEN.lines() {
        let case = Value::parse(line).unwrap();
        let entries = array(&case, "entries");
        let mut files = FakeFiles { kept_exists: !entries.is_empty(), ..Default::default() };
        for entry in entries {
            files.insert(
                Path::new(KEPT).join(string(entry, "name")),
                field(entry, "file") == &Value::Bool(true),
                number(entry, "bytes"),
                number(entry, "t"),
            );
        }
        let actual: Vec<_> = array(&case, "steps").iter().map(|step| run_step(&mut files, step)).collect();
        assert_eq!(actual, array(&case, "out"), "{}", string(&case, "name"));
    }
}

#[test]
fn fallback_copies_before_unlinking_and_only_unlinks_from_the_given_folders() {
    let mut files = FakeFiles {
        kept_exists: true,
        rename_fails: true,
        copy_fails: true,
        ..Default::default()
    };
    let source = Path::new(SOURCE).join("clip.ogg");
    let old = Path::new(KEPT).join("a.wav");
    let duplicate = Path::new(KEPT).join("a.webm");
    let target = Path::new(KEPT).join("a.ogg");
    files.insert(source.clone(), true, 42.0, NOW);
    files.insert(old.clone(), true, 10.0, NOW);
    files.insert(duplicate.clone(), true, 10.0, NOW);

    let err = IdeaAudio::new(KEPT, &mut files, &|| NOW).adopt("a", &source).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
    assert_eq!(files.removed, [old.clone(), duplicate.clone()]);
    assert!(files.index(&source).is_ok());
    assert!(files.index(&target).is_err());

    files.copy_fails = false;
    let mut audio = IdeaAudio::new(KEPT, &mut files, &|| NOW);
    assert_eq!(audio.adopt("a", &source).unwrap(), target);
    assert_eq!(audio.find("a").unwrap().bytes, 42.0);
    assert_eq!(files.removed, [old, duplicate, source.clone()]);
    assert!(files.index(&source).is_err());
}

#[test]
fn fallback_does_not_unlink_a_normalized_alias_of_the_source() {
    let mut files = FakeFiles { rename_fails: true, ..Default::default() };
    let source = Path::new(SOURCE).join("clip.ogg");
    files.insert(source.clone(), true, 42.0, NOW);

    let err = IdeaAudio::new(KEPT, &mut files, &|| NOW).adopt("a", &source.join(".")).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
    assert!(files.index(&source).is_ok());
    assert!(files.removed.is_empty());
}
