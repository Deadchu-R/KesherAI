# KesherAI architecture audit

Date: 2026-12-08. Version audited: `0.6.601` (`package.json`). Read-only audit; no application code was changed.

**Method.** Directory listings, `wc -l`, import greps, a Tarjan cycle check over all non-type relative imports (`packages/core`, `agent`, `shared`, `apps/web`, `apps/desktop`), and targeted reads of the entry points. Line counts exclude `*.test.ts`.

**Legend.** **[V]** means verified in the code (with file:line). **[I]** means inferred from names, comments or partial reads; confirm it before you act on it.

**Prior work.** `docs/ARCHITECTURE_REVIEW.md` (2026-11-13) covered `packages/core` only. This audit refers to it where things have changed since then.

---

## 0. Size at a glance [V]

| Area | Source lines | Test files | Notes |
| --- | ---: | ---: | --- |
| `packages/core` | 180,658 | 619 | 754 source files. 146 route files under `routes/` with about 1,439 `app.get/post/put/delete/patch` handlers |
| `apps/web` | 104,371 | 141 | 649 files, 99 pages, 144 `lazy(` sites |
| `packages/shared` | 35,192 | 127 | 147 files; `index.ts` barrel re-exports 121 modules |
| `apps/hub` | 13,937 | 18 | Cloud relay (Durable Object) plus hub page. **Also 74 committed generated `.js` files (15,313 lines) in `apps/hub/public/js`** |
| `packages/agent` | 8,671 | 34 | `AgentSession` loop |
| `apps/desktop` | 7,170 | 20 | Electron shell |
| `packages/companion` | 3,057 | 13 | Tray companion |
| `packages/providers` | 2,935 | 16 | OpenAI-compatible, Anthropic, ComfyUI |
| `packages/downloads` | 2,432 | 11 | Downloader, Hugging Face, parallel ranges, verify |
| `packages/plugin-sdk` | 322 | 1 | |
| `plugins/*` | about 12k JS | – | image, video, sound and model editors are plain `ui/*.js` (largest: `model-editor/ui/editor.js` 2,533) |

---

## 1. High-level architecture

**What it really is.** KesherAI is **a local Fastify HTTP server (`@kesher/core`, port 7420) plus a React SPA that it serves.** Electron is a thin shell around them. The UI talks to the core almost only over **HTTP + SSE** (`fetch` and `EventSource` with a token), not over Electron IPC. Electron IPC is used for only two things:
- **(a)** OS-native actions through `window.kesherDesktop`;
- **(b)** a typed message bridge between the Electron main process and the core running in a `utilityProcess`.

The same server also serves the phone app (through the hub relay or Tailscale), the browser version and `/v1` OpenAI- and Anthropic-compatible clients.

