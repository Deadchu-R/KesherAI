# Godot 4.x editor automation for an AI…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# Godot 4.x Editor Automation for an AI Agent (KesherAI)

## 1. Executive Technical Findings: Godot 4.x CLI & Engine Internals

Automating Godot 4.x (4.4 through 4.7+) from a local-first AI agent requires separating **headless offline operations** (which run fast with zero GUI) from **live-editor operations** (which coordinate with an open GUI editor) and **visual rendering checks** (which cannot run under `--headless`).

### 1.1 Headless Project Creation & Bootstrapping
- **Minimal Project Creation:** Godot has no `--create-project` CLI flag. A valid Godot 4.x project is created on disk by writing a minimal `project.godot` file (`config_version=5` for Godot 4.x) plus a default environment/icon if desired, and immediately running an import pass:
  ```ini
  ; project.godot
  config_version=5

  [application]
  config/name="MyGame"
  config/features=PackedStringArray("4.6", "Forward Plus")
  ```
- **The `.godot/` Cache & `--import` Requirement:** Per the official Godot Command Line Tutorial and Open Red Software's CI guide, Godot stores global `class_name` mappings, UIDs, and imported asset metadata in `.godot/`. On a fresh project or clean git checkout, running a script or test runner before importing fails with `Parse Error: Could not find type "..." in the current scope`.
- **Exact Import Command:**
  ```bash
  godot --headless --path /path/to/project --import
  ```
  Per Godot 4.4–4.7 documentation, `--import` implicitly enables `--editor` and `--quit`: it starts the editor headless, waits for `EditorFileSystem` to finish importing all resources and populating `.godot/`, and exits cleanly with code `0`.

### 1.2 Key CLI Flags (`--editor`, `--headless`, `--script`, `--check-only`, `--quit-after`)
- `--headless`: Runs with `DisplayServerDummy` and `AudioServerDummy` (no window, no GPU context, no audio device). Works on Linux servers/containers without X11/Wayland and without popping distracting windows on a user's desktop.
- `--editor`: Launches the editor instead of running the project's main scene. Combined with `--headless`, it initializes `EditorInterface`, `EditorFileSystem`, and enabled `EditorPlugin`s without a GUI.
- `--script <path>` (or `-s <path>`): Runs a GDScript file extending `SceneTree` or `MainLoop` instead of the main scene. Any arguments after `--` are passed to `OS.get_cmdline_user_args()`.
- `--check-only`: Combined with `--script res://path/to/file.gd --headless`, parses and type-checks a GDScript file without executing `_initialize()` / `_init()`, printing `SCRIPT ERROR` lines to stderr and exiting non-zero on syntax/static-type errors.
- `--quit-after <frames>`: Forces the engine to exit after rendering/simulating N frames—critical to prevent hung agent subprocesses.

### 1.3 Capturing Errors & Diagnostics Deterministically
- **Stderr / Log Parsing:** Godot prints parse errors (`SCRIPT ERROR: Parse Error: ... at: res://foo.gd:42`), runtime errors (`ERROR: ...`), and push warnings (`WARNING: ...`) to stderr and to `user://logs/godot.log`. Note that some headless runners (including GUT when a path is missing) still exit with code `0` despite printing `SCRIPT ERROR` or `[GUT ERROR]`, so the agent **must** parse stdout/stderr for `SCRIPT ERROR:`, `ERROR:`, and `Parse Error:` rather than trusting exit code `0` alone.
- **Built-in GDScript LSP (WebSocket Port 6005):** When the Godot editor is running (`godot --editor` or `--headless --editor`), it exposes its native Language Server over WebSocket on port `6005` (changed from TCP `6008` in Godot 3, as documented in `oraios/serena#1446`), emitting real-time `textDocument/publishDiagnostics` notifications.
- **Custom `Logger` Class (Godot 4.5+):** Introduced in Godot 4.5 (`Logger` + `OS.add_logger()`), an autoload or `EditorPlugin` can subclass `Logger` and override `_log_error()` and `_log_message()` to stream structured JSON error objects (function, file, line, rationale, error_type, backtrace) directly over IPC to the agent.

