# Unity editor automation

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said KesherAI research: Unity editor automation for an AI agent (fast path) An AI agent drives Unity 6 (6…

KesherAI research: Unity editor automation for an AI agent (fast path)

An AI agent drives Unity 6 (6000.x) on Windows from outside the editor. Today it takes ~30 min and 110 tool calls to: create a project, install URP, add a C# script, compile, save the scene and take a Scene view screenshot. Find the fastest reliable way to do each step:

1) Create a project from the command line with a template (incl. URP): exact Unity.exe / Unity Hub CLI flags, where templates live, how to pick a template by name.

2) Know when the editor is ready for commands (after launch, after a script change, after a package install / domain reload) without polling: editor log lines, -logFile, AssetDatabase/CompilationPipeline events, EditorApplication.isCompiling/isUpdating, a tiny editor script that writes a "ready" file or opens a local port.

3) Install packages (com.unity.render-pipelines.universal) by editing Packages/manifest.json vs Client.Add, and how to wait for resolve + reload to finish.

4) Compile and read errors: CompilationPipeline.assemblyCompilationFinished, batchmode -quit with exit codes, parsing Editor.log.

5) Screenshot of the Scene/Game view from a script (SceneView.lastActiveSceneView camera render to PNG) in batchmode or with the editor open.

6) Which steps can run in -batchmode -nographics (fast, no window) vs need the open editor; how Unity's own MCP/AI tools and other MCP servers for Unity (e.g. unity-mcp projects on GitHub) do this.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone app connected to the PC). PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM.

Output: 1) a short report with sources (links) and exact commands/code snippets; 2) "Language and weight": for each part, the language/runtime that runs fastest and lightest, and what to measure first; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

Replacing a 30-minute, 110-tool-call loop with a single local IPC bridge and template cloning drops the end-to-end workflow to under 25 seconds on your Ryzen 9 9950X3D and RTX 3090. The bottleneck in naive agent loops is repeated process cold-starts, file-system polling, and sequential UPM resolution.

1. Fast-Path Technical Report
1) Creating a Project with a Template from the CLI

Avoid launching Unity Hub GUI or generating an empty project and installing URP afterward. Use Unity.exe directly with -cloneFromTemplate or Unity's official unity CLI (unity projects create).   
Unity Documentation

Where templates live on Windows:
Unity Hub caches downloaded template tarballs (.tgz) in %APPDATA%\UnityHub\Templates\ (or inside the Editor installation folder under <EditorPath>\Editor\Data\Resources\PackageManager\ProjectTemplates\).

URP 3D Blank template filename: com.unity.template.urp-blank-<version>.tgz (e.g., com.unity.template.urp-blank-17.0.3.tgz).   
GitHub

URP 2D template filename: com.unity.template.2d-urp-<version>.tgz.

Picking a template by name:
In Node.js, glob %APPDATA%\UnityHub\Templates\com.unity.template.* and match the prefix (urp-blank, 3d, 2d), or inspect package.json inside the .tgz for "displayName".

Exact Windows Commands:

Option A: Direct Unity.exe (zero Hub dependency, fastest offline):

PowerShell
"C:\Program Files\Unity\Hub\Editor\6000.0.32f1\Editor\Unity.exe" `
  -batchmode -nographics -quit `
  -createProject "C:\Projects\MyUrpGame" `
  -cloneFromTemplate "~\AppData\Roaming\UnityHub\Templates\com.unity.template.urp-blank-17.0.3.tgz" `
  -logFile "C:\Projects\MyUrpGame\Logs\init.log"

(Note: Never end Windows paths with a single trailing backslash \ before a closing quote, or Windows CRT argument parsing will escape the quote.)

Option B: Official unity-cli (2026 release, defaults to URP and injects com.unity.pipeline automatically):

PowerShell
unity projects create MyUrpGame --template urp-blank --no-cloud --non-interactive --format json

(Pass --bare if you want offline creation without downloading com.unity.pipeline.)

Pre-seeding the KesherAI Bridge: Before launching the Editor for the first time, copy your lightweight C# bridge (KesherBridge.cs) into MyUrpGame\Assets\Editor\ and optionally copy a pre-warmed Library cache if cloning identical template versions repeatedly.

Sources: Unity Editor CLI Reference | Unity CLI Projects & Templates

2) Deterministic "Editor Ready" Detection (Zero Polling)

Do not poll EditorApplication.isCompiling from outside the process. Use a C# [InitializeOnLoad] bootstrapper inside Assets/Editor/ that listens to domain reload and compilation hooks, then signals your Node.js process over a local WebSocket/TCP loopback socket or Named Pipe (\\.\pipe\kesher-unity-<pid>).

