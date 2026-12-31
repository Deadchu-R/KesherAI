//! The words of `godot_status`, `godot_connect` and `godot_capture` (packages/core/src/godot-tools.ts): the answer
//! texts and the argument checks. The link, the socket upgrade, the editor start and the routes stay with the app;
//! the bridge calls go behind [`GodotWordsBridge`], so a test uses a fake and no real editor or network. Change it
//! together with the TypeScript.

use std::path::PathBuf;

use super::godot::{cut, Editor, GodotRun};

/// The editor the link reports, or nothing when no editor is connected.
#[derive(Debug, Clone, PartialEq)]
pub struct ConnectedEditor {
    /// The project folder.
    pub project: String,
    /// The engine version, e.g. `4.3`.
    pub engine: String,
    /// The .NET build.
    pub csharp: bool,
    /// The project file, when the link knows it.
    pub project_file: Option<String>,
}

/// What `godot_status` reads from the link.
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    /// Whether an editor is connected.
    pub connected: bool,
    /// The connected editor, when there is one.
    pub editor: Option<ConnectedEditor>,
}

/// The bridge calls the three tools make: the link's status, the editors found here, and the addon.
pub trait GodotWordsBridge {
    /// The link's status.
    fn status(&self) -> Status;
    /// The Godot editors found on this computer.
    fn find_godot(&self) -> Vec<Editor>;
    /// Adds the addon to a project and turns it on in `project.godot`.
    fn connect_project(&self, dir: &str) -> Result<(), String>;
    /// Whether a file exists.
    fn exists(&self, path: &str) -> bool;
}

/// The answer of a tool run: the text, and whether it is an error.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolAnswer {
    /// The text the agent reads.
    pub output: String,
    /// Whether the run failed.
    pub is_error: bool,
}

impl ToolAnswer {
    /// A plain answer.
    pub fn ok(output: String) -> Self {
        Self { output, is_error: false }
    }
    /// An error answer.
    pub fn err(output: String) -> Self {
        Self { output, is_error: true }
    }
}

