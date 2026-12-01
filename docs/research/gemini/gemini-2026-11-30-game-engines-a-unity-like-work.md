# game engines — a Unity-like workspace inside an AI app

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said Schedule this task: run it once tonight at 01:45 (Israel time). Title the chat exactly as the next l…

Schedule this task: run it once tonight at 01:45 (Israel time). Title the chat exactly as the next line.

KesherAI research: game engines — a Unity-like workspace inside an AI app

How do Unity, Unreal, Godot and AI tools (Unity AI, Cursor, Copilot in editors, Bezi, Rosebud) let a user edit code, animation, materials and visual scripting from outside the editor or next to it? Editors' own APIs/MCP servers vs a separate viewer; which editors run headless; a minimal useful workspace; fastest ways for an agent to create a project, wait for the editor to be ready and install packages.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; a phone app connected to the PC).

Output: 1) a short report with sources (links); 2) "Language and weight"; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

I'll have your research report on game engines and AI workspaces ready for you by 01:45 tomorrow (November 30, 2026).

I'll send you a notification in the mobile app at your scheduled time. You can view or edit your scheduled actions at any time in the left side navigation bar under "Scheduled".

KesherAI research: game engines — a Unity-like workspace inside an AI app
Completed

You said


Gemini said
KesherAI research: game engines — a Unity-like workspace inside an AI app
ran on 30 November at 1:21
1. Research Report: Embedding a Unity-Like Workspace in KesherAI
How Engines and AI Tools Expose Code, Animation, Materials, and Visual Scripting

Modern game engines and AI tools bridge external workspaces and internal editors via three patterns:

Direct File Manipulation (Text-Based Assets):

Code: C# (Unity), C++ (Unreal), and GDScript/C# (Godot) are standard text files edited natively by external IDEs like Cursor or Copilot.

Scenes, Materials & Visual Scripting: Godot stores scenes (.tscn), materials (.tres), and shaders (.gdshader) in clean, human-readable text formats that external agents can edit directly. Unity uses YAML for scenes (.unity), prefabs (.prefab), and materials (.mat), though high-GUID coupling makes raw YAML edits error-prone. Unreal stores assets (.uasset) and Blueprints in binary formats, making external text-editing impossible without engine APIs.

Official & Community MCP (Model Context Protocol) Servers:

Unity (Unity 6+): Ships an official MCP server (~/.unity/relay/), alongside community bridges like mcp-unity, exposing scene hierarchies, GameObject components, console logs, and asset creation over local WebSockets/stdio (Unity MCP Docs).

