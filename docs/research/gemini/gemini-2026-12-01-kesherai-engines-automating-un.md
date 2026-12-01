# KesherAI engines: automating Unity VFX…

Source: Gemini research agent's scheduled chat, read by KesherAI on 2026-12-01.

KesherAI#24 KesherAI engines: automating Unity VFX…

Research topic: KesherAI engines: automating Unity VFX Graph and ProBuilder from an AI agent — editor APIs, scripting, what Unity MCP/AI tools do, safe undo

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

Output rule: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

Gemini said
Automating Unity VFX Graph and ProBuilder from an AI Agent

Automating Unity's VFX Graph (com.unity.visualeffectgraph) and ProBuilder (com.unity.probuilder) from a local-first AI agent requires crossing two distinct architectural boundaries:

VFX Graph has no public C# node-authoring API. .vfx files are complex serialized YAML graphs with internal cross-references; raw text edits corrupt them. Programmatic authoring requires driving the graph model in memory through the VFX package's internal Editor assembly (exposed via InternalsVisibleTo test assembly names) and letting Unity's importer compile the asset.

ProBuilder has a full public C# API (UnityEngine.ProBuilder and UnityEngine.ProBuilder.MeshOperations), but mutating topology from an agent without breaking scene wireframes, UV unwrapping, or Ctrl+Z undo requires strict sequencing around Undo.RecordObject, ToMesh(), Refresh(), Optimize(), and ProBuilderEditor.Refresh().

1. Competitor & Ecosystem Landscape
Project	Architecture & Transport	VFX Graph & ProBuilder Capabilities	Undo, State & Reload Handling

MCP for Unity (CoplayDev/unity-mcp)

https://github.com/CoplayDev/unity-mcp

	3-layer bridge: MCP Client → local Python FastMCP + WebSocket hub (uv) → C# Editor plugin (MCPForUnity). Supports multi-instance routing and on-demand tool groups.	Exposes dedicated tool groups including vfx (manage_vfx) and probuilder (manage_probuilder + probuilder-guide.md), plus Roslyn C# validation and batch_execute.	Reconnects across domain reloads, though mid-call reloads interrupt active requests; undo coverage varies across tools.

AI Game Developer (IvanMurzak/Unity-MCP & Unity-AI-ProBuilder)

https://github.com/IvanMurzak/Unity-MCP

https://github.com/IvanMurzak/Unity-AI-ProBuilder

	C# package (com.ivanmurzak.unity.mcp) + CLI (unity-mcp-cli, Node.js) with optional local 127.0.0.1 server (token-secured) or stateless relay. Uses reflection ([AiTool]) and a compact query/mutation language (RQL).	Dedicated com.ivanmurzak.unity.mcp.probuilder module: CreateShape, CreatePolyShape, semantic face selection (probuilder.facing($, "Up")), Extrude, Bevel, Bridge, ConnectEdges, SubdivideEdges, SetFaceMaterial, Merge.	Validates all ProBuilder inputs prior to mutation and wraps every mesh operation in Unity's Undo stack.

VFX Agent (LucaBiada/vfxagent)

https://github.com/LucaBiada/vfxagent

	Editor-only UPM package (com.fenyce.vfxagent) driven over shell via Unity's com.unity.pipeline CLI (unity command eval).	Names its assembly Unity.Testing.VisualEffectGraph.Editor to match InternalsVisibleTo in com.unity.visualeffectgraph/Editor/PackageInfo.cs. Provides a line-based op-script DSL (VfxGraphOps) to dump, create, rewire, expose blackboard params, build subgraphs, and compile all 18/21 contexts, 243/244 operators, and 135 blocks.	Uses file-backed deferred jobs (VfxGraphOps.ApplyToFile) that survive domain reloads and bypass CLI 5-second eval timeouts; explicitly blocks execution during EditorApplication.isPlaying.

Unity CLI & Pipeline (com.unity.pipeline)