/// The answer of `godot_status`: the connected editor, or the missing one, then the editors here.
pub fn godot_status(bridge: &dyn GodotWordsBridge) -> ToolAnswer {
    let st = bridge.status();
    let found = bridge.find_godot();
    let first = if st.connected {
        if let Some(ed) = &st.editor {
            let mut line = format!("Connected: {} · Godot {}", ed.project, ed.engine);
            if ed.csharp {
                line.push_str(" · C#");
            }
            if let Some(file) = &ed.project_file {
                line.push_str(&format!(" · {file}"));
            }
            line
        } else {
            "No Godot editor is connected.".to_string()
        }
    } else {
        "No Godot editor is connected.".to_string()
    };
    let editors = if found.is_empty() {
        "none found".to_string()
    } else {
        found
            .iter()
            .map(|g| {
                if g.csharp {
                    format!("{} (C#/.NET)", g.path.display())
                } else {
                    g.path.display().to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("; ")
    };
    ToolAnswer::ok(format!("{first}\nGodot editors here: {editors}"))
}

/// The answer of `godot_connect`: the addon in, then the editor to open it with.
pub fn godot_connect(bridge: &dyn GodotWordsBridge, project: &str, csharp: bool) -> ToolAnswer {
    let dir = strip_project_godot(project);
    if let Err(e) = bridge.connect_project(&dir) {
        return ToolAnswer::err(e);
    }
    let editors = bridge.find_godot();
    let ed = editors
        .iter()
        .find(|g| g.csharp == csharp)
        .or_else(|| editors.first());
    let Some(ed) = ed else {
        return ToolAnswer::ok(
            "The addon is in the project. No Godot editor was found here: tell the user to open the project in Godot (Godot 4.2 or newer)."
                .to_string(),
        );
    };
    if !bridge.exists(&ed.path.to_string_lossy()) {
        return ToolAnswer::ok("The addon is in the project; the Godot editor file is missing.".to_string());
    }
    ToolAnswer::ok(format!(
        "The addon is in the project and Godot {}{} is opening it. Wait a few seconds, then godot_status.",
        ed.version,
        if ed.csharp { " (.NET)" } else { "" }
    ))
}

/// The answer of `godot_capture`: the scene's picture, or why there is none.
pub fn godot_capture(
    bridge: &dyn GodotWordsBridge,
    project: &str,
    scene: &str,
    capture: &dyn Fn(&str, &str, &str) -> Result<Capture, String>,
) -> ToolAnswer {
    let Some(exe) = bridge.find_godot().into_iter().find(|g| !g.csharp) else {
        return ToolAnswer::err("No Godot 4 editor was found here.".to_string());
    };
    let dir = strip_project_godot(project);
    match capture(&exe.path.to_string_lossy(), &dir, scene) {
        Err(e) => ToolAnswer::err(e),
        Ok(c) if !c.png => ToolAnswer::err(cut(&format!("Godot wrote no picture.\n{}", format_godot_run(&c.run)))),
        Ok(c) => {
            let rest = if c.ok { String::new() } else { format!("\n{}", format_godot_run(&c.run)) };
            ToolAnswer::ok(format!("The scene's picture is shown to the user.{rest}"))
        }
    }
}

/// What a capture reports: whether Godot wrote a picture, whether the run succeeded, and the run.
#[derive(Debug, Clone, PartialEq)]
pub struct Capture {
    /// Whether Godot wrote a picture.
    pub png: bool,
    /// Whether the run succeeded.
    pub ok: bool,
    /// The run behind it.
    pub run: GodotRun,
}

/// The text for the agent: the errors as `res://a.gd:12: message`, else the output's end.
pub fn format_godot_run(run: &GodotRun) -> String {
    if run.timed_out {
        return format!("Godot did not finish in time (stopped).\n{}", tail(&run.output, 1500));
    }
    if !run.errors.is_empty() {
        return run
            .errors
            .iter()
            .take(30)
            .map(|e| {
                if e.file.is_empty() {
                    e.message.clone()
                } else if e.line > 0.0 {
                    format!("{}:{}: {}", e.file, e.line as u64, e.message)
                } else {
                    format!("{}: {}", e.file, e.message)
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
    }
    if run.ok {
        format!("OK\n{}", tail(&run.output, 1500))
    } else {
        format!("Exit {}\n{}", run.code, tail(&run.output, 1500))
    }
}

/// The last `n` characters of a text.
fn tail(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    s.chars().skip(s.chars().count() - n).collect()
}

/// A project path with a trailing `project.godot` (either separator, any case) taken off.
fn strip_project_godot(project: &str) -> String {
    let low = project.to_ascii_lowercase();
    for sep in ['/', '\\'] {
        let suffix = format!("{sep}project.godot");
        if low.ends_with(&suffix) {
            return project[..project.len() - suffix.len()].to_string();
        }
    }
    project.to_string()
}

/// The preview of `godot_connect`: what the run will do.
pub fn godot_connect_preview(project: &str) -> String {
    format!("Add the KesherAI Bridge addon to {project} and open it in Godot.")
}

/// The preview of `godot_capture`: what the run will do.
pub fn godot_capture_preview(project: &str, scene: &str) -> String {
    format!("Draw {scene} once in {project} (a Godot window opens briefly).")
}

/// The `godot_status` spec: name, description and input schema.
pub fn godot_status_spec() -> (&'static str, &'static str, &'static str) {
    (
        "godot_status",
        "Whether a Godot editor is connected to KesherAI (project, Godot version, C# or not), and the Godot editors installed here.",
        r#"{"type":"object","properties":{}}"#,
    )
}

/// The `godot_connect` spec: name, description and input schema.
pub fn godot_connect_spec() -> (&'static str, &'static str, &'static str) {
    (
        "godot_connect",
        "Connect a Godot project: add KesherAI's addon (addons/kesher_bridge, turned on in project.godot; the project works the same without it) and open the project in the Godot editor. Use a folder with project.godot; with csharp true, the .NET editor is used.",
        r#"{"type":"object","properties":{"project":{"type":"string","description":"The project folder (with project.godot)."},"csharp":{"type":"boolean"}},"required":["project"]}"#,
    )
}

/// The `godot_capture` spec: name, description and input schema.
pub fn godot_capture_spec() -> (&'static str, &'static str, &'static str) {
    (
        "godot_capture",
        "A picture of a scene (res://….tscn) with NO editor open: Godot draws it in a window for a moment and quits. Use godot_screenshot instead when the editor is connected. The picture is shown in the chat (also on the phone).",
        r#"{"type":"object","properties":{"project":{"type":"string"},"scene":{"type":"string","description":"res://….tscn"}},"required":["project","scene"]}"#,
    )
}

/// The path of an editor, for the answer texts.
pub fn editor_path(ed: &Editor) -> PathBuf {
    ed.path.clone()
}