```mermaid
flowchart LR
  subgraph Electron["apps/desktop (Electron 33)"]
    MAIN["Main process<br/>main.ts 1,561 l.<br/>windows, tray, global keys,<br/>21 ipcMain 'kesher:*' channels,<br/>auto-update, safeStorage"]
    PRE["preload.cts (77 l.)<br/>contextBridge → window.kesherDesktop<br/>(zoom, pick files/folder, openPath, runFile,<br/>chat PDF, lens, dictation, browser pane,<br/>computers, restart, startup)"]
    WIN["BrowserWindows ×5<br/>(main, game, text helper, lens, dictation)<br/>contextIsolation, sandbox, no nodeIntegration"]
    PANE["browser-pane.ts (1,202 l.)<br/>WebContentsView tabs;<br/>background-host.ts offscreen window"]
    SRV["utilityProcess: server-host.ts<br/>(server.separateProcess, default on;<br/>falls back to in-process after 15 s)"]
    WRK["Worker copy of core :7461<br/>worker.ts (self-work, installed copy only)"]
  end

  subgraph Renderer["apps/web (React SPA, served by core)"]
    UI["App.tsx · pages/Conversation.tsx (1,545 l.)<br/>surfaces.ts registry (artifact panels:<br/>doc/sheet/deck/canvas/plugin surfaces)"]
  end

  subgraph Core["packages/core — Fastify @127.0.0.1:7420 (0.0.0.0 when remote is on)"]
    CKS["createKesherServer (server.ts 216–1707)<br/>KesherServices: 115 fields"]
    ROUTES["routes/* (146 files)<br/>server/routes.ts registerRoutes"]
    CONV["ConversationManager<br/>conversations.ts 2,648 l."]
    AGENT["@kesher/agent AgentSession<br/>session.ts 2,767 l."]
    TR["tool-router.ts<br/>(words + tiny call to loaded model)"]
    GATE["gate/chat-gate.ts · classify.ts<br/>quick / big / plan"]
    TOOLS["Tool families: chat-tools-media/-work/-games,<br/>computer, MCP (mcp.ts), skills,<br/>plugin tools, canvas/docs/decks/sheets"]
    ASSETS["AssetStore (assets.ts) +<br/>docs/decks/sheets/canvas stores"]
    REG["@kesher/providers ProviderRegistry<br/>openai-compatible · anthropic · comfyui<br/>+ free-cloud pool, Copilot"]
    GUARD["GpuGuard (gpu-guard.ts 813 l.)<br/>idle unload per engine, temp, RAM"]
    POOL["CpuPool (cpu-pool.ts 530 l.)<br/>roles: gate > chat > watchdog ><br/>translator > embeddings"]
    GAME["game-signal.ts + heavy-app.ts (10 s)<br/>+ game-watch.ts (30 s / 10 min)"]
    PROCS["llama-procs.ts<br/>orphan reaper / real RSS"]
    DL["@kesher/downloads DownloadManager<br/>huggingface.ts, parallel ranges, verify"]
    PH["PluginHost (plugins.ts) →<br/>plugin-process.ts (Node permission model)"]
    HUBC["hub-client.ts (2,025 l.)<br/>6 timers"]
    INBOX["TaskInbox (inbox-runner.ts 6,413 l.)<br/>external agents, Gemini reader"]
  end

  subgraph Runners["Child processes / local runners"]
    LS_MAIN["llama-server (main chat model)<br/>llamacpp.ts, routes/engine.ts"]
    LS_SIDE["llama-server side engine<br/>(small/translation model) side-engine.ts"]
    LS_POOL["llama-server router mode<br/>(--models-preset) or one per role<br/>server/build-cpu-pool.ts"]
    COMFY["ComfyUI (Python/uv)<br/>comfy-manager.ts"]
    SDCPP["stable-diffusion.cpp (sdcpp.ts)"]
    WHISPER["whisper-server/-cli (whisper.ts)"]
    FF["ffmpeg (ffmpeg.ts)"]
    PY["uv/Python tools: chatterbox, p3sam,<br/>lipsync, bg-remove"]
    KOK["kokoro / speakers<br/>(worker_threads)"]
    EXT["git, tailscale, cloudflared, tor,<br/>Unreal/Unity/Godot bridges"]
  end

  CLOUD["Cloud providers<br/>(Anthropic, OpenAI-compatible, Gemini,<br/>free-cloud pool)"]
  HUB["apps/hub (Cloudflare DO relay)<br/>phone / remote"]
  HF["huggingface.co"]

  WIN -- loads http://127.0.0.1:7420 --> UI
  PRE <--> |ipcRenderer.invoke 'kesher:*'| MAIN
  WIN --- PRE
  MAIN <--> |IpcBridge req/ev<br/>ipc-bridge.ts / server-protocol.ts| SRV
  SRV --> CKS
  MAIN --> PANE
  MAIN --> WRK
  UI -- "HTTP /api/* + SSE (EventSource ?token)" --> ROUTES
  ROUTES --> CONV --> AGENT
  AGENT -- route hook --> TR
  AGENT -- route hook --> GATE
  GATE -- AskJson --> POOL
  TR --> REG
  AGENT --> TOOLS
  AGENT -- modelTurnFor --> REG
  TOOLS --> ASSETS
  TOOLS --> PH
  REG --> LS_MAIN
  REG --> LS_SIDE
  REG --> COMFY
  REG --> CLOUD
  POOL --> LS_POOL
  GUARD -. idle unload / refuse .-> LS_MAIN
  GUARD -. idle unload .-> LS_SIDE
  GUARD -. /free .-> COMFY
  GAME -. setStopped / refuse .-> POOL
  GAME -. gameBlockedMessage .-> GUARD
  PROCS -. reap orphans .-> LS_POOL
  PROCS -. reap orphans .-> LS_MAIN
  DL --> HF
  DL -- GGUF/safetensors into models dir --> LS_MAIN
  TOOLS --> WHISPER
  TOOLS --> FF
  TOOLS --> SDCPP
  TOOLS --> PY
  TOOLS --> EXT
  HUBC <--> HUB
  INBOX --> CLOUD
```

**Notes on the diagram**

- **Server process.**
  - `startCore()` in `apps/desktop/src/main.ts:168–` first reuses a running core (`/api/health`).
  - Otherwise it forks `utilityProcess` (`main.ts:185`) through `server-child.ts` and `server-supervisor.ts`.
  - If that is not healthy in 15 s, it falls back to `import("@kesher/core")` and `createKesherServer` **inside the main process** (`main.ts:203–`). [V]
