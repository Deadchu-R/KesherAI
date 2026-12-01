# Niagara

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#12 — Unreal Engine 5.8 Niagara Automation for an AI Agent

## 1. Executive Summary
Automating **Unreal Engine 5.8 Niagara** for an AI agent goes far beyond duplicating existing template systems and calling runtime parameter setters (`NiagaraComponent.SetNiagaraVariable*`). In UE5.8, **`UNiagaraSystem` and `UNiagaraEmitter` expose very limited editing methods to Python** (such as `UNiagaraPythonEmitter` / `UNiagaraPythonModule` stack wrappers for inspection and version upgrades), while deep emitter creation, module stack manipulation, renderer setup, user parameter management, and node-graph editing live in **C++ (`Niagara` and `NiagaraEditor` modules)** and **Niagara editor stack view models / toolsets**.

In addition, a critical UE5.8 automation trap is that **a Niagara system can compile cleanly while spawning zero particles**—for example, when newly added modules lack valid stack inputs/bindings, when user parameters default to zero/empty values, or when a check runs in a non-ticking commandlet map rather than a ticking world. Therefore, KesherAI's Niagara automation should pair a **C++ Editor bridge (`KesherNiagaraBridge`)** with **Python asset/runtime helpers**, **simulation-cache / ticking-world verification**, and **atomic `FScopedTransaction` / `ScopedEditorTransaction` undo**.

---

## 2. Competitor & Ecosystem Analysis

### A. `IvanMurzak/Unreal-MCP` (`UnrealAINiagara` Extension)
* **What it does:** An MCP extension suite verified on **Unreal Engine 5.7 and 5.8** (`UnrealAINiagara`) that exposes operations including `CreateSystem`, `AddEmitter`, `RemoveEmitter`, `RenameEmitter`, `SetEmitterEnabled`, `SetEmitterProperty`, `AddModule`, `RemoveModule`, `SetModuleEnabled`, `SetModuleInput`, `SetUserParameter`, `EnableCollision`, `SetMaterial`, `Compile`, `SpawnSystem`, `Activate`, `Deactivate`, and `EnableFluids`, alongside queryable members (`NiagaraSystem.Emitters`, `.Modules`, `.Inputs`, `.UserParameters`, `.Renderers`).
* **Architectural approach:** Drives the Niagara editor's own stack view models (the same editor code paths used by the Niagara System Editor) so edits remain undoable in the editor and keep the stack, rapid-iteration parameters, and dynamic inputs synchronized.

### B. Unreal Engine 5.8 C++ & Python Editor APIs (`UNiagaraScriptSource`, `UNiagaraPythonEmitter`, `UNiagaraComponent`)
* **What they provide:**
  * **C++ (`Niagara` & `NiagaraEditor` modules):** Adding `"Niagara"` (and `"NiagaraEditor"` in Editor modules) in `.Build.cs` grants access to `UNiagaraSystem`, `UNiagaraEmitter`, `UNiagaraScriptSource` (`NodeGraph`, `Compile`, `IsSynchronized`, `SynchronizeGraphParametersWithParameterDefinitions`), and stack/graph view models.
  * **Python & Runtime APIs:** `UNiagaraPythonEmitter` and `UNiagaraPythonModule` wrap emitter/module stack inspection and version/property updates in Python, while `UNiagaraComponent` (`SetNiagaraVariableFloat`, `SetNiagaraVariableVec3`, `SetNiagaraVariableLinearColor`, `SetNiagaraVariableStaticMesh`, `SetNiagaraVariableTexture`, `SetNiagaraVariableObject`) drives runtime user/exposed parameters on spawned components.

### C. Niagara System vs. Emitter Parameter Model & Performance/Profiling
* **Key mechanics:**
  * **User Parameters live on the System (`UNiagaraSystem`):** User-exposed parameters belong at the system level (avoiding name/type/default collisions across multiple emitters), whereas standalone emitters use emitter parameters/attributes bound when added to a system.
  * **Verification & Profiling:** Niagara provides `Niagara Debugger`, `stat Niagara`, and Unreal Insights timers (`Niagara Manager Tick`, `System Instance Tick`, GPU emitter dispatches), and requires ticking simulation evaluation rather than compile status alone to confirm active particle spawning.

---

## 3. What to Take and What to Leave for KesherAI

### What to Take
* **Editor Stack View-Model C++ Bridge (`KesherNiagaraBridge`):** Drive editor stack/view-model APIs in C++ rather than mutating raw graph/script structures ad hoc, ensuring undoability and rapid-iteration parameter consistency.
* **Python + C++ Split by Responsibility:** Keep lightweight Python scripts for asset creation/duplication, scene placement, runtime `UNiagaraComponent` variable testing, and automated editor/PIE verification sweeps, while routing structural emitter/module/user-parameter/renderer edits through the C++ Editor bridge.
* **Simulation-Cache / Ticking-World Verification + `FScopedTransaction` Undo:** Wrap mutations in editor transactions (`FScopedTransaction` in C++, `unreal.ScopedEditorTransaction` in Python) and verify non-zero particle counts in a ticking simulation before reporting success.

### What to Leave
* **Leave out Template Copying + Runtime Variable Setters as a Full Authoring Solution:** Duplicating templates and calling `SetNiagaraVariable*` cannot create custom emitters, reorder modules, define new user parameters, or configure renderers from scratch.
* **Leave out "Compiled = Working" Assumptions:** Never treat a clean compile state alone as proof that a new emitter or module spawns visible particles.

---

## 4. Concrete Plan for KesherAI