### 1.4 Screenshots & Visual Verification (The `--headless` Trap)
- **Why `--headless` Cannot Take Screenshots:** As verified in Godot's rendering architecture and Open Red Software's benchmarks, `--headless` uses the dummy renderer (`RenderingServerDummy`). The root `Viewport` has no backing framebuffer: calling `root.get_texture().get_image()` returns an empty/null image, and `await RenderingServer.frame_post_draw` hangs forever.
- **Working Approaches:**
  1. **Virtual Display + Software/Hardware Renderer (Linux):** Run with `xvfb-run -a godot --path . --rendering-driver opengl3 -s res://tools/screenshot.gd -- res://main.tscn out.png` (uses Mesa `llvmpipe` when no GPU is present).
  2. **Built-in Movie Maker Mode:** `godot --path . --write-movie /tmp/frame.png --fixed-fps 30 --quit-after 2` renders deterministic fixed-timestep PNG frames (`frame00000000.png`, `frame00000001.png`) and exits automatically.
  3. **Live Editor / Running Game Viewport Capture:** Inside a running windowed game or editor plugin, `get_viewport().get_texture().get_image().save_png(...)` works natively on macOS, Windows, and desktop Linux.

---

## 2. Competitor & Ecosystem Analysis (Existing Godot MCP Servers)

An audit of the Godot MCP ecosystem (over 690 repositories on GitHub as of late 2026) reveals two distinct architectural camps—**CLI/Headless Subprocess Runners** vs. **In-Editor WebSocket/TCP Plugins**—plus hybrid servers that combine both.

### 2.1 Competitors & What Each Does

1. **`Coding-Solo/godot-mcp`** — https://github.com/Coding-Solo/godot-mcp
   - **Architecture:** Pure external Node.js/TypeScript MCP server (no editor plugin required). Spawns `godot --headless` with a single bundled GDScript dispatcher (`godot_operations.gd`) that accepts a JSON operation payload and mutates scenes via `PackedScene` / `ResourceSaver`. Launches the GUI editor (`godot --editor`) or runs the project (`godot --path ...`) as child processes and captures stdout/stderr.
   - **Strengths:** Zero project intrusion (no `addons/` files injected into user repos), works even when the editor is closed, clean git diffs.
   - **Weaknesses:** No live editor inspection, no `EditorUndoRedoManager` integration (overwriting an open `.tscn` on disk causes editor reload conflicts or data loss), no screenshots or runtime input injection. Notably, its outdated npm package (`0.1.1`) lacked the April 2026 PR #99 identifier-validation security fix.

2. **`tugcantopaloglu/godot-mcp`** — https://github.com/tugcantopaloglu/godot-mcp
   - **Architecture:** Fork of `Coding-Solo/godot-mcp` expanded to 157 tools (TypeScript MCP + headless `godot_operations.gd` + TCP runtime interaction server).
   - **Strengths:** Adds `validate_script` / `validate_scripts` (headless syntax & static type checking across git-changed `.gd` files), `create_project` (including `.NET/C#` scaffolding), `manage_autoloads`, `manage_input_map`, `export_project`, and runtime `game_eval` (arbitrary GDScript evaluation with `await` support) plus keyboard/mouse/gamepad input simulation.
   - **Weaknesses:** 157 tools create severe LLM context bloat (~25k–40k tokens of tool schemas), degrading tool selection accuracy.

3. **`gregario/godot-forge`** — https://github.com/gregario/godot-forge
   - **Architecture:** Opinionated Node.js/TypeScript MCP server designed around **"8 curated outcome-oriented tools"** rather than raw API wrapping. Connects to Godot's built-in LSP (WebSocket port `6005`) for real compiler diagnostics, auto-detects and runs **GUT** and **GdUnit4** test suites returning structured JSON pass/fail counts with file/line numbers, performs static `.tscn`/`.tres` health analysis (deep nesting >8 levels, >100 nodes, broken script refs), and ships a Godot 3→4 API migration lookup table to curb LLM hallucinations.
   - **Strengths:** Minimal context footprint, actionable errors, strong static/test validation without intrusive plugins.
   - **Weaknesses:** Does not mutate scenes or capture screenshots.

4. **`tomyud1/godot-mcp` ("Godot AI")** — https://github.com/tomyud1/godot-mcp
   - **Architecture:** Node.js MCP bridge + in-editor GDScript `EditorPlugin` communicating over local WebSocket (`127.0.0.1:6550`), plus runtime game observation/driving.
   - **Strengths:** Operates live alongside the developer inside the open Godot editor; integrates with `EditorInterface` and `EditorUndoRedoManager`; captures editor/game state.
   - **Weaknesses:** Requires installing and enabling `addons/` inside every target project; earlier versions suffered path-confinement security advisories (patched in Oct 2026) and `project.godot` input-map corruption bugs when mutating settings in memory vs. on disk.

