//! JSH-06, kesherd's side: what the app says about the plugins it hands over (the app side is
//! `packages/core/src/kesherd-plugins.ts`). One JSON command in, one answer out; `port/connectors_plugins.rs` carries
//! them. This is
//! where the earlier parts meet: every start passes [`gate`], [`Permit::before_start`] and the sandbox, every call
//! [`Permit::before_call`].
//!
//! A plugin that registers model providers is handed back to the app: their streams need a channel a command and its
//! answer do not give.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::json::Value;
use crate::plugins::host::{PluginProcesses, PluginSpec};
use crate::plugins::permits::{gate, read_manifest, Approval, Gate, Permit};
use crate::plugins::sandbox::{sandboxed_launch, NodeSetup, OsSandbox};

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn approval(v: &Value) -> Option<Approval> {
    let Some(Value::Arr(permissions)) = v.get("permissions") else { return None };
    let permissions = permissions.iter().filter_map(Value::as_str).map(str::to_string).collect();
    Some(Approval { fingerprint: v.get("fingerprint")?.as_str()?.to_string(), permissions })
}

/// The plugins kesherd runs for the app.
pub struct PluginLink {
    host: PluginProcesses,
    setup: NodeSetup,
    os: OsSandbox,
    env: Vec<(String, String)>,
    permits: Mutex<HashMap<String, Permit>>,
    /// The tool names of each started plugin.
    tools: Mutex<HashMap<String, Vec<String>>>,
    calls: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// Counts the `stopAll`s: a start that was on its way then does not leave its plugin running.
    stops: AtomicU64,
    /// The same for the `stop` of one plugin, by id.
    stopped: Mutex<HashMap<String, u64>>,
}

impl PluginLink {
    /// Nothing runs until the app says so.
    pub fn new(host: PluginProcesses, setup: NodeSetup, os: OsSandbox, env: Vec<(String, String)>) -> Self {
        Self { host, setup, os, env, permits: Mutex::default(), tools: Mutex::default(), calls: Mutex::default(), stops: AtomicU64::new(0), stopped: Mutex::default() }
    }

    /// The ids of the plugins that run.
    pub fn running(&self) -> Vec<String> {
        self.host.running()
    }