1. **Create the `KesherNiagaraBridge` C++ Editor Module for UE5.8:**
   Add `"Niagara"` and `"NiagaraEditor"` module dependencies and implement commands for `create_system`, `add_emitter`, `remove_emitter`, `add_module`, `set_module_input`, `add_renderer`, `add_user_parameter`, `set_user_parameter_default`, `set_scalability`, and `compile_system`, each wrapped in `FScopedTransaction` and `Modify()`.
2. **Add a Python Automation & Verification Helper (`kesher_niagara_verify.py`):**
   Support asset creation/duplication, `UNiagaraPythonEmitter`/`UNiagaraPythonModule` inspection, runtime `UNiagaraComponent` variable sweeps, and ticking-world / simulation-cache particle count checks so the agent catches zero-particle emitters automatically.
3. **Expose Typed Niagara Tools & Schema Validation in KesherAI:**
   Register structured tools for system/emitter/module inspection, stack editing, typed user parameters (`Float`, `Vector`, `LinearColor`, `StaticMesh`, `Texture`, `Object`), and scalability/culling checks.
4. **Add Visual & Telemetry Feedback:**
   Capture viewport snapshots after Niagara edits and surface key performance guardrails (CPU vs. GPU sim choice, emitter/material batching, and bounds/significance culling).

---

## 5. Language and Runtime Suitability
* **C++17 (`UnrealBuildTool` Editor Module):** Required for deep `UNiagaraSystem`, `UNiagaraEmitter`, `UNiagaraScriptSource`, stack/view-model manipulation, user parameter creation, and `FScopedTransaction` editor undo (`Niagara` & `NiagaraEditor` modules).
* **Python 3.11+ (Embedded UE5.8 Python):** Best for asset creation/duplication, `UNiagaraPythonEmitter` / `UNiagaraPythonModule` inspection, runtime `UNiagaraComponent` variable testing, and automated ticking-world / simulation-cache verification scripts.
* **TypeScript (KesherAI MCP / Agent Client):** Provides typed tool schemas, dry-run/transaction guards, and multimodal verification loops inside KesherAI.
* **What to measure first:** Simulation-cache / ticking-world non-zero particle counts after emitter/module/user-parameter edits (since compile status can be `UpToDate` with zero spawned particles) and single-step `Ctrl+Z` / `FScopedTransaction` undo integrity.

---

## Public Sources Named
1. `IvanMurzak/Unreal-MCP` — `UnrealAINiagara` Extension (UE 5.7 / 5.8)
2. Unreal Engine 5.8 C++ API — `UNiagaraScriptSource` (`NiagaraScriptSource.h`)
3. Unreal Engine 5.8 C++ API — `UNiagaraPythonEmitter`
4. Epic Games Developer Community — Using Niagara in C++
5. Unreal Engine Documentation — System and Emitter Module Reference for Niagara Effects
6. Unreal Engine Documentation — Measuring Performance in Niagara
7. Unreal Engine Forums — Default Values for User Exposed Params in Niagara
8. MoreVFX Academy — Complete Guide to Niagara VFX Optimization in Unreal Engine

Tasks: [L] Build C++ UE5.8 KesherNiagaraBridge editor module supporting emitter/module stack editing, renderers, user parameters, compilation, and FScopedTransaction undo; [M] Implement Python helper for Niagara asset creation/duplication, runtime UNiagaraComponent variable overrides, and ticking-world / simulation-cache particle count verification; [S] Expose typed Niagara user-parameter and scalability tools with schema validation in KesherAI's Unreal toolset.

## Sources

- [IvanMurzak/Unreal-MCP - UnrealAINiagara Extension](https://github.com/IvanMurzak/Unreal-MCP/blob/main/extensions/UnrealAINiagara/README.md)
- [UNiagaraScriptSource - Unreal Engine C++ API](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/NiagaraEditor/UNiagaraScriptSource)

## Tasks

- L: Build C++ UE5.8 KesherNiagaraBridge editor module supporting emitter/module stack editing, renderers, user parameters, compilation, and FScopedTransaction undo. (done when: Agent can create a Niagara system, add/configure emitters, modules, renderers, and system user parameters, compile without errors, and undo cleanly with Ctrl+Z in UE 5.8.)
- M: Implement Python helper for Niagara asset creation/duplication, runtime UNiagaraComponent variable overrides, and ticking-world / simulation-cache particle count verification. (done when: Verification step reports non-zero particle counts during active ticking even when compile status reports UpToDate.)
- S: Expose typed Niagara user-parameter and scalability tools with schema validation in KesherAI's Unreal toolset. (done when: Agent creates typed User Parameters and updates scalability settings through KesherAI tools with schema validation.)

## Language and weight

- **C++17 (`UnrealBuildTool` Editor Module):** Required for deep `UNiagaraSystem`, `UNiagaraEmitter`, `UNiagaraScriptSource`, stack/view-model manipulation, user parameter creation, and `FScopedTransaction` editor undo (`Niagara` & `NiagaraEditor` modules).
- **Python 3.11+ (Embedded UE5.8 Python):** Best for asset creation/duplication, `UNiagaraPythonEmitter` / `UNiagaraPythonModule` inspection, runtime `UNiagaraComponent` variable testing, and automated ticking-world / simulation-cache verification scripts.
- **TypeScript (KesherAI MCP / Agent Client):** Provides typed tool schemas, dry-run/transaction guards, and multimodal verification loops inside KesherAI.
- **What to measure first:** Simulation-cache / ticking-world non-zero particle counts after emitter/module/user-parameter edits (since compile status can be `UpToDate` with zero spawned particles) and single-step `Ctrl+Z` / `FScopedTransaction` undo integrity.