https://unity.com/resources/unity-pipeline-cli-technical-walkthrough

	Official standalone binary (unity CLI) talking over local HTTP/JSON to an in-Editor package (com.unity.pipeline), replacing Unity's deprecated in-Editor MCP server.	Built-in commands (playmode, recompile, tests, screenshots) plus custom C# commands and token-gated unity command eval for arbitrary C# execution.	Deterministic named commands paired with eval prototyping; requires Unity 6.0+ and local token gating for eval.

MCP Unity (CoderGamester/mcp-unity)

https://github.com/CoderGamester/mcp-unity

	Node.js MCP server (WebSocket client) talking to an in-Editor Unity WebSocket server.	General scene, GameObject, component, prefab, menu-item, and Test Runner automation; lacks specialized VFX Graph or ProBuilder graph/mesh DSLs.	Standard Unity main-thread execution; relies on generic component/menu calls rather than domain-specific undo wrappers.

realvirtual MCP (game4automation/io.realvirtual.mcp)

https://github.com/game4automation/io.realvirtual.mcp

	Embedded Python 3.12 MCP bridge + C# WebSocket server (port 18711) with [McpTool] reflection and McpMainThreadDispatcher.	Focused on scene, transforms, screenshots, and industrial digital-twin kinematics/PLC tools rather than VFX/ProBuilder authoring.	Auto-reconnects after script recompilation ([InitializeOnLoad]).
2. What to Take and What to Leave
What to Take

Internal Assembly Access for VFX Graph (LucaBiada/vfxagent pattern): Name the VFX editor assembly Unity.VisualEffectGraph.EditorTests or Unity.Testing.VisualEffectGraph.Editor (declared in com.unity.visualeffectgraph/Editor/PackageInfo.cs via [assembly: InternalsVisibleTo(...)]) so C# code can instantiate contexts, blocks, operators, slots, and edges directly through VFX Graph's own graph model and compile via the asset importer.

Compact Line-Based Op-Scripts & Text Dumps (VfxGraphOps + VfxGraphTool.Describe): Never ask an LLM to emit raw .vfx YAML or dozens of granular JSON-RPC round-trips to wire a graph. Feed the agent a compact plain-text dump of existing contexts/blocks/slots/compile errors, and let it submit a multi-line op-script (copy, add, addop, link, paramset, save) executed atomically on the Editor main thread.

Semantic Topology Queries for ProBuilder (IvanMurzak/Unity-AI-ProBuilder): LLMs struggle to guess triangle/face indices blindly. Expose directional and spatial selectors (facing("Up"), openEdges(), bounding-box filters, material filters) alongside explicit index operations so the agent can greybox rooms, stairs, bevels, and extrusions reliably.

Transactional Undo + File-Backed Deferred Jobs: Group multi-step agent edits under Undo.IncrementCurrentGroup() / Undo.CollapseUndoOperations(group) so a single Ctrl+Z reverts an entire AI turn, and persist long-running job outputs to disk so Unity domain reloads never drop responses.

Attribute-Based C# Tool Auto-Discovery ([KesherUnityTool]): Keep tool schemas defined once in C# via attributes and reflection so adding a new Unity capability requires zero glue changes in KesherAI's host app.

What to Leave