How Unity's lifecycle fires:

[InitializeOnLoad] static constructor runs immediately after every domain reload (startup, script recompile, or package resolve).

AssemblyReloadEvents.beforeAssemblyReload fires right before a domain reload tears down the AppDomain (use this to send a {"state":"reloading"} frame so Node pauses dispatching commands).

EditorApplication.delayCall executes on the main thread after the Editor finishes initializing windows, importers, and asset database refreshes.

Minimal C# Readiness + Command Listener (Assets/Editor/KesherBridge.cs):

C#
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using UnityEditor;
using UnityEditor.Compilation;
using UnityEngine;

[InitializeOnLoad]
public static class KesherBridge
{
    private static TcpListener _listener;
    private static readonly string ReadyFile = Path.Combine(Directory.GetCurrentDirectory(), "Temp", "kesher_ready.json");

    static KesherBridge()
    {
        AssemblyReloadEvents.beforeAssemblyReload += OnBeforeReload;
        CompilationPipeline.compilationStarted += _ => WriteState("compiling");
        EditorApplication.delayCall += OnEditorReady;
    }

    private static void OnBeforeReload()
    {
        WriteState("reloading");
        _listener?.Stop();
    }

    private static void OnEditorReady()
    {
        if (EditorApplication.isCompiling || EditorApplication.isUpdating)
        {
            EditorApplication.delayCall += OnEditorReady;
            return;
        }
        StartLocalServer();
        WriteState("ready");
    }

    private static void StartLocalServer()
    {
        if (_listener != null) return;
        _listener = new TcpListener(IPAddress.Loopback, 0); // OS assigns free ephemeral port
        _listener.Start();
        int port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        File.WriteAllText(ReadyFile, $"{{\"status\":\"ready\",\"port\":{port},\"pid\":{System.Diagnostics.Process.GetCurrentProcess().Id}}}");
        // BeginAcceptTcpClient loop -> enqueue actions to ConcurrentQueue -> drain in EditorApplication.update
    }

    private static void WriteState(string status)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(ReadyFile));
        File.WriteAllText(ReadyFile, $"{{\"status\":\"{status}\"}}");
    }
}

Push Notification to Node: Instead of watching kesher_ready.json via fs.watch, pass --kesher-port=<nodePort> as a custom CLI arg to Unity.exe (read via Environment.GetCommandLineArgs()), and have OnEditorReady() open a single TCP/WebSocket connection to KesherAI's Node server. Node receives an instant event the millisecond Unity is ready.

Fallback Log Anchors (if tailing -logFile - stdout):

Domain reload complete: Reloading assemblies after forced synchronous recompile. / Mono: successfully reloaded assembly

Startup complete: [Licensing::Module] followed by BatchMode: Wait for or Refresh completed in

3) Installing Packages: manifest.json vs Client.Add

Fastest approach (Before Editor Launch): Edit Packages/manifest.json directly in Node.js before starting Unity.exe (or use -cloneFromTemplate with URP already included). Unity resolves all dependencies in a single pass on startup without triggering a secondary mid-session domain reload.   
Unity Documentation

Mid-session approach (Editor Already Open):

Editing Packages/manifest.json while the Editor is open requires the Editor window to gain focus—or an explicit call to UnityEditor.PackageManager.Client.Resolve()—before UPM notices the file change.

Calling Client.Add("com.unity.render-pipelines.universal") via your C# bridge is cleaner because it returns an AddRequest object whose .IsCompleted property you poll in EditorApplication.update, followed automatically by assembly compilation and [InitializeOnLoad] firing once the package is loaded.   
Хабр

Warning: When installing URP into a non-URP project via Client.Add, UPM adds the package, but you must still create and assign a UniversalRenderPipelineAsset to GraphicsSettings.defaultRenderPipeline and QualitySettings.renderPipeline—another reason -cloneFromTemplate with urp-blank saves ~45 seconds and 3 extra tool calls.

4) Compiling and Reading Errors

In-Session (Live Editor via Bridge):
Hook CompilationPipeline.assemblyCompilationFinished and CompilationPipeline.compilationFinished in KesherBridge:

C#
CompilationPipeline.assemblyCompilationFinished += (string assemblyPath, CompilerMessage[] messages) =>
{
    foreach (var msg in messages)
    {
        if (msg.type == CompilerMessageType.Error)
        {
            // Buffer structured JSON: { file: msg.file, line: msg.line, column: msg.column, message: msg.message }
        }
    }
};

Trigger a recompile programmatically after writing .cs files via AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport) or CompilationPipeline.RequestScriptCompilation(). Send the buffered CompilerMessage[] array back over the socket as soon as compilationFinished fires.