5. **`mkdevkit/godot-mcp`** — https://github.com/mkdevkit/godot-mcp
   - **Architecture:** Node.js MCP server (`stdio`) ↔ WebSocket (`port 6505`, JSON-RPC 2.0 with heartbeat & exponential backoff) ↔ Godot `EditorPlugin` (`command_router.gd` dispatching 173 handlers) + 3 injected runtime autoloads (`MCPRuntimeBridge`, `MCPInputBridge`, `MCPScreenshotBridge`) communicating via `user://` IPC.
   - **Strengths:** Solid transport engineering (JSON-RPC 2.0, ping/pong heartbeat, auto-reconnect), runtime screenshots and input simulation.
   - **Weaknesses:** Injects 3 autoloads into `project.godot` (polluting git status if the editor crashes before cleanup) and suffers from 170+ tool schema bloat.

6. **`alexmeckes/godot-mcp`** — https://github.com/alexmeckes/godot-mcp
   - **Architecture:** TypeScript MCP SDK v2 server + `addons/godot_ai_bridge` WebSocket plugin (`port 6550`) with **secret WebSocket subprotocol pairing** (`pairing file` kept out of git) to prevent cross-origin browser attacks (since Godot's `WebSocketPeer` does not expose incoming HTTP `Origin` headers).
   - **Strengths:** Solves a real local-security vulnerability (malicious websites connecting to `ws://127.0.0.1:6550` and executing arbitrary GDScript in the editor).
   - **Weaknesses:** 99 tools; requires manual plugin installation.

7. **`slangwald/godot-mcp`** — https://github.com/slangwald/godot-mcp
   - **Architecture:** Python (`uv`) MCP server (`stdio`) bridging two lightweight newline-delimited JSON TCP sockets: port `9500` (`addons/mcp_bridge` editor plugin) and port `9501` (`mcp_bridge_game.gd` runtime autoload).
   - **Strengths:** Ultra-simple protocol (short-lived newline-delimited JSON over loopback TCP, ~300 lines of GDScript), easy to inspect and debug.
   - **Weaknesses:** Short-lived TCP connections add handshake overhead per call; requires Python + `uv`.

8. **`MhrnMhrn/godot-mcp`** — https://github.com/MhrnMhrn/godot-mcp
   - **Architecture:** Dependency-free Python MCP server (`stdlib` only) driving Godot 4.5+ via CLI subprocesses. Uses `PackedScene.get_state()` for scene inspection, `--write-movie` for screenshots (keeping the final PNG frame and deleting intermediates), and caches an API doc dump from the local Godot binary.
   - **Strengths:** Zero external dependencies; uses `--write-movie` cleanly for screenshots; generates version-exact API docs directly from the user's installed Godot binary.
   - **Weaknesses:** No live-editor bridge when the GUI editor is already open.

9. **`NPGameDev/godot-mcp-server` & `wuke3/Godot-MCP-Pro-Server`** — https://github.com/NPGameDev/godot-mcp-server & https://github.com/wuke3/godot-mcp-pro-server
   - **Architecture:** Node.js/TypeScript WebSocket bridges (`ports 6505–6514` / `6550–6560`) pairing with an editor plugin, supporting `EditorUndoRedoManager`, multi-mode tool filtering (minimal/lite/full), and local-only loopback binding.

10. **Official Godot Documentation & Testing Ecosystem**
    - Godot Command Line Tutorial (4.4/4.6): https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html
    - Godot `EditorInterface`, `EditorUndoRedoManager`, `EditorDebuggerPlugin`, and `Logger` docs: https://docs.godotengine.org/en/stable/classes/class_logger.html
    - Open Red Software — Headless Unit Testing (GUT/GdUnit4) & Command-Line Screenshots (`xvfb-run` + `frame_post_draw`): https://www.openredsoftware.com/blog/godot-screenshot-command-line/
    - Oryn Blog — Godot MCP Security & Ecosystem Audit (Nov 2026): https://oryn.dev/blog/godot-mcp

---

## 3. What to Take and What to Leave

| Take (Adopt in KesherAI) | Leave (Avoid) |
| :--- | :--- |
| **Hybrid Dual-Mode Architecture:** Headless CLI/GDScript runner when the editor is closed (`Coding-Solo`, `MhrnMhrn`), automatically upgrading to a local WebSocket/TCP bridge when the GUI editor is open (`alexmeckes`, `mkdevkit`). | **100–380 Raw Wrapper Tools:** Bloats context windows and degrades model tool-calling accuracy. Expose **10–14 high-level, composable tools** (`gregario/godot-forge` philosophy). |
| **Single Bundled Operations Script (`ops.gd`) + `PackedScene` API:** Mutate `.tscn`/`.tres` through Godot's own `PackedScene` and `ResourceSaver` rather than fragile regex/text patching of `.tscn` files. | **Permanent `project.godot` Pollution:** Never leave injected autoloads or enabled plugin entries dirty in the user's git working tree; inject transiently at runtime (`--script` / debug session) or clean up cleanly. |
| **`EditorUndoRedoManager` Integration:** When connected to an open editor, wrap every node/property mutation in `create_action()` / `commit_action()` so the user can `Ctrl+Z` any AI change. | **Unauthenticated Localhost WebSockets:** Godot's `WebSocketPeer` ignores `Origin` headers; always require a per-session random auth token/subprotocol (`alexmeckes/godot-mcp`) and bind strictly to `127.0.0.1`. |
| **Movie-Maker / Virtual-Display Screenshots:** Use `--write-movie` (with `--fixed-fps` + `--quit-after`) or `xvfb-run` + `--rendering-driver opengl3` for headless visual verification. | **Calling `get_image()` under `--headless`:** Always returns empty images or hangs on `frame_post_draw`. |
| **Structured Error Capture (`--check-only` + `Logger` + LSP):** Parse `SCRIPT ERROR` / `Parse Error` from stderr *and* use Godot 4.5+ `Logger` / LSP port `6005` for exact file/line diagnostics. | **Trusting Process Exit Code `0`:** Godot headless scripts and test runners frequently exit `0` even after logging `SCRIPT ERROR`. |
| **Local Binary API Dump & Version Detection:** Auto-detect Godot binary (`GODOT_PATH`, PATH, Steam, `/Applications/Godot.app`, Scoop/Flatpak) and cache its exact class/method XML/JSON dump (`MhrnMhrn`). | **Strict Identifier & Path Validation:** Always canonicalize paths inside `project_root` and validate GDScript class/node identifiers before passing to `ClassDB.instantiate()` (`Coding-Solo` PR #99). |

---

## 4. Concrete Implementation Plan for KesherAI

1. **Step 1: Godot Binary Discovery & Project Scaffolding (`godot_env`)**
   - Implement cross-platform Godot 4.x binary discovery (`GODOT_PATH` env var → `godot4`/`godot` in `PATH` → OS default paths on macOS, Windows, Linux, Steam) and verify `godot --version` >= `4.3`.
   - Implement `create_project(dir, name, renderer)`: writes a valid `config_version=5` `project.godot`, default `icon.svg`, and `.gitignore` (ignoring `.godot/`), then immediately runs `godot --headless --path <dir> --import` so `.godot/` caches and UIDs are initialized before any script runs.

2. **Step 2: Bundled Headless Operations Runner (`kesher_godot_ops.gd`)**
   - Ship a single self-contained `SceneTree` script inside KesherAI's app data directory (not copied into the user's repo) invoked via:
     `godot --headless --path <project_dir> --script /path/to/kesher_godot_ops.gd -- <json_request_path> <json_response_path>`
   - Implement core deterministic commands inside `kesher_godot_ops.gd`: `inspect_project`, `get_scene_tree` (via `PackedScene.get_state()`), `create_scene`, `upsert_node`, `remove_node`, `attach_script`, `set_project_setting`, and `validate_all_scripts` (iterating `.gd` files and calling `GDScript.reload()` / `ResourceLoader.load()` to report exact parse and static-type errors as structured JSON).
   - Enforce strict path confinement (`ProjectSettings.globalize_path()` must stay within `project_dir`) and `ClassDB.class_exists()` / `ClassDB.can_instantiate()` validation before instantiating any node type.

3. **Step 3: Script Validation, Test Runner & Structured Error Collector**
   - Add a fast single-file syntax/type check command: `godot --headless --path <project_dir> --check-only --script res://<file>.gd`.
   - Auto-detect `addons/gut` or `addons/gdUnit4` in the project; when present, run `godot --headless --path <project_dir> --import` (if `.godot/` is missing) followed by the framework's CLI runner, parsing both JUnit XML / JSON output and raw stderr for `SCRIPT ERROR:` / `Parse Error:`.
   - For runtime runs (`run_scene` / `playtest`), inject a lightweight temporary `Logger` subclass (Godot 4.5+) or parse stderr with a bounded `--quit-after` timeout so infinite loops never hang KesherAI's agent loop.

4. **Step 4: Offscreen Visual Verification & Screenshot Pipeline**
   - Implement `capture_scene_screenshot(project_dir, scene_path, width, height, frames)`:
     - On **Linux without `$DISPLAY`/`$WAYLAND_DISPLAY`**, wrap execution in `xvfb-run -a` with `--rendering-driver opengl3`.
     - On **macOS / Windows / Linux Desktop**, invoke Godot without `--headless` using `--resolution <W>x<H> --write-movie <temp_dir>/shot.png --fixed-fps 30 --quit-after <frames>`.
     - Read the final generated PNG (`shot00000001.png`), delete temporary frames/WAV files, and pass the PNG directly to KesherAI's multimodal vision pipeline so the agent can inspect layout, lighting, and UI alignment.

5. **Step 5: Optional Live-Editor Bridge (`addons/kesher_bridge`)**
   - When the user clicks "Open in Godot Editor" from KesherAI (or enables live sync), install `addons/kesher_bridge` (auto-added to `.git/info/exclude` so git stays clean) and launch `godot --editor --path <project_dir>` with a random per-session token passed via environment variable `KESHER_BRIDGE_TOKEN`.
   - The `EditorPlugin` starts a loopback WebSocket server (`127.0.0.1`, ephemeral port written to `.godot/kesher_bridge.json`), authenticates via WebSocket subprotocol token, and routes live commands (`get_open_scenes`, `edit_open_scene_with_undo`, `run_current_scene`, `stop_scene`, `capture_editor_viewport`, `get_live_errors`) using `EditorInterface` and `EditorUndoRedoManager`.
   - KesherAI's tool router transparently prefers the live bridge when `.godot/kesher_bridge.json` is active and falls back to Step 2's headless CLI runner when the editor is closed.

6. **Step 6: Curated 12-Tool MCP / Agent Interface + Version-Matched Docs**
   - Expose 12 cohesive tools to KesherAI's coding agent: `godot_project_init`, `godot_project_info`, `godot_scene_inspect`, `godot_scene_edit`, `godot_script_check`, `godot_run_tests`, `godot_run_scene`, `godot_screenshot`, `godot_editor_launch`, `godot_api_lookup` (backed by a cached `--doctool` / `ClassDB` dump from the user's exact Godot binary), `godot_export`, and `godot_read_logs`.