- **Preload surface** (`preload.cts`). It exposes only `window.kesherDesktop`: `setZoom`, `saveChatPdf`, `textPaste`, `dictateDone`, `onDictateStop`/`onDictateStart`, `lens`, `keys`, `refocus`, `pickFolder`, `pickFiles`, `pathOf`, `startup`, `restart`, `openPath`, `runFile`, `computers`, `connectComputer`, `openComputer`, `openDevice`, `forgetComputer`, and `browser.{call,onState,privateTabs}`. No generic `invoke` is exposed. [V]
- **Dependency injection into core.** The Electron-only capabilities reach the core as `KesherServerOptions` callbacks (`renderPdf`, `notify`, `screen`, `displays`, `secrets`, `workerHost`, `updates`, `appMetrics`, …; `main.ts:205–240`). This is a good seam. [V]
- **CPU router.**
  - `CPU_ROLES = ["gate","chat","watchdog","translator","embeddings"]` (`cpu-pool.ts:24`).
  - The engine is llama.cpp **router mode** (`--models-preset`, build ≥ 7400), or one `llama-server` per role (`server/build-cpu-pool.ts:4–7,27`).
  - The gate's model is the pool's `gate` role (`server/build-gate.ts`). [V]
- **Hugging Face downloader.** `packages/downloads/src/downloader.ts` (994 lines) and `huggingface.ts`. The core attaches the HF token per request (`server.ts:1624`) and restores `downloads.json` at start. Downloaded models are found by `model-scan.ts` and `Library`, then loaded by `routes/engine.ts` (`loadModel`). [V]

---

## 2. Prompt-to-response data flow

```mermaid
sequenceDiagram
  autonumber
  participant UI as apps/web App.tsx / Conversation.tsx
  participant API as Fastify routes/library.ts
  participant CM as ConversationManager (conversations.ts)
  participant S as AgentSession.run (agent/session.ts:1783)
  participant TR as tool-router.ts (router.route)
  participant G as ChatGate (gate/chat-gate.ts, classify.ts)
  participant P as CpuPool role "gate" (llama-server router)
  participant MT as modelTurnFor (model-turn.ts) → ProviderRegistry
  participant LLM as llama-server (GpuGuard) / cloud provider
  participant T as Tool (tool.gate → tool.run)
  participant A as AssetStore / docs·decks·sheets·canvas

  UI->>API: POST /api/conversations/:id/messages {text, web, steer, voice} (App.tsx:208)
  API->>CM: send(id, text, opts) (library.ts:611 → conversations.ts:1378)
  alt session busy
    CM-->>CM: push to session.queued (steer joins running turn)
    CM-->>UI: {queued: n}
  else idle
    CM->>CM: sendNow (conversations.ts:1588): parse [Unreal/Unity project] headers,<br/>toolsFor(kind,id) (≈371–410), promptFor, @helper, voice brief
    CM->>S: session.setTools / systemPrompt, start run()
  end
  S->>S: UserPromptSubmit hooks (session.ts:1791–)
  S->>CM: opts.route(text) (conversations.ts ≈1121)
  CM->>TR: route(text, toolNames, toolsOff) — words, then tiny JSON call to loaded model
  CM->>G: gateRoute(id,text) (conversations.ts:1725) → classifyMessage (3 s budget, ≤1200 chars)
  G->>P: AskJson (CPU pool gate role; may load the model on first use)
  P-->>G: route = quick | big | plan
  alt quick
    G-->>S: GateTurn (gate-turn.ts gateModelTurn, light tools only, answer by:"gate")
  else plan
    G-->>S: plan card → PlanRunner (gate/plan-runner.ts) runs models step by step
  else big
    CM->>CM: autoRoute (Auto chats) / small model for simple turns / gateAck "loading X"
  end
  CM-->>S: {tools, note, small?, gate?, translate?}
  loop agent steps
    S->>MT: model turn (stream)
    MT->>LLM: /v1/chat/completions (openai-compatible.ts) or Anthropic Messages
    Note over LLM: GpuGuard touch / refuses while game signal is on (local only)
    LLM-->>S: deltas + tool calls
    S->>T: tool.gate(args) (session.ts:2505) → ask/allow
    T->>T: tool.run(args, ctx) (session.ts:2584)
    T->>A: write doc/deck/sheet/canvas/media asset
    T-->>S: result text (may carry a surface address #/s/plugin/surface/item)
    S-->>API: emit AgentEvent (assistant_delta, tool, info…)
  end
  S->>CM: polishAnswer (translator, CPU pool or side engine)
  API-->>UI: SSE GET /api/conversations/:id/events?after=seq (library.ts:539; Conversation.tsx:269), 10 s ping
  UI->>UI: surfaces.ts fromResult → lazy panel (DocPanel, CanvasPanel, plugin iframe)
```