Mandatory External Python/uv or Node.js Sidecars: Competitors like CoplayDev/unity-mcp require users to install Python 3.10+ and uv (or Node 22+) outside Unity. KesherAI is a local-first desktop/mobile app; its native daemon can speak directly to the Unity Editor over local loopback WebSocket/HTTP (or via Unity's com.unity.pipeline CLI when installed), eliminating external runtime dependencies.

Cloud Relay Defaults: Avoid routing local Unity scene/asset data through third-party cloud relays (IvanMurzak/Unity-MCP's default mode); bind strictly to 127.0.0.1 with a per-project bearer token.

Unthrottled eval Without Guardrails: Arbitrary C# evaluation is useful for escape hatches, but exposing it without Play-mode checks (EditorApplication.isPlaying), undo grouping, or token authentication risks corrupting open scenes.

3. Concrete Implementation Plan for KesherAI

Create the com.kesherai.unity.bridge Editor UPM Package

Build a self-contained Unity Package Manager (UPM) package with an Editor/ assembly ([InitializeOnLoad]) that starts a localhost-only WebSocket/HTTP server on 127.0.0.1 (auto-incrementing port, writing port + random auth token to Library/KesherAI/bridge.json).

Implement a MainThreadDispatcher backed by EditorApplication.update so all incoming tool calls execute safely on Unity's main thread, and block asset/graph mutations while EditorApplication.isPlaying is true.

Persist in-flight job IDs and results to Library/KesherAI/jobs/ so if a C# edit triggers a domain reload, the server resumes after reload and flushes the completed result.

Build the Undo-Safe ProBuilder Toolset (KesherProBuilderEngine)

Wrap UnityEngine.ProBuilder, UnityEngine.ProBuilder.MeshOperations, and UnityEditor.ProBuilder behind semantic C# actions (create_shape, create_poly_shape, query_faces, extrude_faces, bevel_edges, bridge_edges, connect_edges, set_face_material, merge_objects).

Enforce the Safe ProBuilder Mutation & Undo Pipeline on every call:

Open an undo group (int group = Undo.GetCurrentGroup(); Undo.SetCurrentGroupName(actionName);).

For new objects, create the ProBuilderMesh and immediately call Undo.RegisterCreatedObjectUndo(pb.gameObject, actionName).

For existing meshes, call Undo.RecordObject(pb, actionName) before mutating pb.positions, pb.faces, or invoking MeshOperations (Extrude, Bevel, Bridge, Connect).

Recompile and sync editor state in exact order: pb.ToMesh(); pb.Refresh(); pb.Optimize(); followed by ProBuilderEditor.Refresh(); so Scene view selection wireframes and face normals stay synchronized.

Register an Undo.undoRedoPerformed listener in the bridge that calls ToMesh(), Refresh(), and ProBuilderEditor.Refresh() on selected ProBuilderMesh components so Ctrl+Z restores both serialized mesh data and visual wireframes cleanly.

Collapse the group with Undo.CollapseUndoOperations(group).

Build the VFX Graph Authoring & Diagnostics Module (KesherVfxEngine)

Place the VFX editor code in a dedicated assembly named Unity.VisualEffectGraph.EditorTests (matching InternalsVisibleTo in com.unity.visualeffectgraph/Editor/PackageInfo.cs) with soft assembly references so the bridge still compiles in projects without VFX Graph installed.

Implement DescribeGraph(assetPath): loads the VisualEffectResource / VFXGraph model in memory and outputs a concise, token-efficient text representation of contexts (Spawn, Initialize, Update, Output), blocks, operators, blackboard parameters, slot values, links, and compiler diagnostics.

Implement ApplyVfxOpScript(assetPath, script): parses line-based commands (clone_template, add_context, add_block, add_operator, set_slot, link, add_parameter, compile) against the internal VFXGraph model, records undo on the VisualEffectResource / sub-assets (Undo.RegisterCompleteObjectUndo), saves via AssetDatabase.SaveAssets(), forces compilation, and returns updated diagnostics + a Scene/Game view preview capture.

Integrate Into KesherAI's Local Agent Loop & UI

Add a Unity Bridge connector to KesherAI's desktop coding-agent runtime that auto-discovers running Unity projects via Library/KesherAI/bridge.json (and optionally invokes unity CLI for headless batch verification).

Expose two high-level agent skills (unity-probuilder-greybox and unity-vfx-authoring) that instruct the agent to follow a Inspect → Mutate → Compile/Refresh → Visual Capture → Verify loop, using KesherAI's multimodal vision capability to inspect captured Scene/Game view screenshots after each mutation.

Surface an Undo / Revert checkpoint button in KesherAI's chat timeline mapped to the bridge's undo_last_agent_group endpoint.

4. Language & Runtime Architecture
Subsystem	Recommended Language / Runtime	Why It Fits
Unity Editor Bridge, ProBuilder & VFX Graph Engines	C# (.NET Standard 2.1 / Unity Editor Runtime)	Runs in-process inside the Unity Editor (UnityEditor, UnityEngine.ProBuilder, internal UnityEditor.VFX assemblies). Direct access to Undo, AssetDatabase, ProBuilderEditor, and VFX Graph's internal C# model with zero IPC serialization overhead per node or vertex.
KesherAI Host Connector, Process Discovery & Token Auth	TypeScript / Node.js or Rust (matching KesherAI's desktop core)	Connects directly to 127.0.0.1:<port> over WebSocket/HTTP, monitors Library/KesherAI/bridge.json across multiple open Unity projects, handles domain-reload retries, and exposes tools to KesherAI's local/cloud LLMs without requiring users to install Python or uv.
Agent DSLs (VFX Op-Script & ProBuilder Query Layer)	Line-Oriented Plain Text DSL + JSON Schema	Minimizes LLM token consumption and syntax errors compared to raw .vfx YAML or multi-hundred-line C# scripts, while compiling deterministically inside C#.
Headless CI & Verification Runner	Unity CLI (com.unity.pipeline) / Shell	Optional headless execution (unity command ...) for automated EditMode/PlayMode validation and screenshot regression checks without requiring manual Editor clicks.
5. Sources Referenced

CoplayDev — MCP for Unity (unity-mcp): https://github.com/CoplayDev/unity-mcp & https://coplaydev.github.io/unity-mcp/

IvanMurzak — AI Game Developer (Unity-MCP): https://github.com/IvanMurzak/Unity-MCP

IvanMurzak — AI ProBuilder (Unity-AI-ProBuilder): https://github.com/IvanMurzak/Unity-AI-ProBuilder & https://openupm.com/packages/com.ivanmurzak.unity.mcp.probuilder/

LucaBiada — VFX Agent (com.fenyce.vfxagent): https://github.com/LucaBiada/vfxagent & https://openupm.com/packages/com.fenyce.vfxagent/

Unity Technologies — VFX Graph PackageInfo.cs (InternalsVisibleTo declarations): https://github.com/Unity-Technologies/Graphics/blob/master/Packages/com.unity.visualeffectgraph/Editor/PackageInfo.cs

Unity Discussions — Editing VFX Graph from Script (Unity.VisualEffectGraph.Editor internal API): https://discussions.unity.com/t/is-it-possible-to-edit-the-vfx-graph-from-script/931719

Unity Manual — ProBuilder Scripting API (UnityEngine.ProBuilder & MeshOperations): https://docs.unity3d.com/Packages/[email]/manual/api.html

Unity Technologies — ProBuilder API Examples: https://github.com/Unity-Technologies/ProBuilder-API-Examples

Unity Manual — Undo.RecordObject & Undo.RegisterCreatedObjectUndo: https://docs.unity3d.com/ScriptReference/Undo.RecordObject.html & https://docs.unity3d.com/2022.3/Documentation/ScriptReference/Undo.RegisterCreatedObjectUndo.html

Unity Technologies — Unity Pipeline and Unity CLI Technical Walkthrough: https://unity.com/resources/unity-pipeline-cli-technical-walkthrough

CoderGamester — MCP Unity: https://github.com/CoderGamester/mcp-unity

game4automation — realvirtual MCP Server (io.realvirtual.mcp): https://github.com/game4automation/io.realvirtual.mcp

Tasks: [S] Scaffold com.kesherai.unity.bridge UPM package with localhost WebSocket/HTTP server, token auth (Library/KesherAI/bridge.json), and MainThreadDispatcher; [M] Implement KesherProBuilderEngine with semantic face/edge queries, mesh operations, ToMesh()/Refresh()/Optimize() sync, and grouped Undo + undoRedoPerformed wireframe refresh; [L] Implement KesherVfxEngine using Unity.VisualEffectGraph.EditorTests internal assembly access, graph text dumper (DescribeGraph), line-based op-script compiler (ApplyVfxOpScript), and domain-reload-safe job persistence; [M] Build KesherAI desktop bridge client with multi-instance routing, Scene/Game view screenshot capture, and unity-probuilder-greybox / unity-vfx-authoring agent skills.