    /// - `{"op":"approve","dir"}`: the fingerprint and permissions to keep when the user turns a plugin on.
    /// - `{"op":"start","id","dir","dataDir","settings","approval"}`: `tools` and `categories`, or `app` true when the
    ///   app has to run it itself.
    /// - `{"op":"call","id","callId","name","input"}`, `{"op":"cancel","callId"}`: a tool's `value`.
    /// - `{"op":"stop","id"}`, `{"op":"stopAll"}`.
    ///
    /// A refusal is `{"ok":false,"error"}`. A call waits for its answer, so calls come on their own threads.
    ///
    /// # Errors
    /// Not one of these.
    pub fn handle(&self, command: &str) -> Result<String, &'static str> {
        const BAD: &str = "not a plugin command";
        let command = Value::parse(command).ok_or(BAD)?;
        let need = |key| Some(text(&command, key)).filter(|v| !v.is_empty()).ok_or(BAD);
        let answer = match need("op")? {
            "approve" => self.approve(&PathBuf::from(need("dir")?)),
            "start" => {
                let spec = PluginSpec {
                    id: need("id")?.to_string(),
                    dir: need("dir")?.into(),
                    main: String::new(),
                    data_dir: need("dataDir")?.into(),
                    settings: command.get("settings").cloned().unwrap_or_else(|| Value::Obj(vec![])),
                    permissions: Vec::new(),
                    node_sandbox: false,
                };
                self.start(spec, command.get("approval").and_then(approval).as_ref())
            }
            "call" => self.call(need("id")?, need("callId")?, need("name")?, command.get("input").unwrap_or(&Value::Null)),
            "cancel" => {
                if let Some(cancel) = lock(&self.calls).get(need("callId")?) {
                    cancel.store(true, Ordering::Relaxed);
                }
                Ok(Vec::new())
            }
            "stop" => {
                let id = need("id")?;
                *lock(&self.stopped).entry(id.to_string()).or_default() += 1;
                self.stop(id);
                Ok(Vec::new())
            }
            "stopAll" => {
                self.stops.fetch_add(1, Ordering::SeqCst);
                let ids: Vec<String> = lock(&self.permits).keys().cloned().collect();
                ids.iter().for_each(|id| self.stop(id));
                self.host.stop_all();
                Ok(Vec::new())
            }
            _ => return Err(BAD),
        };
        let members = match answer {
            Ok(members) => [vec![("ok", Value::Bool(true))], members].concat(),
            Err(why) => vec![("ok", Value::Bool(false)), ("error", Value::Str(why))],
        };
        Ok(object(members).write())
    }

    fn approve(&self, dir: &std::path::Path) -> Result<Vec<(&'static str, Value)>, String> {
        let manifest = read_manifest(dir)?.ok_or("That folder has no kesher-plugin.json.")?;
        let approval = Approval::of(dir, &manifest)?;
        Ok(vec![
            ("fingerprint", Value::Str(approval.fingerprint)),
            ("permissions", Value::Arr(approval.permissions.into_iter().map(Value::Str).collect())),
        ])
    }

    fn start(&self, mut spec: PluginSpec, approved: Option<&Approval>) -> Result<Vec<(&'static str, Value)>, String> {
        // A start replaces what runs under this id: an app that restarted no longer knows of it, and a refusal below must
        // not leave it running.
        self.stop(&spec.id);
        let stops = || (self.stops.load(Ordering::SeqCst), lock(&self.stopped).get(&spec.id).copied());
        let before = stops();
        let manifest = read_manifest(&spec.dir)?.ok_or("That folder has no kesher-plugin.json.")?;
        if text(&manifest, "id") != spec.id {
            return Err(format!("The folder holds another plugin than \"{}\".", spec.id));
        }
        let nothing = || Ok(vec![("tools", Value::Arr(vec![])), ("categories", Value::Arr(vec![]))]);
        // The app sends only plugins that are on, and has already refused a taken id.
        spec.main = match gate(&manifest, &spec.dir, Some(true), &mut HashSet::new())? {
            Gate::Run(main) => main,
            Gate::Off | Gate::Mod => return nothing(),
        };
        let mut permit = Permit::before_start(&manifest, &spec.dir, approved)?;
        spec.permissions = permit.permissions().to_vec();
        std::fs::create_dir_all(&spec.data_dir).map_err(|e| format!("The plugin's data folder could not be made: {e}"))?;
        let start = sandboxed_launch(&self.setup, &spec, &self.env, &self.os)?;
        let parts = self.host.start(&spec.id, &start.launch)?;
        let checked = {
            let mut tools = lock(&self.tools);
            let mut taken: HashSet<String> = tools.iter().filter(|(id, _)| **id != spec.id).flat_map(|(_, t)| t.clone()).collect();
            let checked = permit.registered(&parts, &mut taken);
            if checked.is_ok() && parts.factories.is_empty() {
                tools.insert(spec.id.clone(), parts.tools.iter().map(|t| text(t, "name").to_string()).collect());
            }
            checked
        };
        if checked.is_err() || !parts.factories.is_empty() {
            self.stop(&spec.id);
            return checked.map(|()| vec![("app", Value::Bool(true))]);
        }
        {
            let mut permits = lock(&self.permits);
            if stops() == before {
                permits.insert(spec.id.clone(), permit);
            } else {
                drop(permits);
                self.stop(&spec.id);
                return Err("The plugin was stopped while it started.".to_string());
            }
        }
        Ok(vec![("tools", Value::Arr(parts.tools)), ("categories", Value::Arr(parts.categories)), ("files", Value::Bool(start.files_closed))])
    }

    fn call(&self, id: &str, call_id: &str, name: &str, input: &Value) -> Result<Vec<(&'static str, Value)>, String> {
        let message = vec![("t".to_string(), Value::text("tool")), ("name".to_string(), Value::text(name)), ("input".to_string(), input.clone())];
        let checked = match lock(&self.permits).get_mut(id) {
            Some(permit) => permit.before_call(&message, None),
            None => return Err(format!("The plugin {id} is not running.")),
        };
        if let Err(why) = checked {
            // Its files are no longer the approved ones: it does not keep running.
            if why.contains("changed") {
                self.stop(id);
            }
            return Err(why);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        lock(&self.calls).insert(call_id.to_string(), cancel.clone());
        let value = self.host.call(id, message, &cancel, &mut |_| ());
        lock(&self.calls).remove(call_id);
        Ok(vec![("value", value?)])
    }

    fn stop(&self, id: &str) {
        lock(&self.permits).remove(id);
        lock(&self.tools).remove(id);
        self.host.stop(id);
    }
}
