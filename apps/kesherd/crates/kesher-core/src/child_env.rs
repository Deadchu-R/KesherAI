//! The environment a program that comes from others (plugins, extensions, their hooks and MCP servers) gets: only what
//! it needs to run, never KesherAI's own keys. Port of `packages/core/src/child-env.ts`; nothing calls it yet.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

/// Names a program needs to find itself, its runtime and the usual folders (the TypeScript `KEEP`, flag `i`).
const KEEP: &str = r"^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|COMMONPROGRAMFILES|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|LANG|LANGUAGE|LC_ALL|LC_CTYPE|TZ|TERM|SHELL|USER|LOGNAME|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_CACHE_HOME)$";

fn keep() -> &'static RegexMatcher {
    static CELL: OnceLock<RegexMatcher> = OnceLock::new();
    CELL.get_or_init(|| kesher_base::js::pattern(KEEP, true))
}

/// Whether a name may pass. A JavaScript `i` pattern without `u` folds ASCII only, so a name with other characters
/// (the long s, the Kelvin sign) never matches there; Rust's folding would, so those are refused first.
fn allowed(name: &str) -> bool {
    name.is_ascii() && keep().is_match(name.as_bytes()).unwrap_or(false)
}

/// Sets `k` to `v`, in place when the name is there, at the end otherwise (like assigning to an object key).
fn put(out: &mut Vec<(String, String)>, k: &str, v: &str) {
    match out.iter_mut().find(|(name, _)| name == k) {
        Some(slot) => slot.1 = v.to_string(),
        None => out.push((k.to_string(), v.to_string())),
    }
}

/// The part of an environment a third-party program may see: the allowed names of `from`, then `extra` on top (a name
/// that is in both keeps its place and takes the value of `extra`; new names follow in order).
pub fn child_env(from: &[(String, String)], extra: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for (k, v) in from.iter().filter(|(k, _)| allowed(k)) {
        put(&mut out, k, v);
    }
    for (k, v) in extra {
        put(&mut out, k, v);
    }
    out
}

/// How to start a Node program: inside the Electron app (`electron_exe` is its binary) the app itself with
/// `ELECTRON_RUN_AS_NODE=1` set in `env`; elsewhere the command as asked.
pub fn built_in_node(command: &str, env: &mut Vec<(String, String)>, electron_exe: Option<&str>) -> String {
    let Some(exe) = electron_exe.filter(|_| command == "node") else { return command.to_string() };
    put(env, "ELECTRON_RUN_AS_NODE", "1");
    exe.to_string()
}