Notes:

- The router call, then the gate classification, then `autoRoute` run **one after another** before the first token. Each has its own timeout. The gate budget is 3 s (`gate/classify.ts:26`). [V]
- The worst-case added latency before the main model starts is about 3 s (gate) + router timeout + any CPU model cold load. [I]

---

## 3. Electron and codebase health

### 3.1 God files [V]

| File | Lines | Too many jobs |
| --- | ---: | --- |
| `packages/core/src/inbox-runner.ts` | **6,413** | `TaskInbox` has about 239 methods. Inside: dispatch, failover, relay providers (OpenCode, GhostCLI, Gemini, Claude), quotas, design tasks, chat-code queue, handoff, retries, git. Its single `@kesher/shared` import line names about 120 symbols |
| `packages/core/src/gemini-reader.ts` | 3,125 | `GeminiReader` (82 methods): browser automation, scheduling, parsing and storage together |
| `packages/agent/src/session.ts` | 2,767 | `AgentSession` (77 methods): loop, queue/steer, permissions/gate, external agents, worktree diffs, checkpoints |
| `packages/core/src/conversations.ts` | **2,648** | 93 methods and 184 `this.deps.*` uses. Covers tool assembly, prompt, Unreal/Unity header parsing, gate/auto routing, queue, branching, import, worktrees. **Was 1,154 lines on 2026-11-13** |
| `apps/hub/src/hub.ts` | 2,081 | Whole hub domain in one class (by design, testable without Workers) |
| `packages/core/src/hub-client.ts` | 2,025 | Relay client + 6 `setInterval` loops (`:1219–1247`) |
| `packages/core/src/server.ts` | **1,707** | `createKesherServer` runs `:216–1707` as **one function of about 1,490 lines**. It has 184 imports and a fan-out of 166 files. **Was cut to 544 lines after steps B1–B8 (ARCHITECTURE_REVIEW.md) and has grown back** |
| `apps/web/src/i18n.ts` | 1,753 | Fan-in 439 files; every UI change touches one dictionary [I: merge-conflict hotspot] |
| `apps/desktop/src/main.ts` | 1,561 | Windows ×5, tray, global keys, all 21 IPC handlers, installer, PDF, keep-awake, companion restart |
| `apps/web/src/pages/Conversation.tsx` | 1,545 | Fan-out 71 |
| `packages/core/src/computer.ts` | 1,528 | Per-OS backends still in one file (step E2 not done) |
| `packages/core/src/routes/library.ts` | 1,420 | Conversations + projects + messages + SSE |
| `packages/core/src/llamacpp.ts` | 1,295 | Install, update, args, process, archive extraction (fan-in 22) |
| `packages/core/src/config.ts` | 1,249 | One config schema for every feature |

`KesherServices` (`services.ts:66`) now has **115 fields**. It had 60 on 2026-11-13. Every route receives all of them. [V]

### 3.2 Coupling

- **Package layering is clean** [V]:
  - `shared` imports no other `@kesher/*` package.
  - `providers`, `downloads` and `agent` import only `shared`.
  - `core` imports everything below it.
  - `web` imports only `@kesher/shared` (201 sites).
  - `desktop` imports `core` and `shared`.
- **No runtime import cycles** were found in core, agent, shared, web or desktop. The check was a Tarjan SCC over non-type relative imports. [V]
- **Routes boundary.** A lint rule exists (`eslint.config.js:18–25`). Three files are exempt and still import from `routes/` [V]:
  - `server/start-engines.ts:24` → `routes/engine.loadModel`
  - `server/build-conversations.ts:38–39` → `routes/parts`, `routes/unity-scene`
  - `index.ts:24` → `routes/system`
  - `server.ts:53` also imports `ensureEngine`, `loadModel` and `modelsOnComputer` from `routes/engine.ts`. Domain logic lives in a route file.
- **Hidden coupling through `ConversationDeps`** (`conversation-deps.ts`, 32 fields) and the hand-written tool spread at `conversations.ts:410`, which concatenates about 17 families. Every new tool family means editing the manager. Steps C3/C4 of the prior review were not done. [V]
- **The shared barrel.** `packages/shared/src/index.ts` re-exports 121 modules. Only `replace-file.ts` uses `node:*`, and it is a separate export. So the web build is safe, but there are no sub-path entry points for tree-shaking clarity. [V; the effect on bundle size is I]
- **Duplicated code** [V]:
  - `replace-file.ts` and `update-helpers.ts` are copied into `packages/companion/src`.
  - `apps/hub/public/js/**` is committed `tsc` output of `apps/hub/page/*.ts` (`tsconfig.page.json` outDir). Drift between the two is possible. [I]

