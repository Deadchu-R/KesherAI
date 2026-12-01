# KesherAI engines: adopt the official…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#38 — Adopting Official Unity CLI 1.0 & `com.unity.pipeline` as KesherAI's Unity Backend

## 1. Executive Summary
With the release of **Unity CLI 1.0** and **Unity Pipeline package `com.unity.pipeline` 1.0.0** on **November 17, 2026** (announced at Unite Tokyo; https://unity.com/the-unity-cli-1.0-is-here), Unity provides a first-party, native terminal and automation interface built specifically around coding agents, CI pipelines, and live Unity Editor sessions (**Unity 6.0 LTS and newer**).

For **KesherAI**, adopting **Unity CLI 1.0 + `com.unity.pipeline`** as the primary Unity 6+ backend replaces fragile custom TCP/WebSocket Editor servers and deprecated in-Editor MCP servers (`com.unity.ai.assistant`'s embedded MCP server) with:
1. **Live Editor Lifecycle & Readiness Control:** Opening projects (`unity open`), waiting for command readiness (`unity open --until-ready` / `unity status --until-ready`), running registered `[CliCommand]` methods or in-memory C# snippets (`unity command script eval`) without triggering full script domain reloads, and checking compilation (`unity recompile`) or console logs (`unity logs --console`).
2. **Blocking Dialog Visibility & Resolution:** Addressing one of the biggest headless/agent failure modes in Unity—hidden modal popups (such as unsaved scene prompts or upgrade dialogs) that previously wedged automated runs—through dialog inspection (`GET /api/dialog` / dialog detection) and programmatic dialog handling in CLI 1.0, paired with non-interactive CI flags (`--non-interactive`, `--yes`) and explicit exit codes.
3. **Target Builds, Testing & Project Auditing:** Running builds against an open Editor or target platform (`unity build --target`, plus `ProjectSettings/UnityCliConfig.json` defaults and `unity pipeline cloud-build`), executing EditMode/PlayMode tests (`unity test`), and auditing projects (`unity projects audit`).

---

## 2. Competitor & Ecosystem Analysis

### A. Official Unity CLI 1.0 & Pipeline Package (`com.unity.pipeline`)
* **Links:** [unity.com/the-unity-cli-1.0-is-here](https://unity.com/the-unity-cli-1.0-is-here) | [docs.unity.com/en-us/unity-cli/unity-cli](https://docs.unity.com/en-us/unity-cli/unity-cli) | [docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package](https://docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package) | [unity.com/blog/meet-the-unity-cli](https://unity.com/blog/meet-the-unity-cli)
* **What it does:** Ships as a native binary on Windows, macOS, and Linux (distributed via Unity Hub, install scripts, Homebrew `unity-cli`, winget MSIX, and APT) with `unity self-update` (retaining the last three versions for rollback) and per-project version pinning in `ProjectSettings/UnityCliConfig.json`. Paired with `com.unity.pipeline` on **Unity 6.0 LTS+**, it exposes a localhost HTTP API to a running Editor (or dev Player via `--runtime`), supports custom `[CliCommand]` / `[CliArg]` C# methods, live `unity command script eval` execution without project recompile, `unity recompile`, `unity test`, `unity build --target`, `unity projects audit`, `unity vcs`, `unity mcp` (and `unity mcp --cli-tools`), and `unity skill install`.

### B. `CoplayDev/unity-mcp` (MCP for Unity)
* **Links:** [github.com/CoplayDev/unity-mcp](https://github.com/CoplayDev/unity-mcp) | [coplaydev.github.io/unity-mcp/](https://coplaydev.github.io/unity-mcp/)
* **What it does:** Open-source (MIT) C# Editor plugin + Python (`uv`) MCP server supporting **Unity 2021.3 LTS through 6.x**, offering ~50 tools across 10 groups (scenes, GameObjects, prefabs, materials, scripts, VFX, animation, UI, testing, Roslyn script validation, and playtest automation) over stdio or HTTP `/mcp` with multi-Editor instance routing.
* **Role alongside Unity CLI 1.0:** Essential when KesherAI targets **pre-Unity 6 Editors (e.g., Unity 2021.3 / 2022.3 LTS)** where `com.unity.pipeline` is unsupported, or when a rich pre-packaged 50-tool MCP surface is desired on older Unity versions.

### C. `IvanMurzak/Unity-MCP` (`com.ivanmurzak.unity.mcp` & `unity-mcp-cli`)
* **Links:** [github.com/ivanmurzak/unity-mcp](https://github.com/ivanmurzak/unity-mcp) | [github.com/ivanmurzak/unity-ai-animation](https://github.com/ivanmurzak/unity-ai-animation)
* **What it does:** Open-source (Apache-2.0 plugin / MIT extensions) C# Unity package + `unity-mcp-cli` (Node.js 22.14+) supporting **Unity 2022.3 and 6.x** across Windows, macOS, and Linux, featuring `[AiTool]` attributes, RQL queries/mutations, optional extensions (ProBuilder, Animation, Niagara), and local (`127.0.0.1` with optional authorization token) or cloud relay transport.
* **Role alongside Unity CLI 1.0:** Strong reference for RQL/extension authoring and legacy Unity 2022.3 LTS support, while Unity CLI 1.0 + `com.unity.pipeline` provides native first-party Editor readiness, dialog awareness, and `unity build --target` integration on Unity 6+.

### D. `GameCI` (`game-ci/unity-builder`) & `RageAgainstThePixel/unity-cli`
* **Links:** [game.ci/docs/github/builder/](https://game.ci/docs/github/builder/) | [github.com/RageAgainstThePixel/unity-cli](https://github.com/RageAgainstThePixel/unity-cli)
* **What they do:** `GameCI` provides containerized CI/CD player builds across platforms and build profiles, while `RageAgainstThePixel/unity-cli` highlights delegating standard Editor/project/build/test automation to Unity's official CLI.

---

## 3. What to Take and What to Leave for KesherAI

### What to Take
* **Official Unity CLI 1.0 + `com.unity.pipeline` as Primary Backend on Unity 6.0 LTS+:** Use `unity open`, `unity status --until-ready`, `unity command`, `unity command script eval`, `unity recompile`, `unity test`, `unity build --target`, and `ProjectSettings/UnityCliConfig.json` instead of maintaining a proprietary Editor HTTP/WebSocket daemon for Unity 6+.
* **Explicit Dialog Detection, Non-Interactive Guardrails & Readiness Retry:** Use `--non-interactive` / `--yes`, inspect/handle blocking dialogs in CLI 1.0 so sessions do not hang on unseen popups, and add a readiness verification loop around `unity status --until-ready` (guarding against `UUM-163276` where status can report starting/reloading and require re-checking before issuing dependent commands).
* **Fallback Adapter for Pre-Unity 6 (`2021.3` / `2022.3 LTS`):** Keep a secondary fallback path (`CoplayDev/unity-mcp` or `IvanMurzak/Unity-MCP`) when a user opens an older Unity LTS project where `com.unity.pipeline` is unavailable.

### What to Leave
* **Leave out Unity's Deprecated In-Editor MCP Server (`com.unity.ai.assistant` MCP):** Unity has deprecated the in-Editor MCP server in `com.unity.ai.assistant` in favor of Unity CLI (`unity mcp` / `unity command`).
* **Leave out Unbounded `--yolo` / Auto-Dismissing Destructive Prompts Without Policy:** Even though CLI 1.0 can see and answer blocking dialogs, destructive actions (such as discarding unsaved scene changes or overwriting builds) should surface clear state/logs to KesherAI rather than silently dropping work.

---

## 4. Concrete Plan for KesherAI

1. **Implement a `UnityCliBackend` Adapter (`UnityCliAdapter.ts`):**
   Detect installed `unity` CLI and project `ProjectSettings/ProjectVersion.txt` (`6000.x` vs. `2022.3` / `2021.3`). For Unity 6+, run `unity pipeline install` / `unity pipeline editors` and drive the Editor via `unity` commands with `--format json` / `--format ndjson`.
2. **Build Project Open, `--until-ready` & Dialog/Busy State Handling:**
   Open projects via `unity open`, wait for readiness with `unity status --until-ready` (with a bounded re-poll guard if the Editor is mid-domain-reload), classify busy/dialog/network exit codes, and surface active dialog prompts to the user or policy handler so runs never hang silently.
3. **Add Command Evaluation, Recompile, Test & `unity build --target` Tools:**
   Expose KesherAI agent tools for `unity command script eval` (fast read/query snippets without full domain reload), `[CliCommand]` execution, `unity recompile` (with `--strict` option), `unity test` (EditMode/PlayMode XML output), and `unity build --target` (reading/writing `ProjectSettings/UnityCliConfig.json` build targets/profiles).
4. **Add Pre-Unity 6 Fallback & KesherAI Skill Integration:**
   Install/expose Unity's CLI skill (`unity skill install`) to KesherAI's coding agents, and automatically fall back to a community MCP bridge (`CoplayDev/unity-mcp` or `IvanMurzak/Unity-MCP`) for projects on Unity 2022.3 LTS or earlier.

---

## 5. Language and Runtime Suitability
* **TypeScript (Node.js 22+ / KesherAI Unity Engine Adapter & MCP Bridge):** Best for orchestrating `unity` CLI invocations (`unity open --until-ready`, `unity status --until-ready`, `unity command script eval`, `unity recompile`, `unity test`, `unity build --target`), parsing `--format json` / `--format ndjson` streams, handling dialog-blocking / busy exit codes, and integrating with KesherAI's agent loop and UI.
* **C# (.NET Standard 2.1 / Unity Editor Assembly with `[CliCommand]` & `[CliArg]`):** Best for project-specific deterministic editor/authoring commands registered via `Unity.Pipeline.Commands` (`AuthoringUndoScope`, `[CliCommand]`), running live inside Unity 6.0 LTS+ Editors without project-wide recompiles on every inspection.
* **What to measure first:** Command round-trip latency and `--until-ready` stability across domain reloads (noting Issue `UUM-163276` where `unity status --until-ready` can return early during a domain reload and require retry/backoff) plus `unity build --target` wall-clock build time and structured error diagnostics.

---

## Public Sources Named
1. **Unity — Unity CLI 1.0 is here (Nov 17, 2026)** — [unity.com/the-unity-cli-1.0-is-here](https://unity.com/the-unity-cli-1.0-is-here)
2. **Unity Discussions — The Unity CLI 1.0 is here (Nov 17, 2026)** — [discussions.unity.com/t/the-unity-cli-1-0-is-here/1742101](https://discussions.unity.com/t/the-unity-cli-1-0-is-here/1742101)
3. **Unity Docs — Introduction to the Unity command-line interface (CLI)** — [docs.unity.com/en-us/unity-cli/unity-cli](https://docs.unity.com/en-us/unity-cli/unity-cli)
4. **Unity Docs — Use the Unity command-line interface (CLI)** — [docs.unity.com/en-us/unity-cli/use-unity-cli](https://docs.unity.com/en-us/unity-cli/use-unity-cli)
5. **Unity Docs — Unity Pipeline package (`com.unity.pipeline`)** — [docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package](https://docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package)
6. **Unity Docs — Unity CLI as the replacement for the in-Editor MCP server** — [docs.unity.com/en-us/unity-cli/replace-mcp-server-unity-cli](https://docs.unity.com/en-us/unity-cli/replace-mcp-server-unity-cli)
7. **Unity Blog — Meet the Unity CLI: manage Unity from your terminal (July 20, 2026)** — [unity.com/blog/meet-the-unity-cli](https://unity.com/blog/meet-the-unity-cli)
8. **Unity Blog — CICD Made Easier with Unity CLI (Sept 15, 2026)** — [unity.com/blog/cicd-made-easier-with-unity-cli](https://unity.com/blog/cicd-made-easier-with-unity-cli)
9. **Unity Learn — Introduction to Unity CLI** — [learn.unity.com/tutorial/introduction-to-unity-cli](https://learn.unity.com/tutorial/introduction-to-unity-cli)
10. **Unity 6.6 User Manual — Pipeline Documentation (`[email]`)** — [docs.unity3d.com/Packages/[email]/manual/index.html](https://docs.unity3d.com/Packages/[email]/manual/index.html)
11. **Unity 6.6 User Manual — Connectivity (`[email]`, `/api/dialog`)** — [docs.unity3d.com/Packages/[email]/manual/connectivity.html](https://docs.unity3d.com/Packages/[email]/manual/connectivity.html)
12. **Unity Issue Tracker — `unity status --until-ready` returns during a domain reload (`UUM-163276`)** — [issuetracker.unity.com/issues/27859/unity-status-until-ready-returns-during-a-domain-reload](https://issuetracker.unity.com/issues/27859/unity-status-until-ready-returns-during-a-domain-reload)
13. **GitHub `Unity-Technologies/unity-agent-plugin` — `config-hub.md` (`UnityCliConfig.json`)** — [github.com/Unity-Technologies/unity-agent-plugin/blob/main/skills/unity-cli/references/config-hub.md](https://github.com/Unity-Technologies/unity-agent-plugin/blob/main/skills/unity-cli/references/config-hub.md)
14. **GitHub `CoplayDev/unity-mcp` — MCP for Unity** — [github.com/CoplayDev/unity-mcp](https://github.com/CoplayDev/unity-mcp)
15. **GitHub `ivanmurzak/unity-mcp` — AI Skills, MCP Tools, and CLI for Unity Engine** — [github.com/ivanmurzak/unity-mcp](https://github.com/ivanmurzak/unity-mcp)
16. **StraySpark — Unity MCP vs Unity CLI in 2026 (Oct 21, 2026)** — [www.strayspark.studio/blog/unity-mcp-vs-unity-cli-2026](https://www.strayspark.studio/blog/unity-mcp-vs-unity-cli-2026)

Tasks: [M] Implement UnityCliAdapter using Unity CLI 1.0 and com.unity.pipeline (--format json/ndjson) to open projects, wait for ready, and manage pipeline setup on Unity 6.0 LTS+; [M] Add blocking-dialog detection/handling, busy/reload readiness retry guard, and structured exit-code reporting so agent runs never hang silently; [M] Expose KesherAI tools for unity command script eval, registered [CliCommand] execution, unity recompile, unity test, and unity build --target; [S] Add pre-Unity 6 fallback adapter routing and Unity CLI skill integration for KesherAI agents.

## Sources

- [Unity CLI 1.0 is here](https://unity.com/the-unity-cli-1.0-is-here)
- [The Unity CLI 1.0 is here - Unity Discussions](https://discussions.unity.com/t/the-unity-cli-1-0-is-here/1742101)
- [Introduction to the Unity command-line interface (CLI)](https://docs.unity.com/en-us/unity-cli/unity-cli)
- [Use the Unity command-line interface (CLI)](https://docs.unity.com/en-us/unity-cli/use-unity-cli)
- [Unity Pipeline package - Unity CLI Documentation](https://docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package)
- [Unity CLI as the replacement for the in-Editor MCP server](https://docs.unity.com/en-us/unity-cli/replace-mcp-server-unity-cli)
- [Meet the Unity CLI: manage Unity from your terminal](https://unity.com/blog/meet-the-unity-cli)
- [CICD Made Easier with Unity CLI](https://unity.com/blog/cicd-made-easier-with-unity-cli)
- [Introduction to Unity CLI - Unity Learn](https://learn.unity.com/tutorial/introduction-to-unity-cli)
- [Pipeline Documentation - Unity 6.6 User Manual](https://docs.unity3d.com/Packages/[email]/manual/index.html)
- [Connectivity | Unity Pipeline - Unity 6.6 User Manual](https://docs.unity3d.com/Packages/[email]/manual/connectivity.html)
- [unity status --until-ready returns during a domain reload (UUM-163276)](https://issuetracker.unity.com/issues/27859/unity-status-until-ready-returns-during-a-domain-reload)
- [config-hub.md - Unity-Technologies/unity-agent-plugin](https://github.com/Unity-Technologies/unity-agent-plugin/blob/main/skills/unity-cli/references/config-hub.md)
- [CoplayDev/unity-mcp - GitHub](https://github.com/CoplayDev/unity-mcp)
- [ivanmurzak/unity-mcp - GitHub](https://github.com/ivanmurzak/unity-mcp)
- [Unity MCP vs Unity CLI in 2026 - StraySpark](https://www.strayspark.studio/blog/unity-mcp-vs-unity-cli-2026)

## Tasks

- M: Implement UnityCliAdapter using Unity CLI 1.0 and com.unity.pipeline (--format json/ndjson) to open projects, wait for ready, and manage pipeline setup on Unity 6.0 LTS+. (done when: UnityCliAdapter opens Unity 6+ projects, installs/verifies com.unity.pipeline, waits for Editor readiness, and parses structured JSON/NDJSON output.)
- M: Add blocking-dialog detection/handling, busy/reload readiness retry guard, and structured exit-code reporting so agent runs never hang silently. (done when: Blocking Editor dialogs are surfaced/handled instead of hanging indefinitely, domain-reload readiness checks re-verify before issuing commands, and exit codes map cleanly to agent statuses.)
- M: Expose KesherAI tools for unity command script eval, registered [CliCommand] execution, unity recompile, unity test, and unity build --target. (done when: Agent can run live script eval, execute custom [CliCommand] methods, check script compilation with unity recompile, run tests, and trigger unity build --target with build diagnostics.)
- S: Add pre-Unity 6 fallback adapter routing and Unity CLI skill integration for KesherAI agents. (done when: Projects on Unity 2022.3 or earlier route cleanly to a fallback MCP adapter, and KesherAI agents can load Unity CLI skills.)

## Language and weight

- **TypeScript (Node.js 22+ / KesherAI Unity Engine Adapter & MCP Bridge):** Best for orchestrating `unity` CLI invocations (`unity open --until-ready`, `unity status --until-ready`, `unity command script eval`, `unity recompile`, `unity test`, `unity build --target`), parsing `--format json` / `--format ndjson` streams, handling dialog-blocking / busy exit codes, and integrating with KesherAI's agent loop and UI.
- **C# (.NET Standard 2.1 / Unity Editor Assembly with `[CliCommand]` & `[CliArg]`):** Best for project-specific deterministic editor/authoring commands registered via `Unity.Pipeline.Commands` (`AuthoringUndoScope`, `[CliCommand]`), running live inside Unity 6.0 LTS+ Editors without project-wide recompiles on every inspection.
- **What to measure first:** Command round-trip latency and `--until-ready` stability across domain reloads (noting Issue `UUM-163276` where `unity status --until-ready` can return early during a domain reload and require retry/backoff) plus `unity build --target` wall-clock build time and structured error diagnostics.
