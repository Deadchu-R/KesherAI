use kesher_base::json::Value;
use kesher_core::sound_master_tool::{
    BusKind, FileInfo, Limit, MAX_BYTES, MasterApi, Pcm, PluginHost, Point, SoundMasterTool,
    Workspace, master_pcm, sound_master_tool, sound_master_tools,
};
use std::cell::RefCell;
use std::io;
use std::path::{Path, PathBuf};
use std::rc::Rc;

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).expect(name)
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array") };
    items
}

fn number(value: &Value) -> f64 {
    value.as_f64().expect("expected a number")
}

fn channels_value(channels: &[Vec<f32>]) -> Value {
    Value::Arr(channels.iter().map(|channel| {
        Value::Arr(channel.iter().map(|&sample| Value::number(f64::from(sample))).collect())
    }).collect())
}

fn pcm_value(pcm: &Pcm) -> Value {
    object([("rate", Value::number(pcm.rate)), ("channels", channels_value(&pcm.channels))])
}

fn point_value(point: &Point) -> Value {
    let mut fields = vec![("t".into(), Value::number(point.t)), ("v".into(), Value::number(point.v))];
    if point.ease {
        fields.push(("e".into(), Value::text("ease")));
    }
    Value::Obj(fields)
}

type Calls = Rc<RefCell<Vec<Value>>>;

struct FakeMaster(Calls);

impl MasterApi for FakeMaster {
    fn user_points(&self, list: Option<&Value>, kind: BusKind, rate: f64, len: usize) -> Vec<Point> {
        self.0.borrow_mut().push(Value::Arr(vec![
            Value::text("fromUser"), list.cloned().unwrap_or(Value::Null),
            Value::text(kind.as_str()), Value::number(rate), Value::number(len as f64),
        ]));
        let Some(Value::Arr(points)) = list else { return Vec::new() };
        points.iter().filter_map(|point| Some(Point {
            t: point.get("t")?.as_f64()?,
            v: point.get("v")?.as_f64()?,
            ease: point.get("ease") == Some(&Value::Bool(true)),
        })).collect()
    }

    fn mix(&self, mut base: Vec<Vec<f32>>, limit: Limit) -> Vec<Vec<f32>> {
        let mut options = vec![
            ("rate".into(), Value::number(limit.rate)),
            ("limiter".into(), Value::Bool(limit.limiter)),
        ];
        for (name, value) in [
            ("ceilingDb", limit.ceiling_db), ("releaseMs", limit.release_ms),
            ("width", limit.width), ("chorus", limit.chorus),
        ] {
            if let Some(value) = value {
                options.push((name.into(), Value::number(value)));
            }
        }
        let auto = limit.auto.iter().map(|(kind, points)| {
            (kind.as_str().into(), Value::Arr(points.iter().map(point_value).collect()))
        }).collect();
        options.push(("auto".into(), Value::Obj(auto)));
        self.0.borrow_mut().push(Value::Arr(vec![
            Value::text("mix"), channels_value(&base), Value::Obj(options),
        ]));
        base[0][0] = 0.25;
        base
    }
}

#[derive(Default)]
struct FakeWorkspace {
    writes: RefCell<Vec<(PathBuf, Value)>>,
    directory: RefCell<Option<PathBuf>>,
}

impl Workspace for FakeWorkspace {
    fn resolve(&self, workspace: &str, relative: &str) -> io::Result<PathBuf> {
        assert_eq!(workspace, "workspace");
        let relative = Path::new(relative);
        if relative.components().any(|part| !matches!(part, std::path::Component::Normal(_))) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(Path::new(workspace).join(relative))
    }

    fn stat(&self, path: &Path) -> io::Result<FileInfo> {
        let name = path.strip_prefix("workspace").unwrap();
        let size = match name.to_str().unwrap() {
            "large.wav" => MAX_BYTES + 1,
            "mono.wav" | "צליל.WAV" | "empty.wav" | "broken.wav" | "taken.wav" | "folder.wav" | ".wav" => 52,
            _ if self.writes.borrow().iter().any(|(written, _)| written == path) => 52,
            _ => return Err(io::ErrorKind::NotFound.into()),
        };
        Ok(FileInfo { size, is_file: name != Path::new("folder.wav") })
    }

    fn read_wav(&self, path: &Path) -> io::Result<Result<Pcm, String>> {
        let channels = match path.strip_prefix("workspace").unwrap().to_str().unwrap() {
            "צליל.WAV" => vec![vec![0.5, 0.0], vec![-0.5, 0.0]],
            "mono.wav" | ".wav" => vec![vec![0.5, 0.0]],
            "empty.wav" => vec![vec![]],
            "broken.wav" => return Ok(Err("not a WAV file".into())),
            _ => panic!("unexpected WAV read: {path:?}"),
        };
        Ok(Ok(Pcm { rate: 1000.0, channels }))
    }

    fn mkdir_all(&self, directory: &Path) -> io::Result<()> {
        self.directory.replace(Some(directory.into()));
        Ok(())
    }

    fn write_wav(&self, path: &Path, pcm: &Pcm) -> io::Result<()> {
        assert!(self.stat(path).is_err(), "overwriting {path:?}");
        assert_eq!(self.directory.take().as_deref(), path.parent());
        self.writes.borrow_mut().push((path.into(), pcm_value(pcm)));
        Ok(())
    }
}

