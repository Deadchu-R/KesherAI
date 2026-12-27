# Competitors and how KesherAI does better

This is the list we build from. Every row names something another app does, where it falls short, and the upgrade KesherAI aims for. **Rule: we take ideas, never code** — several of these projects use licences (AGPL, proprietary) whose code we may not copy. See [LEGAL.md](LEGAL.md).

**Last checked: 2026-12-06 against v0.6.577 (commit 515f6bc) and the commits on main after v0.6.574.** Every row below was compared with the code and the work list on that day. The new section "Night set v0.6.574 and after" lists what changed since 0.6.573.

Last full competitor review: November 2026. Status: ✅ done in KesherAI · 🟡 partly · ⏳ built, waits for a real-PC try · ⬜ not built yet.

## Who is out there

| App | Licence / price | What it covers | Main gaps |
| --- | --- | --- | --- |
| [Locally Uncensored](https://github.com/PurpleDoubleD/locally-uncensored) | AGPL-3.0, free (optional paid cloud) | Chat, image and video through a managed ComfyUI, coding agent, MCP, detects 12 local engines, remote access with QR pairing, Android app | AGPL limits who can build on it; branded around "uncensored"; no documented plugin SDK or SKILL.md skills; no RTL/Hebrew |
| [Off Grid AI Desktop](https://getoffgridai.co/articles/off-grid-ai-desktop-the-only-fully-local-multimodal-ai-app-in-2026/) | Open source, free; paid Pro tier | Chat (bundled llama.cpp), vision, image generation, Whisper, Kokoro TTS, document chat, MCP connectors | No coding agent, no remote/phone access yet, macOS and Windows only |
| [Jan](https://jan.ai) | Apache-2.0, free | Chat with local and cloud models, agent mode, MCP connectors | No image, video or audio generation |
| AnythingLLM | MIT, free | Chat over documents, no-code agents, MCP, Android app | No media generation, no coding agent |
| LM Studio + Bionic | Proprietary, free | Best-in-class model downloads and local server; Bionic adds projects, file and shell tools, skills, checkpoints | Closed source; chat models only (no image/video); two separate apps |
| Open WebUI | Source-available | Self-hosted web chat for teams, plugins | A server to deploy, not a desktop app; no local engine management |
| LocalAI | MIT | One OpenAI-compatible server for text, image, audio | Server only; no friendly app |
| Msty | Proprietary, freemium | Polished chat, split chats, knowledge stacks | Closed; no media generation |

## Feature-by-feature

### Running models without other apps

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| Bundled llama.cpp engine (Off Grid, Locally Uncensored) | One big GPU pack up front (Locally Uncensored downloads 7.5 GB for all GPU engines at once) | Download each engine only when first needed: chat on NVIDIA is ~680 MB (CUDA build + runtime), other GPUs ~38 MB (Vulkan) | ✅ |
| One-click model download (LM Studio) | Chat models only | Every category; "Start here" list that installs the engine, downloads and loads in one click | ✅ chat, speech to text, search by meaning, pictures and video ("Set it up for me") · music and 3D: the chat offers them and downloads only after a yes |
| "Fits my hardware" badge (LM Studio, Locally Uncensored) | Yes/no only | Good / OK / slow / too big, plus expected time for a short answer, a long answer, reading a file and loading the model | ✅ |
| Guided first-run setup with a resource level (Off Grid: Conservative / Balanced / Extreme, models per category, total download) | — | Same levels, picked from our own speed estimate for this computer, separate coding-agent pick when the chat model is weak at tools; nothing downloads before you press the button | ✅ chat, code, speech to text, embeddings, pictures, video |
| Disk-space check before a download (Locally Uncensored) | — | Same, and show it per file | ✅ |
| Pause / resume / "skip for now" on big downloads (Locally Uncensored) | — | Pause and resume in the downloads circle (resumes from the part file) | ✅ |
| Use the app while a big download runs (Locally Uncensored) | — | Already true: downloads run in the background queue | ✅ |
| Detect existing engines (Locally Uncensored: 12) | — | LM Studio, LM Studio Bionic, Ollama, Jan, KoboldCpp, vLLM, text-generation-webui, GPT4All, LocalAI/llamafile, ComfyUI | ✅ |
| Choose the models folder, scan for models other apps downloaded (LM Studio: own folder only) | Each app re-downloads the same model | Scan LM Studio, Ollama (reads its manifests, so `llama3.2:3b` loads in our engine), Hugging Face cache, Jan, GPT4All, ComfyUI; use files in place, never copied | ✅ |
| Measure real speed after a model runs | Nobody does it | Replace the estimate with measured words/second from the user's own runs | ✅ |
| Disk manager for models and virtual disks (not yet compared with competitors) | — | Treemap of what fills the drive, growth since the last scans, a "reclaim" total; WSL and Docker disks compacted or moved only after you approve | ✅ |
| Cleaner lists and dev-project cleanup (CCleaner, BleachBit, WinDirStat, npkill) | Rules are fixed in the app, or are shell commands you must trust; the space tools only show sizes | Import winapp2.ini and CleanerML as text only (folders, exact files and plain file-name masks like `*.log`, never commands or registry; every target sandboxed to the user's folders); dev projects (`node_modules`, build output) checked before removal; other drives listed and managed, macOS and Linux rules; anything not safe goes to a 7-day quarantine (`.kesher_trash` on the same volume, also on mounted volumes outside Windows) with undo | ✅ |
| Duplicate files (dupeGuru, CCleaner, Windows hard-link tools) | Delete only, or hard links with no checks | Find identical files, then keep the oldest and remove the rest with undo, or replace the copies with hard links (every name stays, bytes stored once); each copy is checked again just before (same drive, same size and bytes, not a link, never-delete guard); chat tools `disk_media_review` and `disk_dupes` read the results | ✅ |
| "Drive almost full" alert (Windows Storage Sense, CleanMyMac) | Opens a generic settings page | The phone alert opens PC Health at the drive map (`#/health/disk`) | ✅ |

### Coding agent

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| Diff before applying, permission modes (Locally Uncensored, Bionic, Claude Code) | — | Three modes, a list of dangerous commands that always ask, "always allow" per session, a note to the agent when you deny | ✅ |
| Checkpoints (Bionic) | — | A checkpoint before every message in a separate git store; restore with one click | ✅ |
| Project rules file (`.lurules`, `AGENTS.md`) | Each app invents its own name | Read the shared `AGENTS.md` (and `CLAUDE.md`), so one file works in every tool | ✅ |
| Plan mode (Locally Uncensored: Ask / Plan / Bypass) | — | A plan step the user approves before any edit | ✅ |
| Repo map | — | Symbol index so small local models find code without reading everything (code_map) | ✅ |
| The agent asks questions | Most agents guess | `ask_user` with suggested answers, shown as buttons, also on the phone | ✅ |
| Diagnostics after edits (OpenCode) | — | check_code runs the project's own checker (tsc, dotnet, clang, cargo, go, python) | ✅ |

### Computer use

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| The model sees the screen and clicks and types (Off Grid "Computer Use", Claude) | Cloud-only, or a closed app | Local vision models (Qwen-VL, UI-TARS) through the built-in engine, or Claude / OpenAI computer-use APIs. You allow each app first; browsers get view-only and terminals, file managers and code editors click-only access (typing blocked there); a big Stop button and a hotkey; it never types passwords or payment details; other AI apps can reach it through MCP only when the owner turns the area on, and every call waits for the owner's yes; every action is logged and can be replayed | ✅ |
| Drive it from the phone | — | Watch the screen and approve actions from the phone ("Watch and approve" page, live screen, Stop); also a PIN-protected remote desktop for the whole computer, which is also a chat card, can pull the focused window to the phone's screen, follow the mouse across monitors, and has a trackpad mode | ✅ |

### Conversations, projects, memory

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| Projects with conversations (Bionic, Jan) | — | Projects carry a folder and instructions every conversation inherits | ✅ |
| Cloud backup | Usually needs the vendor's cloud and an account | Any synced folder (Google Drive for desktop, OneDrive, Dropbox), no account | ✅ |
| Resumable cloud upload (Google Drive resumable uploads, rclone, Dropbox sessions) | A broken transfer starts again or is left half done without a list | A per-batch ledger of Drive ids: a retry sends only the missing files, never twice; a link per design | 🟨 code done |
| Google sign-in backup (Claude-style connector) | — | `drive.file` only: KesherAI sees just its own folder, never the rest of your Drive | ✅ Google · ✅ OneDrive (`Files.ReadWrite.AppFolder`: only its own app folder) |
| Document chat with cited sources (Off Grid, AnythingLLM) | — | PDF and Word by page with page citations (also from Drive); a Knowledge page over whole folders and web pages, with the `search_knowledge` tool | ✅ |
| Search across all conversations | — | Full-text search over conversations and the day journal (My day → Search) | ✅ |
| Second brain: Day, Replay, Reflect, Entities, Actions (Off Grid) | macOS-first; Search still "coming" | My day: opt-in screen journal kept on this computer (Windows OCR built in, no download), local model by default, skips password managers, private windows and sign-in/bank pages, delete the last 15 minutes or any day, unified search with conversations | ✅ Windows · 🟡 macOS/Linux (no OCR without tesseract) |
| Meeting notes (Off Grid) | — | Record a meeting in My day: microphone plus the call's sound (desktop loopback), transcribed every half minute by the speech engine, then summary, decisions and action items; the audio is not kept | ✅ |
| Morning pass over the task board (no competitor checked yet) | — | Once a day, opt-in: proposals (re-order, split, close) wait as approval cards in the lead chat; answers are remembered on the PC so a proposal is not asked twice; no model used | ✅ |

### Media

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| Built-in image engine (Off Grid, Locally Uncensored via ComfyUI) | A big Python/PyTorch install | stable-diffusion.cpp downloaded for your GPU on first use (no Python); Qwen-Image and Flux get their VAE and text encoders automatically; works from the chat | ✅ |
| Managed ComfyUI (Locally Uncensored) | — | Optional, for node workflows; install ComfyUI as a separate program (GPL-3.0) | ✅ |
| Chat model calls the image model | Separate screens in most apps | Active model per category; the chat model gets `generate_image` automatically | ✅ image, video, speech, music (`make_music`, ACE-Step through ComfyUI), 3D (`make_3d`) |
| Whisper and TTS (Off Grid) | — | Same, as active models with tools (`transcribe`, `speak`) | ✅ |
| Pipelines between models | Only ComfyUI, and only inside ComfyUI | Node editor across all categories; save a pipeline as a tool | ✅ |

### Gemini batches and speed (v0.6.573)

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| Send many tasks to one chat (Gemini web, Antigravity, Cursor background agents) | One task per paste; no record of what came back | "Copy many for Gemini": one selection across design, research, Deep Research and Gemini code tasks becomes ONE batch prompt; a limit on how many wait at Gemini (default 10, in the card and Settings); an "In progress at Gemini" section; waiting research tasks show at once on the research tabs; "Copy next" (0.6.575) takes the next waiting items; 10 per copy and sent items hold their slot until answered (0.6.576); copied items show in progress at once, also on the phone (0.6.577) | ✅ |
| Fast screens on a big repo (VS Code, GitHub Desktop) | A git process per file; slow on Windows | Git file reads batched into one process, one `git add`, one `pnpm install` per lockfile, shared web GET cache, a `[perf]` spawns-per-minute line in the log to find what is still slow; 0.6.577 adds `[perf]` loop-lag and slow-route lines and coalesced inbox saves | ✅ |
| Tray icon and quick chat that stay light (Ollama, LM Studio tray) | Electron tray uses far more memory | Native tray (Rust `tray-icon`, about 15-25 MB) with a quick chat window (Ctrl+Alt+K) replacing the PowerShell tray, which stays as the fallback (`KESHER_TRAY=powershell`); the tray opens its pages with a one-time ticket, never the key. Released in 0.6.574, CI builds it on Windows, not yet seen on Roee's PC | ⏳ |

### Phone and remote

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| QR pairing (Locally Uncensored) | — | QR for every address, Tailscale first | ✅ |
| Android app (Locally Uncensored, AnythingLLM) | — | APK built by GitHub Actions on every change | ✅ |
| Approve agent actions from the phone | Rare | Same approval and question cards on the phone; high-risk asks need a number match (the phone picks the PC's 2-digit code before Approve works) | ✅ |
| Cloudflare tunnel (Locally Uncensored) | Exposes the computer to the internet | Prefer Tailscale; built-in TLS before any public option | ✅ |
| Wake the computer from the phone | Nobody does it | Wake-on-LAN button in the Android app, plus "keep awake while remote access is on" | ✅ |
| Push notification when a long job ends | — | Notification to the phone (ntfy and the phone app), also Approve / Deny buttons | ✅ |
| Floating "agents are working" indicator (Claude desktop, Cursor background agents) | A fixed panel that covers the work | Agent bar on the phone and a window on the PC: card, thin row, or a small corner dot (the "–" button; optional shrink by itself after a quiet time); a run that waits for approval opens it again; sits under any open window or sheet | ✅ |
| Blank page after an update or a failed request (every web app on a service worker) | The page stays white and the user must clear site data | Error boundary with Retry and "Copy details", web faults logged, safer service worker, timeouts and Retry instead of empty parts | ✅ |

### Openness

| Idea (who) | Their weak spot | KesherAI upgrade | Status |
| --- | --- | --- | --- |
| Plugins (Locally Uncensored, Open WebUI) | Undocumented or app-specific | Documented SDK, manifest, example plugin, `pnpm create-plugin` | ✅ |
| Skills | Each app its own format | Standard `SKILL.md`, compatible with Claude Code, Codex and LobeHub | ✅ |
| OpenAI-compatible API (most) | — | Same, plus an Anthropic-style API (`/v1/messages`, `kai-` keys per app) and KesherAI as an MCP server (`/mcp`) | ✅ |
| Updates from another app: check, install when free, or stop and update (`kesher_updates` on the hub connector and `/mcp`, 11.12) | Home Assistant (update entities + `ha_manage_updates` in its MCP server) | The update waits for running chats and agent tasks to end, and what it had to stop comes back after the restart | HA shows a progress percent and can skip a version | Progress percent, skip a version | ✅ code |
| Hebrew and RTL | None of them | Full Hebrew interface, RTL layout | ✅ |
| Updates inside the app (Locally Uncensored: signed updates) | — | Checks GitHub releases every few hours and installs from Settings, then restarts itself; Kesher Companion (a small PC program) opens, repairs, restarts, stops or updates KesherAI from the chat too; the release workflow can sign the Windows installer through SignPath, but the application is not approved yet, so it is unsigned today | 🟡 |

### Night set v0.6.574 and after (2026-12-05 to 12-06)

What shipped in 0.6.574 and on main since, with what we do better, what they do better, and what is still missing. Competitor facts are from their public pages and general knowledge; none was re-measured.

| What shipped | Compared with | We do better | They do better | Still missing | Status |
| --- | --- | --- | --- | --- | --- |
| Fast NTFS disk scan: Rust `kesher-disk-scan` reads the MFT, a USN journal watch keeps it live, parsers hardened against damaged disks, walker fallback; a fast scan only on a request from the PC | WizTree (MFT scan, closed), Everything (USN journal), WinDirStat, TreeSize | One tool that scans, explains, recommends and cleans (quarantine with undo, hard links for duplicates, chat tools); phone alerts open the map; falls back to the slow walker when not admin or not NTFS | WizTree is proven on millions of disks and is still the quickest to open; Everything finds files by name instantly | Not merged-and-tried on Roee's real disk after CI; no ReFS/exFAT fast path; the walker does not yet skip `.kesher_trash` | ⏳ |
| Disk manager rules card (winapp2 / CleanerML import, file-name masks) and drive chips (other drives, macOS/Linux rules) | CCleaner, BleachBit, WinDirStat | Import as text only (no commands, no registry), each target sandboxed to the user's folders, 7-day quarantine | BleachBit and CCleaner have far larger rule lists out of the box and scheduled cleaning | Design boards for the rules card and drive chips are still to be rendered | ✅ code · ⬜ boards |
| Duplicates replaced by hard links, chat tools `disk_media_review` and `disk_dupes` | dupeGuru, Windows hard-link tools | Re-checks every copy just before linking (same drive, size, bytes, not a link, guard) | dupeGuru has fuzzy picture and music matching | Not tried on a real disk by Roee | ✅ |
| Agent overlay shrinks to a dot (phone bar and PC window), shrinks by itself after a quiet time, opens for a waiting approval | Claude desktop, Cursor background agents | Same dot on phone and PC, comes back by itself for an approval | Their panels are older and familiar; the dot opens as the card when the mouse comes near (PC window, 0.6.579) | Board `agent-overlay.json` not rendered; PC window not seen live | ✅ code · ⏳ |
| Wear OS app: Tile and complication with the pending-approval count; high-risk Approve stays on the phone (Deny and "Open on phone" only), screen-lock rule, countdown | Wear apps of mail and chat tools; none of the compared AI desktop apps documents a watch app | Count on the watch face, and a deliberate safety rule: a risky action cannot be approved from the wrist | A native watch app from a big vendor has voice replies and wider device testing | Not compiled and tried on a real watch; Wear design boards not drawn | ⏳ |
| Remote control with the monitors off: keep awake while watched, a black picture note with a "Wake the screen" button, no-display retry; native capture skeleton in Rust | Google Remote Desktop, RustDesk, AnyDesk | Tells the user why the picture is black and wakes it in one tap (a mouse nudge in place) | Their native capture is faster and handles the lock screen and UAC | Native capture is a skeleton behind `KESHER_NATIVE_CAPTURE=1`, awaits Roee for the napi dependencies | 🟡 |
| `kesherai://connect?server=` from another app asks first (confirm card with the host) before switching the server; the in-app QR scan still pairs directly | Deep-link pairing in other apps (usually silent) | A link can no longer silently point the app at someone else's server | Nothing found that does better | Not seen on a real phone; board owed | ✅ code · ⬜ board |
| Team check per chat (On / Off over the global switch, in the model menu) with a grey note "Checked by a critic" under the answer; the critic also gets quote evidence from the chat's own tool outputs | Open WebUI and Msty split chats (compare, not verify), multi-model "judge" setups | One switch per chat, the check shows in the answer, made-up quotes reach the critic | Cloud multi-model setups use stronger judges | A test or lint run as evidence; "auto" critic is not the default (needs a second loaded model); board for the menu row not drawn | ✅ |
| Chat tool `fanout_synthesize`: a planner, isolated workers and a synthesizer, hops shown live on the tool card; `claim` fanout tool | Claude Code subagents, LangGraph-style graphs | Runs on local models, every hop visible in the chat | Their orchestration is mature and stores hops | Not tried with a real model; no token cost per hop yet (hops are stored and shown in a "Team answer" card since 06.12) | 🟡 |
| Logs: an ignored pattern that surges 3x comes back flagged "Ignored, but surging" | Datadog, Sentry (mute with a spike alert) | Works on KesherAI's own logs with no service | They email or page the team and group across hosts | The opt-in phone note for a new error pattern in KesherAI's own log; pill design owed | ✅ · ⬜ phone note |
| Research mode toggle: a topic's name alone decides regular or deep; "Move to deep / regular research" button on a research task; connector tools `kesher_research_move` and `kesher_cancel` | Gemini Deep Research (you pick the mode at the start, no moving afterwards) | Change the mode of a queued task from the phone or the connector without losing it (shipped in 0.6.575; connector `kesher_research_move`, `kesher_cancel`) | Gemini's own plan shows its steps before it starts | Button design owed; not seen on the phone | ✅ code · ⬜ board |
| Task dispatcher inside the chat: on/off, the waiting tasks in its order with the reason, "why?" and the dispatcher chat as a card and panel (phone full screen) | Cursor background agents and Devin (a session list, no visible order or reason), OpenRouter Auto (routes silently) | The queue order and every pick's reason are visible and changeable from the chat, nothing runs through a model turn | Their routers learn from far more runs | Design board not drawn; the 1.5B/4B models not measured | ⏳ |
| Phone voice note: dictate, then tidy on Gemini Nano on the phone (or plain rules with no model), copy or share | Google Recorder (on-device summaries on Pixel), Otter, Whisper-based note apps | Fully offline on any phone with Android's recognizer, Hebrew and English, never uploads the note, works even without an on-device model | Recorder keeps the audio, speaker labels and long recordings; Otter has meeting sync | Notes are not saved or sent to the PC's tasks yet; untried on a real phone | ⏳ |
| Task status pill is a link to the run (or the task page), phone and PC | Linear, GitHub Actions status chips | One tap from the row to the run | — | — | ✅ |
| Safety caps: Gemini research queue at 150 waiting prompts, 30 per minute for chat-code tasks, code-editor routes refuse cloud models and cap calls at a few at once, parts manifest size bound, flight grid cache at 30, "small model is busy" instead of loading the chat model in light mode | Most local apps leave these unbounded | Each limit is explicit and tested | — | Anti-rollback for the parts manifest is undecided | ✅ |
| Stays across five sites: Booking and Hostelworld read privately, Airbnb, Agoda and Hotels.com as filled search links from the same search | Trivago, Kayak stays, Google Hotels (metasearch) | No account, private browser, one search fills every site's page | They show live prices from all sites on one map | Map of the stays; reading Airbnb/Agoda prices | ✅ |
| Flights by passengers and ages: children's ages (lap infant under 2, one per adult) in the Travel page, chat and MCP; the group price counts the seats | Skyscanner, Kayak, Google Flights (adults / children with ages / infants) | Same ages go to every site link and API at once, compared side by side, privately | Multi-city and "anywhere" search | Multi-city, anywhere / nearby airports, alliances | ✅ |
| Gemini batch (v0.6.573, still being polished): the Gemini batch card with a limit of items at Gemini and an "In progress at Gemini" section | Cursor background agents, Gemini web (one task per paste) | One selection across every task kind, one prompt, and one state model; 10 items per copy (0.6.576); items marked in progress at once (0.6.577) | Cursor sends directly with no paste | Board `gemini-batch.json` not rendered on the PC; hub deploy needed | ✅ · ⬜ board |
| Gemini batch: copy up to 10 items at once with a claim / done handshake (an item is claimed when copied, marked done when Gemini answers, a stuck claim is released) (0.6.578-0.6.583) | Cursor background agents, Gemini web (unverified: one task per paste, no claim state) | Two chats never take the same item; a lost answer frees the slot | Cursor sends directly with no paste | Design board for the auto-pick list, claim and done is queued | ✅ · ⬜ board |
| The server runs in a separate process from the app window, with a fallback if it crashes (the window restarts it or serves from the last good state) (0.6.58x) | LM Studio, Ollama (unverified: the server is a separate daemon; Electron apps usually keep it in the main process) | A UI crash no longer stops the phone and the connector | Ollama and LM Studio daemons start with the system and need no window | Reconnect strip design (ServerBusy) is queued | ✅ · ⬜ board |
| Backup agent chain: when the chosen provider fails a task, the next agent in a set order takes it (Settings: Task inbox backup agent, stale-chain warning) | Cursor, OpenRouter fallback models (unverified: a fallback list of models, not of agents) | Falls back across agents and providers, with a visible chain and a warning when the chain is stale | OpenRouter switches within one request, with no wait | StaleChain and settings boards queued | ✅ · ⬜ board |
| Picture editor: vibrance and warmth adjustment layers (non-destructive, with the other layers) | Photoshop, Affinity Photo (Vibrance, Color Balance / White Balance) (unverified details), Lightroom | Same layer stack as the other adjustments, local, no account | Their curves, masks and AI sampling are far richer | Layer option board queued; no per-channel warmth masks | ✅ · ⬜ board |
| Picture editor: magic wand / colour range selection (tolerance, connected or whole picture, add / subtract / intersect, grow and shrink) | Photoshop (Magic Wand, Color Range, Select > Modify), Affinity Photo (Flood Select Tool) (unverified details) | Local, no model; phone has an add / remove list since there is no Shift or Alt | Their Select Subject / Color Range preview, feather, refine edge are richer | Feather and smooth done (radius slider); no Refine Edge brush or Select Subject refine yet | 🟨 · ✅ board |
| Picture editor: gradient on a layer mask (linear / radial, reverse, drag to draw, one undo step, limited by the selection) | Photoshop (Gradient tool on a mask), Affinity Photo (Gradient tool on a mask) (unverified details) | Local, no model; a "Gradient" button in the phone mask row | Their gradients have colour stops, midpoints, angle / reflected / diamond shapes | Two-stop black-white only, linear and radial | 🟨 · ✅ board |
| Picture editor: Liquify-lite (push, bloat, pucker, twirl; one undo step per stroke; also a chat / MCP tool with strokes) | Photoshop (Liquify: Forward Warp, Bloat, Pucker, Twirl Clockwise), Affinity Photo (Liquify persona) (unverified details) | Local, no model, no account; the same code is a chat tool, so a model can reshape by coordinates | Their Reconstruct, Freeze Mask, face-aware sliders, mesh view |
| Picture editor: Export sizes (12 presets for social, web, icons plus an own size: width, height, fit, format, quality; one ZIP; also a chat / MCP tool) | Photoshop (Export As, Save for Web), Affinity (Export persona slices), Canva (Resize and download) (unverified details) | Cover / contain / max plans, JPEG background colour, one download on a phone, nothing uploaded | Their custom sizes, per-slice settings, batch folders |
| Picture editor: Refine edge (live preview on a small copy, Before tick) for cut-outs (guided filter, shift, hardness, rim colour clean-up; also a chat / MCP tool) | Photoshop (Select and Mask: Smart Radius, Shift Edge, Decontaminate Colors), Affinity (Refine Selection) (unverified details) | Local, no model; works right after remove background; chat tool | Their live preview, refine brush, hair-aware AI edge |
| Picture editor: Refine brush (paint where the soft edge is refined; one stroke is always worked from the layer as it was, so going over a place twice does not harden it twice; also `refine_edge` with a `brush` stroke over chat / MCP) | Photoshop (Refine Edge Brush tool in Select and Mask), Affinity (Refinement brush in Refine Selection) (unverified details) | Local, no model; works with a finger on the phone and in remote; same code in the chat tool | Their restore mode, edge-aware hair AI, brush on a selection or mask |
| Device capability profile and laptop guard (CH-15): each computer publishes RAM, GPU memory and power; heavy jobs (pictures, video, music, 3D, chat >8B) go whole to the strongest online PC, never on a laptop on battery; ⚡ badge in the chat header, `device_target_status` card and panel, profile line in My devices | exo, ComfyUI-Distributed, Ollama behind LiteLLM routers, LM Studio LM Link | Routes whole jobs by real power state and GPU memory across the user's own computers, explained in Hebrew and English on the phone too; no Wi-Fi model sharding | exo pools memory to run one model too big for any machine; LiteLLM has load-based routing and retries | The media runners still have to obey the pick (forward or refuse); live GPU load in the choice | 🟡 |
| Game pauses local AI: one "a game is running" signal (store folders, any game-library folder, full-screen app, a process working the card hard); the running local task is paused and put back, every GPU model unloaded, new local starts refused with a short message, cloud models go on; back N minutes after the game closes (not released) | NVIDIA ChatRTX / App (no auto-unload), LM Studio and Ollama (idle TTL only, no game detection), Windows Game Mode (CPU/GPU priority only) (unverified details) | Detects any game, pauses and resumes the run instead of failing it, frees the whole card at once, phone and chat show why | Windows Game Mode works at the scheduler level for every app; NVIDIA's overlay knows the running game exactly | Read the GPU per-process 3D use with the Windows GPU counters instead of nvidia-smi (AMD/Intel too) | ✅ |
| Video editor (X-14): "Cut quiet parts" by sound level (FFmpeg silencedetect on the PC, no transcript needed, 0.15 s kept each side, one undo step); Hebrew caption lines in exported and burned SRT wrapped in right-to-left marks so end punctuation stays put | Premiere Pro (Remove silences), Descript (Shorten word gaps), CapCut (Remove pauses) | Works on music and game capture too and from the phone (runs on the PC); Hebrew captions read right in every player | Premiere and Descript show the quiet parts on the waveform for review before cutting and let you tune the level | A level / length slider and a preview of the stretches before the cut | ✅ |
| Video editor colour (primary controls per clip) | DaVinci Resolve (primary wheels, scopes), CapCut (Adjust: brightness, contrast, saturation, temperature), Premiere (Lumetri basic) | Brightness, contrast, saturation per clip; seen live in the player, one undo step, exported by FFmpeg `eq`; no scopes, LUTs or wheels yet | 🟨 |
| Video editor ducking and title styles | Premiere (Essential Sound ducking: amount, sensitivity; Essential Graphics text: size, fill, stroke), DaVinci Fairlight ducker, CapCut (text size, colour, stroke) | Music lowered 3-30 dB under the voice with a voice-level threshold (FFmpeg side-chain); text size, colour and outline per text, one look in player and export; no text animation, shadows or presets yet | 🟨 |
| Sound editor: limiter, chorus, stereo width (10.12) | Audition (Hard Limiter, Chorus, Stereo Imagery), Audacity (Limiter, Chorus), GarageBand and Ableton (Limiter, Chorus-Ensemble, Utility width) | Look-ahead brick-wall limiter that never passes its ceiling, chorus and mid/side width in the Effects list and per track, and the same effects from the chat on a WAV file (`sound_effect`); no plugin hosting, no per-effect sliders yet | 🟨 |
| Video editor: turn and flip per clip (10.12) | Premiere (Rotate, Horizontal / Vertical Flip), CapCut (Rotate, Mirror, Flip), DaVinci Resolve (Transform: rotation, flip) | Four buttons in the clip settings, shown at once in the player and in the export, undo, saved with the project; a whole video shot sideways comes out the right way up; the same from the chat on a video file (`video_orient`) (free angle: next row) | 🟨 |
| Video editor: straighten and crop per clip (10.12) | Premiere (Crop effect, Transform rotation), CapCut (Crop with a free angle, ratios 16:9 / 9:16 / 1:1 / 4:5 / 4:3), Photoshop and Lightroom (Straighten with constrain to image) | An angle slider (-45 to 45) that keeps the crop as big as it can be without an empty corner, shape buttons, four side sliders, shown in the player and in the export (FFmpeg rotate + crop); a whole edit with one crop comes out in the crop's own shape; the same from the chat (`video_crop`). Drag the crop box with eight handles on the whole picture ("Drag on the picture", works with a finger and in remote). We lack: a crop that moves over time (keyframes) | 🟨 |
| Video editor: marker names and chapters (10.12) | Premiere (marker name, comments, export as chapters), DaVinci Resolve (marker names, chapters in the render), YouTube (chapter list from 0:00) | A name box and chips under the markers, names beside the diamonds on the timeline, and the exported MP4 carries them as real chapters (VLC, QuickTime, phones show the list); the same from the chat on a video file (`video_chapters`). We lack: marker colours and notes, a marker list with search | 🟨 |
| Video editor: drag to trim clip edges (10.12) | Premiere (ripple trim, rolling edit), CapCut (drag a clip's end), DaVinci Resolve (trim, roll) | A handle on each end of a clip: dragging the end or start trims it and the clips after it follow with no gap, sticks to edges and markers (the magnet), keyframe curves follow; a Roll tick (or Alt) moves the cut between two clips and keeps the length; one undo step; works with a finger; the same from the chat (`video_trim`). We lack: slip and slide, trimming on the picture with a two-up view, trimming several clips at once | 🟨 |
| Video editor: texts, music and ducking points move along with a ripple trim and Delete range (tick, on by default; undo gives them back; chat / MCP `video_retime` moves subtitle times along with cuts) | Premiere (ripple edit moves what follows on every track; sequence markers do not ripple), CapCut (main-track magnet moves captions and music with the clip) (unverified details) | One tick, worked from the start of the drag so it never drifts; the same maths is a chat tool for subtitle files | Their per-track sync lock, ripple that cuts the music itself, markers rippling optionally |
| 3D editor: Thickness (Solidify) (10.12) | Blender (Solidify modifier: thickness, offset, even thickness, rim), 3ds Max (Shell modifier), Maya (Mesh > Extrude with thickness) | One row with a share of the part's size, inside or outside, walls on open edges, even thickness at sharp corners, texture seams stay closed, undo; the same from the chat on a .glb (`model_solidify`); applied for good (not yet a live modifier), no rim material or per-vertex thickness yet | 🟨 |
| Sound editor: hum or whistle to notes (Basic Pitch, on-device, 08.12) | Spotify Basic Pitch web demo and plugin, Ableton Live "Convert melody to MIDI", Logic Pro Flex Pitch / Audio to MIDI, FL Studio Newtone, Melodyne | Ours: a lazy-loaded 0.9 MB model that never loads at page start or while a game runs, notes land on a synth track of the mixer (move, mute, effects); one voice by default; all offline, in the phone page too. They do polyphony and pitch bend (Melodyne, Ableton) and edit notes in a piano roll; ours has no roll screen yet. |
| Sound editor: master and effect automation, effect sliders (10.12) | Audition (Mixer master, Hard Limiter and Chorus envelopes in Multitrack), Reaper (master envelope, ReaLimit ceiling, automation lanes), Ableton and GarageBand (automation of master volume and plugin parameters), Audacity (envelope tool, no plugin automation) | Mix row "∿" panel: lanes for master volume, limiter ceiling (dB), stereo width and chorus over the whole mix, drawn with the same canvas as a track lane (tap adds, drag moves, smooth S segments), plus ceiling / width / chorus sliders; one maths for the page, the AudioWorklet and the export; per-track effect sliders for ceiling, chorus mix and width; the same from the chat on a WAV (`sound_master`, also through the MCP connector). They have record-while-playing (touch / latch / write modes) and automation of any plugin parameter; we have four fixed bus lanes and no recording of moves yet. |
| Sound editor: drag-to-paint in the drum step grid (10.12) | FL Studio Channel Rack (click-drag paints, right-drag erases), Ableton Drum Rack step view, Logic Step Sequencer, BandLab Beat Maker | Ours: first cell decides paint or erase, accents stay, a finger needs the Paint switch so the grid still scrolls on a 390 px phone; same notes as the piano roll, in chat and remote. Per-step nudge is in now (10.12, night/sound2: one switch, a chosen lit step, earlier / later buttons and a slider up to 45% of a step, same notes in the roll). They also have probability and ratchets; we do not yet. |
| Sound editor: project file (.ksnd: sound, tracks with effects, volume and pan curves, master bus and its curves; save and open from the Add menu, 10.12) | Audacity (.aup3), Reaper (.rpp), Ableton (.als), BandLab (cloud projects) | Ours is one self-contained file (samples inside), opens on any device, no account; the others keep project and media apart or in the cloud (unverified details) |
| Sound editor: record over the playing sound (overdub; latency-aligned take, hand-set delay; chat / MCP `sound_align` moves a WAV by ms) | Audacity (Overdub, Latency correction), Reaper (record while playing, input latency compensation), BandLab (record over a project, latency calibration) (unverified details) | Local, one tap in the Add menu, works on the phone with headphones; the same shift maths is a chat tool | Their automatic latency test, a track of its own per take, count-in and punch in/out |
| 3D editor: UV island packing (10.12) | Blender Pack Islands (UV editor), Maya UV Layout, RizomUV Pack, 3ds Max Pack UVW | Ours: one button after Project UVs and a chat/MCP mode (`model_uv` pack), one scale for all islands, quarter turns only, 1% padding, one undo step; works on a phone. They also relax/unfold, pack to a UDIM grid, rotate by any angle and straighten; ours does shelf packing and no unwrap by seams yet. |
| Picture editor: own quality for each export size (10.12) | Squoosh (quality slider per output), Photoshop Export As / Save for Web (quality per format), Canva (download quality) | A quality number beside every JPEG / WebP size in Export sizes (starting at the size's usual one), PNG sizes have none; one ZIP; the same from the chat (`export_image` with `qualities`). We lack: a live size-in-bytes preview per output and a side-by-side before/after of the compression (Squoosh) | 🟨 |
| 3D editor: seams, unwrap by seams, UV relax (10.12) | Blender Mark Seam / Unwrap (angle-based and conformal), Smart UV Project, Minimize Stretch; Maya Cut UV Edges / Unfold / Relax; RizomUV Unfold; 3ds Max Unwrap UVW Peel | Ours: mark seams from tapped edges or by bend angle, conformal (LSCM) unwrap of each island with equal texel density, closed pieces open themselves, packed in the same step, cotangent relax with the borders held and no flips, one undo step each, also as chat/MCP `model_unwrap`; works on a phone. Seams are saved in the GLB (node extras, checked on load), there is a two-tap seam path (Blender's Mark Seam from path) and chat/MCP `model_unwrap` op mark. They also pin points, straighten, stack mirrored islands, unfold with angle-based flattening (ABF) and show a live stretch heat-map; ours has an area-weighted stretch number only. |
| 3D editor: origin to a vertex, a face or a point (10.12) | Blender Set Origin (3D cursor, Origin to Geometry, Snap cursor to selected), Maya Move Pivot / Snap pivot, 3ds Max Affect Pivot Only | Ours: two menu options that ask for one tap on the part (nearest corner of the tapped triangle, or the triangle's middle), one undo step, shape and children stay; chat/MCP `model_origin` vertex / face / point by coordinates; works with a finger and in remote. They have a persistent 3D cursor, snapping to edges and several selected points; ours has no cursor yet. |
| 3D editor: close holes and remove loose pieces (10.12) | Blender Fill Holes / Select Loose + Delete, 3ds Max Cap Holes / Remove Isolated Vertices, Maya Fill Hole / Cleanup | Ours: two options in the clean-up row and `model_clean` ops fill / loose; ear-clipped cap on the loop's own plane (concave holes do not fold), new corners with the cap's own normal, size limit per hole, loose pieces by share of the biggest piece; one undo step, works on a phone. They also fill with a grid and smooth the cap into the border and repair non-manifold edges; ours does none of those yet. |
| 3D editor: OBJ faces kept as written, welded STL, file units mm/cm/m (11.12) | Blender OBJ import (keeps n-gons, BMesh) and STL import (scale, then Merge by Distance by hand), PrusaSlicer / Cura (STL in mm, asks when a part looks like inches or metres), MeshLab (Merge Close Vertices with a distance) | Ours: OBJ quads and n-gons stay faces (kept on the mesh for tools and export) and are cut into triangles that do not fold; every `usemtl` run keeps its .mtl material, faces before the first object are kept; STL (text or binary, with colours) is welded on import at a real distance and shown with flat faces; the unit bar picks mm, cm or m, guessed from the size (CAD STL is mm). They offer a weld distance in the dialog and keep smoothing groups; ours welds at one millionth of the size and drops smoothing groups. | 🟨 |
| 3D editor: boolean union / subtract / intersect of two parts through manifold-3d (WASM shipped in the plugin, loaded on first use, no network; message if it fails to load; one undo step) | Blender (Boolean modifier), Spline (Boolean), Meshy / Tinkercad (group, hole) | Runs fully offline in the editor on the PC and the phone; Hebrew and English | Blender keeps both parts live and non-destructive and offers exact / fast solvers; Tinkercad shows the "hole" before applying | A live preview of the result and a boolean entry in the modifier stack | 🟨 |
| 3D editor: keyframe animation of a part's position, rotation and scale (timeline with scrub, play, loop, prev / next key, per-key easing, ✨ keys from words, baked into the GLB on export; one undo step per change) | Blender (Dope Sheet, Graph Editor), Spline (timeline), Maya / 3ds Max (time slider, auto key) | Same editor on the PC and the phone, offline, Hebrew and English, keys from a sentence in the chat | Blender has curves with handles, NLA strips, shape keys; Spline has state-based and event animation | Auto-key, curve editor, camera and material keys, bones and skinning (parenting of parts is in: children follow the parent, keys animate through the tree, GLB keeps the nodes; rotation is a quaternion slerp; stopping a preview restores the rest pose) | 🟨 |
| Connectors and plugins from Claude (10.12, code only): OAuth client authentication as the sign-in server lists it (Authorization header or form body), several listed sign-in servers tried in turn; marketplace entries that define the plugin themselves (`strict: false`); `agent` hooks | Claude Desktop and Claude Code (remote MCP with OAuth 2.1, marketplace entries with inline components, agent hooks that verify with tools) | Same sign-in rules as Claude's connectors (RFC 9728 / 8414 / 7591 / 8707, PKCE, refresh), the secret kept sealed and sent the way the server asks; inline entries get the same path checks, size caps and hook / server approval as plugin files; an agent hook runs here as a plain question to the local model (no tools) and says so | Claude's agent hooks can read files and run checks before answering; ours cannot | Nothing new on screen (the sign-in card and plugin card are unchanged) | 🟨 code, waiting for a check with real servers and plugins |

## Next up, in order

Only what is truly still missing at v0.6.570, in the order of the categories in [WORK_LIST.md](WORK_LIST.md). The old list that stood here (managed ComfyUI, measured speed, plan mode, speech tools, engine detection, search, push notifications, TLS) is all built; it is kept below as history.

1. **Autonomy and releases.** A signed Windows installer: the workflow step is ready, SignPath has not approved the application yet ([CODE_SIGNING.md](CODE_SIGNING.md)). Signed updates in parts: the manifest builder exists, the release step and public key do not.
2. **Phone and hub.** Checks on Roee's real phone (Google sign-in in the PC browser pane, the Run / Approve buttons from a notification).
3. **Editors and media.** The ComfyUI flows (music, 3D, video, sound effects, paint a model) have automated tests but have not been run in a real ComfyUI on the PC (⏳). Voice training: no voice is trained; a voice of your own is copied from a short clip (Chatterbox).
4. **Models and agents.** Training: picture LoRA and an experimental chat LoRA exist; the other kinds are open ([TRAINING.md](TRAINING.md)). As-you-type suggestions in any app (Magic Tab): only designed, plus a first try; suggestions inside the code editor are built.
5. **Chat and UI.** Arranging the start screen and the bars in Appearance.
6. **Platform and security.** Plugin store that marks reviewed plugins (permissions are already shown and enforced). Chrome Web Store listing (Roee's $5 and account). macOS and Linux: My day reads the screen with Tesseract (a download), no built-in OCR like Windows.
7. **Far future.** VS Code itself inside KesherAI (the code panel uses CodeMirror and opens files in VS Code, Cursor, Rider and Visual Studio).

### The old list (history, all shipped)

0. Category tabs on the Models screen, conversation search, integrations (MCP), and computer use with local vision models.

1. Managed ComfyUI with on-demand GPU download → images without any other app. ✅
2. Measured speed replacing estimates; disk-space check; pause and skip on first-run downloads. ✅
3. Plan mode and git checkpoints for the coding agent. ✅
4. Whisper, TTS and embeddings as active models with tools, added to "Set it up for me". ✅
5. More engine auto-detection (Jan, KoboldCpp, vLLM). ✅
6. Conversation search and document chat. ✅
7. Push notifications and built-in TLS for the phone. ✅ notifications · ✅ HTTPS through Tailscale (checked 2026-12-05)

## From the November 2026 review (Msty, LM Studio, AnythingLLM, Open WebUI)

Working on now, in this order:

1. Knowledge base over folders and web pages, kept up to date, with sources (AnythingLLM, Msty Knowledge Stacks) ✅ (Knowledge page, `search_knowledge` tool)
2. Personas: assistants with their own instructions, model, tools and knowledge (Msty, Open WebUI) ✅ (Personas page; instructions, model and knowledge base)
3. Conversation branches: edit an earlier message, compare branches (Msty Branch Explorer) ✅ (✎ edit and resend, ⑂ branch from a reply)
4. Prompt library with variables and `/` commands (Msty Prompts Studio) ✅ (Prompts page, `/` menu in every message box, `{{input}}`)
5. Context explorer: what the model sees now and how many tokens each part takes (Msty) ✅ ("Context" panel in every conversation)
6. Several chats at once on one local model (LM Studio 0.4 parallel requests) ✅ ("Chats at once" on the Models page; llama-server slots)
7. Phone notification when a long job on the computer finishes ✅ (Settings → Notifications, through ntfy)
8. Small fixes: disk space, pause, measured speed, more engines ✅
9. Speech as agent tools: transcribe and speak ✅ (`transcribe_audio`, `speak_text`)
10. KesherAI as an MCP server for other apps ✅ (`/mcp`, stdio bridge, Settings snippets)
11. Anthropic-style API and separate access keys per app (LM Studio permission tokens) ✅ (`/v1/messages`, `kai-` keys in Settings)
12. Community store for skills and prompts too (Msty Discover Hub) ✅ (Community → Prompts and personas, Skills; `use_skill`)
13. Control the computer from the phone: watch and approve ✅ ("Watch and approve" page, live screen, approvals pill)
14. Pipelines with loops and conditions (Msty Turnstiles), and managed ComfyUI ✅ (Pipelines page; ComfyUI installed and run from the Models page)

Later (priority to be decided):

- Built-in TLS for remote access ✅ (HTTPS through Tailscale); signed installers (needs a code-signing certificate) ⬜ (SignPath application pending, 2026-12-05)
- OneDrive backup ✅ (one-click cloud folders: OneDrive, Google Drive, Dropbox, iCloud)
- A command line (`kesher chat`) and a window-less server mode (LM Studio llmster) ✅ (docs/CLI.md)

## Second review, November 2026 (Off Grid AI Desktop 0.0.56, Locally Uncensored 3.0.6)

Working on now, in this order:

1. Routines: pipelines and prompts on a schedule, with a notification (Off Grid "Routines") ✅
2. Split chat: two to four panes on different models, one question to all (Off Grid) ✅ ("Compare models")
3. One search across chats, knowledge, "My day" and meetings (Off Grid unified search) ✅
4. Serving others: a request log per access key (tokens, model) and staying awake while serving (Off Grid Gateway, LU local API log) ✅
5. Engine updates: a newer llama.cpp without an app update (Off Grid) ✅
6. "Enhance prompt" before images and video (LU prompt rewriting) ✅
7. A download speed limit (LU) ✅ (the downloads circle, saved in config)
8. Voice conversation on the computer: talk, hear the answer, interrupt (LU voice, Off Grid hands-free) ✅ (the voice-wave button by the microphone)

Later (priority to be decided):

- Meetings: tell speakers apart ✅ (me and the others, from the microphone and the call apart), a chat about each meeting ✅; telling the people on the call apart ✅ (sherpa-onnx, pyannote segmentation + 3D-Speaker, on this computer; the call audio is kept only until the write-up); a transcript that follows playback ✅ (keeping the recording is a setting, off by default; kept 7 days to a year, 30 by default)
- Browser tasks through an extension, signed in where the user already is ✅ (apps/browser-extension; Settings → Your browser)
- Send a model from the computer to the phone ✅ (phone → On this phone → From your computer, over the network with resume)
- LoRAs on the Images page ✅ (find, choose with a strength, remove); batch image tools ✅ (remove background with ormbg in the window, 4× upscale with Real-ESRGAN, ZIP)

## Third review, November 2026 (OpenCode 2.2, LobeHub 2.2, LM Studio 0.4 and Bionic, Locally Uncensored 3.0.8, Off Grid AI, and phone apps)

The app stays free: nothing on this list needs a paid service. One list, in order of priority.

**1. The phone app**

1. Share to KesherAI from any app (text, links, images, files) ✅
2. A home-screen widget: new chat, talk, photo (Conduit, PocketPal) ✅
3. Voice call mode on the phone: talk and hear the answer, hands-free (Conduit, Layla) ✅ (with a computer; the phone's own recognizer and voice)
4. Find computers on the network by scanning, and pair with a QR code shown on the computer (Off Grid "Scan Network", LU QR pairing) ✅ (QR existed; scan + "Allow" on the computer with a matching code)
5. Watch and approve the agent's computer use from the phone ✅ ("Watch and approve" page with the live screen, Stop, and a notification when something waits)
6. Image generation on the phone itself (Layla: Stable Diffusion 1.5) ✅ (stable-diffusion.cpp built for Android; SD 1.5 Q4_0)
6a. Approve from the phone's notification or a smartwatch (Wear OS): Approve / Deny buttons with a one-time code ✅ (Settings → Notifications)
6b. Update the phone app from the computer's pages (remote), without leaving them: a "new phone app" line with the percent ✅
6c. The phone's own models by category, like the computer's: chat, pictures, voice conversation (speech to text and reading aloud), and the rest ✅

**2. Every kind of model on the computer, and downloading it**

7. One-click setup for video, like chat and speech ✅ ("Set it up for me" also offers pictures and video)
7a. The Models page shows every kind of model: video, speech to text, text to speech, search by meaning, music and 3D, each with its state, one-click setup and download percent ✅
7b. Video through ComfyUI too (Wan 2.1, sharing the model file with the built-in engine; the Video tab picks which one makes videos) ✅
7c. A node viewer inside KesherAI: ComfyUI's own editor on the Nodes page, to see and work with the nodes (also from the phone, behind the access token) ✅
7d. Editing the nodes with prompts to the local model: a line above the editor changes the flow in words, checked against the nodes ComfyUI has, with Undo ✅
7e. Tried against a real ComfyUI on Roee's computer ⏳ (still open on 2026-12-05: automated tests and a stand-in server only)
7f. Ready-made flows for music (ACE-Step) and 3D (Hunyuan3D) to load on the Nodes page ✅ (📂 on the Nodes page; models download on first use)
8. Kokoro text to speech on this computer: a natural local voice for answers and voice conversations (Off Grid) ✅ (English voices; Hebrew stays with the system voice)
9. Images: edit with a mask (inpainting) and image to image (LU, Off Grid) ✅ (Images page: start from a picture, paint what to change, strength)
10. Music generation, as a tool the chat can call (LU) ✅ shipped (checked 2026-12-05): `make_music` runs ACE-Step 1.5 through ComfyUI (see item 32), not acestep.cpp as first thought
11. Hardware benchmark: tokens per second for each model on this computer (LU, PocketPal) ✅ ("Measure speed" next to each chat model; the phone already measures)

**3. High-importance features**

12. Personal memory you can see and edit (LobeHub, LU) ✅ (Memory page; "remember" and "forget" in chats)
13. Long chats summarize their older part automatically (LU) ✅ (it already did: the context explorer shows the summary)
14. "Keep going until done": a goal checked by a reviewer pass before the agent stops (OpenCode `/goal`) ✅ (type /goal … in a chat)
15. Agent Builder: describe an assistant in words, get a persona with tools and knowledge (LobeHub) ✅
16. Import chats from ChatGPT, Claude and Gemini exports (LU) ✅
17. Export a chat as Markdown or PDF (LM Studio) ✅
18. Browser extension without the Chrome store: a package from Settings, and the free Edge and Firefox add-on stores ✅ (store upload: Roee)
18a. Everything modular: a plugin can be a whole separate app inside KesherAI (its own pages and windows, its own files), that asks the local models for what it needs (chat, images, speech, vision) through a stable plugin API, and installs straight from the plugin store with one click ✅
18b. The first official plugin, as the example for others: a Photoshop-like image editor (layers, brushes, selection, filters), with the local models inside it (generate into a layer, fill a selection, remove background, upscale) ✅
18c. The image editor's interface after Photoshop and Affinity: a menu bar, a context bar for the chosen tool, docked panels with tabs (Layers, Adjustments, History, Color, AI), and personas like Affinity's ✅
18d. Working with Affinity: open the picture in Affinity in one click and bring the saved file back as a layer ✅ (Affinity found on Windows and macOS; not tried on Roee's computer yet)
18e. Everything as official plugins you turn on or off: KesherAI can be only a chat (and take no memory for the rest); each part (image editor, Nodes/ComfyUI, pictures and video, My day and meetings, voice, the browser, pipelines…) is an official plugin that downloads and updates itself when turned on ✅ (Settings → Parts of KesherAI)

**4. The rest**

19. Agent groups: several personas on one task (LobeHub) ✅ (the Group button in a chat)
20. Pages: a document written together with the agent (LobeHub) ✅ (the Pages page)
21. A meeting transcript that follows playback (keeps the recording, as an option) ✅ (My day → the recorder's "Keep the recording")
22. OneDrive sign-in, like Google ✅ (code done; the project needs its free Microsoft app id, docs/ONEDRIVE.md)
23. Signed Windows installer through SignPath ⬜ (the release workflow step and docs/CODE_SIGNING.md are ready; still waiting for the application, checked 2026-12-05)
24. Chrome Web Store listing for the extension (a one-time $5 fee; only if it is worth it) ⬜ (steps written in docs/CHROME_WEB_STORE.md; not published, Roee's call)
25. Gentle on the graphics card: automatic limits by hardware (memory, heat, power), pause and resume of running prompts and queues, light in the background, and unloading what is not needed in steps when idle ✅ (Settings → Protect the graphics card)
26. Unreal Blueprints in KesherAI: the KesherAI Bridge editor plugin connects by itself; see the graphs, change them in words (one undo step), compile, save; with Unreal closed, a saved copy and a queue of changes ✅ (docs/UNREAL.md)
27. Unity Visual Scripting through Unity's CLI (Pipeline package + KesherAI Bridge commands): Script and State Graphs, graphs inside scenes and prefabs; open editor or a batch run when closed ✅ (docs/UNITY.md)
28. A tidier menu: pages in groups (Create, Work and knowledge, Your assistant, Models and settings) that fold ✅
29. Train models from KesherAI (future): choose what to train — fine-tune a chat model (LoRA/QLoRA on your texts and chats), a picture LoRA (style or a character from 10–30 pictures), a voice (from a few minutes of speech) — and see for each kind what this computer can train (memory needed, time, which engines: e.g. unsloth/axolotl for text, kohya/ai-toolkit or ComfyUI for pictures), and whether the result plugs into a category (chat, pictures, voice) as a model you can pick, or merges into one that is 🟡 (checked 2026-12-05: picture LoRA from your pictures through ComfyUI, and an experimental chat LoRA with unsloth that lands in the chat models, both in the Training page, docs/TRAINING.md; a voice is copied from a short clip, not trained; other kinds open; 2026-12-08: a generic runner and a "what can be trained here" card now say per kind what this computer lacks and which category the result plugs into, with a dry run; embeddings and music trainers still need a GPU run)
30. Microsoft 365 Copilot as a chat model (work account, Copilot Chat API) and business mode: only allowed connections stay on, enforced by the server, lockable by an administrator's policy.json ✅ (docs/COPILOT.md)
31. Godot support (future): the same idea as Unreal — an editor plugin (GDScript/C#) so KesherAI sees scenes, nodes and scripts and changes them in words ✅ shipped (checked 2026-12-05: Godot bridge addon, scenes, nodes, scripts, run and log, `godot_edit`, screenshots)
32. Music and 3D from the chat: make_music (ACE-Step) and make_3d (Hunyuan3D 2) run the ready-made ComfyUI flows; a song player and a GLB to download in the chat; a missing model downloads only after the user agrees ✅
33. Make it yours (like SteamOS): looks, colours, fonts, sizes, spacing, background and the order of the tool groups, in Settings → Appearance or in words to the local model (change_look) ✅ (docs/APPEARANCE.md); saved themes to share ✅ (theme files, `.kesher-theme.json`); still to come: arranging the start screen and the bars ⬜
34. First-run welcome (role, starting tools, phone account), pages that load only when opened, and a tidier layout on computer and phone ✅
35. Game-project health checks with the engine closed, from chat or MCP: texture sizes and GPU memory against a phone class, Unity `.meta` housekeeping (missing, left-over, duplicate GUIDs), the build scene list (also `unity_project_check`, `unreal_project_check`, `godot_project_check`). Unity's own Project Auditor and Unreal's Size Map/Audit do some of this, but only inside the open editor and never in words from a phone ✅ (10.12, waiting for a check)
36. Stop what is stuck: an autonomous task or chat with no progress for X minutes is stopped by itself (never while it waits for your approval or a long engine job), goes back to the queue once, then waits for review; the same row is a card in the chat and works from the phone. Multi-agent workspaces (Padius-style boards, Claude Code's background runs) show a stuck agent but do not stop and requeue it by themselves ✅ (10.12, waiting for a check)
35. From OpenClaw (openclaw.ai, MIT, a personal agent you talk to through chat apps): talk to KesherAI from Telegram (a bot of your own, free), with approvals as buttons there ✅ shipped (checked 2026-12-05: packages/core/src/telegram.ts, docs/TELEGRAM.md; other chat apps ⬜)
36. From OpenClaw: a heartbeat — the assistant checks in on a schedule (mail, calendar, a folder, a page) and writes only when something needs you ✅ shipped (checked 2026-12-05: heartbeat routines in Routines)
37. From OpenClaw: the assistant writes a new skill for itself when asked ("learn to do X"), shown to the user and approved before it is saved ✅ shipped (checked 2026-12-05: the `learn_skill` chat tool)
38. From OpenClaw's skill-store troubles (skills that stole keys): every community plugin and skill shows what it may touch, runs with only that, and the store marks reviewed ones 🟡 (checked 2026-12-05: a plugin's `permissions` (network, filesystem, shell) are shown before it is turned on and it runs with only those; a "reviewed" mark in the store is not built)
39. Deeper looks: animations, a background picture (made in the chat or uploaded), your own icons for each tool, theme files to share, Figma variables and design screenshots turned into a look — looks only (data and cleaned CSS, no code, nothing loaded from outside) ✅ shipped (checked 2026-12-05: motion, background picture, own icons, theme files, Figma variables and links, colours from a picture; docs/APPEARANCE.md)
40. A full security review of every part, and a performance pass (start time, memory, bundle size, long lists) 🟡 (checked 2026-12-05: a running rule, a scan after every 5 builds, the latest on 05.12 in WORK_LIST; some low findings still open)
41. Remote desktop (future, a separate plugin from the store): see and control this computer from the phone or another computer, like Google Remote Desktop, each monitor in its own window; WebRTC (encrypted), only through KesherAI's pairing, approved on the computer each time, a clear "someone is in control" bar with Stop ✅ shipped (checked 2026-12-05: `remote-desktop.ts`: off until switched on at the computer, a PIN of 6+ digits, one session, a banner on the computer, several monitors, H.264 video to the phone, optional Google account check; not WebRTC). Checked 2026-12-05: also a chat surface, pull the focused window here, follow the cursor, and trackpad mode on the phone (`RemoteViewer.tsx`, `routes/remote-desktop.ts`)
42. The code editor built on an existing IDE (future): the code session's editor from VS Code's own parts — Monaco (MIT) for editing, or the whole VS Code in the browser (OpenVSCode Server / Code - OSS, MIT) shown like the ComfyUI page, with extensions from Open VSX; plus "open in Visual Studio / VS Code" for the project (Visual Studio itself is not open source, so it is opened, not built in) 🟡 (checked 2026-12-05: "open in VS Code, Cursor, Antigravity, Rider or Visual Studio" and their colours in KesherAI's code panel are built; the panel itself uses CodeMirror with inline suggestions and next edit; VS Code inside KesherAI is not built)


## Fourth review, November 2026 (LM Studio Bionic 1.2, Open WebUI 0.11, Msty Studio 2.9, AnythingLLM 1.15–1.16, the new ChatGPT desktop app)

What they added since the third review, and what KesherAI already has:

- **LM Studio Bionic 1.1.6–1.2** (Sep–Nov 2026): Canvas, a board both the user and the agent edit, exported to PNG,
  SVG and Excalidraw; previews of Word, spreadsheet, slide, CSV and HTML files in the chat; an in-app terminal;
  read-aloud on the computer; the agent reading back its own older history ("Introspection"); tool-call arguments
  streamed as they are written. KesherAI has: read-aloud (Kokoro), document reading, the Code terminal.
- **Open WebUI 0.11** (the interface reorganized): a lighter look with ~35 new line icons and titles without emoji;
  the model picker inside the message box with a Compare toggle; a read-only preview of a chat on hover in the
  sidebar; remappable keyboard shortcuts with conflict warnings; `/compact`, `/fork`, `/status`; a form that asks for
  a prompt's variables before sending; a `notify` tool (the model decides to notify you) and per-event notification
  targets; chat timers (the assistant brings a prompt back later); sub-agents; a Usage page with a heatmap.
  KesherAI has: compare, `/` prompts with `{{input}}`, notifications (ntfy), delegation to other agents, Usage.
- **Msty Studio 2.9**: Context Studio, a library of files, sites and YouTube with folders, automatic short/long
  descriptions and tags (visual analysis for pictures and video), and a "Dynamic Mode" that reads the descriptions
  first and the whole file only when needed. KesherAI has: Knowledge (folders and pages, kept up to date).
- **AnythingLLM 1.15–1.16** ("an agent across your OS", on the computer, free): Magic Echo (dictation that types into
  any app, with a dictionary and voice commands), Magic Beacon (select text in any app → summarize, translate,
  rewrite, research, or a custom action with the agents and tools), Magic Tab (as-you-type suggestions in any app);
  tool reranking on by default. KesherAI has: dictation inside its own message box, the Game Helper's global key.
- **ChatGPT desktop (GPT-5.6)**: Chat / Work / Codex modes; background computer use; scheduled tasks that also run on
  an event or watch for a change; "Sites" (turn work into a web page shared by link); plan mode; approval gates; a
  built-in browser with tabs; following progress from the phone. KesherAI has: plan mode, approvals, computer use,
  Routines, the browser extension, the phone app.

**Added to the list, in order** (none needs a paid service):

1. Dictation into any app: a global key, the local Whisper, the text typed where the cursor is (AnythingLLM Magic Echo) ✅ (0.6.205: Ctrl+Alt+D, a bar that never takes focus, stops on a pause)
2. Select text in any app → a small window with Summarize / Translate / Rewrite / Ask, on the local model (Magic Beacon) ✅ (0.6.199: Ctrl+Alt+K on the computer, "KesherAI" in Android's selection menu; Replace pastes the answer back)
3. Previews of Word, Excel, PowerPoint, CSV and HTML attachments in the chat (Bionic) ✅ (0.6.207: chips in the message open a table, the slides, a Word page or HTML in a frame without scripts; the model now reads Excel and PowerPoint too)
4. A `notify` tool and chat timers: the agent can send a notification, or bring a chat back at a time ("check the build in an hour") (Open WebUI) ✅ (0.6.203: `set_timer`, `notify_user`; waiting timers listed in the chat with Cancel)
5. A chat's preview on hover in the sidebar (Open WebUI) ✅ shipped (checked 2026-12-05: the sidebar's chat preview, desktop only)
6. Remappable keyboard shortcuts with conflict warnings (Open WebUI) ✅ (0.6.209: Settings → Keyboard, record keys, Off, Default, conflicts, global keys another program holds are shown)
7. Automatic descriptions and tags for attachments and Knowledge files, read before the whole file (Msty Dynamic Mode) ◐ (checked 2026-11-15: Knowledge already finds the exact passage by meaning, with its page, which is finer than reading descriptions first; pictures in a knowledge folder are now described by the local vision model and searched like text, 0.6.210; Excel and PowerPoint files are read there too; videos still are not) ✅
8. Routines on an event: a file changed, a page changed, a download finished (ChatGPT scheduled tasks) ✅ (0.6.208: page checked without a model and run only on a change, folder watcher, download finished)
9. A shared Canvas the agent draws on (boxes, arrows, notes), exported to PNG/SVG/Excalidraw (Bionic) ✅ 0.6.221 (Excalidraw, Roee's choice: a canvas per chat and a Canvas page, the `canvas` tool with a flowchart layout, live drawing, export; docs/HELPERS.md)
10. Share a page or a result as a web page over the user's own link (Tailscale), read-only (ChatGPT Sites) ✅ 0.6.222 for chats (Roee approved; docs/HELPERS.md):
    a share is a capability link `/s/<128-bit token>` that shows one chat or page read-only, through "Access from
    anywhere" only; made by the user from the chat's menu (never by the model), 7 days by default, revocable in
    Settings → Phone with a view count; the page is plain HTML with no app script, a strict CSP and noindex; attached
    files show by name only (no paths, which hold the Windows user name), tool steps and approvals are left out.
11. As-you-type suggestions in any app (Magic Tab), later: heavy, needs a small fast model always loaded ⬜ (2026-12-05: only designed plus a first try; the same idea inside the code editor is built: Tab inserts, plus next edit)

Sources: lmstudio.ai/changelog; openwebui.com/blog/v0-11-0-the-interface-reorganized; msty.ai/blog/msty-studio-2.9.0;
newreleases.io AnythingLLM v1.15.0; theneuron.ai GPT-5.6 desktop guide.


## Padius (found 9.12, from a Hebrew community post; no public site found)
Claims: one workspace for Claude Code and OpenAI Codex agents, split roles and tasks, several Claude subscriptions with switch when one hits its limit, parallel projects, Git, an agent browser, Remote Control, a local Rust engine; free, uses the user's own subscriptions.
We have: multi agents with worktrees and a shared board, Git/GitHub, phone remote control, many providers with quota tracking. Missing or partial: per-agent review pane, same-provider account fallback (terms), agent browser (planned), Rust engine (ours is Node/TS), Codex as a working agent. See WORK_LIST 04-08.

### Its post pattern, as a template for KesherAI's launch post (night 12-13; WORK_LIST 08)
What worked in Padius's post: one promise in the first line ("free, uses the subscriptions you already have"), a short list of what it does, a screenshot, and a feedback ask with exactly five questions, so readers answer instead of just liking it. Our version keeps only claims the code backs today (no several accounts of one provider: their terms; no Rust engine).

Draft (Hebrew first, English under it; fill the screenshot and the link at release):
- Line 1, the promise: "KesherAI: כל המודלים והסוכנים שלך במקום אחד, על המחשב שלך — חינם, עם המנויים שכבר יש לך." / "KesherAI: all your models and agents in one place, on your own computer: free, with the subscriptions you already have."
- What it does (5 lines at most): local models that fit your card, picked and tuned for you; agents (Claude Code, Gemini, OpenCode, GhostCLI, local) on one task board, each in its own worktree, with a review before anything lands; the phone (and watch) as a remote for the computer: chats, approvals, the computer's load; quotas of every provider in one strip, and a task waits or moves when one runs out; editors for code, pictures, sound and 3D, plus game engines (Unity, Unreal, Godot) through the chat.
- One screenshot: the task board with two agents running and the quota strip.
- The five questions: (1) Which of your subscriptions would you connect first? (2) What would you hand to an agent at night? (3) What stopped you from running a local model so far? (4) What should the phone do for the computer that it does not? (5) What one thing would make you uninstall it?
- Close: the download link, "Hebrew and English", and where to answer (the post's comments or the feedback form).


## cookout (github.com/mattpocock/cookout; noted 19.12, task r-20261215-153)
**Licence: not checked, so ideas only.** No LICENSE file was seen at the repo root, and this run had no network to look again. With no licence, all rights are reserved: we copy no code, text or pictures from it until a licence is found and written here (see [LEGAL.md](LEGAL.md)). ⬜ Check the repo once more (root, package.json `license`, README) and write the result on this line. Checked again 27.12 (W0): still not found; this run had no network, so the LICENSE file at github.com/mattpocock/cookout was not read.

What it is: a self-hosted, Slack-like board where people and agents share channels and threads. Every agent has its own identity (name, picture) and its own inbox, and naming an agent in a message (@agent) wakes it on that thread.

| Idea | What KesherAI has today | Upgrade for KesherAI | Status |
| --- | --- | --- | --- |
| One inbox per participant | Notifications in the app with everything waiting for approval (chats and self-work, `routes/inbox.ts`), the task inbox, the lead chat | One "who waits on whom" view: what waits on Roee (approvals, questions, reviews) and what waits on each agent (its line, its running task), built from data the server already keeps | ⬜ WORK_LIST "15 – cookout ideas" W1–W4 |
| Agents as named members | Executors (Claude Code, GhostCLI, Codex, Antigravity, the local agent) with their own lines in the task inbox | Each executor shows as a member with a name, colour and state (free, busy, out of quota, waits on you) in the inbox and in the @ suggestions | ⬜ W2 |
| @mention wakes an agent | Tasks are given in the task inbox or from the lead chat | `@claude-code fix the failing test` in a chat or thread queues a task for that agent (or starts it when free), with a card in the chat that follows the task | ⬜ W5–W8 |
| Threads shared by people and agents | Chats, shared chats, rooms | Keep ours; take only the shape "the agent answers under the message that named it" | idea |

Where it falls short for us: a server to deploy for a team, no local models, no phone remote for a home PC, no approval cards. KesherAI keeps it all on the PC, works on the phone over remote, and needs no new core dependency for this (the inbox reads what the server already has).
