/**
 * `KesherServices`: the one object every route receives (`s` in routes/*.ts). It holds the live parts of the
 * app (provider registry, conversation manager, engine, guard, notifier, downloads, config…), so a route never
 * creates its own and everything shares one state.
 */
import type { HomeNet } from "./home-net.js";
import type { FreeCloudPool } from "./free-cloud.js";
import type { ModelUse } from "./pc-fix.js";
import type { ControlWatchers } from "./control-live.js";
import type { MemoryStore } from "./memory-store.js";
import type { ProjectFacts } from "./project-facts.js";
import type { SelfWork } from "./self-work.js";
import type { TaskBoard } from "./task-board.js";
import type { HubClient } from "./hub-client.js";
import type { ProviderRegistry } from "@kesher/providers";
import type { DownloadManager } from "@kesher/downloads";
import type { KesherConfig, DataPaths } from "./config.js";
import type { AssetStore } from "./assets.js";
import type { PluginHost } from "./plugins.js";
import type { InstallRequests } from "./plugin-store.js";
import type { LlamaEngine } from "./llamacpp.js";
import type { Library } from "./library.js";
import type { ConversationManager } from "./conversations.js";
import type { Updater } from "./updates.js";
import type { GoogleDrive } from "./google.js";
import type { DriveSync } from "./drive-sync.js";
import type { OneDrive } from "./onedrive.js";
import type { GpuGuard } from "./gpu-guard.js";
import type { UnrealBridge } from "./unreal-bridge.js";
import type { UnityCli } from "./unity-cli.js";
import type { Copilot } from "./copilot.js";
import type { BusinessPolicy } from "./business.js";
import type { Tunnel } from "./tunnel.js";
import type { SdEngine } from "./sdcpp.js";
import type { BrowserBridge } from "./browser-bridge.js";
import type { Speakers } from "./speakers.js";
import type { Kokoro } from "./kokoro.js";
import type { F5Hebrew } from "./hebrew-tts.js";
import type { Coach } from "./coach.js";
import type { ComputerControl } from "./computer.js";
import type { ControlTasks } from "./control-task.js";
import type { WhisperEngine } from "./whisper.js";
import type { McpManager } from "./mcp.js";
import type { GitHubAuth } from "./github.js";
import type { Runtimes } from "./runtimes.js";
import type { Devices } from "./devices.js";
import type { Speeds } from "./speeds.js";
import type { Journal, ScreenSource } from "./journal.js";
import type { Study } from "./study.js";
import type { Libraries } from "./libraries.js";
import type { Knowledge } from "./knowledge.js";
import type { Personas } from "./personas.js";
import type { Prompts } from "./prompts.js";
import type { Notifier } from "./notify.js";
import type { SkillStore } from "./skill-store.js";
import type { Pipelines } from "./pipelines.js";
import type { RoutinesDesk } from "./kesherd-routines.js";
import type { ModelsEngine } from "./kesherd-models-engine.js";
import type { ComfyManager } from "./comfy-manager.js";
import type { ConversationSearch } from "./conversation-search.js";
import type { Semantic } from "./semantic.js";

/** The quick answers' models: the setting's device and model, what is loaded on each device, and every local GGUF. */
export interface QuickModelsView {
  device: "gpu" | "cpu";
  model?: string;
  loaded: Array<{ device: "gpu" | "cpu"; path: string; slots: number }>;
  models: Array<{ name: string; path: string; sizeGiB: number; small: boolean }>;
}

/**
 * Everything a route needs, created once in `createKesherServer` and passed
 * to every route module. Routes never create services themselves, which
 * keeps them easy to test with fakes.
 */
