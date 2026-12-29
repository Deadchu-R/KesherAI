//! `child-env.ts` (KS-12): the environment a program that comes from others gets: only what it needs to run, never
//! KesherAI's own keys. Nothing calls it yet.

/// Names a program needs to find itself, its runtime and the usual folders; compared without ASCII case.
const KEEP: &str = "PATH PATHEXT SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC TEMP TMP TMPDIR HOME USERPROFILE HOMEDRIVE HOMEPATH APPDATA \
    LOCALAPPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) COMMONPROGRAMFILES NUMBER_OF_PROCESSORS PROCESSOR_ARCHITECTURE OS LANG \
    LANGUAGE LC_ALL LC_CTYPE TZ TERM SHELL USER LOGNAME XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME";

fn kept(name: &str) -> bool {
    KEEP.split_ascii_whitespace().any(|k| k.eq_ignore_ascii_case(name))
}

/// The allowed names of `from`, in its order, then `extra` (the package's own settings), which wins.
pub fn child_env(from: &[(String, String)], extra: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = from.iter().filter(|(k, _)| kept(k)).cloned().collect();
    for (name, value) in extra {
        match out.iter_mut().find(|(k, _)| k == name) {
            Some(entry) => entry.1.clone_from(value),
            None => out.push((name.clone(), value.clone())),
        }
    }
    out
}

/// The command to run for a package's `node`: inside the desktop app, `app_binary` (its own) as Node.
pub fn built_in_node(command: &str, env: &mut Vec<(String, String)>, app_binary: Option<&str>) -> String {
    let Some(binary) = app_binary.filter(|_| command == "node") else { return command.to_string() };
    env.retain(|(k, _)| k != "ELECTRON_RUN_AS_NODE");
    env.push(("ELECTRON_RUN_AS_NODE".into(), "1".into()));
    binary.to_string()
}