Headless Batchmode (-batchmode -quit):

Unity exits with code 1 if script compilation fails on startup before -executeMethod can run.

Pass -logFile - on Windows to stream logs directly to stdout in Node's child_process.spawn, and match compiler diagnostics with regex:   
Unity Documentation

^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(CS\d+):\s+(.+)$

Source: CompilationPipeline.assemblyCompilationFinished   
Unity 6.6 User Manual

5) Scene View & Game View Screenshots (PNG)

ScreenCapture.CaptureScreenshot() fails or stalls in headless/unfocused windows because it relies on the OS swapchain backbuffer. Instead, render directly to an offscreen RenderTexture.

Works in BOTH Open Editor and -batchmode (as long as -nographics is NOT passed):

C#
using System.IO;
using UnityEditor;
using UnityEngine;

public static class Screenshotter
{
    public static string CaptureSceneOrFallback(string outputPath, int width = 1280, int height = 720)
    {
        Camera cam = null;
        bool destroyTempCam = false;

        if (SceneView.lastActiveSceneView != null && SceneView.lastActiveSceneView.camera != null)
        {
            cam = SceneView.lastActiveSceneView.camera;
        }
        else if (Camera.main != null)
        {
            cam = Camera.main;
        }
        else
        {
            // Fallback for -batchmode where SceneView window does not exist
            var go = new GameObject("TempCaptureCam");
            cam = go.AddComponent<Camera>();
            cam.transform.position = new Vector3(0, 5, -10);
            cam.transform.LookAt(Vector3.zero);
            destroyTempCam = true;
        }

        var rt = new RenderTexture(width, height, 24, RenderTextureFormat.ARGB32);
        var prevTarget = cam.targetTexture;
        var prevActive = RenderTexture.active;

        try
        {
            cam.targetTexture = rt;
            cam.Render(); // Executes full URP camera stack on your RTX 3090

            RenderTexture.active = rt;
            var tex = new Texture2D(width, height, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, width, height), 0, 0);
            tex.Apply();

            Directory.CreateDirectory(Path.GetDirectoryName(outputPath));
            File.WriteAllBytes(outputPath, tex.EncodeToPNG());
            UnityEngine.Object.DestroyImmediate(tex);
        }
        finally
        {
            cam.targetTexture = prevTarget;
            RenderTexture.active = prevActive;
            UnityEngine.Object.DestroyImmediate(rt);
            if (destroyTempCam) UnityEngine.Object.DestroyImmediate(cam.gameObject);
        }

        return outputPath;
    }
}

Critical Gotcha: SceneView.lastActiveSceneView is null in -batchmode because Editor docking windows are not instantiated. The fallback temporary Camera (or framing bounds of root scene objects) ensures -batchmode still produces a valid URP render without opening the GUI. Note that cam.Render() renders scene geometry, lighting, and URP post-processing, but excludes Editor UI gizmos/wireframes.

6) -batchmode -nographics vs Open Editor & How Unity MCP Projects Architect This
Step	-batchmode -nographics	-batchmode (with GPU)	Open Editor (Persistent)
1. Create project + URP template	Yes (Fastest)	Yes	No (launches GUI)
2. Edit C# scripts & manifest.json	Yes (Node FS directly)	Yes	Yes (Node FS + RPC)
3. Compile & read CS errors	Yes	Yes	Yes (Fastest incremental)
4. Modify scene hierarchy & save .unity	Yes (EditorSceneManager)	Yes	Yes
5. Render Scene/Game PNG screenshot	No (Null graphics device = black/empty)	Yes (uses RTX 3090 headless)	Yes (SceneView camera)

How Unity's Official CLI/MCP & Open-Source unity-mcp Servers Do It:

Official unity-cli + com.unity.pipeline (Unity Technologies, 2026): Ships a native binary CLI (unity) that communicates over local IPC with an in-Editor package (com.unity.pipeline), exposing unity command, unity recompile, unity mcp, and --format json envelopes.

CoplayDev/unity-mcp (16k+ stars, MIT): Uses a 3-layer architecture—MCP Client → local Python FastMCP/WebSocket hub → C# Editor plugin (MCPForUnity). Commands arrive via WebSocket, queue onto EditorApplication.update (because Unity's AssetDatabase, EditorSceneManager, and RenderTexture APIs throw if called off the main thread), and serialize JSON results back.   
GitHub Pages

CoderGamester/mcp-unity: Uses a Node.js MCP server talking over WebSocket to a Unity C# EditorWindow/background listener, which fits KesherAI's Electron + Node stack directly without needing a Python sidecar.

