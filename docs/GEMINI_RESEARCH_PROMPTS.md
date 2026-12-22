# Gemini scheduled research — prompts (by Roee's category order)

Each one is a Gemini scheduled action. The title MUST start with `KesherAI research:` (KesherAI's research reader reads
only those chats). Suggested schedule: once, or weekly for the "what's new" ones. Every prompt ends with the same
output rule so the reader can split it into tasks. Its last line sends the result to KesherAI through the Gemini
connector (docs/GEMINI_MCP.md); without the connector the reader still reads the chat.

Common ending (paste at the end of every prompt):

> Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone
> app connected to the PC). Main PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; local models via llama.cpp.
> Output: 1) a short report with sources (links); 2) a "Language and weight" part: for each part, the language/runtime
> that runs fastest and lightest on a PC, and what to measure first; 3) a list of concrete tasks, each "S/M/L — task —
> how to check it is done".
> When done, call the KesherAI connector tool kesher_submit_research with the title, the report, the sources and the tasks.

1. **KesherAI research: game engines — a Unity-like workspace inside an AI app**
   How do Unity, Unreal, Godot and AI tools (Unity Muse/AI, Cursor, Copilot in editors, Bezi, Rosebud) let a user edit
   code, animation, materials and visual scripting from outside the editor or next to it? What can be done through the
   editors' own APIs/MCP servers vs a separate viewer; which editors run headless; what a minimal useful workspace is.

2. **KesherAI research: game engines — Niagara, Unity VFX Graph and Godot particles by API**
   Which exact APIs/tools (Unreal 5.8+ editor scripting / Epic's MCP toolsets, Unity VFX Graph scripting, Godot
   ParticleProcessMaterial) let an agent create and edit effects, and how to verify the result (compile, preview).

3. **KesherAI research: the phone's own model when the PC is offline**
   Gemini Nano (AICore / ML Kit GenAI), LiteRT-LM, MediaPipe LLM, MLC LLM, llama.cpp on Android (OnePlus 13,
   Snapdragon 8 Elite, 16 GB): which models, speed, Hebrew quality, tool calling, battery; how apps switch between a
   phone model and a PC model.

4. **KesherAI research: models as a team (multilingual model + strong code model)**
   Patterns where a small multilingual model talks to the user and a strong code model does the work (routers,
   planner/executor, translation layers); quality vs latency numbers; what works with local models.

5. **KesherAI research: the ideal local model for Hebrew + code + tools (Dec 2026)**
   Current open models (Qwen, Gemma, DeepSeek, Mistral, DictaLM, others) for Hebrew, coding and tool calling at
   24 GB VRAM; quantizations; benchmarks with sources; what to test first.

6. **KesherAI research: llama.cpp speed on one RTX 3090**
   Prompt processing and generation tuning (flash attention, KV cache quantization, batch/ubatch, slots, prompt cache
   reuse, speculative decoding/MTP, MoE offload) with numbers; why prompt speed can drop under shared GPU load.

7. **KesherAI research: weekly what's new (models, Unreal, Unity, Godot, ComfyUI, agents)** — weekly
   What changed this week that a local-first AI app for game developers should add or update.

8. **KesherAI research: daily competitor review** — daily
   Compare KesherAI's features with LM Studio, Ollama, LobeHub, Open WebUI, Jan, ComfyUI, Cursor, Claude Desktop:
   what they shipped, what they do better, what is missing here.

## Added 29.11 evening (needed before tonight's skipped tasks can start)

9. **KesherAI research: GitHub sign-in from a desktop app's own browser**
   GitHub OAuth device flow vs web flow with a loopback redirect for a desktop app (Electron) that runs git push/PRs;
   scopes needed, token lifetime/refresh (GitHub Apps user tokens vs OAuth apps), revoking on sign-out, how VS Code,
   GitHub Desktop, GitKraken and Cursor do it; storing the token safely.

10. **KesherAI research: one Travelpayouts partner token for all users of an app**
    Do Travelpayouts' partner terms allow an app to serve flight-price data to all its users through one partner token
    via the partner's own server (proxy + cache)? Rate limits per token/marker, attribution and link rules, caching
    rules, and what happens to affiliate commission; examples of apps that do it.

11. **KesherAI research: Python scripts and tools that save Claude tokens** (Roee, 29.11 23:12)
    Which "Python script that saves Claude tokens" tools people share; what each does, measured savings, risks
    (terms, quality, security), and which ideas KesherAI could use for its users and cloud models.

## Long batches: the size budget and the Gem (07.12)

Gemini's message box cuts a long paste (~7,500 characters). KesherAI's "Copy many for Gemini" has three modes (on the
card): **connector** (default: a short prompt; Gemini reads the copy with `kesher_batch_get`; not in Deep Research chats),
**link** (a short prompt with a random hub link, public to anyone with it for 24 hours or until the tasks are done; private or
security tasks are pasted instead) and **full text**, which:
- splits every batch into copies of at most 7,000 characters (Settings: "Most characters per copy"); one task bigger
  than that goes alone and whole;