### 3.3 Electron-specific risks

| Topic | Finding | Status |
| --- | --- | --- |
| Window security | All 5 app windows: `contextIsolation: true, sandbox: true, nodeIntegration: false` (`main.ts:678–681, 835, 886, 990, 1050`). Each has `setWindowOpenHandler` and `will-navigate` guards. PDF windows run with `javascript: false` | [V] good |
| IPC validation | Every `ipcMain.handle` checks `fromApp(event)`: main frame + `http://127.0.0.1:<port>/` origin (`main.ts:1262`). Lens, dictation and text windows also check `event.sender`. `run-file` only runs files under KesherAI outputs (`madeByKesher`). `kesher:refocus` (`ipcMain.on`, `:1278`) has no `fromApp` check; low impact | [V] good |
| IPC organisation | All 21 channels are inline in `main.ts` as string literals, with no shared channel enum between `preload.cts` and `main.ts`. The main↔server bridge is typed and tested (`ipc-bridge.ts`, `server-protocol.ts`) | [V] messy but small |
| Preload | 77 lines, explicit API. One misplaced JSDoc (`keys` doc sits above `lens`, `preload.cts:26–29`) | [V] trivial |
| CSP | `WEB_CSP` (`server/options.ts:94`): `script-src 'self'`, `object-src 'none'`, `frame-src` limited. Sent by Fastify on `index.html` (`server.ts:1597, 1610`). Allows `style-src 'unsafe-inline'` | [V] ok |
| Permissions | The browser pane denies all permissions (`browser-pane.ts:237–238`) and `computers.ts:111–116` is scoped. **The main window session sets no `setPermissionRequestHandler`**, so Electron's default (grant) applies to the app's own origin | [V] low risk; add an allow-list |
| Main-process blocking | Core runs in a `utilityProcess` by default. **In the in-process fallback, everything the core does shares the window thread.** That includes about 50 sync fs calls (`server.ts` 6, `unity-cli.ts` 8, `updates.ts` 5…) and the memory watchdog's forced GC (`memory-watchdog.ts`). `main.ts` itself uses `readFileSync`/`writeFileSync` only for small state files (`:618, 775–776`) | [V] calls / [I] impact |
| Main-process polling | `main.ts` has 3 intervals: a 4 s tray/overlay poll that fetches `/api/agent-overlay` and rebuilds the tray menu (`:1254`), a health watch (`:325`) and a keep-awake loop (`:1390`) | [V] |
| Electron version | `electron ^33.0.0` (`apps/desktop/package.json`) | [I] likely out of upstream support by Dec 2026; check |
| Network exposure | `listen` binds `0.0.0.0` when `features.remote && config.remote.enabled` (`server.ts:1634`). `allowedOrigin` accepts any `http(s)://localhost` origin without a port (`auth.ts`), so any page on `localhost:80` may call `/api` | [V] code / [I] exploitability |

### 3.4 Memory / VRAM management