struct FakePlugins<'a> {
    paths: &'a [Value],
    lookups: RefCell<Vec<Value>>,
    calls: Calls,
}

impl PluginHost for FakePlugins<'_> {
    fn file_of(&self, id: &str, relative: &str) -> Option<PathBuf> {
        self.lookups.borrow_mut().push(Value::Arr(vec![Value::text(id), Value::text(relative)]));
        self.paths.contains(&Value::text(relative)).then(|| relative.into())
    }

    fn load_master(&self, mixer: &Path, automation: &Path) -> io::Result<Box<dyn MasterApi>> {
        assert_eq!(mixer, Path::new("ui/mixer.js"));
        assert_eq!(automation, Path::new("ui/automation.js"));
        self.calls.borrow_mut().push(Value::Arr(vec![Value::text("load")]));
        Ok(Box::new(FakeMaster(self.calls.clone())))
    }
}

const FIXTURES: &str = include_str!("fixtures/sound_master_tool.jsonl");

#[test]
fn matches_typescript() {
    let calls = Calls::default();
    let tool = sound_master_tool(|| {
        calls.borrow_mut().push(Value::Arr(vec![Value::text("load")]));
        Ok(Box::new(FakeMaster(calls.clone())))
    });
    let fs = FakeWorkspace::default();

    for (index, line) in FIXTURES.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let input = case.get("input").unwrap_or(&Value::Null);
        let kind = field(&case, "kind").as_str().unwrap();
        let expected = field(&case, "result");
        let actual = match kind {
            "pcm" => {
                let source = field(&case, "pcm");
                let pcm = Pcm {
                    rate: number(field(source, "rate")),
                    channels: array(field(source, "channels")).iter().map(|channel| {
                        array(channel).iter().map(|sample| number(sample) as f32).collect()
                    }).collect(),
                };
                let result = master_pcm(&FakeMaster(calls.clone()), &pcm, input);
                assert_eq!(pcm_value(&pcm).write(), source.write());
                match result {
                    Ok(result) => object([
                        ("pcm", pcm_value(&result.pcm)),
                        ("counts", Value::Obj(result.counts.iter().map(|(kind, count)| {
                            (kind.as_str().into(), Value::number(*count as f64))
                        }).collect())),
                        ("limiter", Value::Bool(result.limiter)),
                    ]),
                    Err(error) => object([("error", Value::text(error))]),
                }
            }
            "spec" => object([("risk", Value::text(SoundMasterTool::RISK)), ("spec", tool.spec())]),
            "preview" => Value::text(tool.preview(input)),
            "plugins" => {
                let plugins = FakePlugins {
                    paths: array(field(&case, "paths")),
                    lookups: RefCell::default(),
                    calls: calls.clone(),
                };
                let names = sound_master_tools(&plugins).iter().map(|tool| field(&tool.spec(), "name").clone()).collect();
                assert_eq!(Value::Arr(plugins.lookups.take()).write(), field(&case, "lookups").write());
                assert!(calls.borrow().is_empty(), "plugin loading must be lazy");
                Value::Arr(names)
            }
            "run" => {
                let workspace = (field(&case, "noWorkspace") == &Value::Bool(false)).then_some("workspace");
                let before = fs.writes.borrow().len();
                let result = tool.run(&fs, workspace, input).unwrap();
                let writes = fs.writes.borrow();
                if let Some(saved) = field(&case, "saved").as_str() {
                    let [(path, pcm)] = &writes[before..] else { panic!("expected one write to {saved}") };
                    assert_eq!(path, &Path::new("workspace").join(saved));
                    assert_eq!(pcm.write(), field(&case, "written").write());
                } else {
                    assert_eq!(writes.len(), before, "unexpected write for {input:?}");
                }
                result
            }
            _ => panic!("unknown fixture kind {kind}"),
        };
        assert_eq!(actual.write(), expected.write(), "fixture {} ({kind})", index + 1);
        if let Some(expected) = case.get("calls") {
            assert_eq!(Value::Arr(calls.take()).write(), expected.write(), "calls in fixture {}", index + 1);
        }
    }
}

#[test]
fn plugin_loader_is_lazy_and_large_wavs_are_rejected_before_reading() {
    let plugins = FakePlugins {
        paths: &[Value::text("ui/mixer.js"), Value::text("ui/automation.js")],
        lookups: RefCell::default(),
        calls: Calls::default(),
    };
    let fs = FakeWorkspace::default();
    let tools = sound_master_tools(&plugins);
    let large = object([("file", Value::text("large.wav"))]);
    assert_eq!(
        tools[0].run(&fs, Some("workspace"), &large).unwrap(),
        object([("output", Value::text("That file is too big to read here."))]),
    );
    assert!(plugins.calls.borrow().is_empty());
    let input = object([("file", Value::text("mono.wav")), ("releaseMs", Value::number(80.0))]);
    tools[0].run(&fs, Some("workspace"), &input).unwrap();
    assert_eq!(plugins.calls.borrow()[0], Value::Arr(vec![Value::text("load")]));
}
