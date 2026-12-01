# KesherAI design: a deep UI/UX research…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI Design: Deep UI/UX Research for a Local-First Desktop + Phone AI Workstation

Designing **KesherAI** requires solving an uncommon information-architecture challenge: unifying **10 distinct functional domains** (Chat, Task Inbox with Agents, Research Library, PC Health & Disk Manager, Remote Control, Editors, Travel, Model Manager, Multimodal Media, and Built-in Browser) across **two form factors** (Desktop and **390px mobile**), **two writing directions** (**Hebrew RTL + English LTR**), **a dark-first visual system**, and **a dual-surface interaction model** where every standalone page is also summonable and operable *inside* a chat thread.

---

## 1. Competitor & Reference Product Analysis

### A. Local-First AI Desktop & Mobile Clients

| Product & Link | Core UI/UX Pattern | Strengths to Study | Weaknesses / Friction |
| :--- | :--- | :--- | :--- |
| **Jan** (`janhq/jan`)<br>https://github.com/janhq/jan | Tauri + React local-first desktop app with a minimalist dark three-column layout (Threads, Chat Canvas, Right Inspector/Assistant settings), local OpenAI-compatible server (`localhost:1337`), and sub-agent toggles (`explore`, `research`, `review`, `debug`). | Ultra-clean dark chrome; explicit per-chat tool toggles (e.g., Shell on/off right in the composer); strict air-gapped privacy cues; lightweight Tauri footprint. | Single-task chat bias—no unified task inbox, disk telemetry, or mobile companion parity. |
| **Cherry Studio** (`CherryHQ/cherry-studio`)<br>https://github.com/CherryHQ/cherry-studio<br>https://github.com/CherryHQ/cherry-studio-local | Far-left vertical icon rail (Chat, Assistants, Knowledge Base, Image, Notes, Files, Mini Apps, Settings) + collapsible list column + multi-tab workspace + iOS/Android mobile companion. | Best-in-class multi-module density; multi-window pinning; built-in Mini Apps and Dynamic Canvas; strong dark theme customization (`cherrycss.com`). | Far-left icon rail becomes crowded once modules exceed 8–10 items; desktop layouts do not fluidly collapse to 390px or embed inside chat messages. |
| **LM Studio** (`lmstudio.ai`)<br>https://lmstudio.ai/blog/lmstudio-v0.3.0<br>https://surfmind.ai/blog/ollama-vs-lm-studio | Workbench split into Discover (Hugging Face catalog), Chat, Developer (Local Server + logs), and My Models, featuring a persistent top/bottom hardware HUD and pre-load RAM/VRAM estimator sliders. | Gold standard for **Model Manager UX**: real-time VRAM/RAM usage bars, GPU layer offload sliders, Flash Attention toggles, and "will it fit?" memory gauges before loading weights. | Proprietary; focused purely on LLM chat/serving rather than autonomous agent queues, editors, or mobile remote control. |
| **AnythingLLM** (`Mintplex-Labs/anythingllm`)<br>https://anythingllm.com/<br>https://github.com/Mintplex-Labs/anythingllm | Workspace-centric desktop app + native Android/iOS mobile app that pairs with desktop to reach larger models and workspaces remotely; built-in local meeting transcription/summarization. | Clear **Desktop ↔ Mobile pairing mental model** (run small models on-device on phone, or bridge to home desktop GPU for heavy workspaces); zero-config onboarding. | Workspace hierarchy hides cross-workspace agent tasks and system health metrics. |
| **Open WebUI** (`open-webui/open-webui`)<br>https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/artifacts/<br>https://github.com/RonasIT/open-webui-react-native | Self-hosted responsive web UI with right-docked versioned **Artifacts** panel (HTML/SVG/Three.js/Mermaid), mobile drawer navigation, and community React Native / Flutter clients. | Responsive mobile web layout down to 390px; version-selectable artifacts right beside the chat stream; strong PWA/mobile ergonomics. | Web-server-first rather than native desktop; lacks OS-level PC health, disk cleanup, and local browser control. |
| **LibreChat** (`LibreChat-AI/LibreChat`)<br>https://github.com/LibreChat-AI/LibreChat<br>https://github.com/LibreChat-AI/LibreChat/discussions/12108 | Multi-provider chat with Sandpack-powered Artifacts (dockable, fullscreen, or pop-out window), conversation branching/forking, and full **Hebrew (`עברית`) RTL** localization. | Proven Sandpack live-preview artifact window (dock/pop-out/fullscreen); conversation forking; active UX pivot from cluttered sidebars toward starter cards and full-page agent discovery. | Heavy enterprise configuration; power-user controls overwhelm casual tasks unless progressive disclosure is enforced. |
| **Msty** (`msty.app`)<br>https://docs.openwebui.com/alternatives/msty/ | Polished dark desktop hub with side-by-side split-chat model comparison, Knowledge Stacks, and batch prompting. | High visual craft in dark mode; split-pane comparison makes evaluating local vs. cloud models effortless. | Proprietary; limited agentic autonomy and no mobile remote-control surface. |