- **Two lifecycle managers with overlapping roles** [V]:
  - `GpuGuard` (`gpu-guard.ts`; defaults `:216`: chat model 10 min, ComfyUI 5, translator 5, embeddings 5).
  - `CpuPool` (`cpu-pool.ts`; its own idle timer per role, a RAM budget, "swollen" detection, game mode).
  - Overlap: the **translator** is registered with the guard as a side-engine model (`server.ts:703–712`) **and** exists as a pool role (`build-cpu-pool.ts:443`). **Embeddings** are in both too (`semantic.unloadable()` added to the guard at `server.ts:650`, and the pool's `embeddings` role).
  - `llama-procs.ts` exists because the estimates drifted (its comment: a 1.8 GB model held 7.3 GB), and it reaps orphans.
  - Result: three places decide whether a llama-server should live.
- **Game signal** [V]:
  - Sources: `game-signal.ts`, plus `heavy-app.ts` looking every 10 s, plus `game-watch.ts` (processes every 30 s, game folders every 10 min).
  - The guard refuses new local work while the signal is on.
  - **But `LIGHT_DEFAULTS.chatOnCpu: true` (`heavy-app.ts:54, 382–383`) keeps the `gate` and `chat` CPU roles running during a game.** `CpuPool` also loads interactive roles with half the threads while a game runs (`cpu-pool.ts:11`).
  - This conflicts with the owner's rule (recorded 2026-12-07) that no local model runs while a game is running. [V code / policy conflict to confirm]
- **Startup**:
  - The last model auto-loads only when `unloadAfterMinutes === 0` (`server/start-engines.ts:163`). [V] This matches "nothing loads at start".
  - ComfyUI auto-starts when `comfyui.autoStart && guard.idleComfy === 0` (`server.ts:634`). [V]
- **Polling load** [V]:
  - 84 `setInterval` sites in core (`hub-client.ts` 6, `routes/health.ts` 4, `inbox-runner.ts` 4, `tunnel.ts` 3…).
  - `downloads.refreshBusy()` runs **every 1 s** whether or not anything is downloading (`start-engines.ts:182`).
  - Web: 108 `usePoll` / `setInterval` sites. `poll.ts` backs off to 10 s for hidden tabs.
  - Each open chat SSE pings every 10 s.

### 3.5 Modularity: can heavy Game Dev / visual-scripting modules plug in?

- **What exists** [V]:
  - Plugin SDK (322 lines): `registerTool`, categories, provider factories, `ui.pages`, `ui.surfaces` (`surface.ts`).
  - Plugin backends run in a separate Node process with the permission model (`plugin-process.ts`, `plugin-runner.ts:73` refuses `child_process` without `shell`).
  - Feature toggles (`packages/shared/src/parts.ts`).
  - The web surface registry (`apps/web/src/surfaces.ts`, `BUILT_IN` at `:183`) with lazy chunks and a **gzip budget test** (`surfaces-budget.test.ts` + `scripts/measure-surfaces.mjs`). Current build: first load 398 KB gzip, chat page 515 KB gzip (`apps/web/dist/surface-sizes.json`).
- **What blocks clean plug-in** [V]:
  1. **Game-dev code is already built into core and web, not plugged in.** That is 91 files, about 24k lines matching `unreal|unity|godot|blueprint|game|engine-|fab-`: `unreal-bridge.ts` 1,288, `unity-cli.ts` 1,076, `routes/unreal.ts` 949, `unity-edit-tools.ts` 854, `BlueprintCanvas.tsx` 1,371…
  2. **There is no `registerToolGroup` and no prompt-note contribution API.** A plugin can add tools but not a "family" with notes and per-chat applicability. The hand-written spread at `conversations.ts:410` is the bottleneck.
  3. **A plugin cannot add a server-side route set, a surface React component, or a model runtime under the guard or the pool** (it can add provider factories only). Visual-scripting editors are therefore plain iframe JS: the editors in `plugins/*/ui/*.js` are 1–2.5k lines each with no build or types.
  4. **Bug:** `parts.ts:29–30` points `sound-editor` and `model-editor` at `"#/p/video-editor/editor"`. With `App.tsx:425` (`offPart`), turning either part off blocks the video editor page, and their own pages are not guarded. [V code / I symptom]
  5. Heavy chunks in `apps/web/dist/assets` (58 MB, 679 files): `ts.worker` 7.0 MB, `monaco-setup` 4.1 MB, `subset-shared` 1.8 MB. They are lazy. Only chat surfaces have budgets; pages such as `BlueprintCanvas` and `TouchEditor` (806 KB) do not. [V sizes / I page coverage]

---

## 4. Proposed refactoring plan (prioritized)

Each item is independent and meant to be approved one by one. **Rule for all items: move without changing behaviour, one item per commit, then run the tests for what changed, and the full `pnpm typecheck && pnpm lint && pnpm test` before a build.**

### Quick wins

| # | What | Why | Files | Effort | Risk | Verify |
| --- | --- | --- | --- | --- | --- | --- |
| Q1 | Fix the part page paths: `sound-editor` → `#/p/sound-editor/editor`, `model-editor` → `#/p/model-editor/editor` | A real bug: the wrong part gates the video editor | `packages/shared/src/parts.ts:29–30` | S | Low | Unit test that every part's `pages[0]` starts with `#/p/<plugin>/` when `plugin` is set. Toggle the parts in Settings |
| Q2 | Decide the game-time policy: default `chatOnCpu: false` (or make the light profile stop the gate/chat roles too), and add a test that no local role loads while `GameSignal.active` | Owner rule: no local models during games. Today the gate and chat stay on the CPU | `heavy-app.ts:54, 382`, `cpu-pool.ts` (`INTERACTIVE`) | S | Medium (chat on the PC becomes cloud-only while gaming) | Test with a fake signal; check `/api/cpu-pool` status while a game runs |
| Q3 | `refreshBusy` only while a download is active (start/stop the 1 s timer on download events) | A constant 1 Hz wake-up with nothing to do | `server/start-engines.ts:182`, `packages/downloads/src/downloader.ts` | S | Low | Test: no timer while the queue is empty; downloads still slow down while chatting |
| Q4 | Move the IPC channel names into one `const` map shared by `preload.cts` and `main.ts`; add `fromApp` to `kesher:refocus` | Removes string drift; makes validation consistent | `apps/desktop/src/main.ts`, `preload.cts`, new `ipc-channels.ts` | S | Low | `pnpm --filter @kesher/desktop typecheck`; manual: dialogs, lens, dictation |
| Q5 | Add a `setPermissionRequestHandler` allow-list on the main window session (media for meeting recording, notifications, clipboard) | Defense in depth; today Electron's default grants | `main.ts` `createWindow` | S | Low-Medium (a missed permission breaks a feature) | Record a meeting, notifications, paste in the app |
| Q6 | One `appWindow(opts)` factory for the 4 secondary windows (webPreferences + open/navigate guards) | Removes 4 copies of the security boilerplate | `main.ts:827–1060` | S | Low | Open the game, text helper, lens and dictation windows |
| Q7 | Stop committing `apps/hub/public/js`; build it in CI/deploy (or add a CI check that it matches `tsc` output) | 15k generated lines in git can drift from the source | `apps/hub/tsconfig.page.json`, `.gitignore`, hub deploy workflow | S | Medium (deploy path) | Hub page deploys and loads |
| Q8 | Narrow `allowedOrigin`: drop the bare `http(s)://localhost` origin, or limit it to the Android/capacitor scheme | Any local web server on port 80 could call `/api` | `packages/core/src/auth.ts` | S | Medium (Android local mode) | Tests in `auth`; Android app on the PC still connects |

### Structural refactors

| # | What | Why | Files | Effort | Risk | Verify |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | **Re-split `createKesherServer`** with the existing `server/build-*.ts` pattern. Move the inline blocks (guard + translator + helper engine, hub/approvals, inbox/autonomy wiring, update/drain, Google/Drive) into builders until `server.ts` is under 600 lines again. Add a CI line-budget check for `server.ts` | It grew back from 544 to 1,707 lines; it is the change hotspot | `server.ts`, `server/*` | M | Medium (construction order) | Same as the prior review: move in run order; smoke test `scripts/smoke.mjs` after each builder |
| R2 | **One model-lifecycle owner.** A `ModelResidency` service that the `GpuGuard`, `CpuPool` and side engine register with: one idle policy, one game rule, one RAM/VRAM ledger fed by `llama-procs` real RSS. The translator and embeddings get exactly one home (pool *or* side engine, chosen by config) | Three places decide residency today; duplicate translator/embeddings paths; estimates drift | `gpu-guard.ts`, `cpu-pool.ts`, `side-engine.ts`, `server/build-cpu-pool.ts`, `server/build-translator.ts`, `semantic.ts`, `llama-procs.ts`, `game-signal.ts` | L | High (core runtime behaviour) | Existing `cpu-pool*.test.ts`, `gpu-guard` tests, a new residency test matrix (idle, game on/off, RAM pressure); a manual run on the PC watching the Health card |
| R3 | **Tool groups that register themselves** (finish C3/C4). Define `ToolGroup {id, appliesTo(chat), tools(chat), notes(chat)}` and a registry; `toolsFor` loops over it; add `registerToolGroup` to the plugin SDK | Removes the hard-coded spread at `conversations.ts:410`; required before game-dev and visual-scripting can be plugins | `chat-tool-groups.ts`, `conversations.ts`, `conversation-deps.ts`, `packages/plugin-sdk/src/context.ts`, `plugin-process.ts` | M | Medium | `chat-tool-groups.test.ts`; snapshot test: same tool names per chat kind before and after |
| R4 | **Split `TaskInbox`** (`inbox-runner.ts`, 6,413 lines) along the seams the shared imports already show: `inbox/dispatch.ts`, `inbox/failover.ts`, `inbox/relays/{opencode,ghostcli,gemini,claude}.ts`, `inbox/design-tasks.ts`, `inbox/chat-code.ts`, `inbox/handoff.ts`. Keep the `TaskInbox` facade | The largest file by 2×; self-work and Claude conflict in it | `inbox-runner.ts` + new `inbox/` folder | L | Medium (moving only) | Move text unchanged by script; inbox tests; one night of self-work |
| R5 | **Split `ConversationManager` again** (prior steps D1/D2 + new): `conversation-queue.ts` (send, drain, steer), `conversation-store.ts` (save, import, branch), `conversation-routing.ts` (router + gate + auto + small model), `project-headers.ts` (Unreal/Unity header parsing out of `sendNow`) | Back to 2,648 lines; routing logic is buried in a closure | `conversations.ts` | M | Medium | `conversations*.test.ts`, `gate-chat.test.ts`; manual chat, queue and steer |
| R6 | **Move game-dev into a first-party plugin or part boundary**: Unreal, Unity and Godot tools, routes and pages behind a `GameDevModule` that implements R3's `ToolGroup`, plus a new `registerRoutes` hook and lazy web pages. Start with Godot (smallest), then Unity, then Unreal | 24k lines of game-dev code sit in core; heavy visual-scripting work would grow core further | `unreal-*.ts`, `unity-*.ts`, `godot-*.ts`, `routes/{unreal,unity-scene,godot*}.ts`, `chat-tools-games.ts`, `apps/web` Blueprint*/Unity* | L | High | Part off ⇒ no game tools in `toolsFor`, no routes, no chunks loaded (`measure:surfaces`); part on ⇒ existing game tests pass |
| R7 | **Plugin SDK v2 for heavy editors**: typed UI kit / build template for `plugins/*/ui` (today 1–2.5k-line untyped JS), surface React components through module federation or an iframe protocol with typed messages, plus page-level bundle budgets (extend `surfaces-budget.test.ts` to pages such as `BlueprintCanvas` and `TouchEditor`) | Visual scripting needs a real component model and budgets | `packages/plugin-sdk`, `apps/web/src/plugin-surfaces.ts`, `plugins.tsx`, `scripts/measure-surfaces.mjs` | L | Medium | `plugin:check`, budget test, one editor ported as the reference |
| R8 | **Narrow route dependencies**: give each route file a `Pick<KesherServices, …>` instead of the full 115-field object; move `loadModel`/`ensureEngine` out of `routes/engine.ts` into `engine-service.ts`, and remove the 3 lint exemptions | Routes see everything; domain logic sits in a route file | `services.ts`, `routes/engine.ts`, `server/start-engines.ts`, `server/build-conversations.ts`, `eslint.config.js` | M | Low | Typecheck; lint without exemptions |
| R9 | **Split `main.ts`** into `windows/*.ts` (main, game, text, lens, dictation), `ipc/handlers.ts`, `tray.ts`, `installer.ts`, `keep-awake.ts` | 1,561 lines; every desktop change touches it | `apps/desktop/src/main.ts` | M | Low-Medium | Desktop tests, manual smoke of each window |
| R10 | **Event-push instead of polling** for the tray/overlay (the 4 s poll), the hub-client timers and the hottest web polls: reuse SSE or the `IpcBridge` events | Fewer wake-ups on the PC and fewer relay round-trips for the phone | `main.ts:1254`, `hub-client.ts:1219–1247`, `apps/web/src/poll.ts` callers | M | Medium | Count timers before and after; phone remote still updates |
| R11 | **Upgrade Electron** to a supported major and re-check `utilityProcess`, `WebContentsView` and offscreen painting (`background-host.ts`) | Security patches | `apps/desktop/package.json` | M | Medium | Desktop tests + the release smoke on the PC |

### Recommended order

1. **Q1, Q2, Q3.** Bug fix, owner policy, cheap CPU win. Each takes under an hour.
2. **Q4, Q5, Q6, Q8.** Electron and API hygiene in one small batch.
3. **R1, R8.** Restore the `server.ts` table of contents and narrow the dependencies. This makes everything later easier.
4. **R3**, then **R5**. Tool-group registry, then the slimmer conversation manager.
5. **R2.** Single model-residency owner. Do it after R1 so its wiring lives in one builder.
6. **R4, R9.** Mechanical splits; good tasks for helpers or self-work once claimed on the board.
7. **R6, R7.** Game-dev as a module and SDK v2, the gate for future visual-scripting tools.
8. **R10, R11, Q7** when there is room.

### Verified vs inferred: summary

- **Verified:** all line counts, import graph, the absence of cycles, window/IPC/CSP settings, the dual translator/embeddings lifecycle, `chatOnCpu` default, the 1 s `refreshBusy` timer, the `parts.ts` path bug, the regrowth since the 2026-11-13 review, bundle sizes from the existing build.
- **Inferred (confirm first):** Electron 33 support status; user-visible symptom of the `parts.ts` bug; impact of sync fs in the in-process fallback; exploitability of the bare `localhost` origin; drift in the committed hub JS; latency numbers of the serial router → gate → auto path.