---

## 5. Language & Runtime Architecture by Component

| Component | Recommended Language / Runtime | Rationale, Gain vs. Cost & First Metric to Measure |
| :--- | :--- | :--- |
| **KesherAI Host Supervisor & Tool Router** | **Rust** (native inside KesherAI desktop core, or **TypeScript/Node.js** if exposed as a standalone MCP stdio server) | **Why:** Manages child processes (`tokio::process` / `child_process.spawn`), timeout kills, temp files, `.git/info/exclude`, and WebSocket client connections.<br>**Gain vs. Cost:** Rust adds ~3 MB RSS and zero runtime dependency; Node.js adds ~45 MB RSS and ~100 ms startup but reuses MCP SDKs.<br>**Measure first:** End-to-end tool latency for `godot_script_check` (target < 350 ms). |
| **Headless Scene/Resource Mutator (`kesher_godot_ops.gd`)** | **GDScript 2.0** | **Why:** Runs inside the user's exact Godot binary with full access to `PackedScene`, `ClassDB`, `GDScript`, and `ResourceSaver`.<br>**Gain vs. Cost:** Zero extra runtime or build step; 100% compatible with Godot 4.4–4.7+.<br>**Measure first:** Execution time of `PackedScene.pack()` + `ResourceSaver.save()` on a 200-node scene (target < 150 ms). |
| **Live Editor Plugin (`addons/kesher_bridge`)** | **GDScript 2.0** (`EditorPlugin` + `WebSocketPeer` + `EditorUndoRedoManager` + `Logger`) | **Why:** Only language with direct synchronous access to `EditorInterface`, `EditorUndoRedoManager`, and `EditorFileSystem.scan()`.<br>**Gain vs. Cost:** Negligible editor memory overhead; eliminates open-scene file overwrite races.<br>**Measure first:** Editor frame-time spike when processing a batch of 20 node mutations in one undo action (target < 16 ms). |
| **Headless Screenshot & Render Runner** | **Godot CLI (`--write-movie`) + `xvfb-run` / Mesa `llvmpipe`** | **Why:** Works around `--headless` dummy renderer limitations without writing custom C++ display backends.<br>**Gain vs. Cost:** ~150–300 MB RAM for `llvmpipe` software rendering; deterministic frame output.<br>**Measure first:** Time-to-PNG for a 1280×720 3D scene (`--quit-after 2`) on CPU-only Linux vs. desktop GPU (target < 1.5 s). |