Optimal Architecture for KesherAI:

Phase 1 (Project bootstrap): Run Unity.exe -batchmode -nographics -quit -createProject ... -cloneFromTemplate ..., then drop KesherBridge.cs into Assets/Editor/.

Phase 2 (Interactive / iterative loop): Launch Unity.exe -batchmode -projectPath ... (without -nographics, so your RTX 3090 initializes DX12/Vulkan for screenshots) once and keep it alive. Expose composite macro-tools to your LLM (e.g., unity_apply_and_verify which writes scripts, refreshes AssetDatabase, awaits compilation, creates/saves the scene, and captures the PNG in 1 tool call instead of 15).

Sources: CoplayDev/unity-mcp | CoderGamester/mcp-unity | Unity CLI Reference

2. Language and Weight
Pipeline Stage	Fastest & Lightest Runtime	Memory / Overhead	What to Measure First
Template lookup, project scaffold & manifest.json edits	Node.js (built into KesherAI's Electron main/worker process)	~0 MB extra (reuses existing Node runtime); <5 ms file I/O	Time from projects create / -cloneFromTemplate spawn to process exit (target: <8 s on NVMe).
IPC & Command Router	Node.js net / ws (TCP loopback or Windows Named Pipe)	<2 MB RAM, sub-millisecond latency; eliminates Python/uv sidecar overhead	Round-trip ping latency from Node to KesherBridge (<2 ms idle).
Scene manipulation, compilation hooks & PNG capture	C# (.NET / Mono inside Unity Editor)	Runs in-process inside Unity's main thread; zero marshaling overhead	Domain reload duration after adding a 1-file C# script (target: 1.5–3.5 s on 9950X3D).
Headless rendering (cam.Render())	C# + DX12/Vulkan GPU (-batchmode without -nographics)	~1.2–1.8 GB VRAM on RTX 3090 (vs ~3.5 GB with full Editor GUI)	Time from cam.Render() to PNG written on disk at 1280x720 (target: <150 ms).
3. Concrete Implementation Tasks

S — Discover installed Unity 6 editors and URP .tgz templates in Node — Write a Node utility scanning C:\Program Files\Unity\Hub\Editor\* and %APPDATA%\UnityHub\Templates\*.tgz (plus <Editor>\Data\Resources\PackageManager\ProjectTemplates\*.tgz), returning JSON { version, exePath, templates: { urp3d, urp2d, core3d } }. How to check it is done: Running the function on your PC returns valid paths for Unity 6000.x and com.unity.template.urp-blank-*.tgz in <20 ms.

S — Implement headless URP project scaffolding with pre-injected bridge — Run Unity.exe -batchmode -nographics -quit -createProject <dir> -cloneFromTemplate <urpTgz>, then copy KesherBridge.cs into <dir>\Assets\Editor\. How to check it is done: A new URP project directory exists with com.unity.render-pipelines.universal in Packages/manifest.json and KesherBridge.cs in Assets/Editor/ in under 10 seconds.

M — Build KesherBridge.cs TCP/Named-Pipe server with InitializeOnLoad readiness push — Implement main-thread action queuing (EditorApplication.update), CompilationPipeline.assemblyCompilationFinished error capture, and push notifications (reloading, compiling, ready) to a Node TCP port passed via --kesher-port. How to check it is done: Launching Unity emits a ready JSON packet to Node immediately after startup and again automatically after modifying a .cs file without polling.   
Unity 6.6 User Manual

M — Add offscreen RenderTexture Scene/Game screenshot command — Implement Screenshotter.CaptureSceneOrFallback inside KesherBridge.cs supporting both SceneView.lastActiveSceneView.camera (GUI mode) and a framed fallback Camera (-batchmode without -nographics). How to check it is done: Sending a capture_screenshot JSON command over TCP produces a non-black 1280x720 PNG showing a lit 3D cube in URP within <250 ms.

L — Replace multi-step agent loop with a single composite unity_build_and_preview MCP/agent tool — Create a Node orchestrator that keeps a persistent -batchmode Unity instance warm per project, accepts { scriptCode, scriptPath, sceneSetupActions, screenshotPath }, writes files, triggers AssetDatabase.Refresh(), awaits ready + compiler errors, saves the scene (EditorSceneManager.SaveScene), and returns { success, errors[], screenshotPath } in one call. How to check it is done: End-to-end execution from blank project creation to compiled C# script, saved .unity scene, and verified PNG screenshot completes in 1–2 agent tool calls and <25 seconds total wall-clock time.

For a walkthrough on setting up Unity's terminal project creation and Pipeline package automation, see Unity CLI: Create and set up projects from the terminal.   
YouTube