### B. Agent Inbox, Generative UI, Command Palette & System Telemetry References

| Product & Link | Core UI/UX Pattern | Strengths to Study | Weaknesses / Friction |
| :--- | :--- | :--- | :--- |
| **Claude Cowork** (`claude.com`)<br>https://claude.com/resources/articles/cowork-web-mobile | Unified Chat + Desktop/Mobile background agent execution with explicit **3-tier permission gates** (`Always-allow`, `Needs-approval`, `Blocked`) and mobile push handoffs when an agent needs a decision. | Defines the **Task Inbox + Mobile Approval UX**: background tasks run on desktop, pause at destructive/external actions, and send actionable approval cards straight to the phone. | Cloud-tethered; closed ecosystem. |
| **assistant-ui & OpenUI (MCP Apps)**<br>https://www.assistant-ui.com/docs/tools/mcp-apps<br>https://www.openui.com/docs/integrations | Renders interactive tool UIs (`text/html;profile=mcp-app`) directly inside chat message parts via sandboxed `SafeContentFrame` with display-mode switching (inline card ↔ expanded panel). | Architectural blueprint for **every page usable inside chat**: tools emit structured state + UI templates that render inline in chat and expand into full views seamlessly. | Requires strict host-context synchronization (theme + `dir="rtl|ltr"`) across iframe boundaries. |
| **Linear** (`linear.app`)<br>https://linear.app/now/behind-the-latest-design-refresh<br>https://www.ifuryst.com/DESIGN.md/linear.app/design-md/ | Layered warm-neutral dark surfaces (`#08090a` canvas → `#0f1011` sidebar → `#191a1b` elevated cards → `#28282c` hover), 1px hairline borders, keyboard-first Inbox triage, and `Cmd/Ctrl+K` command menu. | Benchmark for **dark-theme surface hierarchy** and **Task Inbox triage density** without eye strain or muddy grays. | Desktop keyboard shortcuts must translate cleanly to touch gestures on 390px screens. |
| **Raycast & Raycast Mobile** (`raycast.com`)<br>https://open-design.ai/plugins/design-system-raycast/<br>https://apps.apple.com/us/app/raycast-keyboard-ai-and-more/id6503428327 | Command-palette launcher (`Alt+K` / `Cmd+K`), dark void canvas with crisp status glows, and iOS companion bridging desktop snippets/notes/AI commands. | Instant keyboard navigation across 10+ tools without deep nested menus; crisp keycap and status badge tokens. | Launcher-first UX needs persistent workspace tabs for long-running editors and research reading. |
| **aside-remote & Tailscale Serve** (`esc5221/aside-remote`)<br>https://github.com/esc5221/aside-remote | Loopback daemon (`127.0.0.1`) paired with a mobile PWA/app over Tailscale private HTTPS (`*.ts.net`) using one-time bridge token pairing and live desktop browser/agent preview. | Solves **local-first Desktop ↔ Phone Remote Control** without cloud servers or port forwarding; clean pairing and revocation UX. | Requires guided onboarding so non-networking users can pair their phone in under 60 seconds. |
| **DiskMap / WizTree Dark NOC UI**<br>https://3389.ro/tools/diskmap-lite | Tokenized dark telemetry dashboard combining top-level storage/RAM/GPU KPI gauges, treemap/bar breakdowns, and one-click safe cleanup buckets (caches, orphaned model weights, temp files). | Turns intimidating filesystem trees into scannable **PC Health & Disk Manager** cards that fit both desktop and 390px mobile. | Traditional treemaps are unreadable on 390px screens unless paired with a ranked horizontal bar list. |