- offers "Gem instructions (one-time setup)": paste them once into a Gem's instructions (Gems › New Gem), tick
  "I set up a Gem", and open the task chats in that Gem: each copy then holds one pointer line and the tasks, not the
  rules. When the rules change the card says so and copies carry the full rules until the new text is pasted;

## Queued 07.12 through the connector (Tasks › Research; the PC builds each Gemini prompt)

Each asks for a "Language and weight" part, every platform, under 1,200 words and a `## Tasks` list.
- **KesherAI#52 — travel full view to compare and book**: list + price calendar + map + filters on one screen (Google
  Flights, Skyscanner, Kayak, Booking, Airbnb); map library and free tiles (MapLibre/Leaflet, OSM tile policy, PMTiles),
  geocoding stays, desktop and 390 px layouts, hand-off to booking on the site. For WORK_LIST "A full view to compare and book".
- **KesherAI#53 — flights multi-city and "anywhere" / nearby airports** (Skyscanner Everywhere, Google Flights Explore,
  Kiwi Nomad): free sources, open nearby-airport data, ranking, UI.
- **KesherAI#54 (Deep) — Google Drive shared folder for a local-first app**: scopes, desktop OAuth (loopback + PKCE),
  token storage, revoke, what another app's connector can read/write, conflicts, phone use.
- **KesherAI#55 — embedded Tailscale node in an Android app** (tsnet/libtailscale userspace), alternatives.
- **KesherAI#56 — updates in parts for an Electron app** (re-queue of r-20261125-03, which never returned): swap only the
  changed part while running, health check and fallback, signing.

## Queued round 3 (3.12, r-20261203-57): active prompts

Each asks for a "Language and weight" part, every platform, under 1,200 words and a `## Tasks` list.
- **KesherAI#57 — desktop and phone CRDT/SQLite sync**: Automerge/Yjs vs cr-sqlite/PowerSync/ElectricSQL, encrypted
  transport without a cloud server, chats/settings/agent state, conflicts. Not again: r-20261130-70.
- **KesherAI#58 (round 3) — browser extension and agent prompt-injection hardening**: page text as untrusted data,
  confirming tool calls, origin allow-lists, what Claude in Chrome, Comet and Atlas do.
- Topics #59 to #64 wait for these two (see WORK_LIST "Research round 3").

## Round 3 follow-ups #76–#80 (from r-20261204-32, "research what competitors do")

Topic numbers are the report's own; the queue gives each its KesherAI# when the PC adopts it (KesherAI#76 is already
the competitor research itself). Each asks for a "Language and weight" part, every platform, under 1,200 words and a
`## Tasks` list, and names the earlier reports so Gemini answers only what is new (no repeat of a done report).
- **#76 — MCP Apps sandboxing (security only)**: cross-origin sandboxed frames for MCP App UIs (sandbox flags, CSP,
  separate origin, postMessage origin checks, what a hostile widget can still do), deferred tool discovery (summaries
  until called) with 20+ tools, at 390 px and 1280 px. Not again: the host bridge and side panels (r-20261203-46), the
  Claude-app side (r-20261127-05).
- **#77 — Windows execution containers for agent commands**: Windows Sandbox, AppContainer / LPAC, Job Objects,
  WSL2 and Docker/Podman, Dev Drive; start time, file and network limits, GPU access, no admin rights; what Codex,
  Claude Code, Cursor and Devin do on Windows; macOS/Linux equivalents (Seatbelt, bubblewrap, Landlock).
- **#78 — ambient meeting capture and screen OCR, local first**: system-audio + mic capture on Windows/macOS,
  local speech-to-text with speakers (Hebrew + English), on-screen OCR (Windows OCR API, Tesseract, PaddleOCR), consent
  and recording notices, storage and deletion; compare Granola, Otter, Rewind/Limitless, Microsoft Recall. Not again:
  Android screen capture (r-20261215-74).
- **#79 — messaging bridges (WhatsApp, Telegram, Signal, SMS)**: official APIs vs bridges (WhatsApp Business Cloud API,
  Telegram Bot API, signal-cli, Matrix/mautrix bridges, Beeper), terms-of-service and ban risk, end-to-end encryption,
  phone-number needs, running from the PC, replying to KesherAI from a chat app.
- **#80 — deterministic tool-routing evals**: a fixed, replayable test set for "which tool and which arguments" (seeded
  runs, recorded tool results, exact-match and argument scoring, flake rate), small local models vs cloud, Hebrew
  prompts, running in CI; compare BFCL, tau-bench, ToolBench, promptfoo. Not again: CPU gate latency and routing
  accuracy on the 9950X3D (r-20261130-23); modular side apps (r-20261215-102) only if it changes the tool list.
