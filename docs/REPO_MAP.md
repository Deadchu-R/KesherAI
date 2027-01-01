# Repo map (generated, do not edit)

Made by `node tools/gen-repo-map.mjs` (`pnpm repo-map`). Folder, purpose, key files. Search for the exact function after you pick the file.

## packages/agent

The KesherAI agent: a tool-calling loop with file and terminal tools, permission modes, approvals, questions and undo.

- `src/`: 44 source files
- `acp-server.ts`: ACP server interface: exposes the agent loader's project context… [AcpSkillSummary, AcpProjectContext, AcpServerOptions]
- `answer-links.ts`: Made-up links in a model's answer… [AssetExists, neutralizeLinks]
- `budget.ts`: The token budget of a chat on a local model (docs/WORK_LIST.md, "Models and agents"): what is left… [TOOL_OUTPUT_TOOL, KEEP_TURNS, PRUNED_MARK]
- `build.ts`: `build_executable`: turns a Python program into one file the user can run without Python: a `.exe`… [pathArg, buildExecutableTool]
- `call-ids.ts` [uniqueCallIds]
- `code-intel.ts`: Two tools that help agents work in real projects, especially with small local models: - `code_map`… [symbolsOf, Indexed, CODE_INDEX_LIMITS]
- `command-parse.ts`: A small, quote-aware parser for compound shell commands, so a risk check sees every command in a… [commandWords, splitCompound, isPolicyPath]
- `context.ts`: Keeping long conversations within what a model can read, without losing what matters. [CHARS_PER_TOKEN, sizeOf, shortenOldToolOutputs]
- `debate.ts`: Multi-agent "debate / critic" mode, stage 1 (research 1.12, "models talking to each other"): for… [DebateOptions, modelFamily, pickCriticModel]
- `delegated-turn.ts`: A turn whose loop runs outside the session (kesherd, design D5 stage D): the other side asks the… [DelegatedStart, DelegatedItem, DelegatedLink]
- `desktop-risk.ts`: The desktop side of approvals from a watch or phone… [RiskLevel, RiskVerdict, classifyCommand]
- `distill.ts`: Query-aware compression of long command output… [DISTILL_MIN_CHARS, RESTORE_TOOL, DISTILLED_MARK]
- `documents.ts`: Reading PDF and Word documents, page by page, so the model can answer from them and say where each… [DocumentText, documentText, formatPages]
- `effort.ts`: Dynamic effort calibration (task r-20261205-233). [TurnResult, Verdict, verifyTurn]
- `fanout.ts`: `fanout_synthesize` (research 1.12, "models talking to each other"): a planner splits a request… [FanoutHop, FanoutOptions, FanoutResult]
- `index.ts`: `@kesher/agent` — the agent behind every KesherAI conversation: a tool-calling loop…
- `line-patch.ts`: The most added plus removed lines the diff searches for. [MAX_DIFF_EDITS, linePatch, changedLines]
- `network-path.ts`: Paths that leave this computer. [isNetworkPath, leadsToNetwork]
- `office.ts`: Excel and PowerPoint files as text, for the model (and the chat's preview), with no extra package… [openZip, Sheet, xlsxSheets]
- `optional.ts`: Optional packages for the agent (Roee, 9.12: no dependency is mandatory; each loads at first use). [OptionalLoader, setOptionalLoader, optionalImport]
- `output-filter.ts`: A deterministic filter for terminal output, in the style of RTK (rtk-ai/rtk): before a command's… [OutputFilterLevel, OUTPUT_FILTER_LEVELS, FilteredOutput]
- `path-rules.ts`: Path-scoped project rules: Markdown files whose front-matter has `paths:`… [RULE_DIRS, PathRule, parseRule]
- `permissions.ts`: What to do with a tool call before running it. [PermissionVerdict, POLICY_REASON, deleteOutside]
- `pinned-fetch.ts`: A `fetch` that connects only to checked addresses: the name is looked up once, by the connection… [Lookup, Guard, guardedLookup]
- `prefix-watch.ts`: Watches the stable start of a chat's requests (the system turn, then the tool list) between turns. [PrefixBlocks, PrefixWatch, prefixTokens]
- `projection.ts`: The provider projection (docs/RESEARCH_LOG.md, "Observation masking"): the copy of the conversation… [OBSERVATION_MASK_M, HAIKU_5_5_TOKENS, MASKED_MARK]
- `prompt.ts`: How to use the `todo` tool (the chat's live task list, todo-list.ts in @kesher/shared). [TODO_PROMPT, CHAT_CONTEXT_MARK, splitPrompt]
- `public-url.ts`: Fetching only public web pages (scan 2026-11-27): the web tools (web_fetch, download_file) and… [MAX_REDIRECTS, privateAddress, hexMapped]
- `read-memo.ts`: Files at least this long get an outline (their symbols with line numbers) on a first read and in a… [OUTLINE_MIN_LINES, MIN_READ_LINES, fileOutline]
- `reviewer.ts`: Smart auto approvals (audit F10): before a command that would ask, a model reviews it and either… [ReviewRequest, ReviewVerdict, Reviewer]
- `role-report.ts`: The typed contract between the roles of a model team… [RoleReport, ROLE_REPORT_LIMITS, ROLE_REPORT_SCHEMA]
- `search-memo.ts`: Remembers a session's searches, beside read-memo.ts (which does the same for read_file). [SEARCH_NUDGE_AT, SearchMemo]
- `search-query.ts`: The short web-search query for a typed question, by cheap rules (no model): question words… [searchQueryOf, searchQueryFor]
- `send-file.ts`: Cards sent so far in the current turn… [resolveSendable, sendFileTool, openInChatTool]
- `session.ts` [chatContextLanguage, withoutNotes, dateFirst]
- `shared-text.ts`: A chat read from disk has each answer, tool argument and tool output twice: once in its `events`… [shareText]
- `shell.ts`: Character budget for tool output the model sees. [MAX_OUTPUT, ShellResult, ShellDetach]
- `system-tools.ts`: Tools that reach beyond the project folder: what is installed on this computer, installing… [INSTALLABLE, installCommand, checkToolsTool]
- `taint.ts`: The two-axis taint lattice and the tool classification registry (r-20261205-142). [INTEGRITY, Integrity, CONFIDENTIALITY]
- `tools.ts`: What a tool returns. [ToolOutput, FastSearch, FastCodeIntel]
- `turn-shape.ts`: The shape of a chat turn, like Claude's (Roee 27.11, "usability just like Claude"): one short… [TURN_SHAPE_PROMPT, DEFAULT_SHORT_LINES, stripCode]
- `unreal-cpp-check.ts`: Checks Unreal C++ for the mistakes models make most, without building… [unrealCppProblems, checkUnrealFolder]
- `web-search.ts`: Web search with fallbacks. [SearchHit, SearchAsk, SearchBackend]
- `workspace.ts`: Resolves a path the model gave against the workspace and refuses anything outside it — including… [resolveInWorkspace, physicalPath, leadsToPolicyPath]

## packages/companion

Kesher Companion: a tiny tray program that keeps KesherAI running and updated, and can start, repair and update it even when KesherAI is closed. Node built-ins only.

- `src/`: 17 source files

## packages/core

The local KesherAI server: model registry, chat and image routes, downloads, plugins, skills, remote access and an OpenAI-compatible API.

- `src/`: 1070 source files; folders: chat-checks/ (5), gate/ (9), routes/ (162), rust-groups/ (15), server/ (19), travel/ (28)
- `index.ts`: `@kesher/core` — the local server every KesherAI client talks to.
- name groups: kesherd* (59), chat* (21), unity* (21), inbox* (20), disk* (19), model* (18), video* (16), design* (15), claude* (14), research* (14), game* (12), unreal* (12), task* (11), image* (9), mcp* (9), plugin* (9), hub* (8), browser* (7), engine* (7), gemini* (7), godot* (7), log* (7), remote* (7), comfy* (6), control* (6)
- `routes/`: HTTP routes, one file per area (listed below)
- `server/`: server start-up and wiring

### packages/core/src/routes

- `agent-overlay.ts`: The agent overlay's data and its two buttons (view model: packages/shared/src/agent-overlay.ts).
- `anthropic.ts`: An Anthropic-compatible Messages API at `/v1/messages`, so apps and SDKs written for Claude…
- `api-keys.ts`: App access keys for the model APIs: list, create (the key is shown once), revoke, and whether apps…
- `ask-router.ts`: One model call: a system text and a user text in, the answer text out…
- `autonomy.ts`: The autonomy loop's review list (autonomy.ts): the PRs the PC agents' work became, which wait for…
- `background.ts`: A chat's background commands (background-commands.ts): the chip row at the top of the chat lists…
- `bank.ts`
- `bg-remove.ts`: The background remover (rembg + BiRefNet) for the image editor: its state, setting it up, and…
- `browser-debug.ts`: The browser pane's Debug drawer (docs/research/browser-computer-control.md, Phase 3): the console…
- `browser.ts`: Where the browser extension's files are: next to the installed app, or in the source tree.
- `canvas.ts`: Canvases (canvas.ts): the list, one canvas, saving what the open page drew, and a live stream so…
- `chat-checks.ts`: Chat checks (chat-checks/): run KesherAI's "behaves like Claude" scenarios on this computer with…
- `chat-reports.ts`: Chat reading (#/chat-reports; chat-report.ts): a WhatsApp or Instagram chat read into a report by…
- `checkpoints.ts`: Coding-session checkpoints on disk (checkpoints.ts): how much they take, how long they are kept and…
- `civitai.ts`: Where a LoRA's CivitAI details (trigger words, base model) are kept, next to its file.
- `claude-usage.ts`: The Claude plan's usage on this PC (claude-usage.ts): the last reading, and "check now".
- `coach.ts`: Usage and the coach: what each request cost in tokens and how much was wasted, totals across…
- `code.ts`: Copilot-style suggestions for KesherAI's code editor.
- `collab-locks.ts`: What the guest routes know about the caller (from `guestBehind` in guests.ts).
- `comfy-ui.ts`: ComfyUI's own node editor inside KesherAI (the Nodes page): ComfyUI is served under `/comfy-ui/`…
- `comfy.ts`: Managed ComfyUI: status, install (downloads; started by the user), start, stop, and the settings…
- `companion.ts`: What the Companion wrote to `companion.json` in the data folder: where it listens and its key.
- `computer.ts`: Computer control: whether it is on, what it is doing (and the action log), turning it on or off…
- `connector-tools.ts`: Settings > Connector and its chat card: which areas of KesherAI's tools other AI apps may use…
- `control-tasks.ts`: Computer tasks (control-task.ts): one goal in, KesherAI does the steps on this computer, a summary…
- `copilot.ts`
- `cpu-pool.ts`: The settings the CPU models card may change…
- `cpu-temp.ts`: The processor temperature reader (cpu-temp.ts; Settings › Computer and the processor card): its…
- `data-drive.ts`: The one-time move's progress (one at a time).
- `decks.ts`
- `design-proposals.ts`: The routes of Gemini's screen designs (design-proposals.ts; docs/GEMINI_MCP.md, "Designs"): the…
- `design.ts`
- `devices.ts`: What is running on this computer now: downloads, inbox tasks, self-work (counts only).
- `diagnostics.ts`: A tool's version from its version command…
- `disk-manager.ts`: PC Health's disk manager API (works from the phone too, behind the usual key): the whole-drive…
- `disk-scan-permission.ts`: Why giving or removing the permission failed, in both languages.
- `docs.ts`
- `docx.ts`
- `downloads.ts`: Body of `POST /api/downloads`.
- `editor-upload.ts`: A file the editors opened from the computer or the phone, sent in pieces so a big one…
- `engine-conversion.ts`: Runs git with its output as bytes, never through a shell.
- `engine.ts`: Installs the llama.cpp engine if it is missing.
- `extensions.ts`: Claude Desktop extensions (`.mcpb`), Claude Code plugins with their marketplaces, and…
- `external-agents.ts`: The route the lead Claude calls at an outside helper's start and end (docs/HELPERS.md).
- `files.ts`: Folders that are build caches or dependencies, not things the user made.
- `free-cloud.ts`: A key as providers write them: printable, no spaces, a sane length.
- `game-inspector.ts`: The inspector with the engine closed…
- `game-source.ts`: One Source view for every engine…
- `game-web.ts`: Play a web build on the phone (RESEARCH_LOG "Play a web build on the phone", 2026-11-29): register…
- `game.ts`: The Game Helper…
- `games.ts`
- `gate.ts`: The gate settings a client may change…
- `gemini-batch.ts`: Routes of "Copy all for Gemini" (gemini-batch.ts): the list, the batch prompt for a selection…
- `gemini-reader.ts`: The Gemini research reader's routes (gemini-reader.ts): its state for the settings card and the…
- `generate.ts`: Generation routes: streamed chat, images, and serving the assets they produce.
- `git.ts`: The code page's Changes panel: the project's git state, a diff per file, a commit message written…
- `github.ts`: "Connect with GitHub": sign-in through Git Credential Manager (on this computer) or with a device…
- `godot-scene.ts`: A Godot scene without Godot (SceneStandIn board): its scenes listed, a scene's nodes read, and the…
- `godot.ts`: Godot: the editor connects here (KesherAI Bridge addon, this computer only); the page reads its…
- `google.ts`
- `guard.ts`: The load-on-demand idle times (minutes per engine), which the phone may change too.
- `guests.ts`: Working together on one project (docs/COLLABORATION.md, stage 1).
- `health.ts`: What runs on the PC now, for the health screen (the phone shows it): counts, and the running tasks'…
- `helpers.ts`: Helpers in the chat (docs/RESEARCH_LOG.md, "Helper agents in the chat"): a chat's runs…
- `hf-token.ts`: What a Hugging Face access token looks like: `hf_` and letters or digits, no spaces.
- `history.ts`: The PC's local history (history-db.ts, task r-20261203-17): the read path for every kept chat, task…
- `home-net.ts`: Home-network addresses in the library and page routines (home-net.ts): the list, allow one, take…
- `hub.ts`: Settings → Cloud hub: the status, the hub address, on/off, what this PC accepts, pairing and…
- `ide.ts`: The code editors on this computer (VS Code, Cursor, Antigravity, Rider, Visual Studio): which there…
- `ideas.ts`
- `image-edit.ts`: Tests put a fake `sharp` here; nothing else touches it.
- `imports.ts`
- `inbox.ts`: Something an agent waits for the user to approve, wherever it runs.
- `installables.ts`: One package installer per app (it remembers what is running and what failed).
- `journal.ts`: "My day" (the journal): settings, the day, replay pictures, reflect, entities, actions and search.
- `knowledge.ts`: Knowledge bases: list, search (anywhere the user is signed in), and create, change, re-index or…
- `lens.ts`: What the lens can do with a part of the screen.
- `libraries.ts`: The library store: list the catalog and what is installed, install a library…
- `library-store.ts`: The shared library in the main repository: prompts, personas and skills checked by the project.
- `library.ts`
- `light-profile.ts`: The automatic light profile (heavy-app.ts): its status (also for the phone) and its settings…
- `live-quiz.ts`: A friends' page's headers: its own script only, never framed, not indexed, not kept.
- `local-forward.ts`: Request headers that stay here: this connection's own, and the ones that would tell the other…
- `logs.ts`
- `lsp.ts`: Runs dotnet with arguments (no shell) and returns its exit code and output.
- `mcp-server.ts`: KesherAI as an MCP server, so other AI apps (Claude Code, Claude Desktop, Cursor, VS Code, …) can…
- `mcp.ts`: MCP servers: list, add (by hand, from the catalog, or by pasting a Claude Desktop config), sign in…
- `media-prep.ts`: Tests put a fake FFmpeg (and a fake encoder picker) here; nothing else touches it.
- `memory.ts`: The Memory page: topics and their facts (general and per project), pause, filing by itself, a…
- `mini-apps.ts`: The biggest page file served (a mini-app page is one self-contained HTML file).
- `model-jobs.ts`: kesherd's answer as `{ jobs, plan }`, or undefined when it is not that (the app then picks itself).
- `models.ts`: The one move of the models folder that may run at a time.
- `moe-tune.ts`: "Tune for this PC" for mixture-of-experts models (docs/WORK_LIST.md #58, M3 and M4).
- `moodle.ts`: The student's Moodle in Study (moodle.ts, design MoodleStudy): its courses, what is due, and…
- `night-builds.ts`: Night builds of game projects (night-build.ts): the setting per project, what waits or runs, the…
- `notifications.ts`: Notification settings and a test: on this computer, and from a paired device with its own key…
- `one-list.ts`: The most tasks one sync call makes (each new task may start to run at once).
- `onedrive.ts`
- `openai.ts`: The subset of an OpenAI chat completion request KesherAI understands.
- `pages.ts`: Pages: documents written with the agent.
- `pair.ts`
- `part-seg.ts`: The parts engine (P3-SAM) for the 3D editor's "split by meaning": its state, setting it up, and…
- `parts-update.ts`: "Update in parts" (parts-update.ts): the Updates page, the phone (through remote) and the chat's…
- `parts.ts`: Settings → Parts: turning parts of KesherAI on and off.
- `personas.ts`: Personas: list (with ready-made templates), save and delete.
- `phone-log.ts`: How many phone logs the computer keeps (the oldest go).
- `phones.ts`: Target phones (Settings → For developers): the catalog, the chosen phones, and reading the phone…
- `pipelines.ts`: Pipelines: list (with templates), save, delete, run, follow a run, stop it, and download its files.
- `plugins.ts`
- `privacy.ts`: This computer's user name (empty when the system cannot say).
- `project-assets.ts`: The editors' "Open from project" (project-assets.ts): the found Unity and Unreal projects, their…
- `project-facts.ts`: Project facts on the code page: what KesherAI learned about a project from its chats' commands, and…
- `prompts.ts`: The prompt library (`/` commands): list with templates, save, delete.
- `quick-body.ts`: The one-time-code buttons on the phone's notifications…
- `remote-browser.ts`: How often the main log gets a summary of a live session's frames.
- `remote-desktop.ts`: The input kinds the phone may send.
- `remote-devices.ts`: Paired devices and the internet link…
- `reset.ts`: Reset (Settings → Accounts, backup and data; moved out of server.ts, board t49): settings back to…
- `resume.ts`: The "Continue what was running" card (resume-board.ts), the same on the computer and on the phone…
- `rooms.ts`: Who else has the same scene open (scene-rooms.ts): the 3D editor beats about once a second with its…
- `runs.ts`: Agent runs (runs.ts): the Runs page's list, one run, its read-only transcript, and…
- `rust-groups.ts`: The groups of the move to Rust (rust-groups/): their state for the settings card, and a group's…
- `schedules.ts`: The uses saved here (the autonomous hours are saved with the task inbox's settings).
- `self-work.ts`: Self-work: start, follow and stop KesherAI working on a git project by itself.
- `shared-chat.ts`: A shared chat with replies (shared-chat.ts): the owner's settings and moderation, and the guest's…
- `shares.ts`: Share links (shares.ts): the owner shares a chat, updates or revokes the share and sees the list…
- `sheets.ts`
- `shortcuts.ts`: The user's sidebar shortcuts…
- `skills.ts`: Skills: list, read, write, install from GitHub (only on this computer) and delete.
- `span-edit.ts`: Highlight-to-edit (shared/span-edit.ts): the side panel sends the selected span with the text…
- `speech.ts`: The last speech-model scan: Settings polls "Models per job" every few seconds while a download runs.
- `ssh.ts`: A project on another computer over SSH (RESEARCH_LOG "SSH targets"): SSHFS-Win shows its files as a…
- `storage.ts`: A video being made smaller, and the ones done.
- `stremio.ts`: Stremio: her taste (a Letterboxd export, ratings in KesherAI), recommendations by the chat model…
- `study-plans.ts`: Study → an assignment broken into steps in the days before it is due…
- `study.ts`: Study (students): courses, lectures, summaries, flashcards with spaced repetition, quizzes graded…
- `system.ts`: Left by Terminate in the data folder: the next start loads no model and starts no ComfyUI (once).
- `task-inbox.ts`: The task inbox (inbox-runner.ts): the queue, a task's page, Run / Stop / Skip, answers to the PC's…
- `tasks-sync.ts`: Settings > Tasks on all your devices (tasks-sync.ts): the status, turning it on or off, syncing now…
- `telegram.ts`: Telegram (Settings → Phone): the status anywhere, without the pairing code; the token, pairing and…
- `terminal.ts`: The code session's IDE side: a real terminal (over a WebSocket), reading and saving files for the…
- `text-helper.ts`: The Text Helper (as AnythingLLM's Magic Beacon and PopClip, but on the user's own models): text…
- `timers.ts`: The model's waiting chat timers (chat-timers.ts): listed in the chat's header…
- `tor.ts`: Tor for blocked pages: its state, Install…
- `training.ts`: Training models from KesherAI (moved out of server.ts, board t49): a picture LoRA through ComfyUI's…
- `translate.ts`: The Translate page (Hebrew ⇄ English, any text), on the computer and from the phone: KesherAI's…
- `travel-page.ts`: The searches of the Travel page (`#/travel`, computer and phone), one route for each tab.
- `travel-places.ts`: The saved places (travel/places.ts): `GET /api/travel/places`, `POST` `{ places: [...] }`, `PATCH`…
- `travel-saved.ts`: The Travel page's Saved tab and its price trackings, every action a direct call…
- `travel.ts`: Settings › Travel (computer and phone): GET says which keys are set (never the keys), the defaults…
- `unity-scene.ts`: A Unity scene without Unity (SceneStandIn board): its scenes listed, one read for the stand-in, and…
- `unreal-level.ts`: An Unreal level without Unreal (SceneStandIn board): its levels, a level's actors and its meshes'…
- `unreal-log.ts`: GET /api/unreal/log: the end of a project's Unreal Editor log…
- `unreal-source.ts`: What the page edits: C++ and build files under Source/, settings under Config/.
- `unreal.ts`: The plugin and package versions that edit variables.
- `vision.ts`: What Settings shows about one vision model.
- `voice-clone.ts`: A voice of her own (Models → Training): set up the engine, keep a clip with consent, speak text in…
- `voice.ts`: Voice mode's small local model (shared/voice-handoff.ts): it answers quick turns in one or two…
- `watch-chats.ts`: The watch's chats…
- `watch-pairing.ts`: Watch pairing and the watch's own API (watch-tokens.ts; Settings → Phone → Watches): - On this…
- `web-image.ts`
- `web-search-check.ts`: Web search diagnostic: one query on each search backend…

## packages/downloads

Hugging Face model search, a resumable verified download queue, and hardware detection.

- `src/`: 9 source files
- `index.ts`: `@kesher/downloads` — Hugging Face search, the download queue and hardware detection.

## packages/kesherai-desktop

(no description in package.json)

- `src/`: 1 source files; folders: services/ (1)

## packages/plugin-sdk

Everything a KesherAI plugin needs: definePlugin, the plugin context, the manifest schema.

- `src/`: 5 source files
- `context.ts`: A JSON Schema object describing a tool's input. [JsonSchema, KesherTool, PluginLogger]
- `define.ts`: The object a plugin's entry module default-exports. [KesherPlugin, definePlugin]
- `index.ts`: `@kesher/plugin-sdk` — build KesherAI plugins.
- `manifest.ts`: Version of the plugin API this SDK implements. [PLUGIN_API_VERSION, PluginPermissionSchema, PluginUseSchema]
- `surface.ts`: Helpers for a plugin tool that hands the user an item to open in the chat… [surfaceAddress, surfaceResult]

## packages/providers

The Provider interface and adapters for llama.cpp, LM Studio, Ollama, ComfyUI, OpenAI-compatible APIs and Anthropic.

- `src/`: 23 source files
- `anthropic.ts` [UsageTelemetry, onUsageTelemetry, AnthropicProvider]
- `batch-anthropic.ts`: Anthropic Message Batches (r-20261205-236): `POST /v1/messages/batches`… [ANTHROPIC_BATCH_VERSION, anthropicBatch, parseAnthropicResults]
- `batch-gemini.ts`: Gemini Batch Mode (r-20261205-236): `POST /v1beta/models/{model}:batchGenerateContent` with the… [geminiBatch, parseGeminiBatch]
- `batch.ts`: Provider batch APIs (r-20261205-236): many prompts sent at once, answered within a day, at about… [BatchFetch, BatchRequest, BatchItemResult]
- `cache-keeper.ts`: Keeps Anthropic's prompt cache alive between turns (task r-20261203-62), on top of the… [MAX_IDLE_KEEPALIVES, KeepAliveSend, KeepAliveResult]
- `cache-ttl.ts`: The prompt-cache TTL state machine (task r-20261203-35): Anthropic's prompt cache lives 5 minutes… [CacheTtlMode, CacheAction, CacheDecision]
- `comfy-progress.ts`: ComfyUI's live progress (its `/ws` socket), as ComfyUI's own page, SwarmUI and Krita AI Diffusion… [comfyMessage, comfyFrame, watchComfy]
- `comfyui.ts`: A ComfyUI workflow in "API format": node id → `{ class_type, inputs }`. [ComfyWorkflow, defaultTextToImageWorkflow, ComfyUIProvider]
- `gemini-grounding.ts`: Google Search grounding on the Gemini API (ai.google.dev/gemini-api/docs/google-search): one… [GroundedHit, GROUNDING_MODELS, GROUNDING_REDIRECT_HOST]
- `index.ts`: `@kesher/providers` — the {@link Provider} interface and the built-in adapters. [BUILT_IN_FACTORIES]
- `local-engine.ts`: The external local engine: a server the user runs themselves… [LOCAL_ENGINE_TYPE, EngineProblem, EngineUrl]
- `model-switch.ts`: Controlled model switch for the Anthropic prompt cache (task r-20261203-41). [DEFAULT_COOLDOWN_MS, MAX_COOLDOWN_MS, ModelSwitch]
- `openai-compatible.ts` [OpenAICompatibleProvider, THINKING_BUDGET_MESSAGE, withNoThink]
- `output-limits.ts`: How long an answer an OpenAI-style service may be asked for. [ModelLimits, fallbackLimits, statedLimits]
- `presets.ts`: A ready-made provider config the UI offers in "Add connection", and that the core server probes on… [ProviderPreset, PROVIDER_PRESETS]
- `provider.ts`: Settings for one provider instance, as stored in the user's config file. [ProviderConfig, ProviderCapabilities, ProviderVideoRequest]
- `rate-limit.ts`: Rate and concurrency limits of a model service: telling them from real failures, how long to wait… [isRateLimitError, limitBackoffMs, KeyedSerializer]
- `registry.ts`: Settles with `work`, or rejects once `ms` pass, whichever is first. [withDeadline, ModelListing, ProviderGate]
- `sse.ts`: Reads a Server-Sent Events stream and yields the payload of every `data:` field. [readSSE, HttpError, rateHeadersOf]
- `stable-tools.ts`: A byte-stable tool list for the prompt cache (task r-20261203-32). [sortKeysDeep, stableTools]
- `text-tool-calls.ts`: Some local models (Qwen3-Coder, Hermes-style fine-tunes) sometimes write a tool call as text… [textToolCalls]
- `think-split.ts`: Splits a streamed answer into the model's thinking and its reply when the thinking arrives inline… [ThinkSplitter]
- `tool-args.ts`: Parses the JSON arguments of a tool call. [parseToolArguments]

## packages/shared

Types, zod schemas, branding and feature flags shared by every KesherAI package.

- `src/`: 231 source files; folders: fixtures/ (0)
- `index.ts`: `@kesher/shared` — types, schemas and configuration shared by every KesherAI package.
- name groups: hub* (12), study* (11), task* (10), design* (7), gemini* (7), agent* (6), cluster* (5), inbox* (5), lead* (5), csharp* (4), phone* (4), claude* (3), media* (3), model* (3), provider* (3), relay* (3)

## packages/skills

Loads SKILL.md skills — the same open format Claude Code, Codex and LobeHub use.

- `src/`: 1 source files
- `index.ts`: `@kesher/skills` — discover and load `SKILL.md` skills. [SkillSummary, MAX_SKILL_BYTES, MAX_DESCRIPTION_CHARS]

## apps/android

Android app: connects to KesherAI running on your computer. Built into an APK by GitHub Actions (.github/workflows/android.yml).

## apps/browser-extension

(no description in package.json)

## apps/desktop

Electron shell: starts the core server in-process and shows the web UI in a window.

- `src/`: 51 source files
- `agent-overlay.ts`: The "agents are acting on this PC" window (0a autonomy): a small always-on-top pill in the corner… [agentOverlay]
- `app-permissions.ts`: Which web permissions KesherAI's own window session grants (architecture audit Q5). [APP_ONLY_PERMISSIONS, ANY_FRAME_PERMISSIONS, originOf]
- `auto-update.ts`: The automatic update check of an installed copy: now and then ask GitHub for a newer version and… [AutoUpdater, AutoUpdateState, autoUpdateOnce]
- `background-host.ts`: The browser's background window (Roee, 29.11 22:52): the phone's remote browser and the model's… [IDLE_MS, SWEEP_MS, EMPTY_LIMIT]
- `browser-pane.ts`: KesherAI's own browser pane: real web pages shown inside the app window, next to a chat, that the… [PaneCdp, PaneTab, PaneState]
- `companion-restart.ts`: Keeps Kesher Companion running across KesherAI's own in-app update (Roee 1.12). [MARK_MAX_AGE_MS, RestartDeps, pidAlive]
- `computers.ts`: Connecting this desktop app to another computer that runs KesherAI (a laptop opening the home PC)… [SavedComputer, privateHost, parseLink]
- `control-bar.ts`: The bar on the computer while the phone controls it: always on top, on the monitor the phone is on… [controlBar]
- `cursor-trail.ts`: The model cursor's path on the screen (CD-2/CD-3): a click-through window that never takes focus… [showCursorTrail]
- `display-topology.ts`: Live monitor topology for a remote peer over a WebRTC DataChannel: on start and whenever a monitor… [DisplayMap, TopologyScreenApi, TopologyChannel]
- `displays.ts`: The computer's monitors for remote control from the phone (several monitors): the list from… [ElectronDisplay, ScreenApi, CaptureSource]
- `esc-abort.ts`: The Esc abort (r-20261201-216): while computer control is acting, plain Esc is a global key that… [ESC_ACCELERATOR, EscStatus, escHotkeyAction]
- `first-show.ts`: Shows the main window only once its page has painted (research r-20261126-07 item 4): Electron's… [ShowableWindow, FIRST_SHOW_FALLBACK_MS, showWhenReady]
- `frame-blank.ts`: Blank-picture check for the phone's live view of the browser pane (remote browser). [isBlankBitmap, isDarkBitmap, FrameMemo]
- `heap-report.ts`: Memory lines for main.log, from V8's sampling heap profile… [HeapNode, heapHolders, memLine]
- `host-guards.ts`: Small guards between the window and server processes (security review, 2026-12-07): the request log… [RequestLogGate, InstallerRejectReason, InstallerCheck]
- `idle-window.ts`: Frees the memory of a window that stays hidden: after `ms` out of sight it is destroyed, and… [IdleWindow, IdleOptions, destroyWhenIdle]
- `install-watch.ts`: The installer watchdog's desktop half. [INSTALL_MARK, WATCH_AFTER_SEC, installerVersion]
- `installer-start.ts`: Starting an update's installer, and the downloaded one that waits for the next quit. [StagedInstaller, InstallerChild, InstallerStartDeps]
- `ipc-bridge.ts`: A small typed message bridge between the window process (Electron's main process) and the server… [BridgePort, BridgeTimeout, BridgeClosed]
- `ipc-channels.ts`: The names of the desktop bridge's IPC channels, in one place for main.ts. [IPC_CHANNELS, IpcChannel]
- `kesherd-background.ts`: kesherd outlives the app (TR7; docs/KESHERD.md, "In the background"). [KEY_FILE, RECORD_FILE, BACKGROUND_DIR]
- `kesherd-launch.ts`: Electron starts kesherd (docs/KESHERD.md): only when the setting `kesherd.enabled` is on and a… [KESHERD_HOST, RestartPolicy, KESHERD_POLICY]
- `log-buffer.ts`: main.log's writer without blocking the app's window: lines are gathered and appended in the… [LogBuffer]
- `main-log.ts`: The app's own short log (`logs/main.log` in the data folder): when it started, every way it ended… [startMainLog, watchChildren, watchHeap]
- `main.ts`: Electron main process.
- `native-capture.ts`: Where the optional native capture addon… [addonFile]
- `native-notes.ts`: The words of the desktop app's own notifications, in the interface's language. [NativeText, noteInHebrew, nativeNotes]
- `native-overlay.ts`: NUI1 trial: the agent status window drawn by a native CPUI program instead of an Electron window. [PixelRect, nativeOverlayPath, frameLine]
- `pane-idle.ts`: Which of the browser pane's tabs may be closed to free memory while the app window is out of sight. [PANE_IDLE_MS, IdleTab, IdleNow]
- `pane-tabs.ts`: The browser pane's tabs and instances, as plain state… [TabOwner, TabInfo, MAX_AGENT_TABS]
- `parts-active.ts`: The shell's half of "update in parts": which server and interface the server process starts with. [ActiveParts, startParts, confirmParts]
- `parts-hooks.ts`: Module resolution for "update in parts": the server process runs the newer server code unpacked in… [isBare, partsTarget, partsPackageOf]
- `parts-register.ts`: Loaded with `--import` into the server process…
- `private-session.ts`: Private ("incognito") tabs of KesherAI's browser pane: the pure parts, kept apart from Electron so… [privatePartition, isPrivatePartition, privateUrl]
- `reader-read.ts`: How the Gemini research reader (packages/core/src/gemini-reader.ts) reads a Gemini page in… [READER_SCOPED_TEXT, READER_CHUNK, readInParts]
- `server-child.ts`: The window process's side of the separate server process: starts server-host.ts as an Electron… [PaneHandler, PaneLink, CoreLink]
- `server-host.ts`: The server process: KesherAI's local server (`@kesher/core`) in its own Electron utility process…
- `server-protocol.ts`: The messages between the window process (main.ts, server-child.ts) and the server process… [HostInit, HostStatus, InstallRequest]
- `server-secrets.ts`: Keys at rest (audit S2) when the server runs in its own process. [Box, KEY_TAG, SERVER_KEY_FILE]
- `server-supervisor.ts`: Keeps KesherAI's local server running in its own process (server-host.ts), so the windows never… [ServerChild, SupervisorDeps, SupervisorOptions]
- `single-instance.ts`: One KesherAI per profile. [isRelaunchStart, isBackgroundStart, relaunchArgs]
- `text-keys.ts`: The Text Helper's two keystrokes in another app: Copy (to read what is selected there) and Paste… [readSelection, pasteText]
- `tray-poll.ts`: Tray background checks: how long to wait before the next pass… [TRAY_POLL_FAST_MS, TRAY_POLL_SLOW_MS, TRAY_POLL_IDLE_GRACE]
- `update-confirm.ts`: The tray's "Restart and update" asks first while work runs: it reads `GET /api/updates/waiting`… [UpdateConfirmBox, updateConfirmBox]
- `update-keys.ts`: Public keys that verify the signed manifest of "update in parts" (core-<ver>.zip, ui-<ver>.zip). [PARTS_PUBLIC_KEYS]
- `user-agent.ts`: The browser pane's user agent. [chromeUserAgent, googleSignInUserAgent, cleanClientHints]
- `virtual-camera.ts`: The avatar camera without OBS (Windows): softcam's "DirectShow Softcam" device, fed by… [VirtualCameraStatus, bgraToBgr, virtualCamera]
- `window-factory.ts`: One factory for KesherAI's small windows… [appWindow]
- `window-options.ts`: The options and link rules shared by KesherAI's small windows: the game helper, the text helper… [AppWindowSpec, secureWebPreferences, appWindowOptions]
- `worker.ts`: Electron's fs treats `app.asar` as a folder (and fails on copying it: "Invalid package")… [WORKER_PORT, workerHost]

## apps/hub

Kesher Cloud hub: a thin always-on relay (Cloudflare Worker + one Durable Object) for one owner's paired devices.

- `src/`: 22 source files
- `cached-store.ts`: The hub's store with what it reads all the time kept in memory, so storage is read once per wake… [CachedStore]
- `cf.ts`: The few Cloudflare Workers runtime types the hub uses, written out here so the repo needs no new… [SqlCursor, SqlStorage, CfWebSocket]
- `claude-cloud.ts`: The Claude path: starts the owner's Claude Code scheduled task through its API trigger… [ClaudeTrigger, FireResult, ROUTINE_BETA]
- `connector-views.ts`: The Claude connector's MCP Apps views (the MCP UI extension, SEP-1865): small self-contained HTML… [MCP_APP_MIME, VIEW_URIS, VIEWS]
- `connector.ts`: HTTP routes of the Claude connector (oauth.ts + mcp.ts), as Claude's custom connectors call them… [connectorUrls, isConnectorPath, GEMINI_PATH]
- `device-token.ts`: Signed device tokens (`kh2_…`): a device token that carries its own claims… [SIGNED_TOKEN_PREFIX, DeviceTokenClaims, secretMaterial]
- `diag.ts`: The hub's diagnostics: a small ring of recent problems kept in the Durable Object's memory only… [DIAG_MAX, DiagKind, DiagEntry]
- `gemini-trace.ts`: A privacy-safe trace of the last {@link TRACE_MAX} Gemini-related requests to the hub (30.11)… [TRACE_MAX, TRACE_WRITE_GAP_MS, TraceStep]
- `google.ts`: Google sign-in for the hub: checks a Google Identity Services ID token (RS256 JWT) with WebCrypto… [GoogleClaims, RsaJwk, verifyGoogleIdToken]
- `http.ts`: Small HTTP helpers for the hub: JSON answers with the security headers, a capped body reader… [SESSION_COOKIE, SECURITY_HEADERS, json]
- `hub-do.ts`: The Durable Object: the hub's single brain (one object for its one owner). [HubObject]
- `hub.ts`: The hub's logic as a plain class: sign-in, sessions, pairing, tickets, token rotation, revocation… [BEACON_TTL_MS, HUB_TIMES, FREE_ROWS_PER_DAY]
- `mcp.ts`: The hub's remote MCP server (Streamable HTTP, JSON answers only): the tools Claude gets when the… [MCP_VERSIONS, UPDATES_TOOL, MCP_TOOLS]
- `oauth.ts`: OAuth 2.1 for the Claude connector (the hub's remote MCP endpoint, `/mcp`). [CONNECTOR, GEMINI_SCOPES, GEMINI_SCOPE]
- `page-dom.test-kit.ts`: A tiny stand-in for the browser, for the hub page's render tests (page-views.test.ts). [FakeNode, FakeText, FakeElement]
- `rate-limit.ts`: Token-bucket rate limits, kept in the Durable Object's memory… [Limit, LIMITS, RateLimiter]
- `sql-store.ts`: {@link HubStore} on the Durable Object's SQLite (`ctx.storage.sql`). [SqlStore]
- `storage-guard.ts`: Storage failures, told apart from bugs. [HubStorageCode, HubStorageError, storageCode]
- `store.ts`: What the hub keeps, behind one small interface: the Durable Object's SQLite in production… [DeviceRow, SessionRow, PairingRow]
- `usage.ts`: The hub's storage budget, counted in memory: rows read and written per kind of store call… [FREE_DAILY, UsageCount, UsageSnapshot]
- `web-push.ts`: Web Push from the hub… [PushSub, StoredPushSub, VapidKeys]
- `worker.ts`: Kesher Cloud hub: the Worker entry. [hubSetupStatus]

## apps/kesherd

(no description in package.json)

## apps/tauri-trial

(no description in package.json)

- `src/`: 0 source files

## apps/web

The KesherAI interface. The desktop app shows it in a window; phones open it from the core server.

- `src/`: 847 source files; folders: chat/ (46), engine/ (26), ide/ (24), pages/ (120), settings/ (74), ui/ (23)
- name groups: study* (35), home* (15), model* (14), travel* (14), media* (12), phone* (11), plugin* (10), research* (8), chat* (7), control* (7), disk* (7), scene* (7), agent* (6), blueprint* (6), page* (6), remote* (6), app* (5), code* (5), design* (5), mcp* (5), task* (5), browser* (4), computer* (4), connector* (4), i18n* (4)

## Other

- `docs/`: VISION.md (plans), RESEARCH_LOG.md (research), SECURITY_REVIEW.md, rules/*.md (path rules), skills/ (how-tos).
- `tools/`, `scripts/`: node helper scripts (test-changed.js, gen-repo-map.mjs, check-*.mjs).