---

## 2. What to Take and What to Leave

### What to Take
1. **The "Dual-Mode Surface" Architecture (MCP Apps / OpenUI + LibreChat Artifacts):** Build every feature module (Research Library, PC Health, Disk Manager, Model Manager, Editors, Travel, Task Inbox, Remote Control) as a **self-contained View Component** that accepts a `mode="page" | "inline-chat" | "side-drawer"` prop. Inside chat, a tool call renders a compact interactive **Inline Card** (`max-height: 420px` on desktop, `360px` on 390px) with an **"Expand to Full Page" (`⤢`)** button that promotes the exact same state into the main workspace or right split-pane.
2. **Claude Cowork's Approval-First Task Inbox:** Every background agent task (scheduled research, file cleanup, browser automation, code edit) lands in a unified **Task Inbox** with live step logs, artifact outputs, and explicit **Approve / Reject / Edit** action bars—mirrored to the phone so you can approve a desktop agent action from your pocket.
3. **LM Studio's Hardware-Aware Model Manager:** Pair model downloads (GGUF / MLX / Whisper / Flux / TTS) with live **CPU / RAM / GPU VRAM meters** and a pre-load memory bar showing exact context-window and offload impact before starting inference.
4. **Linear's 4-Tier Dark Surface Tokens + Raycast's `Cmd/Ctrl+K` Command Palette:** Use stepped dark neutral elevations instead of pure `#000000` everywhere, and let `Cmd/Ctrl+K` (or a persistent bottom bar button on mobile) jump directly to any module, chat, model, or PC command—avoiding a bloated 12-icon sidebar.
5. **CSS Logical Properties (`inline-start` / `inline-end`) from Day One:** Build the entire layout on logical utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`, `text-start`) so switching between **Hebrew (`dir="rtl"`)** and **English (`dir="ltr"`)** mirrors navigation drawers, message bubbles, timelines, and icons cleanly without duplicate stylesheets.

### What to Leave
1. **Unbounded Icon Rails (Cherry Studio's 10+ icon stack):** Putting 10 modules in a permanent vertical icon rail overwhelms desktop users and breaks completely on a 390px phone. Group navigation into **4 primary hubs** (*Chat*, *Inbox*, *Workspace* [Research, Editors, Travel, Browser], *System* [Models, PC Health & Disk, Remote]) plus the `Cmd+K` palette.
2. **Heavy Desktop-Only Treemaps for Disk Management:** Interactive SVG treemaps become untappable confetti at 390px width. Use a **segmented stacked storage bar + drill-down folder/category list** that works identically with mouse hover and mobile thumbs.
3. **Cloud-Dependent Relay Accounts for Mobile Pairing:** Do not force users to create a proprietary cloud account to control their PC from their phone. Support **LAN QR pairing + Tailscale / custom HTTPS tunnel** directly to the desktop daemon's local token.
4. **Auto-Opening Side Panels on Mobile:** On 390px viewports, never force a side-by-side split view; use a **full-height bottom sheet (`90dvh`)** for expanded in-chat tools, editors, and artifacts.

---

## 3. Concrete UI/UX Implementation Plan for KesherAI

1. **Establish the Bidirectional (Hebrew RTL + English LTR) Dark Design Token System**
   * Define a 4-step dark surface palette via CSS custom properties: `--bg-canvas: #090A0D` (app base), `--bg-surface: #111318` (sidebar, cards, chat bubbles), `--bg-elevated: #191C24` (modals, popovers, active inline widgets), and `--bg-hover: #222631`, paired with `1px solid rgba(255, 255, 255, 0.08)` hairline borders and high-contrast text (`#F3F4F6` primary, `#9CA3AF` secondary, `#6B7280` muted).
   * Enforce **100% CSS logical properties** (`margin-inline-start`, `padding-inline-end`, `border-inline-start`, `inset-inline-start`) and per-message automatic direction detection (`dir="auto"` on user/assistant markdown blocks so mixed Hebrew + English code/commands render naturally).
   * Pair typography: **Rubik** or **Heebo** + **Inter** for UI/body text (matching x-heights between Hebrew and Latin scripts) and **JetBrains Mono** (forced `dir="ltr"`) for code, paths, terminal output, and telemetry numbers (`tabular-nums`).