---

## 6. Sources

1. **Godot Engine Documentation — Command Line Tutorial (4.4 / 4.6 / stable):** https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html
2. **Godot Engine Documentation — Logging & `Logger` Class (4.5 / 4.6 / stable):** https://docs.godotengine.org/en/stable/classes/class_logger.html and https://docs.godotengine.org/en/stable/tutorials/scripting/logging.html
3. **Godot Engine Documentation — `EditorInterface` & `EditorUndoRedoManager`:** https://docs.godotengine.org/en/stable/classes/class_editorinterface.html and https://docs.godotengine.org/en/stable/classes/class_editorundoredomanager.html
4. **Godot Engine Documentation — `EditorDebuggerPlugin` & `EditorImportPlugin`:** https://docs.godotengine.org/en/stable/classes/class_editordebuggerplugin.html and https://docs.godotengine.org/en/stable/classes/class_editorimportplugin.html
5. **Godot Engine Documentation — Creating Movies (`--write-movie`, `--fixed-fps`):** https://docs.godotengine.org/en/stable/tutorials/animation/creating_movies.html
6. **Open Red Software — "How to take a screenshot of a Godot scene from the command line" (Nov 2026):** https://www.openredsoftware.com/blog/godot-screenshot-command-line/
7. **Open Red Software — "How to run Godot unit tests from the command line with GUT and GdUnit4" (Nov 2026):** https://www.openredsoftware.com/blog/run-godot-unit-tests-command-line/
8. **Oryn Blog — "Godot MCP: Servers, AI Plugins, Setup and Safety (2026)" (Oct/Nov 2026):** https://oryn.dev/blog/godot-mcp
9. **`Coding-Solo/godot-mcp` (GitHub — Headless CLI + `godot_operations.gd` MCP server):** https://github.com/Coding-Solo/godot-mcp
10. **`tugcantopaloglu/godot-mcp` (GitHub — 157-tool fork with `validate_script`, C#/.NET, and runtime eval):** https://github.com/tugcantopaloglu/godot-mcp
11. **`gregario/godot-forge` (GitHub — 8-tool outcome-oriented MCP with GUT/GdUnit4 runner & LSP port 6005):** https://github.com/gregario/godot-forge
12. **`alexmeckes/godot-mcp` (GitHub — MCP SDK v2 + WebSocket subprotocol pairing security):** https://github.com/alexmeckes/godot-mcp
13. **`mkdevkit/godot-mcp` (GitHub — JSON-RPC 2.0 WebSocket bridge + runtime autoloads):** https://github.com/mkdevkit/godot-mcp
14. **`slangwald/godot-mcp` (GitHub — Lightweight Python + dual TCP socket 9500/9501 bridge):** https://github.com/slangwald/godot-mcp
15. **`MhrnMhrn/godot-mcp` (GitHub — Zero-dependency Python CLI server with `--write-movie` screenshots & local API dump):** https://github.com/MhrnMhrn/godot-mcp
16. **`tomyud1/godot-mcp` & Godot Forum Discussion (In-editor plugin vs. CLI architecture & input-map bugs):** https://forum.godotengine.org/t/godot-free-open-source-mcp-server-addon/133890
17. **`NPGameDev/godot-mcp-server` (GitHub — Local WebSocket bridge & Godot MCP Toolkit):** https://github.com/NPGameDev/godot-mcp-server
18. **`oraios/serena` Issue #1446 — Godot 4 WebSocket LSP on Port 6005 (`godot --headless --editor`):** https://github.com/oraios/serena/issues/1446

---

Tasks:
- **[S] Implement Godot 4.x Binary Auto-Discovery & Version Probe:** Build a cross-platform resolver checking `GODOT_PATH`, `PATH` (`godot4`, `godot`), macOS `/Applications/Godot.app`, Windows Scoop/Program Files, Linux Flatpak/Snap, and Steam paths, verifying `godot --version` >= 4.3. *Done check:* Running the resolver on macOS, Linux, and Windows returns the absolute executable path and parsed major.minor version JSON, or a structured `GODOT_NOT_FOUND` error.
- **[S] Build Headless Project Initializer & `--import` Bootstrapper:** Create a tool that scaffolds a minimal `config_version=5` `project.godot` + `.gitignore` and runs `godot --headless --path <dir> --import` to generate `.godot/` caches and UIDs. *Done check:* Creating a new project and immediately running a script referencing a custom `class_name` succeeds without `Could not find type` parse errors.
- **[M] Implement `kesher_godot_ops.gd` Headless Scene & Resource Mutator:** Write a self-contained GDScript `SceneTree` runner accepting JSON commands via `--` user args to inspect (`PackedScene.get_state()`), create, and edit `.tscn`/`.tres` files with strict path-confinement and `ClassDB` validation. *Done check:* Automated test suite creates a 3-level scene, attaches a script, modifies transforms/properties, rejects path-traversal (`../`) and invalid node classes, and reloads cleanly in Godot.
- **[M] Build GDScript Static Validator & GUT/GdUnit4 Test Runner with Error Parser:** Implement single/batch `--check-only` validation plus auto-detected GUT/GdUnit4 execution that parses stderr/stdout for `SCRIPT ERROR:` and `Parse Error:` regardless of exit code `0`. *Done check:* Deliberately introducing a syntax error, a static type mismatch, and a failing GUT assertion each return structured `{file, line, message}` errors and non-zero failure status.
- **[M] Implement Cross-Platform Offscreen Screenshot Capture (`--write-movie` + `xvfb-run`):** Build a screenshot runner using `--write-movie` + `--fixed-fps 30` + `--quit-after` (wrapped in `xvfb-run -a` + `--rendering-driver opengl3` on headless Linux) that returns a single PNG and cleans up temp frames. *Done check:* Calling the screenshot tool on a 3D test scene in a headless Linux container without a GPU produces a valid non-blank 1280×720 PNG image.
- **[L] Build Authenticated Live-Editor Bridge Plugin (`addons/kesher_bridge`) with `EditorUndoRedoManager`:** Create an `EditorPlugin` hosting a loopback WebSocket server (`127.0.0.1`) authenticated via secret WebSocket subprotocol token, supporting live scene mutations wrapped in `EditorUndoRedoManager`, viewport screenshots, and Godot 4.5+ `Logger` error streaming, with automatic fallback to headless CLI when the editor is closed. *Done check:* With Godot GUI open, an agent adds a node and edits a property via the bridge, `Ctrl+Z` cleanly reverts the change in the editor, unauthenticated WebSocket connections are rejected, and closing the editor seamlessly routes subsequent calls to the headless CLI runner.

## Sources

- [Godot Engine Documentation — Command Line Tutorial](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html)
- [Godot Engine Documentation — Logger Class](https://docs.godotengine.org/en/stable/classes/class_logger.html)
- [Godot Engine Documentation — EditorInterface](https://docs.godotengine.org/en/stable/classes/class_editorinterface.html)
- [Godot Engine Documentation — EditorUndoRedoManager](https://docs.godotengine.org/en/stable/classes/class_editorundoredomanager.html)
- [Godot Engine Documentation — EditorDebuggerPlugin](https://docs.godotengine.org/en/stable/classes/class_editordebuggerplugin.html)
- [Godot Engine Documentation — Creating Movies (--write-movie)](https://docs.godotengine.org/en/stable/tutorials/animation/creating_movies.html)
- [Open Red Software — How to take a screenshot of a Godot scene from the command line](https://www.openredsoftware.com/blog/godot-screenshot-command-line/)
- [Open Red Software — How to run Godot unit tests from the command line with GUT and GdUnit4](https://www.openredsoftware.com/blog/run-godot-unit-tests-command-line/)
- [Oryn Blog — Godot MCP: Servers, AI Plugins, Setup and Safety (2026)](https://oryn.dev/blog/godot-mcp)
- [Coding-Solo/godot-mcp (GitHub)](https://github.com/Coding-Solo/godot-mcp)
- [tugcantopaloglu/godot-mcp (GitHub)](https://github.com/tugcantopaloglu/godot-mcp)
- [gregario/godot-forge (GitHub)](https://github.com/gregario/godot-forge)
- [alexmeckes/godot-mcp (GitHub)](https://github.com/alexmeckes/godot-mcp)
- [mkdevkit/godot-mcp (GitHub)](https://github.com/mkdevkit/godot-mcp)
- [slangwald/godot-mcp (GitHub)](https://github.com/slangwald/godot-mcp)
- [MhrnMhrn/godot-mcp (GitHub)](https://github.com/MhrnMhrn/godot-mcp)
- [Godot Forum — Godot Free open-source MCP server + addon (tomyud1/godot-mcp)](https://forum.godotengine.org/t/godot-free-open-source-mcp-server-addon/133890)
- [NPGameDev/godot-mcp-server (GitHub)](https://github.com/NPGameDev/godot-mcp-server)
- [oraios/serena Issue #1446 — Godot 4 WebSocket LSP on Port 6005](https://github.com/oraios/serena/issues/1446)

## Tasks

- S: Implement Godot 4.x binary auto-discovery and version probe checking GODOT_PATH, PATH, OS default directories, and Steam paths. (done when: Running the resolver on macOS, Linux, and Windows returns the absolute executable path and parsed major.minor version JSON, or a structured GODOT_NOT_FOUND error.)
- S: Build headless project initializer writing a minimal config_version=5 project.godot and running godot --headless --path <dir> --import. (done when: Creating a new project and immediately running a script referencing a custom class_name succeeds without Could not find type parse errors.)
- M: Implement self-contained kesher_godot_ops.gd headless SceneTree mutator using PackedScene and ResourceSaver with path confinement and ClassDB validation. (done when: Automated test suite creates a 3-level scene, attaches a script, modifies properties, rejects path-traversal and invalid node classes, and reloads cleanly in Godot.)
- M: Build GDScript static validator (--check-only) and GUT/GdUnit4 test runner that parses stderr/stdout for SCRIPT ERROR and Parse Error regardless of exit code 0. (done when: Deliberately introducing a syntax error, a static type mismatch, and a failing GUT assertion each return structured {file, line, message} errors and non-zero failure status.)
- M: Implement cross-platform offscreen screenshot capture using --write-movie, --fixed-fps 30, and --quit-after (with xvfb-run and --rendering-driver opengl3 on headless Linux). (done when: Calling the screenshot tool on a 3D test scene in a headless Linux container without a GPU produces a valid non-blank 1280x720 PNG image.)
- L: Build authenticated live-editor bridge plugin (addons/kesher_bridge) with EditorUndoRedoManager, viewport screenshot, Godot 4.5+ Logger error streaming, and automatic fallback to headless CLI. (done when: With Godot GUI open, an agent adds a node and edits a property via the bridge, Ctrl+Z cleanly reverts the change in the editor, unauthenticated WebSocket connections are rejected, and closing the editor seamlessly routes subsequent calls to the headless CLI runner.)

## Language and weight

### Language & Runtime Choice by Subsystem

1. **KesherAI Host Orchestrator / MCP Bridge (Rust or TypeScript/Node.js — prefer Rust if KesherAI core is Rust, or Node/TS if MCP server runs as a sidecar):**
   - **Why:** Process spawning (`godot --headless`), stdout/stderr stream parsing, JSON-RPC 2.0 over stdio/WebSocket, and `xvfb-run` orchestration are pure I/O-bound control-plane tasks.
   - **Gain vs. Cost:** Rust (`tokio`) adds ~2–4 MB RSS and ~0 ms startup overhead; Node.js/TypeScript (`@modelcontextprotocol/sdk`) adds ~35–55 MB RSS and ~80–150 ms startup, but integrates natively with MCP TypeScript SDKs. Avoid Python unless KesherAI's agent runner is already Python-resident (Python adds ~30–50 MB RSS and `uv`/venv friction on end-user PCs).
   - **What to measure first:** Cold-start latency of a single `godot --headless --path <dir> --script res://.kesher/ops.gd` invocation (target < 400 ms on SSD) and peak RSS during `--import`.

2. **In-Engine Scene/Resource Mutator & Runtime Probe (GDScript 2.0 — `.gd`):**
   - **Why:** GDScript runs natively inside every Godot 4.x binary (Standard and .NET builds alike) with zero external runtime dependencies, direct access to `PackedScene`, `ResourceSaver`, `EditorInterface`, `EditorUndoRedoManager`, `Logger` (4.5+), and `RenderingServer`.
   - **Gain vs. Cost:** Zero installation footprint; executes inside the exact Godot binary version installed on the user's machine.
   - **What to measure first:** Round-trip execution time of `PackedScene.pack()` + `ResourceSaver.save()` on a 200-node `.tscn` scene (target < 150 ms).

3. **Editor Live-Bridge Plugin (GDScript `EditorPlugin` + `WebSocketPeer` / `TCPServer`):**
   - **Why:** Required only when the user has the GUI Godot editor open (`godot --editor`). Uses Godot's built-in `WebSocketServer`/`TCPServer` and `EditorUndoRedoManager` so AI mutations integrate into Ctrl+Z undo history and trigger live viewport redraws without file-lock races.
   - **Gain vs. Cost:** ~0 MB extra memory inside the running editor; eliminates the fatal `.tscn` overwrite race condition when the editor has a scene open.
   - **What to measure first:** Latency and frame-drop impact on the editor main thread when receiving JSON-RPC commands on a 16 ms (`_process`) poll tick.

4. **Offscreen Visual Verification / Screenshot Capture (Godot CLI `--write-movie` + `xvfb-run` / Mesa `llvmpipe` on Linux, native offscreen/windowed on macOS/Windows):**
   - **Why:** `--headless` uses `DisplayServerDummy` and `RenderingServerDummy`, which never rasterize frames (`RenderingServer.frame_post_draw` hangs indefinitely or returns empty textures). Using a real rendering driver (`--rendering-driver opengl3` or Vulkan) under `xvfb-run` on headless Linux—or a transient hidden/minimized window on desktop—produces true GPU/software-rendered PNGs.
   - **Gain vs. Cost:** `llvmpipe` software rendering uses ~150–300 MB RAM and renders a 1280×720 frame in ~150–500 ms without requiring a physical GPU.
   - **What to measure first:** Wall-clock time from process spawn to saved PNG using `--write-movie /tmp/frame.png --fixed-fps 30 --quit-after 2` vs. a custom `SceneTree` script awaiting `RenderingServer.frame_post_draw`.