export interface KesherServices {
  /** Facts learned per project from its chats (project-facts.ts). */
  projectFacts: ProjectFacts;
  config: KesherConfig;
  paths: DataPaths;
  registry: ProviderRegistry;
  /** The free cloud helpers pool (free-cloud.ts); absent in tests that do not need it. */
  freeCloud?: FreeCloudPool;
  assets: AssetStore;
  downloads: DownloadManager;
  plugins: PluginHost;
  /** Folders that hold the bundled plugins (and the store's `index.json`). */
  pluginRoots: string[];
  /** Install requests from paired devices, waiting for the computer's approval. */
  pluginInstallRequests: InstallRequests;
  /** The built-in llama.cpp engine. */
  engine: LlamaEngine;
  /** The chat model files on this computer (KesherAI's own and the scanned folders), cached for 5 minutes. */
  localModels?: () => Promise<Array<{ path: string; name: string; size: number }>>;
  /** Saved projects and conversations. */
  library: Library;
  /** Live conversations. */
  conversations: ConversationManager;
  /** Checks for and applies updates. */
  updater: Updater;
  /** "Update in parts" (parts-update.ts): only when the desktop shell runs this server in its own process. */
  partsUpdater?: import("./parts-update.js").PartsUpdater;
  /** Google sign-in and Drive access. */
  google: GoogleDrive;
  /** Keeps the library in step with Google Drive. */
  driveSync: DriveSync;
  /** Microsoft sign-in and OneDrive access. */
  onedrive: OneDrive;
  /** Keeps the library in step with OneDrive. */
  onedriveSync: DriveSync;
  /** Protects the graphics card: temperature limit, pause, unloading idle models. */
  guard: GpuGuard;
  /** Frees the graphics card while a game plays in Unity or Unreal (set when the engines start). */
  playStandby?: import("./play-standby.js").PlayStandby;
  /** Tor for blocked pages. */
  tor: import("./tor.js").Tor;
  /** KesherAI's fault log. */
  faults: import("./fault-log.js").FaultLog;
  /** The Unreal Editor's connection (KesherAI Bridge plugin) and saved Blueprints. */
  unreal: UnrealBridge;
  /** The Godot editor's connection (KesherAI Bridge addon). */
  godot: import("./godot-bridge.js").GodotBridge;
  /** Unity projects through Unity's CLI (KesherAI Bridge package). */
  unity: UnityCli;
  /** Checkpoints around engine writes (the touched files, binaries too, on the heavy-data drive). */
  gameCheckpoints: import("./game-checkpoints.js").GameCheckpoints;
  /** Microsoft 365 Copilot sign-in. */
  copilot: Copilot;
  /** Business mode in force (an administrator's policy.json, else Settings). */
  business: () => BusinessPolicy;
  /** Whether business mode comes from policy.json (and cannot be changed in the app). */
  businessManaged: () => boolean;
  /** Applies business mode to the provider registry after a change. */
  applyBusiness: () => void;
  /** The built-in image engine (stable-diffusion.cpp). */
  sd: SdEngine;
  /** The link to the KesherAI browser extension. */
  browser: BrowserBridge;
  /** Speech to text (whisper.cpp). */
  whisper: WhisperEngine;
  /** Tells speakers apart in meeting recordings. */
  speakers: Speakers;
  /** A natural English voice on this computer (Kokoro). */
  kokoro: Kokoro;
  /** A natural Hebrew voice on this computer (F5-TTS with the Hebrew fine-tune, in its own Python). */
  f5Hebrew: F5Hebrew;
  /** Computer control (screen, mouse, keyboard) with its app approvals, stop switch and log. */
  computer: ComputerControl;
  /** Computer tasks (one goal, KesherAI does the steps; control-task.ts); made when the routes are registered. */
  controlTasks?: ControlTasks;
  /** Which chats a screen shows now (browser/computer approvals skip the phone notification then). */
  controlWatchers: ControlWatchers;
  /** Suggests better prompts, tools and models from how conversations went; learns the user's habits. */
  coach: Coach;
  /** The user's memory by topic (see memory-store.ts). */
  memory: MemoryStore;
  /** MCP servers and their tools. */
  mcp: McpManager;
  /** Claude Desktop extensions (`.mcpb`) installed in KesherAI. */
  extensions: import("./mcpb.js").ExtensionStore;
  /** Claude Code plugins installed in KesherAI (skills, commands, agents, hooks, MCP servers) and their marketplaces. */
  claudePlugins: import("./claude-plugin-store.js").ClaudePluginStore;
  /** The OS sandbox for plugin programs (its status is on the plugin cards). */
  pluginSandbox?: import("./sandbox-runtime.js").SandboxRuntime;
  /** The timer that updates marketplace plugins (setting `claudePlugins.autoUpdate`). */
  pluginUpdater?: import("./plugin-auto-update.js").PluginAutoUpdater;
  /** Node.js and uv for MCP servers, installed by KesherAI on request. */
  runtimes: Runtimes;
  /** Measured writing speed per model on this computer. */
  speeds: Speeds;
  /** "My devices": the user's other computers, through their Google account. */
  devices: Devices;
  /** "Connect with GitHub". */
  github: GitHubAuth;
  /** "My day": the opt-in journal of the screen. */
  journal: Journal;
  /** Study (students): courses, lectures, flashcards and quizzes. */
  study: Study;
  /** Study model calls running now (a summary, a quiz, the tutor): an update waits for them. */
  studyBusy?: () => number;
  /** Lip sync for the avatar camera (optional, strong NVIDIA cards). */
  lipSync: import("./lipsync.js").LipSync;
  /** The avatar camera as a camera device (the Windows desktop app), when there is one. */
  virtualCamera?: import("./server/options.js").VirtualCamera;
  /** The screen, from the desktop app (the Game Helper's picture); absent without it. */
  screen?: ScreenSource;
  /** The monitors and their pictures, from the desktop app (remote control with several monitors); absent without it. */
  displays?: import("./displays.js").DisplaySource;
  /** The native remote capture switch (set by the remote-desktop routes): its state is shown in the chat card. */
  nativeCapture?: import("./native-capture-switch.js").NativeCaptureSwitch;
  /** Knowledge bases: folders and web pages the models search, with sources. */
  knowledge: Knowledge;
  /** Which home-network addresses the library and page routines may open (home-net.ts). */
  homeNet: HomeNet;
  /** The library store: documentation downloaded once for offline work (each one a knowledge base). */
  libraries: Libraries;
  /** Saved personas: instructions, model and knowledge base per assistant. */
  personas: Personas;
  /** The prompt library, run with `/command` in a message box. */
  prompts: Prompts;
  /** Notifications on the phone (ntfy) and this computer. */
  notifier: Notifier;
  /** The phone app's own notifications (phone-push.ts). */
  phonePush: import("./phone-push.js").PhonePush;
  /** SKILL.md skills. */
  skills: SkillStore;
  /** Pipelines: chains of steps with conditions and loops. */
  pipelines: Pipelines;
  /** Pipelines and prompts on a schedule. */
  routines: RoutinesDesk;
  /** KesherAI working on a git project by itself (set once the chats exist). */
  selfWork?: SelfWork;
  /** Self-work is not running now (set by the watchdog each minute); the inbox's local line then does not wait for it. */
  selfWorkDown?: boolean;
  /** The self-work run as the watchdog reads and restarts it (routes/self-work.ts); kesherd's watchdog asks through it. */
  selfWorkLoop?: Pick<import("./kesherd-task-engine.js").LoopApp, "selfWorkRun" | "selfWorkRestart">;
  /** When each model was last loaded (PC Health's "Fix it for me"). */
  modelUse?: ModelUse;
  /** The task board self-work shares with Claude. */
  board?: TaskBoard;
  /** The task chat desk for the `manage_tasks` chat tool (hub-task-chat.ts); set once the hub client exists. */
  taskChat?: import("./task-manage-tool.js").TaskChatCall;
  /** KesherAI's tools open to other AI apps through MCP (tool-exposure.ts; Settings > Connector). */
  toolExposure?: import("./tool-exposure.js").ToolExposure;
  /** The lead chat's channel to Claude (lead-inbox.ts; the MCP tools kesher_lead_inbox and kesher_lead_reply). */
  leadInbox?: import("./lead-inbox.js").LeadInbox;
  /** The lead session's life signs, its hold on updates and its resume after a restart (lead-session.ts). */
  leadSession?: import("./lead-session.js").LeadSession;
  /** The lead's morning pass and its decision memory (lead-morning.ts). */
  leadMorning?: import("./kesherd-morning.js").MorningDesk;
  /** Keeps the coding agents' lines fed from the work list (work-feeder.ts). */
  workFeeder?: import("./work-feeder.js").WorkFeeder;
  /** Night watchdog: checks the lead session every 2 h between 23:00–08:00 and wakes it if dead (night-lead-watchdog.ts). */
  nightLeadWatchdog?: import("./night-lead-watchdog.js").NightLeadWatchdog;
  /** Night self-check: every 20 min between 23:00–08:00 starts, moves and re-runs tasks without a model (night-self-check.ts). */
  nightSelfCheck?: import("./night-self-check.js").NightSelfCheck;
  /** The link to the Kesher Cloud hub (off until the user turns it on). */
  hub?: HubClient;
  /** The "was the PC down?" record (pc-alive.ts): when it was down, why, and the last few. */
  pcAlive?: import("./pc-alive.js").PcAlive;
  /** Tasks on all your devices: the inbox in the user's Google Drive (tasks-sync.ts; off until turned on). */
  tasksSync?: import("./tasks-sync.js").TasksSync;
  /** "Who does it": gives a task or a work-list item to another executor (task-assign.ts). */
  assignTask?: (taskId: string, to: import("@kesher/shared").AssignTo, confirm: boolean) => Promise<import("@kesher/shared").AssignResult>;
  /** The owner's names and notes for agent runs (agent-labels.ts). */
  agentLabels?: import("./agent-labels.js").AgentLabels;
  /** The task inbox (Claude's tasks on the kesher-inbox branch; Antigravity on the user's Run). */
  taskInbox?: import("./inbox-engine.js").TaskEngine;
  /** The autonomy loop's code half (autonomy.ts). */
  autonomy?: import("./kesherd-autonomy.js").AutonomyDesk;
  /** The watch's status line (tasks, approvals, next schedule change), pushed to the phone app (watch-status-push.ts). */
  watchStatus?: import("./watch-status-push.js").WatchStatusPush;
  /** Set while an update waits for a free moment: no new agent run starts (update-drain.ts). */
  updateDrain?: import("./update-drain.js").UpdateDrain;
  /** The low-space guard: new agent tasks wait while the system drive is almost full (drive-guard.ts). */
  driveGuard?: import("./drive-guard.js").DriveGuard;
  /** The self-check and rollback after an update (update-guard.ts). */
  updateGuard?: import("./update-guard.js").UpdateGuard;
  /** Connector sign-ins with kesherd (kesherd-signins.ts): what brings them back to the app. */
  signIns?: import("./kesherd-signins.js").KesherdSignIns;
  /** The engine plugins in the user's projects, updated at free moments (component-updates.ts). */
  components?: import("./component-updates.js").ComponentUpdates;
  /** Live notifications for outside Claude helpers (external-agents.ts; POST /api/agents/external). */
  externalAgents?: import("./external-agents.js").ExternalAgents;
  /** Claude's helper agents' commits of the last week (the Agents' work list). */
  claudeWork?: import("./claude-work.js").ClaudeWorkReader;
  /** The helpers running now, from the claude-status branch (claude-status.ts). */
  claudeStatus?: import("./claude-status.js").ClaudeStatusReader;
  /** Set in worker mode: its version, and "move to the newer version after the current item". */
  worker?: { version: string; upgrade: () => void };
  /** Set in the main desktop app: starts the worker and says where it is. */
  workerHost?: { ensure: () => Promise<string>; url: () => string | undefined };
  /** KesherAI's managed ComfyUI. */
  comfy: ComfyManager;
  /** Paired devices' own keys (set once the server is built). */
  deviceKeys?: import("./device-keys.js").DeviceKeys;
  /** Who has which engine scene open (scene-rooms.ts), one set shared by the owner's and the guests' routes. */
  sceneRooms?: import("./scene-holder.js").RoomHolder;
  /** Guests' answers per day (guests.ts), one count for their own chats and their replies in shared chats. */
  guestQuota?: import("./guests.js").GuestQuota;
  /** Search across conversations. */
  conversationSearch: ConversationSearch;
  /** When the model APIs last answered another app or device (ms), for staying awake while serving. */
  lastServed?: () => number;
  /** Brings the desktop app's window to the front (after signing in in the browser). */
  focusApp?: () => void;
  /** The desktop's per-process memory (Electron `app.getAppMetrics()`); absent when run from the command line. */
  appMetrics?: () => readonly unknown[];
  /** Restarts the desktop app (and installs a downloaded update); absent when run from the command line. */
  restartApp?: () => void;
  /** The desktop app's own kesherd (kesherd-probe.ts KesherdLink); absent when run from the command line. */
  kesherd?: import("./kesherd-probe.js").KesherdLink;
  /** Set while KesherAI restarts (the tunnel is kept for the next start). */
  restarting?: boolean;
  /** "Continue what was running" after a restart (resume-board.ts); the main app only, never a worker. */
  resume?: import("./kesherd-resume.js").ResumeDesk;
  /** "Stop what is stuck": the record of every stop for no progress (stuck-stops.ts); the main app only. */
  stuckStops?: import("./stuck-stops.js").StuckStops;
  /** Search by meaning (embeddings). */
  semantic: Semantic;
  /** The pool of small models on the processor (watchdog, translator, embeddings): server/build-cpu-pool.ts. */
  cpuModels?: import("./server/build-cpu-pool.js").CpuModels;
  /** The benchmark of the small CPU models together, with the GPU model (cpu-bench.ts). */
  cpuBench?: import("./server/build-cpu-bench.js").CpuBench;
  /** Reads Gemini's scheduled research chats and saves them (gemini-reader.ts). */
  geminiReader?: import("./gemini-reader.js").GeminiReader;
  /** Screen designs Gemini sent through its connector, rendered for review (design-proposals.ts). */
  designProposals?: import("./design-proposals.js").DesignProposals;
  /** "Copy all for Gemini": the design tasks as one batch prompt (gemini-batch.ts). */
  geminiBatches?: import("./gemini-batch.js").GeminiBatches;
  /** The processor temperature reader the user may install (cpu-temp.ts; Windows). */
  cpuTemp: import("./cpu-temp.js").CpuTempSource;
  /** The automatic light profile (heavy-app.ts), started with the engines. */
  lightProfile?: import("./heavy-app.js").LightProfile;
  /** "A game is running", the one signal every part reads (game-signal.ts); written by the light profile. */
  gameSignal?: import("./game-signal.js").GameSignal;
  /** Quick answers (kesher_ask and POST /v1/ask, quick-ask.ts). */
  quickAsk?: { ask(input: import("./quick-ask.js").AskInput): Promise<import("./quick-ask.js").AskResult> };
  /** The local models a quick answer may use, the setting's choice and what is loaded where (GET /v1/ask/models). */
  quickModels?: () => Promise<QuickModelsView>;
  /** Pauses (`on`) or resumes the local runs in progress for a game (routes/self-work.ts); what was paused. */
  pauseRunsForGame?: (on: boolean, apps: string[]) => Promise<string[]>;
  /** The run watchdog's small model on loan (watchdog-model.ts): unloaded when a game starts. */
  watchdogModel?: import("./watchdog-model.js").WatchdogModel;
  /** KesherAI's translator (translate.ts): the Translate page and English prompts for media models. */
  translator?: import("./translate.js").Translator;
  /** "Access from anywhere" (Cloudflare tunnel). */
  tunnel: Tunnel;
  /** The game origin: web builds served on their own port (web-build-server.ts), never on KesherAI's origin. */
  webBuilds?: import("./web-build-server.js").WebBuildServer;
  /** Ids of providers found by auto-detection (not saved in the config file). */
  autodetected: Set<string>;
  /** Persists `config` to disk. */
  saveConfig(): Promise<void>;
  /** Set only while the settings choose the new engine for the local models (kesherd-models-engine.ts). */
  modelsEngine?: ModelsEngine;
  /** Registers (or re-registers) the `llamacpp` provider for the running engine. */
  registerEngineProvider(): void;
}