2. **Build the Responsive Shell: Desktop 3-Zone Layout ↔ 390px Mobile Adaptive Navigation**
   * **Desktop (≥1024px):** Collapsible `260px` inline-start navigation rail (pinned threads, 4 top-level hubs, live mini PC/GPU status pill at the footer), fluid central canvas (`max-width: 820px` for readable chat prose; full-bleed for Editors/Browser/Disk), and optional `420px–560px` inline-end **Inspector / Artifact Dock** (collapsible, pop-out capable).
   * **390px Phone (`360px–430px`):** Hide permanent sidebars; use a compact `48px` top header (Drawer trigger, Active Model/Device pill, `Cmd+K` Search icon) + a `56px` bottom navigation bar with **4 thumb-zone tabs** (*Chat*, *Inbox* with badge count, *Tools/Pages*, *PC & Models*) and `env(safe-area-inset-bottom)` padding. All touch targets ≥ `44×44px`; composer sits directly above the virtual keyboard (`interactive-widget=resizes-content`).

3. **Implement the "Page-in-Chat" Dual-Surface Component Contract**
   * Create a unified `<ModuleSurface module="..." mode="inline | sheet | page" payload={...} />` wrapper used by all 8 functional pages:
     * **Task Inbox & Agents:** Inline shows live agent step progress, tool calls, and a sticky **Approve / Deny / Instruct** bar; full page shows Kanban/list filters (*Needs Approval*, *Running*, *Scheduled*, *Completed*) and audit logs.
     * **Research Library:** Inline renders a structured report card with source pills, audio-overview play button, and task checklist; full page adds full-text search, tag filters, and side-by-side source reader.
     * **PC Health & Disk Manager:** Inline shows CPU/RAM/GPU/Disk gauges + top reclaimable items (e.g., old model caches, temp folders) with one-tap safe clean; full page provides folder drill-down, startup/process monitor, and scheduled cleanup rules.
     * **Model Manager:** Inline renders a compact model card (quantization, size, VRAM fit indicator, Download/Load button); full page displays local vs. Hugging Face catalog, VRAM budget bar, and runtime parameters.
     * **Remote Control:** Inline shows a live low-latency screen thumbnail + quick macro buttons (*Lock PC*, *Run Agent*, *Open URL*, *Media/Volume*); full page provides interactive remote viewport/touchpad, active window switcher, and connected device pairing (QR + Tailscale/LAN status).
     * **Editors (Code / Markdown / Media):** Inline opens a compact CodeMirror 6 or image/audio trim card with diff/apply actions; full page expands to multi-tab file tree, split preview, and terminal/agent patch review.
     * **Travel Planner:** Inline renders a day-by-day itinerary card with map pin links, flight/hotel status, and currency/packing checklist; full page adds interactive timeline, saved places, and offline export.
     * **Built-in Browser:** Inline embeds a compact page summary + screenshot + "Ask about page" / "Approve browser step" controls; full page provides tabbed browsing with the `Alt+K` side-panel assistant.

4. **Design the Unified Composer & Multimodal Control Bar**
   * Keep the composer clean on both desktop and 390px mobile: expanding multi-line input (`dir="auto"`), `@` mention autocomplete (to summon any page, file, research doc, or agent inline into chat), `+` attachment sheet (Camera, Files, Screenshot, Active Browser Tab), voice-to-text mic button, and a compact **Capability Pill** (Model selector + quick toggles for Web, PC Tools, and Approval Mode).

