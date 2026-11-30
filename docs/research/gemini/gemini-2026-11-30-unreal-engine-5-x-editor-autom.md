# Unreal Engine 5.x editor automation for…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# KesherAI#2: Unreal Engine 5.x Editor Automation for an AI Agent

## 1. Executive Architecture: The "Fast Path" for UE 5.x

Unlike Unity (which exposes a lightweight `-batchmode -executeMethod` lifecycle and fast C# domain reloads), Unreal Engine 5.x splits its workflows across three distinct execution planes: **Build/Project Generation** (`UnrealBuildTool` / `UnrealAutomationTool`), **In-Editor State & Blueprints** (`PythonScriptPlugin` + C++ Editor Subsystems), and **Headless Commandlets** (`-run=CompileAllBlueprints`, `-run=pythonscript`). For KesherAI—a local-first AI app orchestrating coding agents—the fastest, lowest-overhead path avoids third-party cloud relays and drives UE5 directly via a **local loopback bridge** (named pipe / Unix domain socket / localhost HTTP) hosted inside UE5's built-in Python environment, paired with direct CLI invocations of `UnrealBuildTool` (UBT) for C++ compilation.

---

## 2. Competitor & Ecosystem Landscape

### A. Community Unreal MCP Servers (Python + UE Python Remote Execution / C++ Plugin)
1. **chongdashu / unreal-mcp** (`https://github.com/chongdashu/unreal-mcp`)
   - **What it does:** Exposes Unreal Engine 5.3+ to MCP clients (Claude Desktop, Cursor, Windsurf) via a C++ editor plugin (`UnrealMCP`) that opens a TCP socket server on localhost, paired with a Python MCP server using FastMCP. Supports actor spawning/transforms, Blueprint creation/graph node manipulation, UMG widget creation, and viewport camera control.
   - **What to take:** The C++ TCP listener pattern running on the UE Game Thread (`FTSTicker` / `AsyncTask(ENamedThreads::GameThread, ...)`), which prevents thread-safety crashes when mutating `UWorld` or Blueprint graphs.
   - **What to leave:** Heavy reliance on manual Blueprint node wiring via MCP tool calls—LLMs are slow and error-prone when constructing complex node graphs one pin at a time compared to compiling C++ classes or executing batch Python scripts.

2. **flopperam / unreal-engine-mcp** (`https://github.com/flopperam/unreal-engine-mcp`)
   - **What it does:** Provides a Python MCP bridge + UE5 plugin focused on rapid scene assembly, material assignment, lighting, and Python script execution inside the editor.
   - **What to take:** Direct `execute_python` escape-hatch tool alongside structured primitives, letting the AI agent run multi-step `unreal.*` API calls in a single round-trip rather than 20 granular RPCs.
   - **What to leave:** Polling loops to check whether the editor has finished loading.

3. **kvick-games / UnrealMCP** (`https://github.com/kvick-games/UnrealMCP`)
   - **What it does:** Uses Unreal's native **Python Remote Execution** protocol (UDP multicast discovery + TCP command channel built into `PythonScriptPlugin`) to send Python snippets from an external MCP server into a running UE5 editor without requiring a custom C++ plugin.
   - **What to take:** Zero-C++-footprint bootstrapping! Using Epic's built-in `PythonScriptPlugin` remote execution (or a 30-line `init_unreal.py` startup script) means KesherAI can automate *any* stock UE5 project immediately upon creation without compiling a third-party C++ plugin first.
   - **What to leave:** UDP multicast discovery (`239.0.0.1:6766`), which can be blocked by Windows Firewall or VPNs; replace with deterministic localhost TCP/named-pipe registration via `init_unreal.py`.

4. **ChiR24 / Unreal_mcp** (`https://github.com/ChiR24/Unreal_mcp`)
   - **What it does:** TypeScript/Node MCP server communicating with a C++ UE5 plugin supporting Live Coding triggers, asset management, Niagara/Animation inspection, and viewport screenshots.
   - **What to take:** Exposing Live Coding (`ILiveCodingModule::Compile`) and viewport capture as first-class agent feedback primitives.
   - **What to leave:** Duplicating Epic's built-in Python reflection layer in hundreds of hand-written C++ JSON handlers.

### B. Epic Games Official Toolsets
5. **Epic Games Python Editor Script Plugin & Remote Execution** (Epic Games Unreal Engine Documentation — Scripting the Unreal Editor Using Python / Unreal Python API)
   - **What it does:** Official in-process CPython 3.11+ interpreter with auto-generated bindings for almost every `UCLASS`, `UFUNCTION`, `UPROPERTY`, and Editor Subsystem (`UnrealEditorSubsystem`, `LevelEditorSubsystem`, `EditorAssetLibrary`, `BlueprintEditorLibrary`, `AutomationLibrary`). Supports startup hooks via `init_unreal.py` and headless execution via `-ExecutePythonScript=...`.
   - **What to take:** Almost everything for in-editor manipulation. `init_unreal.py` executes automatically once the editor's subsystems are initialized, giving KesherAI an exact, zero-polling "editor ready" callback.
   - **What to leave:** Epic's default UDP multicast remote execution config—override it with a deterministic local socket/pipe handshake initiated by `init_unreal.py`.

6. **Epic Games Remote Control API (WebSocket / HTTP)** (Epic Games Unreal Engine Documentation — Remote Control for Unreal Engine)
   - **What it does:** Built-in HTTP/WebSocket server (`WebControl` / `RemoteControl` plugin, default port `30010`) allowing external apps to call `UFUNCTION`s, read/write `UPROPERTY`s, and subscribe to property change events.
   - **What to take:** Useful for runtime/PIE (Play-In-Editor) telemetry and lightweight property tweaks without writing custom sockets.
   - **What to leave:** Not enabled by default in blank templates and cannot easily run arbitrary multi-line Python or C++ builds without extra setup.

7. **Epic's Official MCP Posture (UE 5.5 / 5.6+ & Fab/DCC Integrations)**
   - **What it does:** Epic's ecosystem integrations (such as Unreal Python Remote Execution and MCP wrappers around Remote Control / Python) standardize tool schemas for scene inspection, asset search, and script execution, while keeping heavy compilation in UBT/UAT.
   - **What to take:** Clean MCP-compatible JSON-RPC tool boundaries (`build_cpp`, `run_python`, `compile_blueprint`, `save_level`, `capture_viewport`).
   - **What to leave:** Waiting on monolithic official MCP plugins when `init_unreal.py` + UBT CLI works across all UE 5.0–5.6+ versions today.

---

## 3. Technical Deep-Dive: Solving the 5 Core Automation Requirements

### 1. Create a Project from the Command Line (Fast Path, No GUI Wizard)
Unreal does not have a single `ue5 create-project` flag, because a UE5 project is simply a JSON `.uproject` file plus `Config/` and `Source/` directories.
- **Fastest approach (< 50 ms):** KesherAI generates the `.uproject` JSON, `Config/DefaultEngine.ini`, and minimal `Source/<ProjectName>/` target files directly from a local template, pre-enabling `"PythonScriptPlugin"` and `"EditorScriptingUtilities"` in the `.uproject` `"Plugins"` array.
- **Generating IDE/Build files:** Run `UnrealBuildTool` directly:
  ```bash
  "<UE_ROOT>/Engine/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe" -projectfiles -project="<Path>/<Name>.uproject" -game -rocket -progress
  ```
- **Alternative (Template Clone):** Copy `<UE_ROOT>/Templates/TP_Blank` (or `TP_ThirdPerson`), rename `.uproject` and module tokens, and inject `Content/Python/init_unreal.py`.

### 2. Know When the Editor Is Ready Without Polling
Avoid polling `tasklist` or guessing sleep timers. Use a **two-stage event-driven handshake**:
1. **Startup Hook (`Content/Python/init_unreal.py`):** Unreal automatically imports and executes `Content/Python/init_unreal.py` on the main Game Thread *after* core modules, asset registry, and editor subsystems finish initializing.
2. **Reverse Connection / Pipe Signal:** Before launching `UnrealEditor.exe "<Path>.uproject"`, KesherAI opens a local listener (named pipe `\\.\pipe\kesher_ue_<id>`, Unix socket, or ephemeral localhost TCP port passed via env var `KESHER_UE_BRIDGE_PORT`). When `init_unreal.py` runs, it immediately connects to `KESHER_UE_BRIDGE_PORT` and sends a JSON `{"event": "editor_ready", "pid": ..., "engine_version": ...}` handshake, then registers a non-blocking tick callback (`unreal.register_slate_post_tick_callback`) to service incoming commands on the Game Thread.
3. **Fallback Log Stream Sentinel:** Simultaneously stream `UnrealEditor.exe -stdout -FullStdOutLogOutput` and watch for `LogInit: Display: Engine is initialized` or `LogPython:` errors if Python failed to boot.

### 3. Compile C++ and Blueprints and Read Errors
- **C++ Compilation (Cold / Structural Changes — Header/UCLASS edits):**
  - Run UBT directly from the CLI (faster and cleaner output than `RunUAT BuildCookRun`):
    ```bash
    "<UE_ROOT>/Engine/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe" <ProjectName>Editor Win64 Development -Project="<Path>/<Name>.uproject" -WaitMutex -FromMsBuild
    ```
  - `-FromMsBuild` formats every compiler and linker error as deterministic `<FilePath>(<Line>,<Col>): error <Code>: <Message>` lines, which KesherAI parses with a single regex into structured diagnostics for the coding agent.
- **C++ Live Coding (Hot Incremental `.cpp` edits while Editor is open):**
  - Trigger via Python/C++ bridge (`ILiveCodingModule` or `unreal.SystemLibrary.execute_console_command(None, "LiveCoding.Compile")`) and capture `LogLiveCoding` output lines over the bridge.
- **Blueprint Compilation & Error Extraction:**
  - **In-Editor (Fast, < 200 ms):** Via the Python bridge:
    ```python
    bp = unreal.EditorAssetLibrary.load_asset("/Game/Blueprints/BP_Player")
    unreal.BlueprintEditorLibrary.compile_blueprint(bp)
    ```
    To read exact node-level compile errors/warnings (which `compile_blueprint` alone doesn't return as strings), expose a tiny 25-line C++ `UBlueprintFunctionLibrary` helper (or inspect `UEdGraphNode::bHasCompilerMessage` / `ErrorMsg` via reflection) that iterates `Blueprint->UbergraphPages` and `FunctionGraphs`, collecting `[NodeTitle, ErrorType, ErrorMsg]` into JSON.
  - **Headless (CI / Pre-launch check):**
    ```bash
    UnrealEditor-Cmd.exe "<Path>/<Name>.uproject" -run=CompileAllBlueprints -unattended -nop4 -stdout
    ```
    Parse `LogBlueprint: Error:` lines directly from stdout.

### 4. Save a Level and Take a Viewport Screenshot
- **Save Current Level (or All Dirty Levels):**
  ```python
  unreal.EditorLoadingAndSavingUtils.save_current_level()
  # Or save all modified maps and packages without modal dialogs:
  unreal.EditorLoadingAndSavingUtils.save_dirty_packages(save_map_packages=True, save_content_packages=True)
  ```
- **Take a Viewport Screenshot (Clean, Fast, Deterministic):**
  - **Method 1 (Active Editor Viewport via AutomationLibrary):**
    ```python
    # Captures exact viewport resolution (e.g., 1280x720) to Saved/Screenshots/
    task = unreal.AutomationLibrary.take_high_res_screenshot(1280, 720, "kesher_view.png")
    ```
    *Important detail:* `take_high_res_screenshot` is asynchronous and completes on the next rendered frame. Hook `task.on_screenshot_captured` (or wait 1 Slate tick) before returning the PNG path to KesherAI's vision model so the agent never reads a half-written file.
  - **Method 2 (Headless / Unfocused Window Safe):** If the editor window is occluded or running on a headless machine, render via a `SceneCaptureComponent2D` to a `UTextureRenderTarget2D` and export with `unreal.RenderingLibrary.export_render_target(...)`—this works even when the OS window is minimized.

---

## 4. Concrete Plan for KesherAI (Numbered Steps)

1. **Detect Installed UE 5.x Engines:** Scan Epic Games Launcher manifests (`C:/ProgramData/Epic/EpicGamesLauncher/Data/Manifests/*.item` on Windows; `~/Library/Application Support/Epic/UnrealEngine` on macOS; `~/.config/Epic` on Linux) to locate `UnrealEditor`, `UnrealEditor-Cmd`, and `UnrealBuildTool` automatically.
2. **Scaffold Project Generator (`kesher-ue init`):** Implement a fast template generator that writes `.uproject` (with `PythonScriptPlugin` + `EditorScriptingUtilities` enabled), `Source/` boilerplate, and injects `Content/Python/init_unreal.py` + a tiny `KesherBridge` C++ editor module (for Blueprint node error extraction and Live Coding triggers).
3. **Build the Supervisor & Loopback Bridge:** Have KesherAI's host process bind an ephemeral localhost TCP/named-pipe port, pass `KESHER_UE_BRIDGE_PORT` in the child environment, and launch `UnrealEditor.exe <uproject> -stdout -FullStdOutLogOutput -nosplash`. Wait on the socket accept event from `init_unreal.py` (zero polling).
4. **Implement the Game-Thread Command Pump in `init_unreal.py`:** Register `unreal.register_slate_post_tick_callback` to drain JSON-RPC requests (`exec_python`, `compile_bp`, `save_level`, `screenshot`, `live_coding`) safely on the Game Thread and return structured JSON responses.
5. **Wire C++ UBT Build & Diagnostic Parser:** Route C++ builds through `UnrealBuildTool.exe ... -FromMsBuild`, parse `(line,col): error/warning` entries into KesherAI's standard coding-agent diagnostic format, and trigger Live Coding if the editor is already running.
6. **Add Frame-Synced Viewport Vision Loop:** Expose `capture_viewport` using `AutomationLibrary.take_high_res_screenshot` with a post-tick/callback synchronization barrier, returning the PNG path directly to KesherAI's multimodal context so the agent can visually verify level edits.

---

## 5. Language & Runtime Selection per Component

| Component | Best Language / Runtime | Why |
| :--- | :--- | :--- |
| **Supervisor, Process Lifecycle & UBT Log Parser** | **Rust** (or **Go** / existing **Node.js** host) | Native child-process stdout piping, zero-overhead socket/named-pipe server, fast regex parsing of multi-thousand-line UBT logs. |
| **In-Editor Automation & Scene/Asset Control** | **Embedded Python 3.11+** (`PythonScriptPlugin`) | Runs in-process inside `UnrealEditor.exe` with full `unreal` API reflection; zero extra binary or IPC hop to call `EditorAssetLibrary` or `LevelEditorSubsystem`. |
| **Blueprint Error Extractor & Live Coding Hook** | **C++20** (minimal UE Editor Module) | Certain editor internals (`UEdGraphNode::ErrorMsg`, `ILiveCodingModule`) are not fully exposed to Python reflection; ~80 lines of C++ bridges the gap cleanly. |
| **C++ Compilation & Project File Generation** | **UnrealBuildTool (.NET CLI)** | Native to UE5; handles Unreal Header Tool (UHT), PCHs, and parallel compilation directly. |

---

## 6. Sources

1. Epic Games — *Unreal Engine GitHub Repository & Official Documentation (Python Editor Script Plugin, Remote Control API, UnrealBuildTool)*: `https://github.com/EpicGames/UnrealEngine`
2. `chongdashu/unreal-mcp` (GitHub): `https://github.com/chongdashu/unreal-mcp`
3. `flopperam/unreal-engine-mcp` (GitHub): `https://github.com/flopperam/unreal-engine-mcp`
4. `kvick-games/UnrealMCP` (GitHub): `https://github.com/kvick-games/UnrealMCP`
5. `ChiR24/Unreal_mcp` (GitHub): `https://github.com/ChiR24/Unreal_mcp`

Tasks: [S] Engine detector for UE5 Launcher manifests; [M] CLI project scaffolder + `init_unreal.py` TCP/pipe handshake; [M] Game-thread JSON-RPC pump + frame-synced viewport screenshot tool; [M] Minimal `KesherBridge` C++ module for Blueprint graph error extraction and Live Coding; [S] UBT `-FromMsBuild` error parser for coding agents.

## Sources

- [EpicGames/UnrealEngine (GitHub)](https://github.com/EpicGames/UnrealEngine)
- [chongdashu/unreal-mcp (GitHub)](https://github.com/chongdashu/unreal-mcp)
- [flopperam/unreal-engine-mcp (GitHub)](https://github.com/flopperam/unreal-engine-mcp)
- [kvick-games/UnrealMCP (GitHub)](https://github.com/kvick-games/UnrealMCP)
- [ChiR24/Unreal_mcp (GitHub)](https://github.com/ChiR24/Unreal_mcp)

## Tasks

- S: Implement UE 5.x installation discovery by parsing Epic Games Launcher manifest files and standard engine directories. (done when: Running engine discovery returns valid paths for UnrealEditor, UnrealEditor-Cmd, and UnrealBuildTool for all installed UE 5.x versions on Windows/macOS/Linux.)
- M: Build the CLI project scaffolder and event-driven init_unreal.py loopback handshake bridge. (done when: CLI generates a valid .uproject with PythonScriptPlugin enabled, launches UnrealEditor, and receives the editor_ready JSON handshake over localhost without polling.)
- M: Implement the Game-Thread Slate post-tick JSON-RPC pump with level saving and frame-synchronized viewport screenshot capture. (done when: Agent can execute Python snippets, save dirty levels, and capture a 1280x720 viewport PNG with guaranteed file-write completion before returning.)
- M: Create a minimal KesherBridge C++ editor module exposing Blueprint node compiler error extraction and Live Coding compilation triggers to Python. (done when: Compiling a broken Blueprint returns exact node names and compiler error strings as JSON, and Live Coding triggers cleanly on .cpp edits.)
- S: Wrap UnrealBuildTool with -FromMsBuild and parse C++ compiler/linker errors into structured agent diagnostics. (done when: Intentional C++ syntax and linker errors return structured file, line, column, code, and message objects to the coding agent.)

## Language and weight

- **Orchestration & Process Supervisor (Editor Lifecycle, Log Pipe, Socket/HTTP Bridge):** **Rust** or **Go** (or **Node/TypeScript** if already embedded in KesherAI's host). Rust/Go uses <15 MB RSS and zero GC pauses while watching stdout pipes for readiness markers (`LogInit: Display: Engine is initialized`) and managing child processes. Measure first: cold-start latency from `UnrealEditor.exe` spawn to readiness event on an empty project.
- **In-Editor Automation & Introspection (Level, Viewport Screenshot, Blueprint Compile, Asset CRUD):** **Embedded Python (`PythonScriptPlugin`)** inside `UnrealEditor.exe`. Zero extra process overhead because CPython 3.11+ runs in-process on the Game Thread via `unreal` module bindings; avoids serialization hops for `LevelEditorSubsystem`, `EditorAssetLibrary`, and `AutomationLibrary.take_high_res_screenshot`. Measure first: execution time of `compile_blueprint` + `save_current_level` + `take_high_res_screenshot` round-trip over local loopback.
- **C++ Compilation & Project Generation:** **Native CLI (`UnrealBuildTool` / `RunUAT.bat`)** invoked directly by the supervisor. No Python/Node wrapper needed; UBT is already .NET-compiled and saturates all CPU cores. Measure first: incremental Live Coding / UBT build time with `-NoHotReloadFromIDE` and structured diagnostic parsing speed.