Unreal Engine (UE 5.9+): Includes a built-in Unreal MCP plugin (http://127.0.0.1:8000/mcp) that executes Python/C++ toolsets on the game thread to inspect actors, modify properties, and trigger editor actions (Unreal MCP Docs).

Godot (4.3+): Uses community MCP plugins like Godot-MCP and godot-cli (AI Game Dev Docs) to query/mutate scene nodes, execute scripts, and capture viewport screenshots.

In-Editor Plugins & Browser-Native Engines:

Bezi: Runs as an in-editor plugin for Unity and Unreal (not MCP-based) that indexes scenes, prefabs, and design docs, directly constructing Unity Animator Controllers, Mecanim BlendTrees, Timelines, and UI from Figma (Bezi Docs).

Rosebud AI: Bypasses local desktop engines entirely by generating WebGPU/WebAssembly/Three.js code and assets inside a browser-hosted workspace (Rosebud AI).

Editors' Own APIs/MCP Servers vs. a Separate Viewer

Engine APIs / MCP Servers (Recommended for KesherAI): Letting the native engine handle rendering, physics, asset importing, and compilation while KesherAI acts as the MCP client/orchestrator avoids rebuilding complex engine internals. You can embed a live viewport in React by streaming viewport frames (via MCP screenshot tools, Spout/Syphon, or WebRTC/Pixel Streaming) or docking the native window next to Electron.

Separate Viewer (e.g., Three.js / Babylon.js in React): Only viable for lightweight previews (GLTF/FBX models, basic shaders, or web-first games like Rosebud). A separate viewer cannot accurately preview Unity/Unreal lighting, custom render pipelines, Mecanim/Animation Blueprints, or native physics without massive engineering overhead.

Headless Execution Capabilities
Engine	Headless Flag / Binary	Capabilities & Limitations
Godot	godot --headless	Best headless support. Disables display and audio drivers (Dummy), runs full editor/runtime GDScript or C#, imports assets, and serves MCP without a GPU (Godot CLI Docs).
Unity	Unity -batchmode -nographics	Runs headless for builds, tests, package resolution, and custom -executeMethod C# scripts (Unity CLI Docs). However, Unity's official MCP relay and GPU-dependent baking/rendering typically require a standard GUI instance or virtual display (xvfb).
Unreal	UnrealEditor-Cmd.exe -run=pythonscript	Executes headless commandlets and Python automation scripts (Epic Snippets). Full Unreal MCP workflows and shader compilation generally require the full editor process.
Minimal Useful Workspace (Unity-Like Layout in React)

To feel like a functional game engine workspace inside KesherAI without bloating the UI, implement a 4-pane layout:

Scene Hierarchy Tree (Left): Live node/GameObject tree fetched via MCP resources, allowing selection and parent/child inspection.

Live Viewport + Console Tabs (Center): Displays streamed viewport frames or WebGL/WebRTC feed, with a quick-toggle Play/Pause button and a filtered Console tab showing live engine errors/warnings (so the agent can auto-fix compilation errors).

Component Inspector (Right): Dynamic form displaying serialized properties (Transform, Materials, Script variables) of the selected node, pushing edits back via MCP tool calls.

Asset Browser & AI Chat Drawer (Bottom / Side): File tree of scripts, shaders, and prefabs paired with KesherAI's prompt interface (accessible from both desktop and the paired phone app).

Fastest Ways for an Agent to Bootstrap Projects, Wait for Readiness, and Install Packages

Godot (Fastest — ~2 to 5 seconds):

Create & Install: Scaffold project.godot and drop plugins directly into res://addons/<name>/ (or run npx godot-cli install-plugin and godot-cli setup-mcp) (godot-cli Reference).

Wait for Ready: Launch godot --path <dir> --editor (or --headless) and poll the local MCP port/ping tool; startup takes a few seconds.

Unity (Moderate — ~15 to 45 seconds):

Create & Install: Run Unity -batchmode -quit -createProject <path> (or scaffold Packages/manifest.json directly on disk to pre-install UPM packages and Git URLs like MCP bridges before launching) (Unity CLI Docs).

Wait for Ready: Launch Unity with -projectPath <path> -logFile <file>, tail the log for compilation completion, and poll the MCP relay socket (~/.unity/relay/) until the handshake succeeds.

Unreal Engine (Slowest — ~30 to 120+ seconds):

Create & Install: Copy a minimal .uproject template JSON (enabling "UnrealMCP" in the "Plugins" array) and drop plugins into <Project>/Plugins/.

Wait for Ready: Launch UnrealEditor.exe <path>.uproject and poll [http://127.0.0.1:8000/mcp](http://127.0.0.1:8000/mcp) until the MCP server responds to initialize (Unreal MCP Docs).

2. Language and Weight

Primary Engine Target — Godot 4 (GDScript / C#): Lightest weight (~65–120 MB binary, ~200–400 MB RAM). Instant CLI/headless startup, text-based scene/material files, and native Node.js CLI tooling (godot-cli) make it the ideal default engine to bundle or auto-provision for KesherAI's local-first Electron + Node architecture.

Secondary Engine Target — Unity 6 (C#): Medium-heavy weight (~3–6 GB install, ~1.5–4 GB RAM). Essential for broad developer adoption; best supported via official MCP integration and JSON-based Packages/manifest.json package injection.

Optional / Pro Target — Unreal Engine 5.9+ (C++ / Python): Heavyweight (~40–100+ GB install, ~8–16+ GB RAM). Support strictly as an external "bring-your-own-install" target via Unreal MCP HTTP endpoints rather than bundling or headless bootstrapping.

KesherAI Host Stack (TypeScript / Node.js / React): Keep the bridge thin in Node.js using the official @modelcontextprotocol/sdk to connect Electron (and relay state/screenshots to the companion phone app) to whichever engine MCP server is active.

3. Concrete Tasks

S — Implement Node.js MCP Client Bridge for Game Engines — Connect KesherAI's Node backend to local stdio/HTTP/WebSocket MCP servers (godot-cli, Unity MCP relay, and Unreal MCP) and expose discovered tools to the agent; check done by verifying KesherAI lists tools and executes a ping or read_console call against a running editor.

S — Build Instant Project & Package Scaffolder (Godot & Unity) — Write a Node utility that generates a clean Godot (project.godot + addons/) or Unity (Packages/manifest.json with MCP dependencies pre-injected) project directory without opening a GUI; check done by running the scaffolder on an empty folder and confirming the engine opens it with the MCP plugin pre-enabled.

S — Add Process Lifecycle & Readiness Watcher — Spawn engine processes from Node (child_process), tail stdout/log files for compilation errors, and poll the MCP endpoint with exponential backoff until ready; check done by triggering a cold launch from KesherAI and confirming the status flips to Ready within 1 second of the MCP server binding.

M — Create 4-Pane Unity-Like Workspace UI in React — Build a split-pane React view featuring a live Scene Hierarchy tree, Component Inspector, Console log drawer, and viewport canvas backed by MCP state polling/subscriptions; check done by selecting a node in the React hierarchy, editing its X/Y/Z transform in the inspector, and seeing it move immediately in the engine.

M — Stream Live Viewport Frames to Desktop & Phone App — Capture periodic or on-change viewport renders via MCP screenshot tools (or local frame capture) and stream them over KesherAI's Node-to-phone WebSocket channel; check done by prompting an agent change from the mobile app and viewing the updated 3D scene frame on the phone screen.

L — Build Autonomous "Edit → Compile → Read Console → Fix" Agent Loop — Wire KesherAI's coding agent to write scripts/materials/scenes, trigger engine reload/reimport, inspect MCP console errors, and iterate until zero errors remain; check done by asking the agent to create a playable character controller with a custom material from scratch and verifying it runs in Play Mode with zero console errors.