5. **Deliver End-to-End Desktop ↔ Phone Continuity & Handoff UX**
   * Add a **"Continue on Phone / Desktop"** QR & pairing flow in *Settings → Devices* that connects the phone app to the desktop daemon over local Wi-Fi or Tailscale HTTPS.
   * When a desktop agent hits a `Needs-approval` gate or finishes a long research/media job, trigger a native mobile notification deep-linking straight to that Task Inbox item or inline chat card.

---

## 4. Language & Runtime Architecture

| Layer / Component | Recommended Language & Runtime | Justification |
| :--- | :--- | :--- |
| **Desktop Shell & Local System Daemon** | **Rust + Tauri v2** | Minimal memory footprint (~40 MB idle) preserves GPU VRAM and system RAM for local LLMs, image/video/audio models, and the built-in browser; provides native OS APIs for PC health, fast filesystem scanning, and secure localhost/TLS bridging. |
| **Unified UI (Desktop, 390px Mobile & In-Chat Cards)** | **TypeScript + React 19 + Tailwind CSS v4 (Logical Utilities)** | Single component library shared across Desktop WebView, Mobile app (Capacitor / PWA), and inline chat `<ModuleSurface>` embeds; native `dir="rtl"` / `dir="ltr"` mirroring via CSS logical properties and Radix UI primitives (which include built-in `DirectionProvider` RTL support). |
| **State Sync & Real-Time Streaming** | **JSON-RPC / Server-Sent Events (SSE) + WebSockets over `127.0.0.1` & Tailscale/LAN** | Streams token output, hardware telemetry ticks, and agent approval states simultaneously to the desktop UI and paired phone client with optimistic local SQLite/IndexedDB caching. |
| **Editors & Artifact Previews** | **CodeMirror 6 + Sandboxed `iframe` (`srcdoc` / CSP)** | Lightweight, mobile-touch-friendly code/Markdown editing (~150 KB vs. Monaco's multi-MB bundle) plus isolated HTML/SVG/chart artifact rendering with postMessage theme/RTL synchronization. |
| **PC Health, Disk Scanner & Remote Control Worker** | **Rust (`sysinfo`, `jwalk`, platform screen/input APIs)** | Scans large drives in seconds without blocking the UI thread and streams compressed remote screen frames and telemetry metrics to the phone over WebSocket/WebRTC. |

---

## 5. Sources Referenced

1. **KesherAI Chrome Extension & GitHub Repository (`Deadchu-R/KesherAI`):** https://chromewebstore.google.com/detail/kesherai/djdmllneijonhigocfinkkipmmocbljp & https://github.com/Deadchu-R/KesherAI
2. **Jan — Open-Source Local-First AI Desktop App (`janhq/jan`):** https://github.com/janhq/jan & https://github.com/janhq/jan/releases
3. **Cherry Studio — Multi-Module AI Desktop & Mobile Client (`CherryHQ/cherry-studio`):** https://github.com/CherryHQ/cherry-studio & https://github.com/CherryHQ/cherry-studio-local
4. **LM Studio — Model Manager & Hardware Tuning UX:** https://lmstudio.ai/blog/lmstudio-v0.3.0 & https://surfmind.ai/blog/ollama-vs-lm-studio
5. **AnythingLLM — Local Desktop & Mobile Companion Architecture:** https://anythingllm.com/
6. **Open WebUI — Versioned Artifacts & Mobile Clients:** https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/artifacts/ & https://github.com/RonasIT/open-webui-react-native
7. **LibreChat — Generative Artifacts, Multilingual RTL (`עברית`), and UI Redesign (`#12108`):** https://github.com/LibreChat-AI/LibreChat, https://www.librechat.ai/docs/features/artifacts & https://github.com/LibreChat-AI/LibreChat/discussions/12108
8. **Claude Cowork — Desktop/Mobile Agent Inbox & 3-Tier Permission Gates:** https://claude.com/resources/articles/cowork-web-mobile & https://agenticsis.ch/blog/how-to-use-claude-cowork-setup-first-tasks-best-practices/
9. **assistant-ui & OpenUI — MCP Apps Inline Chat Generative UI:** https://www.assistant-ui.com/docs/tools/mcp-apps & https://www.openui.com/docs/integrations
10. **Linear — Dark Mode Surface Hierarchy & Keyboard Triage:** https://linear.app/now/behind-the-latest-design-refresh & https://www.ifuryst.com/DESIGN.md/linear.app/design-md/
11. **Raycast — Dark Command Palette & Mobile Companion Design Tokens:** https://open-design.ai/plugins/design-system-raycast/ & https://apps.apple.com/us/app/raycast-keyboard-ai-and-more/id6503428327
12. **aside-remote — Localhost Bridge + Tailscale Mobile Remote Control:** https://github.com/esc5221/aside-remote
13. **Tailwind CSS & Flowbite / daisyUI — Bidirectional RTL/LTR CSS Logical Properties:** https://flowbite.com/docs/customize/rtl/ & https://daisyui.com/blog/bidirectional/
14. **DiskMap Lite — Dark NOC Disk-Usage & Storage Telemetry UI:** https://3389.ro/tools/diskmap-lite

Tasks: [S] Define dark-mode CSS custom property tokens, Hebrew/English font pairing, and Tailwind logical-property RTL/LTR direction provider (`dir="rtl|ltr"` + `dir="auto"`); [M] Build responsive dual-breakpoint shell (Desktop 3-zone layout with `Cmd+K` palette + 390px mobile 4-tab bottom bar and `90dvh` bottom sheets); [L] Implement `<ModuleSurface>` dual-mode (`inline | sheet | page`) renderer and `@`-mention composer integration so all 8 pages (Task Inbox, Research Library, PC Health/Disk, Remote Control, Editors, Travel, Model Manager, Browser) operate inside chat and full-screen; [M] Build Task Inbox approval cards with 3-tier permissions (`Always-allow`, `Needs-approval`, `Blocked`) synced over local WebSocket/Tailscale to the mobile client; [M] Build Model Manager with live VRAM/RAM gauges and PC Health/Disk Manager with segmented storage bars and safe cache cleanup.

## Sources

- [KesherAI - Chrome Web Store & GitHub](https://chromewebstore.google.com/detail/kesherai/djdmllneijonhigocfinkkipmmocbljp)
- [Jan — Open-Source Local-First AI Desktop App (janhq/jan)](https://github.com/janhq/jan)
- [Cherry Studio — AI Workspace for Models, Agents, and Productivity (CherryHQ/cherry-studio)](https://github.com/CherryHQ/cherry-studio)
- [LM Studio v0.3.0 — Model Manager & Hardware Offload UX](https://lmstudio.ai/blog/lmstudio-v0.3.0)
- [AnythingLLM — On-Device Desktop & Mobile AI Companion](https://anythingllm.com/)
- [Open WebUI — Versioned Artifacts Documentation](https://docs.openwebui.com/features/chat-conversations/chat-features/code-execution/artifacts/)
- [LibreChat — Enhanced ChatGPT Clone with Artifacts & Hebrew RTL Support](https://github.com/LibreChat-AI/LibreChat)
- [LibreChat Discussion #12108 — New UI / UX Framework](https://github.com/LibreChat-AI/LibreChat/discussions/12108)
- [Claude Cowork on Web and Mobile — Background Agent Handoff & Approvals](https://claude.com/resources/articles/cowork-web-mobile)
- [assistant-ui — MCP Apps Inline Generative UI Renderer](https://www.assistant-ui.com/docs/tools/mcp-apps)
- [Linear — Behind the Latest Design Refresh (Dark Mode Surface Tokens)](https://linear.app/now/behind-the-latest-design-refresh)
- [Raycast Design System — Palette, Typography & Command Palette Tokens](https://open-design.ai/plugins/design-system-raycast/)
- [aside-remote — Localhost Bridge & Tailscale Mobile Remote Control](https://github.com/esc5221/aside-remote)
- [Flowbite — Tailwind CSS RTL (Right-To-Left) Logical Properties Guide](https://flowbite.com/docs/customize/rtl/)
- [DiskMap Lite — Dark NOC Disk-Usage Reports](https://3389.ro/tools/diskmap-lite)

## Tasks

- S: Define dark-mode CSS custom property tokens, Hebrew/English font pairing, and Tailwind logical-property RTL/LTR direction provider (dir="rtl|ltr" + dir="auto"). (done when: Toggling Hebrew (RTL) and English (LTR) mirrors all margins, paddings, icons, and drawers cleanly via CSS logical properties while keeping code/telemetry LTR and maintaining WCAG AA contrast on all 4 dark surface tiers.)
- M: Build responsive dual-breakpoint shell (Desktop 3-zone layout with Cmd+K palette + 390px mobile 4-tab bottom bar and 90dvh bottom sheets). (done when: App renders a 3-zone desktop layout with Cmd+K palette above 1024px and collapses cleanly at 390px width with a 4-tab bottom bar, 44px+ touch targets, and 90dvh bottom sheets without horizontal overflow.)
- L: Implement <ModuleSurface> dual-mode (inline | sheet | page) renderer and @-mention composer integration so all 8 pages operate inside chat and full-screen. (done when: Every module (Task Inbox, Research Library, PC Health/Disk, Remote Control, Editors, Travel, Model Manager, Browser) can be summoned inline via @-mention or tool call in chat and expanded seamlessly into a full-page view with preserved state.)
- M: Build Task Inbox approval cards with 3-tier permissions (Always-allow, Needs-approval, Blocked) synced over local WebSocket/Tailscale to the mobile client. (done when: Background agent actions pause on Needs-approval gates, surface Approve/Deny/Edit cards in both desktop and 390px mobile views, and execute only upon user confirmation.)
- M: Build Model Manager with live VRAM/RAM gauges and PC Health/Disk Manager with segmented storage bars and safe cache cleanup. (done when: Model Manager displays accurate pre-load RAM/VRAM estimates and live telemetry, and PC Health/Disk Manager lists top reclaimable storage buckets with working safe cleanup on desktop and 390px mobile.)

## Language and weight

- **Desktop Shell & Local Daemon (Rust + Tauri v2):** Using Tauri v2 + Rust instead of Electron cuts idle RAM overhead from ~350–600 MB down to ~35–70 MB and binary size from ~120 MB to ~12–20 MB, leaving maximum unified RAM/VRAM free for local LLM/image/audio inference. Cost: steeper native bridge learning curve than Electron. Measure first: cold-start time (<400 ms) and idle RSS memory with 100 cached chats.
- **Shared Cross-Platform UI Layer (TypeScript, React 19, Tailwind CSS v4 logical utilities, CSS Custom Properties):** One responsive codebase compiles for Desktop WebView, Mobile PWA / Capacitor WebView, and embeddable Chat Mini-View widgets. Gain: zero UI drift between desktop, 390px phone, and in-chat surfaces; native RTL/LTR flipping via `dir="rtl"` and logical CSS tokens. Cost: requires strict virtualized list discipline (`@tanstack/react-virtual`) on low-end mobile WebViews. Measure first: 60fps scroll frame budget (<16.6 ms) on a 390px viewport with 500+ streaming markdown/artifact messages.
- **PC Health, Disk Scanner & Remote Control Worker (Rust native daemon + WebSocket/WebRTC):** Native Rust filesystem walker (`jwalk`/`ignore`) + `sysinfo` scans 500k files and GPU/VRAM telemetry in <1.5 s with near-zero CPU spikes, streaming deltas over local WebSocket (and Tailscale/LAN TLS for phone remote control). Measure first: disk scan wall-clock time and peak memory on a 1 TB NVMe drive.
- **In-Chat Sandboxed Editors & Artifacts (Sandboxed `iframe` + Web Workers / Monaco or CodeMirror 6):** CodeMirror 6 (~150 KB gzipped vs Monaco's ~2.5 MB) keeps both desktop and 390px phone editors fast and touch-friendly while isolating untrusted HTML/SVG/JS previews in `sandbox="allow-scripts"` iframes. Measure first: Time-to-Interactive (TTI) when opening an inline editor card inside a live chat thread.
