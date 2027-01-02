/**
 * KesherAI's core server: `createKesherServer` builds everything in one place, in order: the settings and
 * data folders, model providers, plugins, the services (conversations, the llama.cpp engine, the graphics card
 * guard, notifications, self-work, the task board…), every route under /api and /v1, the remote-access check,
 * and the UI. The desktop app and `pnpm dev` both start here. See docs/CODE_GUIDE.md (Hebrew) and
 * docs/ARCHITECTURE.md for the walk-through.
 */
import { MissingDependencyError } from "./lazy-deps.js";
import { LeadMorning } from "./lead-morning.js";
import { feedAddInput, feederOn, WorkFeeder } from "./work-feeder.js";
import { scanDiff } from "./inbox-policy.js";
import { LeadInbox } from "./lead-inbox.js";
import { ToolExposure, hideLocalDetails } from "./tool-exposure.js";
import { exposureDirectory } from "./mcp-exposure-tools.js";
import { connectorToolsTools } from "./connector-tools-tool.js";
import { usageStop } from "./usage-stop.js";
import { ClaudeUsageWatch } from "./claude-usage.js";
import { claudeUsageRoutes } from "./routes/claude-usage.js";
import { companionRoutes, readCompanionStatus, runCompanionCommand } from "./routes/companion.js";
import { availableParallelism, homedir, hostname, tmpdir, userInfo } from "node:os";
import { LinkWatch } from "./link-watch.js";
import { beaconPost, LinkBeaconPoster } from "./link-beacon-post.js";
import { LipSync } from "./lipsync.js";
import { basename, join } from "node:path";
import { loadEtaMemory } from "./task-eta.js";
import { inboxEta } from "./hub-connector.js";
import type { SessionsUsage } from "./claude-sessions-usage.js";
import { kesherdDownloader } from "./kesherd-download.js";
import { KesherdDownloads } from "./kesherd-downloads.js";
import { engineRunInKesherd, godotEditorsInKesherd, godotExecInKesherd, unityEditorsInKesherd, unrealEnginesInKesherd } from "./kesherd-engines.js";
import { askKesherdUnityFast } from "./kesherd-unity.js";
import { setUnityFastChecks } from "./unity-fast.js";
import { setUnityFinder } from "./unity-hub.js";
import { setEngineFinder } from "./unreal-install.js";
import { execGodot } from "./godot-fast.js";
import { KesherdVoice } from "./kesherd-voice.js";
import { askClosedChat } from "./kesherd-closed-chat.js";
import { askKesherdFor, kesherdStoreSource } from "./kesherd-port.js";
import { kesherdChats } from "./kesherd-chats.js";
import { kesherdTarget } from "./kesherd-probe.js";
import { modelsEngine } from "./kesherd-models-engine.js";
import { LlamaEngine } from "./llamacpp.js";
import { startKesherdStores } from "./kesherd-stores.js";
import { machineHandedOver, startKesherdComputer } from "./kesherd-computer.js";
import { installRustForward } from "./rust-forward.js";
import { withKept } from "./hosted-rules.js";
import { HostedTurns } from "./hosted-turns.js";
import { handedKeys } from "./kesherd-keys.js";
import { whyNotAskable } from "./kesherd-turn-keys.js";
import { cleanWebPrefs } from "./routes/library.js";
import { takeGameShot } from "./routes/game.js";
import { turns } from "./rust-groups/turns.js";
import { readSessionsUsageFast } from "./kesherd-sessions.js";
import Fastify from "fastify";
import { constants as zlibConstants } from "node:zlib";
import cors from "@fastify/cors";
import compress from "@fastify/compress";
import fastifyStatic from "@fastify/static";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { clearCodeIntelCache } from "@kesher/agent";
import { lastValue } from "./last-value.js";
import { ensureMemoryWatchdog, registerCache } from "./memory-watchdog.js";
import { BUILT_IN_FACTORIES, onUsageTelemetry, ProviderRegistry } from "@kesher/providers";
import { ASSIGN_CHOICES, beaconSecret, branding, BurnTracker, buildProviderQuotas, cleanQuietHint, features, heldByHours, findLeaks, GEMINI_CHAT_DEFAULTS, looksFakeKey, helperHandoff, lastAntigravityOkAt, parseWorkList, ROUTER_MODEL, taskSensitivity } from "@kesher/shared";
import type { HelperRunInfo, WaitItem } from "@kesher/shared";
import { privacyContext } from "./privacy-guard.js";
import { saveConfig } from "./config.js";
import { AssetStore } from "./assets.js";
import { PluginHost } from "./plugins.js";
import { InstallRequests } from "./plugin-store.js";
import { extractArchive, findMmproj } from "./llamacpp.js";
import { Library } from "./library.js";
import { archiveOldRuns, deleteArchivedRunLogs, markOldRunChats } from "./runs.js";
import { runTempJanitor, startTempJanitor } from "./temp-janitor.js";
import { finishMoves, initDataLayout } from "./data-drive.js";
import { startRetention } from "./retention.js";
import { DriveGuard, freeBytesOf, LOW_SPACE_NOTICE, RESUMED_NOTICE, watchDrive } from "./drive-guard.js";
import { DISK_ALERT_PATH } from "./big-folders.js";
import type { DupeResult } from "./disk-dupes.js";
import { modelTurnFor, onModelSettings, onModelSpeed } from "./conversations.js";
import { Speeds } from "./speeds.js";
import { noteRunVersion, Updater } from "./updates.js";
import { PartsUpdater } from "./parts-update.js";
import { GoogleDrive, GOOGLE_ENDPOINTS } from "./google.js";
import { Knowledge } from "./knowledge.js";
import { Semantic } from "./semantic.js";
import { Tailscale } from "./tailscale.js";
import { downloadRouterModel, ensureEngine, loadModel, modelsOnComputer } from "./routes/engine.js";
import { buildDispatchEngine } from "./server/build-dispatch-engine.js";
import { SIDE_PROVIDER, SideEngine, sideEngineOf } from "./side-engine.js";
import { buildTranslator, findTranslationFile } from "./server/build-translator.js";
import type { HelperEngine } from "./chat-helpers.js";
import { StudyModelSwitch } from "./study-model.js";
import { GodotBridge } from "./godot-bridge.js";
import { VoiceCloner } from "./voice-clone.js";
import { voiceCloneRoutes } from "./routes/voice-clone.js";
import { PartSegmenter } from "./part-seg.js";
import { partSegRoutes } from "./routes/part-seg.js";
import { partSegInKesherd } from "./kesherd-part-seg.js";
import { BgRemover } from "./bg-remove.js";
import { bgRemoveRoutes } from "./routes/bg-remove.js";
import { localCall } from "./local-call.js";
import { connectorUpdates } from "./connector-updates.js";
import { buildComponents, buildUpdateGuard } from "./server/build-update-guard.js";
import { buildResume } from "./server/build-resume.js";
import { buildLeadSession } from "./server/build-lead-session.js";
import { matchRecommended, scanComputer, scanFolder } from "./model-scan.js";
import { Prompts } from "./prompts.js";
import { Notifier, askRisk } from "./notify.js";
import { phoneApproveBlocked } from "./approval-broker.js";
import { WatchStatusPush } from "./watch-status-push.js";
import { UpdateDrain } from "./update-drain.js";
import { ApiKeys } from "./api-keys.js";
import { ConversationSearch } from "./conversation-search.js";
import { PhonePush } from "./phone-push.js";
import { Libraries } from "./libraries.js";
import { findEngines } from "./unreal-install.js";
import { DriveSync } from "./drive-sync.js";
import { GpuGuard, realCpuTemp } from "./gpu-guard.js";
import { CpuTempSource, chainedCpuTemp } from "./cpu-temp.js";
import { ComfyUIProvider, setLocalEngineGate } from "@kesher/providers";
import { Copilot, copilotProvider } from "./copilot.js";
import { managedPolicy, policyCheck } from "./business.js";
import { ProjectFacts } from "./project-facts.js";
import { ModelUse } from "./pc-fix.js";
import { TaskBoard } from "./task-board.js";
import { saveHubDiag } from "./hub-diag.js";
import { HubClient } from "./hub-client.js";
import { TasksSync } from "./tasks-sync.js";
import { buildAutonomy, buildTaskInbox, closeTaskInbox, inboxHelpers } from "./server/build-inbox.js";
import { keepKesherdRoots } from "./kesherd-roots.js";
import { closeSettingsFile } from "./kesherd-settings-owner.js";
import { kesherdWeb } from "./kesherd-web.js";
import { setFolderRegistry } from "./folder-registry.js";
import { resolveWorktreesDir, setWorktreesRoot } from "./session-worktrees.js";
import { buildWatchdog } from "./server/build-watchdog.js";
import { buildCpuModels } from "./server/build-cpu-pool.js";
import { poolAsk } from "./auto-pool-ask.js";
import { buildCpuBench } from "./server/build-cpu-bench.js";
import type { CpuRole } from "./cpu-pool.js";
import { buildGate } from "./server/build-gate.js";
import { GameWatch } from "./game-watch.js";
import { TrainingRunner } from "./training-runner.js";
import { FreeCloudPool, FreeCloudPoolProvider, FREE_POOL_PROVIDER, freeCloudFactory } from "./free-cloud.js";
import { quickChatTools } from "./chat-tools-quick.js";
import { worktreeChatTools } from "./chat-tools-worktrees.js";
import { resumeChatTools } from "./chat-tools-resume.js";
import { changeQuickLarge, QUICK_SMALL_MAX_BYTES, QuickAsk, quickLocalAllowed } from "./quick-ask.js";
import { limitKeysOf, namedQuick } from "./quick-named.js";
import { claudeEnv, fileExists as claudeFileExists, findClaude, runClaudeAsk } from "./claude-exec.js";
import { QUICK_DEVICES, QUICK_PROVIDER, QuickEngines, type QuickDevice } from "./quick-engines.js";
import { FREE_PROVIDER_IDS, freeProvider } from "./free-cloud-catalog.js";
import { freeCloudFileStore } from "./routes/free-cloud.js";
import { nextInLineTitle } from "./inbox-runner.js";
import { NightLeadWatchdog } from "./night-lead-watchdog.js";
import { workSwitch } from "./kesherd-work.js";
import { projectFiles } from "./project-files.js";
import { codeLimitsOf } from "./connector-code.js";
import { NightSelfCheck } from "./night-self-check.js";
import { answerFromHub, editFromApp, isDangerousReason, userOnlyApproval } from "./hub-approvals.js";
import { boardCommand } from "./hub-board.js";
import { agentLabelCommand, inboxCommand } from "./hub-commands.js";
import type { TaskChatLogEntry } from "./hub-task-chat.js";
import { installSpawnStats } from "./spawn-stats.js";
import { logSlowRoutes, startLoopLagMonitor } from "./perf-monitor.js";
import { ExternalAgents, gitIn } from "./external-agents.js";
import { ClaudeWorkReader } from "./claude-work.js";
import { ClaudeStatusReader } from "./claude-status.js";
import { AgentActivity, HELPER_ASKS, helperSnapshot, INBOX_APPROVALS, inboxRunId, inboxSnapshot, type RunSnapshot } from "./agent-activity.js";
import { AgentLabels } from "./agent-labels.js";
import { assignTask, type AssignDeps } from "./task-assign.js";

/** The hub approval list's name for the task inbox's run asks. */
const INBOX_ASKS = "task-inbox";
import { CORE_VERSION } from "./routes/system.js";
import { OneDrive, ONEDRIVE_ENDPOINTS } from "./onedrive.js";
import { sdProvider } from "./sdcpp.js";
import { BrowserBridge } from "./browser-bridge.js";
import { ControlWatchers } from "./control-live.js";
import { Speakers } from "./speakers.js";
import { Kokoro } from "./kokoro.js";
import { F5Hebrew, classifySpeechModels, vocabBeside } from "./hebrew-tts.js";
import { speechModelsOnComputer } from "./routes/speech.js";
import { buildTravel, type PageRead } from "./travel/index.js";
import { GeminiReader, readerTools } from "./gemini-reader.js";
import { usageTools } from "./provider-usage-tool.js";
import { tuneTools } from "./moe-tune-tool.js";
import { pluginSandboxTools } from "./plugin-sandbox-tool.js";
import { compatInputFrom, connectorCompatTools } from "./connector-compat-tool.js";
import { PluginAutoUpdater } from "./plugin-auto-update.js";
import { pluginUpdateTools } from "./plugin-update-tool.js";
import { notifyCategoriesTools } from "./notify-categories-tool.js";
import { watchNotifyTools } from "./watch-notify-test-tool.js";
import { statusSurfaceTools } from "./status-surface-tools.js";
import { devicesStatusTools } from "./devices-status-tool.js";
import { autonomyBudgetTools } from "./autonomy-budget-tools.js";
import { lightJobsTools, lightJobsView } from "./light-jobs-tools.js";
import { miniAppTools } from "./mini-app-tools.js";
import { sitesTools } from "./sites-tools.js";
import { figmaCommentsTools } from "./figma-comments-tool.js";
import { moeModelsTools } from "./moe-models-tool.js";
import { listSites } from "./site-permissions.js";
import { stepTiersTools } from "./step-tiers-tools.js";
import { stuckStopTools } from "./stuck-stop-tools.js";
import { StuckStops } from "./stuck-stops.js";
import { localProfile } from "./device-profile.js";
import { SandboxRuntime } from "./sandbox-runtime.js";
import { companionStatusTools } from "./companion-status-tool.js";
import { remoteControlTools } from "./remote-control-tool.js";
import { remoteCaptureTools, type NativeView } from "./remote-capture-tool.js";
import { phoneModelUseTools } from "./phone-model-use.js";
import { leadStatusTools } from "./lead-status-tool.js";
import { whoWaitsTools } from "./who-waits-tool.js";
import { calculateTools } from "./calculate-tool.js";
import { Sympy, uvFrom } from "./sympy.js";
import { designPublishTools } from "./design-publish-tool.js";
import { designCanvasTools } from "./design-canvas-tool.js";
import { geminiBatchTools } from "./gemini-batch-tool.js";
import { GeminiBatches } from "./gemini-batch.js";
import { geminiCodeTools } from "./gemini-code-tool.js";
import { diskTools } from "./disk-tools.js";
import { loadIndexFor } from "./disk-drives.js";
import { loadImportedSource } from "./disk-import-rules.js";
import { diskGrowth } from "./disk-snapshots.js";
import { diskEnv } from "./disk-rules.js";
import { DesignProposals, designShooter } from "./design-proposals.js";
import { GameSignal, waitForNoGame } from "./game-signal.js";
import { cancelComfyJob, readComfyJobs, retryComfyJob } from "./comfy-jobs.js";
import { boardsReader, buildDesignQueue, chatDesignSubmission } from "./design-queue.js";
import { findDesignRepo, findDesignSources } from "./design-render.js";
import { engineAsk, type AskJson } from "./tool-router.js";
import { ChatTimers } from "./chat-timers.js";
import { BackgroundCommands } from "./background-commands.js";
import { MemoryStore } from "./memory-store.js";
import { Tor } from "./tor.js";
import { FaultLog } from "./fault-log.js";
import { Training } from "./training.js";
import { ChatTrainer } from "./chat-trainer.js";
import { Pages } from "./pages.js";
import { Coach } from "./coach.js";
import { ComputerControl } from "./computer.js";
import { WhisperEngine } from "./whisper.js";
import { trainingRoutes } from "./routes/training.js";
import { resetRoutes } from "./routes/reset.js";
import { remoteDeviceRoutes } from "./routes/remote-devices.js";
import { watchPairingRoutes } from "./routes/watch-pairing.js";
import { watchChatRoutes, type WatchMessage } from "./routes/watch-chats.js";
import { guestRoutes } from "./routes/guests.js";
import { HomeNet } from "./home-net.js";
import { homeNetRoutes } from "./routes/home-net.js";
import { GUEST_ERROR, publicError } from "./guests.js";
import { CanvasStore } from "./canvas.js";
import { GitHubAuth } from "./github.js";
import { Runtimes } from "./runtimes.js";
import { Devices } from "./devices.js";
import { PcAlive } from "./pc-alive.js";
import { appSignIns } from "./kesherd-signins.js";
import { appPlugins } from "./kesherd-plugins.js";
import { githubAddress, McpManager, type McpServerConfig } from "./mcp.js";
import { ExtensionStore } from "./mcpb.js";
import { ClaudePluginStore } from "./claude-plugin-store.js";
import { gateAskForGame, HookRunner } from "./plugin-hooks.js";
import { allowedOrigin, isLocalRequest } from "./auth.js";
import { registerRemotePathGuard } from "./remote-path-guard.js";
import type { KesherServices } from "./services.js";
import { TERMINATED_FILE } from "./routes/system.js";
import { WEB_CSP, type KesherServer, type KesherServerOptions } from "./server/options.js";
import { openDataDir } from "./server/data-dir.js";
import { buildComfy, buildLlamaEngine, buildSdEngine, nvidiaGpus } from "./server/build-engines.js";
import { addProviders, openPersonasAndSkills } from "./server/build-chat.js";
import { buildConversations } from "./server/build-conversations.js";
import { registerRoutes } from "./server/routes.js";
import { startEngines } from "./server/start-engines.js";
import { fallbackModelList } from "./self-work-fallback.js";
import { buildGameEngines, buildJournal, buildPipelines, buildRoutines, buildSelfWork, routineDeps, type RoutineParts } from "./server/build-extras.js";
import { routinesDesk } from "./kesherd-routines.js";
import { morningDesk } from "./kesherd-morning.js";
import { resumeDesk } from "./kesherd-resume.js";
import { wakeLeadForKesherd } from "./kesherd-lead.js";
import { routineLocalHeld } from "./routines.js";
import { Study } from "./study.js";
import { VisionService, visionServiceOf } from "./vision-service.js";
import { WebBuildServer } from "./web-build-server.js";
import { buildNotifier, buildTelegram, buildTunnel, setupRemoteAccess, watchDisk } from "./server/build-remote.js";
import { TailscaleWatch } from "./tailscale-watch.js";
import { openHistoryStore, wireHistory, type HistoryWiring } from "./history-db.js";
import { historyRoutes } from "./routes/history.js";
import { bi, fromEn, fromHe, hebrewOr, initUiLang, oneLanguage } from "./ui-lang.js";
import { writeFileSafe } from "./replace-file.js";

export { amdCardOnLinux } from "./server/build-engines.js";

export { WEB_CSP, type KesherServer, type KesherServerOptions } from "./server/options.js";

/**
 * Builds the core server. This is the one place where services are created
 * and wired together; read it top to bottom to understand start-up order:
 *
 * 1. Load config and data folders.
 * 2. Register built-in provider types.
 * 3. Load plugins (they may add provider types, categories and tools).
 * 4. Create the providers from the config file (now every type exists).
 * 5. Auto-detect local servers that are not configured yet.
 * 6. Load the library (pulling newer files from the sync folder first).
 * 7. Register routes, remote auth and the static web UI.
 * 8. In the background: load the last model in the built-in engine.
 *
 * @param options - See {@link KesherServerOptions}.
 * @returns The server, not yet listening.
 */
export async function createKesherServer(options: KesherServerOptions = {}): Promise<KesherServer> {
  const { paths, config, resetBackup } = await openDataDir(options);
  // One line a minute in main.log: how many programs were started, by kind (spawn-stats.ts).
  const stopSpawnStats = options.worker ? undefined : installSpawnStats();
  // `[perf] loop-lag` lines in main.log when the event loop is held up (06.12: the remote barely answered under load).
  // A stall of a second or more also goes into the faults list (/api/faults), once in a while: the connector's "busy" replies trace to it.
  const stopLoopLag = options.worker
    ? undefined
    : startLoopLagMonitor(console.info, 5000, (maxMs, p99Ms) => {
        try {
          faults.add({ kind: "other", where: "event-loop-lag", message: `The server's loop was held up for ${Math.round(maxMs)} ms (p99 ${Math.round(p99Ms)} ms). Connector answers and pages wait while that lasts; main.log has the "[perf]" lines around it.` });
        } catch {
          // the fault log is not made yet (very early in the start): the main.log line is enough
        }
      });
  const worker = options.worker;
  // The bulky data drive (data-drive.ts): temp for every agent, task and worker goes to `<drive>\\KesherAI-data\\tmp`, and what an earlier
  // "move to the data drive" copied is removed from the old place.
  const dataLayout = await initDataLayout(paths.root, config.dataDrive);
  if (!options.worker) void finishMoves(paths.root, dataLayout).catch(() => undefined);
  /** The server itself, once made: routines start self-work through its route. */
  const injectRef: { app?: { inject: (o: { method: "POST"; url: string; payload: unknown; remoteAddress: string; headers: Record<string, string> }) => Promise<{ statusCode: number; json: () => unknown }> } } = {};

  const registry = new ProviderRegistry();
  const downloads = new KesherdDownloads(config.maxConcurrentDownloads);
  for (const factory of BUILT_IN_FACTORIES) registry.registerFactory(factory);
  // Free cloud helpers (Groq, OpenRouter :free, Cloudflare, Mistral, Zhipu): keys the user enters, rate-limit aware, never paid.
  registry.registerFactory(freeCloudFactory);
  const freeCloud = new FreeCloudPool({ registry, settings: () => ({ ...config.freeCloud, order: config.freeCloud.order.length ? config.freeCloud.order : [...FREE_PROVIDER_IDS] }), store: freeCloudFileStore(join(paths.root, "free-cloud.json")) });
  registry.registerFactory({ type: "free-cloud-pool", displayName: "Free cloud helpers", categories: ["chat"], create: () => new FreeCloudPoolProvider(freeCloud) });
  registry.add({ id: FREE_POOL_PROVIDER, type: "free-cloud-pool", name: "Free cloud helpers", location: "cloud" });
  // The built-in image engine (stable-diffusion.cpp), shown as the "sdcpp" connection.
  const coach = new Coach(paths.root);
  // The estimate-against-actual correction of the time estimates survives a restart.
  loadEtaMemory(join(paths.root, "eta-memory.json"));
  const memory = new MemoryStore(join(paths.root, "memory.json"));
  // Stops conversations through a late-bound reference: the manager is created below.
  let stopConversation: (id: string) => void = () => undefined;
  const browser = new BrowserBridge();
  browser.preferred = () => config.browserPreferred;
  const controlWatchers = new ControlWatchers();
  // One Stop for the browser and the computer: either button (or Ctrl+Alt+Esc) ends both.
  const computer = new ComputerControl(() => config.computer.enabled, (ids) => ids.forEach((id) => stopConversation(id)), undefined, {
    peer: { stoppedAt: () => browser.activity(1).stoppedAt, stop: () => browser.stop(), paused: () => browser.paused() },
    monitors: () => options.displays?.list() ?? [],
  });
  const speakers = new Speakers(join(paths.engines, "speakers"), downloads);
  const sd = buildSdEngine(paths, downloads, config);
  registry.registerFactory({ type: "sdcpp", displayName: "KesherAI image engine (stable-diffusion.cpp)", categories: ["image"], create: () => sdProvider(sd) });
  registry.add({ id: "sdcpp", type: "sdcpp", name: "KesherAI image engine", location: "local" });
  // The worker's models are the main app's (one copy on the graphics card), reached over its local API.
  let mainSlot: number | undefined;
  if (worker) {
    const readSlot = () =>
      void fetch(`${worker.mainUrl.replace(/\/$/, "")}/api/engines/llamacpp`, { signal: AbortSignal.timeout(5000) })
        .then((r) => r.json() as Promise<{ slotTokens?: number }>)
        .then((st) => (mainSlot = st.slotTokens), () => undefined);
    readSlot();
    setInterval(readSlot, 30_000).unref();
  }
  if (worker) registry.add({ id: "main", type: "openai-compatible", name: "KesherAI (main)", location: "local", baseUrl: `${worker.mainUrl.replace(/\/$/, "")}/v1`, options: { waitForServerMs: 10 * 60_000 } });

  const plugins = new PluginHost(registry, config, paths.root);
  // A worker process shares the app's data folder and kesherd, so its plugins stay its own.
  if (!options.worker) plugins.setKeeper(appPlugins({ config, dataDir: paths.root, pluginsDir: paths.plugins, ...(options.kesherd ? { link: () => options.kesherd } : {}) }));
  if (features.plugins) await plugins.loadAll([paths.plugins, ...(options.pluginRoots ?? [])], config.pluginDevFolders);

  const autodetected = await addProviders(registry, config, options.autodetect ?? features.autodetectLocalServers);

  const library = new Library(paths.library, () => config.syncFolder, kesherdChats(paths.root, kesherdStoreSource({ config, paths, ...(options.kesherd ? { kesherd: options.kesherd } : {}) })));
  try {
    const pulled = await library.importFromSync();
    if (pulled) console.log(`[library] imported ${pulled} file(s) from the sync folder`);
  } catch (err) {
    console.warn(`[library] sync folder unavailable: ${(err as Error).message}`);
  }
  await library.load();

  // When each model was last loaded (PC Health's "Fix it for me": models nobody used for 30 days).
  const modelUse = new ModelUse(join(paths.root, "model-use.json"));
  const engine = buildLlamaEngine(paths, config, modelUse);
  // Who runs the engines on the card (kesherd-models-engine.ts). Asked before anything can load; off by default.
  const rustModels = modelsEngine({
    config,
    dataDir: paths.root,
    link: () => options.kesherd,
    worker: !!options.worker,
    save: () => saveConfig(paths, config),
    register: (baseUrl, apiKey) => {
      registry.remove("llamacpp");
      registry.add({ id: "llamacpp", type: "openai-compatible", name: "KesherAI engine (llama.cpp)", location: "local", baseUrl, apiKey });
    },
  });
  if (rustModels) LlamaEngine.elsewhere = () => rustModels.hosted();
  // The local vision models for computer_find and browser_find_visual (Phase 6): their own llama.cpp slot, on the main
  // app only (a self-work worker shares the main app's graphics card and does not load a second model).
  if (!worker) {
    const vision = visionServiceOf(config, () => new VisionService({ paths, config, downloads, gpus: nvidiaGpus, binary: () => engine.status().binaryPath }))!;
    void vision.refresh();
    computer.vision = () => vision;
  }
  downloads.limit = config.downloadLimitMBps * 1024 * 1024;
  downloads.parts = config.downloadParts;
  downloads.slowWhenBusy = config.downloadSlowWhenBusy;
  downloads.busyShare = config.downloadBusyShare;
  downloads.verifyBig = config.downloadVerifyBig;
  const assets = new AssetStore(paths.assets);
  // MCP servers (Notion, GitHub, Linear, Unity, …): their tools join every chat and agent.
  const persistEarly = () => saveConfig(paths, config);
  const github = new GitHubAuth(config.github, persistEarly, options.githubClientId ?? process.env.KESHER_GITHUB_CLIENT_ID ?? (branding.github.clientId || undefined));
  const runtimes = new Runtimes(join(paths.engines, "runtimes"), downloads);
  const mcp = new McpManager(join(paths.root, "mcp.json"), join(paths.root, "mcp-auth.json"), (cfg) => (githubAddress(cfg.url) ? github.getToken() : undefined), (env) => runtimes.env(env));
  // Connector sign-ins with kesherd (off by default): set before the load, which may already need a token.
  const signIns = appSignIns({ config, dataDir: paths.root, link: () => options.kesherd, store: mcp.signInStore });
  mcp.setSignInKeeper(signIns);
  void mcp.load().then(() => (options.worker ? undefined : signIns.changed()));
  // Claude Desktop extensions (.mcpb) and Claude Code plugins: both add servers to the MCP list, started with their
  // real command only when they connect (so a key the user typed stays sealed), and plugins add skills, commands,
  // sub-agents and (approved) hooks.
  const mcpHost = { upsert: (cfg: McpServerConfig) => mcp.upsert(cfg), remove: (id: string) => mcp.remove(id) };
  const extensions = new ExtensionStore(join(paths.root, "extensions"), mcpHost);
  const claudePlugins = new ClaudePluginStore(join(paths.root, "claude-plugins"), mcpHost);
  mcp.setResolver((cfg) => (cfg.managed?.kind === "extension" ? extensions.resolve(cfg) : claudePlugins.resolve(cfg)));
  // The programs of plugins (MCP servers, hooks) run in an OS sandbox where there is one (setting claudePlugins.sandbox).
  const pluginSandbox = new SandboxRuntime({ enabled: () => config.claudePlugins.sandbox !== false, env: { home: homedir(), dataRoot: paths.root } });
  claudePlugins.setSandbox(pluginSandbox);
  // One in-process timer (hourly check, no scheduled task): updates marketplace plugins when claudePlugins.autoUpdate is on.
  const pluginUpdater = new PluginAutoUpdater(claudePlugins, () => config.claudePlugins);
  pluginUpdater.start();
  // .mcpb extensions' servers go into the same sandbox, under the same setting.
  extensions.setSandbox(pluginSandbox);
  mcp.setSandbox((cfg, env) => (cfg.managed?.kind === "extension" ? extensions.sandboxServer(cfg, env) : claudePlugins.sandboxServer(cfg, env)));
  // Prompt hooks ask a local model only: the processor pool's chat model, else the loaded engine (never a cloud model).
  const promptHookAsk = (): AskJson | undefined => {
    const cpu = services.cpuModels;
    if (cpu?.enabled()) return (system, user, schema, signal) => cpu.complete("chat", [{ role: "system", content: system }, { role: "user", content: user }], { temperature: 0, maxTokens: 200, schema }, signal);
    return engineAsk({ baseUrl: () => engine.baseUrl, apiKey: engine.apiKey, ready: () => engine.status().running && !!engine.status().modelPath, maxTokens: 200 });
  };
  const pluginHooks = new HookRunner(() => claudePlugins.hookCommands(), undefined, (h, cwd) => claudePlugins.sandboxHook(h, cwd), gateAskForGame(promptHookAsk, () => services.gameSignal?.blocksLocal() ?? false));
  void claudePlugins.load().then(() => undefined, () => undefined);
  const journal = buildJournal(paths, config, registry, options.screen);
  // Study (students): courses, lectures, flashcards and quizzes, with the active chat model.
  const lipSync = new LipSync(
    join(paths.engines, "lipsync"),
    () => [options.lipsyncScript, join(process.cwd(), "tools", "lipsync", "kesher_lipsync.py")].find((f) => f && existsSync(f)),
    join(paths.root, "study", "avatar", "clip.webm"),
    async () => Math.max(0, ...(await nvidiaGpus()).map((g) => g.vramTotal / 1024 ** 3)),
  );
  let studyRunning = 0;
  // A course's own model (Roee, 2026-11-16: a Hebrew model for study, chosen per course; "auto" = the best Hebrew model
  // on this computer). Loaded in the engine when nothing else uses it, and the earlier model put back after.
  const studySwitch = new StudyModelSwitch({
    loaded: () => engine.status().modelPath,
    load: async (path) => {
      engine.note(`loading ${path.split(/[\\/]/).pop()} (a course's model)`);
      guard.touch("llamacpp");
      await engine.load(path, { kind: "request", by: "a course's model" });
      guard.touch("llamacpp");
      services.registerEngineProvider();
    },
    busy: async () => {
      if (chatsBusy()) return "chat";
      // Self-work's state is the worker's (asked like "install when free" asks it).
      const run = (await localCall<{ run?: { status?: string } | null }>(config.port, "GET", "/api/self-work").catch(() => ({ json: { run: null } }))).json.run;
      return run?.status === "running" ? "self-work" : undefined;
    },
  });
  let ggufs: { at: number; list: Array<{ path: string; name: string; size: number }> } | undefined;
  const localGgufs = async () => {
    if (ggufs && Date.now() - ggufs.at < 300_000) return ggufs.list;
    const own = await scanFolder({ folder: join(paths.models, "chat"), source: "KesherAI" }).catch(() => []);
    const others = (await scanComputer(config.modelFolders).catch(() => [])).flatMap((f) => f.models);
    // One entry per model: projector files and the later parts of a split model (-00002-of-00004…) are left out.
    ggufs = { at: Date.now(), list: [...own, ...others].filter((m) => m.format === "gguf" && !/mmproj/i.test(m.name) && Number(/-(\d+)-of-\d+\.gguf$/i.exec(m.name)?.[1] ?? 1) === 1) };
    return ggufs.list;
  };
  /** The course's model file: "auto" → the largest DictaLM (Dicta's Hebrew models), else the named llamacpp model. */
  const courseFile = async (modelId: string | undefined): Promise<string | undefined> => {
    const list = await localGgufs();
    if (!modelId) return list.filter((m) => /dictalm/i.test(m.name)).sort((a, b) => b.size - a.size)[0]?.path;
    const name = modelId.slice(modelId.indexOf("/") + 1);
    return list.find((m) => m.name.replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-") === name)?.path;
  };
  const study = new Study(join(paths.root, "study"), (modelId) => {
    const active = config.activeModels.chat;
    // A cloud or other provider's model chosen for the course: used as it is.
    const own = !modelId || modelId.startsWith("llamacpp/");
    const id = own ? active : modelId;
    if (!id) return undefined;
    try {
      registry.resolve(id);
    } catch {
      return undefined;
    }
    const counted = <T,>(work: () => Promise<T>) => (async () => { studyRunning++; try { return await work(); } finally { studyRunning--; } })();
    if (!own) {
      const turn = modelTurnFor(registry, id);
      return { id, turn: ((...args: Parameters<typeof turn>) => counted(() => turn(...args))) as typeof turn };
    }
    // The course's local model (or the best Hebrew one): loaded when free; without one, the active chat model.
    const turn: ReturnType<typeof modelTurnFor> = async (req, signal, onText) =>
      counted(async () => {
        const file = active?.startsWith("llamacpp/") ? await courseFile(modelId) : undefined;
        if (!file) return modelTurnFor(registry, id)(req, signal, onText);
        return studySwitch.use(file, () => modelTurnFor(registry, "llamacpp/" + (file.split(/[\\/]/).pop() ?? "").replace(/\.gguf$/i, ""))(req, signal, onText), signal);
      });
    return { id, turn };
  });
  study.modelState = async () => {
    const list = await localGgufs();
    const hebrew = (await courseFile(undefined))?.split(/[\\/]/).pop();
    return { ...studySwitch.status(), ...(hebrew ? { hebrew } : {}), models: list.map((m) => `llamacpp/${m.name.replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-")}`) };
  };
  study.switchNow = () => studySwitch.now();
  // Photos (a board, a schedule) need a model that sees pictures: the loaded one when it has its vision file, else the
  // smallest local model over 4 GB (and under 24 GB) that has one (found on the PC: the active Hebrew model has none, so photos
  // came back empty). Loaded when free, like a course's model; none found → the active chat model.
  study.visionModel = () => {
    const active = config.activeModels.chat;
    if (!active?.startsWith("llamacpp/")) return undefined;
    const pick = async () => {
      const st = engine.status();
      if (st.running && st.modelPath && (await findMmproj(st.modelPath))) return st.modelPath;
      // The smallest that is not tiny: a 12B loads in seconds where a 31B took ten minutes on the PC.
      for (const m of (await localGgufs()).filter((x) => x.size > 4 * 1024 ** 3 && x.size < 24 * 1024 ** 3).sort((a, b) => a.size - b.size)) if (await findMmproj(m.path)) return m.path;
      return undefined;
    };
    const turn: ReturnType<typeof modelTurnFor> = async (req, signal, onText) => {
      const file = await pick();
      if (!file) return modelTurnFor(registry, active)(req, signal, onText);
      return studySwitch.use(file, () => modelTurnFor(registry, "llamacpp/" + (file.split(/[\\/]/).pop() ?? "").replace(/\.gguf$/i, ""))(req, signal, onText), signal);
    };
    return { id: active, turn };
  };
  // Kept lecture recordings whose time has come are deleted (Settings → Study): soon after start, then daily.
  const cleanRec = () => void study.cleanRecordings().catch(() => undefined);
  setTimeout(cleanRec, 120_000).unref?.();
  setInterval(cleanRec, 24 * 3600_000).unref?.();
  // Knowledge bases: the user's folders and web pages, searchable by the models, with sources.
  // Search by meaning: an embedding model (KesherAI's own in a second llama.cpp server, or one the user made active).
  // Assigned below, once the engine exists; the knowledge bases ask for it when they search.
  // eslint-disable-next-line prefer-const
  let semantic: Semantic | undefined;
  // Set once the chats exist (below); until then nothing is answering.
  let chatsBusy: () => boolean = () => false;
  // Pictures in a knowledge folder: described by the chat model when it is local and sees pictures (its mmproj file),
  // never sent to a cloud model; they wait while a chat is working.
  // Saved web addresses (library, page routines): home-network ones only when the owner allowed them.
  const homeNet = new HomeNet(join(paths.root, "home-net.json"), { ownPort: config.port });
  const knowledge = new Knowledge(join(paths.root, "knowledge"), () => semantic?.embedder(), {
    describe: async () => {
      const st = engine.status();
      const chat = config.activeModels.chat ?? "";
      if (!st.running || !st.modelPath || !chat.startsWith("llamacpp/") || !(await findMmproj(st.modelPath))) return undefined;
      const turn = modelTurnFor(registry, chat);
      return async (data, mime) =>
        (
          await turn(
            { messages: [{ role: "user", content: "Describe this picture so it can be found by searching later: what it shows, any text in it (word for word), people, objects, the place, and its kind (photo, screenshot, diagram, receipt…). Plain sentences, at most 120 words.", images: [{ mimeType: mime, data: data.toString("base64") }] }], tools: [] },
            AbortSignal.timeout(180_000),
            () => undefined,
          )
        ).text;
    },
    busy: () => chatsBusy(),
    // No model at start (Roee 18.12): catching up would embed new passages and load the embedding model.
  }, {
    homeNet, reindexOnLoad: "first-search",
    // Called only at a search, long after `services` exists.
    kesherd: () => ({ enabled: config.kesherd.enabled === true, target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) }),
  });
  void knowledge.load();
  // The library store: documentation downloaded once, searched offline as knowledge bases. Unreal's API comes
  // from the installed engine's own headers (the UObject classes and Core), with no download.
  const libraries = new Libraries(join(paths.root, "libraries"), knowledge, async () => {
    const e = (await findEngines())[0];
    if (!e) return undefined;
    const src = join(e.path, "Engine", "Source", "Runtime");
    return [join(src, "Engine", "Classes"), join(src, "CoreUObject", "Public", "UObject"), join(src, "InputCore", "Classes"), join(src, "UMG", "Public")];
  });
  const { personas, skills } = openPersonasAndSkills(paths);
  skills.setExtraRoots(() => claudePlugins.skillRoots());
  const persist = () => saveConfig(paths, config);
  // The project's own OAuth client (branding.config.ts) is used unless the user set another.
  // The project's Google client: from the release build, or — for a copy run from the source — a
  // google-client.json in the data folder (the same file the release workflow writes).
  const fileClient = (() => {
    try {
      const j = JSON.parse(readFileSync(join(paths.root, "google-client.json"), "utf8")) as { clientId?: string; clientSecret?: string };
      return j.clientId ? { clientId: j.clientId, clientSecret: j.clientSecret ?? "" } : undefined;
    } catch {
      return undefined;
    }
  })();
  const google = new GoogleDrive(config.google, persist, options.googleEndpoints ?? GOOGLE_ENDPOINTS, options.googleClient ?? fileClient ?? branding.google);
  const driveSync = new DriveSync(google, library, config.google, persist);
  // Tor for blocked pages: downloaded only when the user presses Install, started only when a page does not open.
  const tor = new Tor(join(paths.engines, "tor"));
  const faults = new FaultLog(join(paths.root, "logs", "faults.jsonl"));
  // The memory watchdog (heap and free memory every 30 s; refuses new heavy jobs when short) writes to the app's log.
  ensureMemoryWatchdog((line) => {
    try {
      appendFileSync(join(paths.root, "logs", "main.log"), `${new Date().toISOString()} ${line}\n`);
    } catch {
      // a log that cannot be written never stops the server
    }
  });
  // The code map's cache of read source files (agent code-intel) is emptied with the others when memory is short.
  registerCache("code-intel", clearCodeIntelCache);
  // The processor temperature reader (LibreHardwareMonitor, Windows; installed from Settings › Computer): the guard asks it
  // first and falls back to the older reader.
  const cpuTemp = new CpuTempSource({ dir: join(paths.engines, "cpu-temp"), extract: extractArchive });
  const guard = new GpuGuard(
    () => config.guard,
    undefined,
    (text) => void notifier.send({ title: fromEn("כרטיס המסך", "Graphics card"), body: text, path: "#/settings/computer", tags: ["thermometer"] }).catch(() => undefined),
    chainedCpuTemp(cpuTemp, realCpuTemp),
  );
  const onedrive = new OneDrive(config.onedrive, persist, options.onedriveEndpoints ?? ONEDRIVE_ENDPOINTS, process.env.KESHER_ONEDRIVE_CLIENT_ID || branding.onedrive.clientId || undefined);
  const onedriveSync = new DriveSync(onedrive, library, config.onedrive, persist);
  // Microsoft 365 Copilot uses the same app registration as OneDrive unless the user set its own.
  const copilot = new Copilot(config.copilot, persist, options.onedriveEndpoints ?? ONEDRIVE_ENDPOINTS, () => config.onedrive.clientId || process.env.KESHER_ONEDRIVE_CLIENT_ID || branding.onedrive.clientId || undefined);
  registry.registerFactory({ type: "copilot", displayName: "Microsoft 365 Copilot", categories: ["chat"], create: () => copilotProvider(copilot) });
  registry.add({ id: "copilot", type: "copilot", name: "Microsoft 365 Copilot", location: "cloud" });
  // Business mode: only the allowed connections stay on (an administrator's policy.json wins).
  const business = () => managedPolicy(paths.root) ?? config.business;
  const applyBusiness = () => registry.setPolicy(business().enabled ? policyCheck(business()) : undefined);
  applyBusiness();

  const speeds = new Speeds(join(paths.root, "speeds.json"));
  onModelSpeed((id, tokens, ms) => void speeds.record(id, tokens, ms));
  // The engine's own arguments count too: a `--temp` there is the user's sampling choice for every model.
  onModelSettings((file) => ({ ...config.engines.modelSettings[file], extra: [...config.engines.llamaServerArgs, ...(config.engines.modelSettings[file]?.extra ?? [])] }));
  const { tunnel, tailscaleCli } = buildTunnel(paths, downloads, config, persist);
  // Web builds on their own origin (a second port; web-build-server.ts): remote phones reach it through Tailscale's
  // port 8443 or the game's own quick tunnel, never through KesherAI's address.
  const webBuilds = new WebBuildServer(undefined, { tailscale: (port) => tunnel.startGameTailscale(port), tunnel: (port) => tunnel.startGame(port) });
  // Closes a Funnel the user did not choose and keeps the tailnet addresses for the phone's backup path (tailscale-watch.ts).
  const tailscaleWatch = new TailscaleWatch(tailscaleCli, { port: () => config.port, allowFunnel: () => config.remote.allowFunnel, remoteOn: () => config.remote.enabled, onChange: () => helloAgain?.sayHello() });
  let helloAgain: { sayHello(): void } | undefined;
  const whisper = new WhisperEngine(join(paths.engines, "whisper"), () => paths.models, downloads, async () => {
    const nv = await nvidiaGpus();
    return { nvidia: nv.length > 0, ...(nv[0] ? { vramGb: nv[0].vramTotal / 1024 ** 3 } : {}) };
  });
  whisper.language = () => config.speech.language ?? "auto";
  whisper.keepFitting();
  const updater = new Updater(options.updateRoot, options.updates ? { ...options.updates, feedDir: join(paths.root, "update-feed"), lockFile: join(paths.root, "install.lock") } : undefined, join(paths.root, "logs"));
  // "Update in parts": only the changed server/interface parts, verified against the shell's keys; on any failure the
  // full installer runs instead (the same path as "Update now").
  const partsUpdater =
    options.partsUpdate && options.updates
      ? new PartsUpdater({
          dataDir: paths.root,
          repo: options.updates.repo,
          keys: options.partsUpdate.keys,
          shellVersion: options.partsUpdate.shellVersion,
          active: options.partsUpdate.active,
          restartServer: options.partsUpdate.restartServer,
          onFallback: (reason) => {
            // Shown in the last tries and the update log (a damaged ZIP fell back silently on 11.12).
            // A release that simply needs the full installer (a new shell) is not a failure.
            if (!reason.startsWith("the full installer is needed")) updater.notePartsFallback(reason, partsUpdater?.state().offer?.version ?? "");
            void updater
              .check()
              .then((c) => {
                if (!c.latestVersion || !c.newCommits.length) throw new Error("No newer installer was found.");
                return updater.apply();
              })
              .catch((err: Error) => {
                // An install already under way is not a failure of this one.
                if (/already running|being installed/.test(err.message)) console.error(`[update] ${err.message}`);
                else void updater.reportStartFailed(err.message);
              });
          },
        })
      : undefined;
  void partsUpdater?.load().catch(() => undefined);
  if (!config.notifications.ntfy.topic) {
    config.notifications.ntfy.topic = Notifier.newTopic();
    void persist().catch(() => undefined);
  }
  // The phone app's own notifications (live connection, or UnifiedPush through ntfy).
  const phonePush = new PhonePush(() => config.remote.devices, persist);
  // The interface's language, as the page last said it: notifications come in it (ui-lang.ts).
  if (!options.worker) initUiLang(join(paths.root, "ui-lang.json"));
  const notifier = buildNotifier({ config, phonePush, watching: (c) => controlWatchers.watching(c), ...(options.notify ? { desktop: options.notify } : {}), tunnel, chats: () => services.conversations, worker, paths });
  // Updates on the phone (a-20261122-04): "KesherAI updated to X" once after an update, and an install that failed.
  updater.onInstallFailed = (error) => {
    // The guard records it and drops the pending install, so the next start does not tell it a second time.
    void services.updateGuard?.installFailedNow().catch(() => undefined);
    void notifier.send({ phone: true, title: fromHe("✕ העדכון של KesherAI נכשל", "✕ The KesherAI update failed"), body: `${error}\n${fromEn("העדכון לא הותקן. פתחו את העדכונים כדי לנסות שוב.", "The update did not install. Open Updates to try again.")}`, path: "#/updates" }).catch(() => undefined);
  };
  void updater
    .version()
    .then(async ({ version }) => {
      const from = await noteRunVersion(join(paths.root, "last-version.txt"), version);
      if (!from) return;
      // The phone app reconnects after the restart first, so the note reaches it rather than only ntfy.
      await new Promise((r) => setTimeout(r, 20_000).unref?.());
      await notifier.send({ title: fromHe(`✓ KesherAI עודכן ל-${version}`, `✓ KesherAI updated to ${version}`), body: fromEn(`KesherAI עודכן ל-${version} (מגרסה ${from}).`, `KesherAI updated to ${version} (from ${from}).`), path: "#/updates" });
    })
    .catch(() => undefined);
  // A lecture from the phone that the computer summarized by itself: "the lecture is ready" on the phone.
  study.onLectureReady = (course, lecture) => {
    const he = hebrewOr(/[\u0590-\u05ff]/.test(`${course.name} ${lecture.title}`));
    void notifier.send({ title: he ? `ההרצאה מוכנה: ${lecture.title}` : `Lecture ready: ${lecture.title}`, body: he ? `${course.name}: סיכום, מונחים ותרשים מחכים לך.` : `${course.name}: the summary, terms and diagram are waiting.`, path: `#/study/${course.id}/l/${lecture.id}`, tags: ["books"] }).catch(() => undefined);
  };
  downloads.on("update", (job) => {
    notifier.onDownload(job);
    // "When a download finishes" routines (once, when it is done).
    if (job.status === "done") {
      try {
        routines.onDownload(job.label);
      } catch {
        // KesherAI is still starting (the routines come a moment later)
      }
    }
  });
  watchDisk(paths, notifier);
  // Telegram: the user's own bot; each paired chat has its own conversation (telegram.ts).
  const telegram = buildTelegram({ config, persist, chats: () => services.conversations, assets, notifier, registry, library, whisper });
  const devices = new Devices({
    config: config.devices,
    remote: config.remote,
    port: () => config.port,
    providers: () => config.providers,
    addProvider: async (p, persist) => {
      registry.add(p);
      if (persist) {
        autodetected.delete(p.id);
        config.providers = [...config.providers.filter((x) => x.id !== p.id), p];
      }
    },
    registry,
    google,
    mcp,
    tunnelUrl: () => tunnel.status().url,
    httpsUrl: async () => {
      const h = await new Tailscale().status(config.port).catch(() => undefined);
      return h?.on ? h.url : undefined;
    },
    startTunnel: () => tunnel.start(config.port),
    gpu: async () => {
      const nv = await nvidiaGpus();
      return nv.length ? nv.map((g) => g.name).join(" + ") : undefined;
    },
    // CH-15: memory, graphics memory (any vendor) and power, so heavy work is routed to the computer that can carry it.
    profile: () =>
      localProfile(async () => {
        const { detectHardwareCached } = await import("@kesher/downloads");
        const hw = await detectHardwareCached();
        return Math.max(0, ...hw.gpus.map((g) => g.vramTotal / 1024 ** 2));
      }, undefined, () => services.gameSignal?.active() ?? false),
    version: async () => (await updater.version()).version,
    save: persist,
  });
  // Updates without GitHub: my other computers that are online, and pass on the installer they have.
  updater.setPeers(() => devices.peers().filter((p) => p.online && p.urls[0]).map((p) => ({ name: p.name, url: p.urls[0]!, token: p.token })));
  // Pipelines: chains of model calls and tools, with conditions and loops.
  const pipelines = buildPipelines({ paths, config, registry, personas, knowledge, whisper, notifier });
  const comfy = buildComfy({ paths, downloads, runtimes, config, registry });
  // After Terminate (see routes/system.ts) this start stays light: no ComfyUI, no model, until asked.
  const terminatedFile = join(paths.root, TERMINATED_FILE);
  const afterTerminate = existsSync(terminatedFile) && Date.now() - statSync(terminatedFile).mtimeMs < 10 * 60_000;
  if (existsSync(terminatedFile)) rmSync(terminatedFile, { force: true });
  // Load on demand (Roee, 2026-11-21): ComfyUI starts with the first job that needs it; at start only when it is kept
  // running (Settings → load on demand → ComfyUI: keep).
  if (config.comfyui.autoStart && config.guard.idleComfy === 0 && config.parts.nodes !== false && !afterTerminate) void comfy.start().catch(() => undefined);
  semantic = new Semantic({
    config,
    registry,
    downloads,
    modelsDir: () => paths.models,
    enginesDir: paths.engines,
    binary: async () => {
      if (!engine.status().installed) await ensureEngine(services);
      return engine.status().binaryPath!;
    },
    save: persist,
    changed: () => void knowledge.reindexAll(),
    cpu: () => services.cpuModels,
  });
  void semantic.resume().catch(() => undefined);
  guard.add(semantic.unloadable());
  // Routines: pipelines and prompts on a schedule.
  // The model's timers ("check the build in an hour") and its notifications (chat-timers.ts).
  // Canvases: an Excalidraw board each chat (or the Canvas page) shares with the model.
  const canvases = new CanvasStore(join(paths.root, "canvases"));
  const chatTimers = new ChatTimers(join(paths.root, "timers.json"), {
    send: (convId, text) => services.conversations.send(convId, text),
    exists: async (convId) => !!library.summary(convId),
    // A check-back's turn tells the phone when it ends, however short (like a message written on the phone).
    onCheckBack: (convId) => notifier.messageFromPhone(convId),
    onScheduled: (convId) => notifier.scheduledRun(convId),
    // A scheduled task that runs in a fresh chat: same model, mode and project as the chat that scheduled it.
    create: async (fromId, title) => {
      const from = library.summary(fromId);
      if (!from) return undefined;
      return (await services.conversations.create({ kind: from.kind, projectId: from.projectId, modelId: from.modelId, mode: from.mode, title: `⏱ ${title}`, source: "routine" })).id;
    },
  });
  notifier.onScheduledEnd = (convId, excerpt, error) => chatTimers.finishRun(convId, excerpt, error);
  void chatTimers.start();
  // Background commands of the chat (run_command with background:true): their end wakes the chat like a check-back.
  const background = new BackgroundCommands({
    dir: join(paths.root, "background"),
    send: (convId, text) => services.conversations.send(convId, text),
    onWake: (convId) => notifier.messageFromPhone(convId),
    lowMemoryStop: () => config.stopOnLowMemory !== false,
  });
  void background.start().catch(() => undefined);
  // Travel search and price watches (travel/): search only; a drop in a watched price tells the phone.
  // The stay and tour searches read one results page each in KesherAI's own browser pane (a fresh private tab), when there is one.
  const travel = buildTravel(paths.root, () => config.travel, async (title, body) => void (await notifier.send({ title, body, path: "#/travel", tags: ["airplane"], phone: true })), undefined, {
    reader: () => (browser.status().pane ? (url, signal) => browser.call<PageRead | undefined>("private-read", { url }, signal) : undefined),
    log: (host, ok, note) => browser.log.add({ tool: "travel_search", site: host, ok, note }),
  });
  travel.watches.start();
  // While an update waits for a free moment no new agent run starts (inbox, work loop, routines): update-drain.ts.
  const updateDrain = new UpdateDrain();
  // The low-space guard (drive-guard.ts): no new agent task starts while the system drive is almost full.
  const driveGuard = new DriveGuard();
  const routineParts: RoutineParts = { homeNet, paths, pipelines, injectRef, chats: () => services.conversations, notifier, config, telegram, engine, othersBusy: () => guard.othersBusy(), draining: () => updateDrain.pending || driveGuard.paused, localHeld: (modelId) => routineLocalHeld(registry, modelId ?? config.activeModels.chat, config.taskInbox.autonomousHours, Date.now()) };
  // Who runs each work loop (kesherd-work.ts). Off by default: every loop starts here, as before.
  const work = workSwitch({ config, dataDir: paths.root, link: () => options.kesherd, worker: !!options.worker });
  const routines = routinesDesk(buildRoutines(routineParts), work);
  const { unityCli, unrealBridge, gameCheckpoints } = buildGameEngines(paths, config, persist);
  // The Godot editor's link (KesherAI Bridge addon); Godot editors are looked for once, for the chat's tools.
  const godot = new GodotBridge(paths.engines);
  void godot.findGodot().then((g) => (godot.installed = g.length > 0), () => undefined);
  // The task board self-work shares with Claude: a file on this computer only.
  const sharedDir = join(worker ? worker.mainRoot : paths.root, "self-work");
  const taskBoard = new TaskBoard(join(sharedDir, "board.json"));
  const projectFacts = new ProjectFacts(join(paths.root, "project-facts.json"));
  // Helpers in the chat (chat-helpers.ts) on this computer's engine: a small model beside the main one, or a build's
  // one swap and back. A self-work worker shares the main app's engine, so it never loads or swaps there.
  const besideEngine = () => sideEngineOf(registry, () => new SideEngine({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), args: config.engines.llamaServerArgs, registry }));
  // The translation model beside the main one (TranslateGemma): unloaded after its own idle minutes.
  guard.add({
    name: "translation model",
    providers: [SIDE_PROVIDER],
    loaded: () => {
      const st = besideEngine().status();
      return st.running && /translat/i.test(st.modelPath ?? "");
    },
    unload: () => besideEngine().stop(),
    idleMinutes: () => config.guard.idleTranslator ?? 5,
    pids: () => [],
  });
  // The quick-answer models' own engines (quick-engines.ts): graphics card and processor, each loaded on the first ask
  // and unloaded after its own idle minutes, which hold at night too (the unload hours' one-minute rule would unload it
  // between two turns of a game: Roee 14.12, never mid-game). Busy while it answers; a real game still frees it.
  const quickEngines = new QuickEngines({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), threads: () => Math.max(1, Math.floor(availableParallelism() / 2)), registry, log: (line) => console.info(`[quick-ask] ${line}`) });
  const quickUsed: Record<QuickDevice, number> = { gpu: 0, cpu: 0 };
  const quickRunning: Record<QuickDevice, number> = { gpu: 0, cpu: 0 };
  for (const device of QUICK_DEVICES) {
    guard.add({
      name: device === "gpu" ? "quick-answer model" : "quick-answer model (processor)",
      providers: [QUICK_PROVIDER[device]],
      loaded: () => !!quickEngines.loaded(device),
      unload: () => quickEngines.stop(device),
      idleMinutes: () => config.quickAsk.idleMinutes,
      lastUsed: () => quickUsed[device],
      busy: () => quickRunning[device] > 0,
      ownIdleAtNight: true,
      pids: () => [],
    });
  }
  // KesherAI's translator (translate.ts): English prompts for media models, and the Translate page.
  const translator = buildTranslator({ registry, engine, side: besideEngine, config, modelsDir: () => paths.models, cpu: () => services.cpuModels });
  const helperEngine: HelperEngine | undefined = worker
    ? undefined
    : {
        loaded: () => {
          const st = engine.status();
          return { running: st.running, ...(st.modelPath ? { path: st.modelPath } : {}), ...(st.promptTps !== undefined ? { promptTps: st.promptTps } : {}) };
        },
        vramGiB: async () => {
          const { detectHardwareCached } = await import("@kesher/downloads");
          const hw = await detectHardwareCached();
          return Math.max(0, ...hw.gpus.map((g) => g.vramTotal / 1024 ** 3));
        },
        localModels: async () => (await localGgufs()).map((m) => ({ path: m.path, name: m.name, sizeGiB: m.size / 1024 ** 3 })),
        loadMain: (path, why) => loadModel(services, path, undefined, why),
        loadBeside: (path) => besideEngine().load(path),
        beside: () => {
          const st = besideEngine().status();
          return { ...(st.running && st.modelPath ? { path: st.modelPath } : {}), ...(st.running && st.modelId ? { modelId: st.modelId } : {}) };
        },
      };
  const quickLarge = (action: Parameters<typeof changeQuickLarge>[2], end?: Parameters<typeof changeQuickLarge>[3]) =>
    changeQuickLarge(config.quickAsk, persist, action, end);
  // The chat turns group (hosted-turns.ts): off unless chosen and ready.
  const hostedTurns: HostedTurns = new HostedTurns({
    config,
    dataDir: paths.root,
    link: () => services.kesherd ?? options.kesherd,
    ready: options.turnsReady ?? turns.ready,
    providerKeys: () => handedKeys(config.providers),
    askable: (modelId) => whyNotAskable(modelId, config.providers, managedPolicy(paths.root) ?? config.business),
    worker: !!worker,
    hookCount: () => claudePlugins.hookCommands().length,
    chat: (id) => library.getConversation(id),
    prompt: (chat, said) => services.conversations.hostedPrompt(chat, said),
    leave: (id) => services.conversations.leaveForEngine(id),
    gateOn: (chatGate) => !!services.conversations.gate?.on(chatGate),
    spoke: (id) => {
      services.conversations.touch(id);
      services.computer.userSpoke(id);
    },
    gameShot: takeGameShot,
    // Their cards reach the phone and Telegram as a chat's own do.
    told: (convId, e) => {
      notifier.onConversationEvent(convId, () => library.summary(convId)?.title ?? "", e, () => undefined);
      telegram.onConversationEvent(convId, e);
    },
    send: (id, text, web) => services.conversations.send(id, text, { web }),
    resume: (id, by) => services.conversations.resumeInterrupted(id, false, by),
    adopt: () => services.conversations.adoptEngineCuts(),
    keep: async (keep) => {
      config.permissions = withKept(config.permissions, keep, Date.now());
      await persist();
    },
    cleanWeb: cleanWebPrefs,
  });
  const services: KesherServices = {
    cpuTemp,
    freeCloud,
    localModels: localGgufs,
    browser,
    controlWatchers,
    config,
    paths,
    registry,
    assets,
    downloads,
    plugins,
    pluginRoots: options.pluginRoots ?? [],
    pluginInstallRequests: new InstallRequests(),
    engine,
    library,
    projectFacts,
    conversations: buildConversations({
      turnsAway: (id, text, later) => hostedTurns.away(id, text, later),
      engineCards: hostedTurns,
      quickChatTools: (code) => quickChatTools({
        ask: (input) => quickAsk.ask(input),
        setModel: (id, model) => taskInbox.setModel(id, model),
        large: quickLarge,
      }, code),
      freeCloud, taskBoard, registry, library, embedder: () => semantic?.embedder(), assets, plugins, config, paths, personas, skills, projectFacts, engine, browser, tor, faults, updater, guard, sd, notifier, telegram, downloads, computer, google, knowledge, whisper, mcp, unityCli, unrealBridge, gameCheckpoints, godot, comfy, coach, memory, canvases, chatTimers, background, travel, readerTools: () => (services.geminiReader ? readerTools(services.geminiReader) : []), usageTools: () => [...worktreeChatTools({ cleanup: (dryRun) => taskInbox.cleanupForChat(dryRun), recover: (branch) => taskInbox.recoverForChat(branch), last: () => taskInbox.lastCleanup() }), ...resumeChatTools(() => services.resume), ...usageTools({ quotas: providerQuotas, failures: (days) => taskInbox.failures(days) }), ...geminiCodeTools({ view: () => taskInbox.chatCodeView() }), ...leadStatusTools({ tasks: () => taskInbox.list(), approvals: () => services.conversations.pendingApprovals().length }), ...whoWaitsTools({ waits: async () => (await localCall<WaitItem[]>(config.port, "GET", "/api/inbox/waits")).json }), ...calculateTools(new Sympy(join(paths.engines, "sympy"), () => uvFrom(runtimes))), ...companionStatusTools({ status: () => readCompanionStatus(paths.root) }), ...pluginSandboxTools({ plugins: () => claudePlugins.list(), extensions: () => extensions.list(), status: () => pluginSandbox.status() }), ...connectorCompatTools({ input: compatInputFrom({ plugins: claudePlugins, extensions, mcp }) }), ...pluginUpdateTools({ settings: () => config.claudePlugins, last: () => pluginUpdater.lastResult(), marketplaces: () => claudePlugins.marketplaces() }), ...notifyCategoriesTools({ switches: () => config.notifications.categories, recent: () => notifier.sent }), ...watchNotifyTools({ answers: () => notifier.answersRecent() }), ...connectorToolsTools(), ...statusSurfaceTools({ downtime: () => pcAlive.recent(7), limits: () => taskInbox.limitsView(), quietHours: () => config.notifications.quietHours, unloadHours: () => config.guard.unloadHours, version: () => updater.version(), guard: () => services.updateGuard?.view(), autonomy: () => services.autonomy?.view(), inbox: () => config.taskInbox, tasks: () => taskInbox.list(), review: (id) => taskInbox.review(id), ownTailnet: () => config.privacy.ownTailnet, deviceTarget: (job, runOn) => devices.target(job, runOn) }), ...stepTiersTools({ rules: () => taskInbox.stepRules() }), ...devicesStatusTools(() => services.deviceKeys && { devices: services.deviceKeys.devices(), blocked: services.deviceKeys.blocked(), devicesOnly: config.remote.anywhereDevicesOnly }), ...autonomyBudgetTools({ budget: () => config.controlStepBudget }), ...miniAppTools({ root: paths.root }), ...lightJobsTools({ view: () => lightJobsView(config.light, services.conversations.light.usedThisHour(), services.conversations.light.lastSkip) }), ...figmaCommentsTools(), ...moeModelsTools(), ...sitesTools({ allowed: () => listSites(config), blocked: () => config.controlBlocked ?? [] }), ...stuckStopTools({ inbox: () => config.taskInbox, recent: async () => (await services.stuckStops?.recent()) ?? [], putInbox: (body) => localCall(config.port, "PUT", "/api/task-inbox/settings", body) }), ...remoteControlTools({ settings: () => ({ enabled: !!config.remoteDesktop.enabled, hasPin: !!config.remoteDesktop.pinHash }), monitors: () => services.displays?.list() ?? [], capture: () => (services.nativeCapture?.status().state === "on" ? "native" : "jpeg"), defaultMonitor: () => config.remoteDesktop.defaultMonitor }), ...remoteCaptureTools({ view: async () => (await localCall<NativeView>(config.port, "GET", "/api/remote-desktop/native")).json, set: async (enabled) => (await localCall<NativeView>(config.port, "PUT", "/api/remote-desktop/native", { enabled })).json, measure: async (seconds) => { const r = await localCall<NativeView & { error?: string }>(config.port, "POST", "/api/remote-desktop/native/measure", seconds !== undefined ? { seconds } : {}); if (r.status >= 400) throw new Error(r.json.error ?? `error ${r.status}`); return r.json; } }), ...phoneModelUseTools(paths.root), ...designPublishTools({ store: () => services.designProposals }), ...designCanvasTools({ store: () => services.designProposals }), ...geminiBatchTools({ list: () => services.geminiBatches?.list() }), ...tuneTools({ models: localGgufs, post: (body) => localCall<Record<string, unknown>>(config.port, "POST", "/api/models/moe-tune", body) })], diskTools: () => diskTools({ rescan: async (drive) => (await localCall(config.port, "POST", `/api/pc-health/disk/index${drive ? `?drive=${encodeURIComponent(drive)}` : ""}`)).status === 200, index: (drive) => loadIndexFor(paths.root, drive, diskEnv()), extra: () => loadImportedSource(paths.root, diskEnv()), env: diskEnv(), growth: () => diskGrowth(paths.root), dupes: () => readFile(join(paths.root, "disk-dupes.json"), "utf8").then((t) => JSON.parse(t) as DupeResult, () => undefined) }), worker, persist, mainSlot: () => mainSlot, translator, gameRunning: async () => !!services.gameSignal && (services.gameSignal.active() || (await services.gameSignal.playing()).length > 0), ...(helperEngine ? { helperEngine } : {}), ...(options.renderPdf ? { renderPdf: options.renderPdf } : {}), ...(options.kesherd ? { kesherd: options.kesherd } : {}), heavyRoute: { target: (job, runOn) => devices.target(job, runOn), peer: (id) => devices.peer(id), saveAsset: async (data, mimeType, from) => (await assets.save(data, mimeType, { sourceModelId: `device:${from}` })).id } }),
    coach,
    memory,
    computer,
    mcp,
    signIns,
    extensions,
    claudePlugins,
    pluginSandbox,
    pluginUpdater,
    speeds,
    runtimes,
    github,
    journal,
    study,
    studyBusy: () => studyRunning,
    lipSync,
    ...(options.virtualCamera ? { virtualCamera: options.virtualCamera } : {}),
    ...(options.screen ? { screen: options.screen } : {}),
    ...(options.displays ? { displays: options.displays } : {}),
    knowledge,
    homeNet,
    libraries,
    personas,
    skills,
    pipelines,
    routines,
    comfy,
    semantic: semantic!,
    conversationSearch: new ConversationSearch(library, { dir: paths.library, options: () => ({ enabled: config.kesherd.enabled === true, target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) }) }),
    notifier,
    phonePush,
    prompts: new Prompts(join(paths.root, "prompts.json"), () => kesherdStore()),
    whisper,
    speakers,
    kokoro: new Kokoro(join(paths.engines, "voice"), speakers, downloads),
    // Hebrew read aloud: F5-TTS with the Hebrew fine-tune he has in his models folder, in its own Python (hebrew-tts.ts).
    f5Hebrew: new F5Hebrew(join(paths.engines, "f5-hebrew"), {
      uv: async () => {
        await runtimes.install("uv");
        const dir = (await runtimes.paths()).find((p) => existsSync(join(p, process.platform === "win32" ? "uv.exe" : "uv")));
        if (!dir) throw new Error("uv was not found after installing it.");
        return join(dir, process.platform === "win32" ? "uv.exe" : "uv");
      },
      nvidia: async () => (await nvidiaGpus()).length > 0,
      checkpoint: async () => {
        const f5 = classifySpeechModels(await speechModelsOnComputer(services)).f5;
        const vocab = f5 && (await vocabBeside(f5.path));
        return f5 ? { model: f5.path, ...(vocab ? { vocab } : {}) } : {};
      },
    }),
    updater,
    ...(partsUpdater ? { partsUpdater } : {}),
    google,
    driveSync,
    onedrive,
    onedriveSync,
    guard,
    tor,
    faults,
    copilot,
    business,
    businessManaged: () => !!managedPolicy(paths.root),
    applyBusiness: () => {
      applyBusiness();
      telegram.restart();
    },
    unreal: unrealBridge,
    godot,
    unity: unityCli,
    gameCheckpoints,
    sd,
    tunnel,
    webBuilds,
    devices,
    autodetected,
    saveConfig: persist,
    ...(rustModels ? { modelsEngine: rustModels } : {}),
    translator,
    registerEngineProvider: () => {
      if (!registry.get("llamacpp")) {
        registry.add({ id: "llamacpp", type: "openai-compatible", name: "KesherAI engine (llama.cpp)", location: "local", baseUrl: engine.baseUrl, apiKey: engine.apiKey, options: { llamaCpp: { slots: () => engine.slots(), parallelChats: () => engine.parallelChats() } } });
      }
    },
  };
  // Public lists (releases, the account's repositories): through kesherd while it is on (kesherd-web.ts).
  github.web = updater.web = sd.web = whisper.web = kesherdWeb(services);
  // The stores kesherd can own (docs/KESHERD.md, "D2").
  const kesherdStore = () => ({ enabled: config.kesherd.enabled === true, target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) });
  memory.useKesherd(kesherdStore);
  personas.useKesherd(kesherdStore);
  study.kesherd = kesherdStore;
  unityCli.kesherd = () => (config.kesherd.enabled === true ? kesherdStore() : undefined);
  canvases.useKesherd(kesherdStore);
  chatTimers.useKesherd(kesherdStore);
  coach.useKesherd(kesherdStore);
  services.conversations.plugins = { agents: () => claudePlugins.agents(), hooks: pluginHooks };
  // "Stop what is stuck" in chats (chat-run-guard.ts): a running game pauses the clock; each stop is recorded once.
  services.conversations.gameActive = () => services.gameSignal?.active() === true;
  services.conversations.onStuckStop = (r) => void services.stuckStops?.record({ kind: "chat", ref: r.id, title: r.title, minutes: r.minutes, outcome: "waits", at: r.at });
  chatsBusy = () => Object.values(services.conversations.activity()).includes("running");
  stopConversation = (id) => services.conversations.stop(id);
  // Self-work: KesherAI works on a git project by itself, on its own branch, item by item.
  // Its run guard (agent-watch.ts) uses the task inbox's settings and asks the inbox's helper models for a rescue hint
  // (never a service that may train on prompts: self-work reads the user's own code).
  const selfWorkHelp = inboxHelpers({ config, registry, freeCloud, localChat: () => {
    const st = engine.status();
    return st.running && st.modelPath && !st.job ? `llamacpp/${basename(st.modelPath).replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-")}` : undefined;
  } });
  const { selfWork, upgrade: workerUpgrade } = buildSelfWork({ paths, chats: () => services.conversations, notifier, worker, sharedDir, board: taskBoard,
    guardLimits: () => config.taskInbox,
    rescue: (o) => selfWorkHelp.ask({ ...o, canTrain: false }),
    exploreSteps: () => config.selfWork?.exploreSteps,
    localThinking: () => config.taskInbox.localThinking,
    // Where self-work goes on when its model keeps failing: the model loaded here, the other local ones, then the free ones.
    fallbackModels: async () => {
      const st = engine.status();
      const loaded = st.running && st.modelPath && !st.job ? `llamacpp/${basename(st.modelPath).replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-")}` : undefined;
      const all = await registry.listAllModels().then((r) => r.models.filter((m) => !m.id.startsWith("main/")), () => []);
      return fallbackModelList(all, loaded);
    } });
  services.selfWork = selfWork;
  services.modelUse = modelUse;
  services.worker = worker && workerUpgrade ? { version: worker.version, upgrade: workerUpgrade } : undefined;
  services.workerHost = options.workerHost;
  services.board = taskBoard;
  services.leadInbox = await new LeadInbox(join(paths.root, "lead-inbox.json")).load();
  // The lead session (lead-session.ts; 14.12): an active lead holds install-when-free (20 min of quiet ends it, 2 h caps
  // it), is written down before any restart and resumed after it. The main app only, never a worker.
  if (!options.worker) services.leadSession = await buildLeadSession(paths.root, services, work);
  // The night lead watchdog (night-lead-watchdog.ts): 23:00–08:00, every 2 hours, a lead that went silent is started again.
  if (services.leadSession) {
    const lead = services.leadSession;
    services.nightLeadWatchdog = new NightLeadWatchdog({
      file: join(paths.root, "night-lead-watchdog.json"),
      lastSeen: () => lead.last(),
      enabled: () => config.taskInbox?.leadAutoResume === true,
      wake: (prompt) => lead.restart(prompt),
      hasFile: (path) => projectFiles(config.taskInbox?.repo)(path),
      notify: (text) => void services.notifier.send({ phone: true, title: fromHe("שיחת הניהול", "Lead chat"), body: text, path: "#/lead" }).catch(() => undefined),
    });
    // The two looks share the lead's life signs, so they go to kesherd together (kesherd-work.ts). Stopped by the
    // server's close below, so no tick runs against closed services.
    void work.start("lead-session", () => {
      lead.start(60_000);
      services.nightLeadWatchdog?.start();
    });
  }
  // KesherAI's tools for other AI apps (MCP): the registry reads the chat's tool list; gated by the connector opt-in and the area switches.
  services.toolExposure = new ToolExposure({
    catalog: () => services.conversations.exposableTools(),
    switches: () => config.mcpServer.areas,
    off: () => config.mcpServer.offTools,
    allowed: () => config.mcpServer.enabled !== false && services.hub?.connectorOn() === true,
    scrub: hideLocalDetails,
    file: join(paths.root, "connector-jobs.json"),
    log: (line) => {
      try {
        appendFileSync(join(paths.root, "logs", "main.log"), `${new Date().toISOString()} ${line}\n`);
      } catch {
        // a log that cannot be written never stops the server
      }
    },
  });
  // The task inbox: Claude's tasks from the kesher-inbox branch; Antigravity runs only on the user's own Run.
  // The run guard's helpers: the loaded chat model (rescue, review) and the small router model on loan, CPU only (watchdog).
  const routerFile = async () => matchRecommended(await modelsOnComputer(services).catch(() => []), ROUTER_MODEL.repo, ROUTER_MODEL.filePattern)?.path;
  // A model file in the models folder by its file name.
  const modelFileNamed = async (name: string) => (await modelsOnComputer(services).catch(() => [])).find((m) => m.path.replace(/\\/g, "/").endsWith(`/${name}`))?.path;
  // The chat role (hub task chat): the chosen file, else the router's small model (one 2B serves both roles).
  const chatRoleFile = async () => (config.cpuPool.chatModel ? await modelFileNamed(config.cpuPool.chatModel) : undefined) ?? (await routerFile());
  // The chat model's download the owner asked for from the task chat: a second tap joins it, never starts another.
  let chatModelDownload: Promise<void> | undefined;
  // "A game is running" (game-signal.ts) with the one game watch: made before its readers (the CPU pool, the task
  // inbox), written by the light profile once the engines start.
  const gameWatch = new GameWatch();
  services.gameSignal = new GameSignal(Date.now, gameWatch);
  // An external local engine on this computer gets no new request while a game runs (providers/local-engine.ts).
  setLocalEngineGate(() => services.gameSignal?.blocksLocal() ?? false);
  // The small models on the processor share one pool (cpu-pool.ts): the watchdog, the translator and embeddings.
  let gateRestore: Promise<unknown> = Promise.resolve();
  if (!worker) {
    const cpuModels = await buildCpuModels({
      config,
      enginesDir: paths.engines,
      binary: () => engine.status().binaryPath,
      // The chat role (hub task chat): the chosen file, else the router's small model (one 2B serves both roles).
      files: { gate: async () => (config.gate.model ? await modelFileNamed(config.gate.model) : undefined) ?? (await chatRoleFile()), chat: chatRoleFile, watchdog: routerFile, translator: () => findTranslationFile(config, paths.models), embeddings: () => config.engines.embedModel },
      // Who plays: the shared game signal's one answer (known games, and what the light profile counted).
      games: { running: () => services.gameSignal?.playing() ?? Promise.resolve([]) },
      log: (line) => console.info(`[cpu-pool] ${line}`),
    });
    services.cpuModels = cpuModels;
    // The three small CPU models together while the GPU model writes (PC Health › CPU models › Measure).
    services.cpuBench = buildCpuBench({ cpu: () => services.cpuModels, engine });
    // The chat gate (gate/chat-gate.ts) on the pool's gate role; nothing changes in a chat until `gate.on`.
    services.conversations.gate = buildGate({ config, cpu: cpuModels, guard, engine: () => engine.status(), lightProfile: () => services.lightProfile, translator: () => services.translator, scheduledFile: join(paths.root, "gate-scheduled.json"), log: (line) => console.info(`[gate] ${line}`) });
    // Plan steps scheduled for later come back with the app (and show in the Scheduled list again).
    gateRestore = services.conversations.restoreGatePlans().catch(() => undefined);
    // Started with the gate on: its model loads in the background (only while it is on).
    services.conversations.gate.warm();
    // While the light profile is on, chat goes to the small model (conversations.ts `gateRoute`).
    services.conversations.chatOnCpu = () => (services.lightProfile?.chatsOnCpu().length ?? 0) > 0;
    // Auto asks the pool's gate model first when it is loaded and idle, instead of a small model of its own.
    const autoAsk = poolAsk(cpuModels);
    services.conversations.poolAsk = () => autoAsk;
  }
  const watchdog = buildWatchdog({
    paths,
    config,
    binary: () => engine.status().binaryPath,
    routerFile,
    cpu: () => services.cpuModels,
    // A game runs: no check loads the small model (game-signal.ts).
    paused: () => services.gameSignal?.blocksLocal() ?? false,
    log: (line) => console.info(`[task-inbox] ${line}`),
  });
  services.watchdogModel = watchdog;
  // Agent worktrees (GBs of packages each) go next to the models folder when that is on another drive than Windows.
  setWorktreesRoot(resolveWorktreesDir(config.worktreesDir, paths.models));
  setFolderRegistry(paths.root);
  // The dispatcher's small model (D3): its own CPU-only engine for the GGUF the setting names; loaded on first use.
  const dispatchEngine = buildDispatchEngine({
    dir: paths.engines, config, binary: () => engine.status().binaryPath,
    resolve: async (name) => (await modelsOnComputer(services).catch(() => [])).find((m) => m.path.replace(/\\/g, "/").endsWith(`/${name}`))?.path,
    log: (line) => console.info(`[task-inbox] ${line}`),
    // The same 2B the pool already serves (the watchdog's router model by default): one copy, not a third.
    shared: () => {
      const cpu = services.cpuModels;
      return cpu ? { roleFor: (file) => cpu.roleFor(file), complete: (role, messages, o, signal) => cpu.complete(role as CpuRole, messages, o, signal) } : undefined;
    },
  });
  // "Stop what is stuck" (stuck-stop.ts): every stop for no progress is kept, told once to the lead channel and, when it
  // waits for the owner, once to the phone and put on the "Continue what was running" card (stuck-stops.ts).
  if (!worker) services.stuckStops = new StuckStops({
    file: join(paths.root, "stuck-stops.json"),
    phone: (title, body, path) => void notifier.send({ title, body, path, category: "tasks", tags: ["hourglass"] }).catch(() => undefined),
    lead: (kind, text) => void services.leadInbox?.send(kind, text),
    resume: (item) => void services.resume?.push(item).catch(() => undefined),
    lang: () => notifier.lang(),
  });
  // The PC's local history (history-db.ts): set up after the research library exists, below.
  let historyWire: HistoryWiring | undefined;
  const taskInbox = buildTaskInbox({
    dispatchModel: { ask: (model, threads) => dispatchEngine.ask(model, threads), peakRssMb: () => dispatchEngine.peakRssMb() },
    config, root: paths.root, board: taskBoard, notifier, guard, registry, freeCloud, chats: () => services.conversations, watchdog,
    githubToken: () => github.pushToken(),
    draining: () => updateDrain.pending,
    lowSpace: () => driveGuard.paused,
    selfWorkDown: () => services.selfWorkDown === true,
    loops: {
      selfWorkRun: async () => {
        if (!services.selfWorkLoop) throw new Error("Self-work is not set up.");
        return services.selfWorkLoop.selfWorkRun();
      },
      selfWorkRestart: async (why) => {
        if (!services.selfWorkLoop) throw new Error("Self-work is not set up.");
        return services.selfWorkLoop.selfWorkRestart(why);
      },
      claudeAgents: async () => (await services.claudeStatus?.read())?.agents ?? [],
      routines: () => routineDeps(routineParts),
      selfWorkCurrent: () => services.selfWork?.current,
      releaseHold: () => services.updateGuard?.releaseHoldNow(),
      leadLastSeen: () => services.leadSession?.last(),
      leadWake: (prompt) => wakeLeadForKesherd(services.leadSession, work, prompt),
      resumeArea: async (call) => {
        if (!services.resume?.area) throw new Error("No resume card here.");
        return services.resume.area(call);
      },
    },
    // A finished research task's report also goes into the research library (the Research page).
    saveReport: async (name, text) => {
      const wrote = (await services.geminiReader?.saveInboxReport(name, text)) ?? false;
      if (wrote) await historyWire?.research(name, text);
      return wrote;
    },
    // Repeated failures go to Claude through the lead channel (lead-alerts.ts).
    forClaude: (kind, text) => void services.leadInbox?.send(kind, text),
    // A task a Gemini chat agent may take changed (leased, taken in, refused): the outbox goes out again.
    chatCodeChanged: () => void services.hub?.pushResearchOutbox().catch(() => undefined),
    lightPaused: () => services.lightProfile?.pausesInbox() ?? [],
    // "Not while a game runs" asks the shared game signal (its one game watch, full screen and the graphics card).
    games: () => services.gameSignal,
    onStuckStop: (r) => void services.stuckStops?.record(r),
    kesherdLink: () => services.kesherd,
    localChat: () => {
      const st = engine.status();
      return st.running && st.modelPath && !st.job ? `llamacpp/${basename(st.modelPath).replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-")}` : undefined;
    },
  });
  services.taskInbox = taskInbox;
  // The night self-check (night-self-check.ts): 23:00–08:00, every 20 minutes, no model; its summary is the connector's kesher_night_report.
  services.nightSelfCheck = new NightSelfCheck({
    file: join(paths.root, "night-self-check.json"),
    elsewhere: (): boolean => work.handed("night-self-check"),
    enabled: () => config.taskInbox.nightSelfCheck !== false,
    tasks: () => taskInbox.list(),
    workList: () => taskInbox.workList(),
    claudeIdle: () => taskInbox.claudeIdle(),
    startOnClaude: (id) => taskInbox.startOnClaude(id),
    moveTo: async (id, to) => void (await taskInbox.reassign(id, to)),
    providerOpen: (id, to) => taskInbox.executorOpen(id, to),
    rerun: async (id) => {
      const by = (await taskInbox.list()).find((x) => x.id === id)?.runBy;
      await taskInbox.reassign(id, by && by !== "gemini-chat" ? by : "claude");
    },
    restore: (t) => taskInbox.restoreTask(t),
    releaseBusy: () => taskInbox.releaseStuckBusy(),
    // The stored label has the privacy scan of the task's words too (private data), which the shared rules do not.
    sensitive: (t) => t.sensitivity?.level === "sensitive" || taskSensitivity(t).level === "sensitive",
  });
  // Unless kesherd runs it (kesherd-work.ts).
  if (!options.worker) void work.start("night-self-check", () => services.nightSelfCheck?.start());
  // The watch's status line for the Wear OS Tile and complication: sent to the phone app when it changes.
  services.watchStatus = new WatchStatusPush({
    tasks: async () => (await taskInbox.list()).filter((t) => t.status === "running" || t.status === "needs-approval").length,
    approvals: () => services.conversations.pendingApprovals().length,
    autonomousHours: () => config.taskInbox.autonomousHours,
    quietHours: () => config.notifications.quietHours,
    send: (status) => notifier.sendStatus(status),
  });
  const offWatchNote = notifier.onNote(() => services.watchStatus?.poke());
  services.watchStatus.start();
  // The lead's morning pass (lead-morning.ts): once a day, at the time in Settings, proposals as approval cards. Off by default.
  const ownMorning = await new LeadMorning({
    file: join(paths.root, "lead-morning.json"),
    settings: () => (config.taskInbox.enabled ? config.taskInbox.leadMorning : undefined),
    tasks: async () => (await taskInbox.list()).map((t) => ({ id: t.id, title: t.title, goal: t.goal, status: t.status, runBy: t.runBy, ...(t.kind ? { kind: t.kind } : {}), ...(t.size ? { size: t.size } : {}), ...(t.priority ? { priority: t.priority } : {}), ...(t.category ? { category: t.category } : {}), ...(t.addedAt ? { addedAt: t.addedAt } : {}), ...(t.standing ? { standing: true } : {}) })),
    actors: { setPriority: (id, p) => taskInbox.setPriority(id, p), skip: (id, note) => taskInbox.skip(id, note), forClaude: (kind, text) => services.leadInbox?.send(kind, text) },
    notify: (n) => void notifier.send({ title: `☀ ${bi(`${n} הצעות מהבוקר`, `${n} morning proposals`)}`, body: bi("שיחת ניהול", "Lead chat"), path: "#/lead" }).catch(() => undefined),
  }).load();
  services.leadMorning = morningDesk(ownMorning, work);
  // The autonomy loop's code half (autonomy.ts): PRs for agent work, CI gate, auto-merge of small tasks, self-release.
  services.autonomy = buildAutonomy({
    work,
    config, root: paths.root, inbox: taskInbox, notifier, registry, freeCloud, github, forClaude: (kind, text) => void services.leadInbox?.send(kind, text),
    githubToken: () => github.pushToken(),
    selfWork: () => services.selfWork?.current,
    releaseHold: () => services.updateGuard?.releaseHoldNow(),
    // The re-review pass (autonomy.ts): only in the autonomous hours and while no game, editor or light profile holds the PC
    // (busyNow covers both); its model is the small one on loan, loaded on demand and unloaded by its own idle timer.
    mayReview: async () => !(await taskInbox.busyNow()),
    askOnDemand: (o) => watchdog.ask(o.system, o.prompt, AbortSignal.timeout(90_000)),
    localChat: () => {
      const st = engine.status();
      return st.running && st.modelPath && !st.job ? `llamacpp/${basename(st.modelPath).replace(/\.gguf$/i, "").replace(/[\s/]+/g, "-")}` : undefined;
    },
  });
  const userName = (): string | undefined => {
    try {
      return userInfo().username;
    } catch {
      return undefined;
    }
  };
  // The work feeder (work-feeder.ts): the next tasks of READY_TASKS.md and WORK_LIST.md for Codex, GhostCLI and Claude Code.
  services.workFeeder = new WorkFeeder({
    file: join(paths.root, "work-feeder.json"),
    // Not while an update waits or the system drive is full: nothing would start.
    enabled: () => !work.handed("work-feeder") && feederOn(config.taskInbox) && !updateDrain.pending && !driveGuard.paused,
    projectThere: () => !!config.taskInbox.repo && existsSync(join(config.taskInbox.repo, ".git")),
    holdsPrivate: (text) => scanDiff(text.split("\n").map((l) => `+${l}`).join("\n"), { username: userName(), home: homedir() }).length > 0,
    state: () => taskInbox.state(true),
    docs: async () => {
      const d = await taskInbox.docFiles(["READY_TASKS.md", "KESHERD.md", "WORK_LIST.md"]);
      // docFiles leaves out a file over 512 KB, and the work list is bigger: read it from the ref that was just fetched.
      const list = d["WORK_LIST.md"] ?? (config.taskInbox.repo ? await gitIn(config.taskInbox.repo)(["show", "refs/remotes/origin/main:docs/WORK_LIST.md"]).catch(() => undefined) : undefined);
      return { ...(list ? { workList: list } : {}), kesherd: d["KESHERD.md"] ?? "", ready: d["READY_TASKS.md"] ?? "" };
    },
    add: (t) => taskInbox.add(feedAddInput(t)),
    // An entry the lead did not touch for three hours is a session that stopped, not an agent that works.
    busyTitles: async () => ((await services.claudeStatus?.read())?.agents ?? []).filter((a) => a.state === "running" && Date.now() - (a.updatedAt ?? a.startedAt) < 3 * 3_600_000).map((a) => a.title),
    notify: (n) => {
      // The feeder writes its notes in both languages; only the chosen one goes out.
      void notifier.send({ title: oneLanguage(n.title), body: oneLanguage(n.body), path: "#/task-inbox", tags: ["robot"] }).catch(() => undefined);
      services.leadInbox?.send("question", `${n.title}: ${n.body}`);
    },
  });
  if (!options.worker) void work.start("work-feeder", () => services.workFeeder?.start());
  // The Gemini research reader (gemini-reader.ts): reads the scheduled research chats of the signed-in Gemini page in a hidden
  // tab of the built-in browser, every few hours. Off until the user turns it on; the small jobs use the CPU pool first.
  // The public boards' index (boards.json), read at most once an hour, for the current board's picture in design prompts.
  const readBoards = boardsReader(async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`boards.json: ${res.status}`);
    return res.json() as Promise<unknown>;
  });
  // Read once at start, so the first "Copy many for Gemini" press already has the boards (it never waits for them).
  if (!options.worker) readBoards.now();
  /** The connector's research adds run one after the other (so a retry of a timed-out call sees the first one's prompt). */
  const researchAdd = {
    tail: Promise.resolve() as Promise<unknown>,
    run<T>(job: () => Promise<T>): Promise<T> {
      const next = this.tail.then(job, job);
      this.tail = next.catch(() => undefined);
      return next;
    },
  };
  const geminiReader = new GeminiReader({
    file: join(paths.root, "gemini-reader.json"),
    dataDir: paths.root,
    pane: () => browser.status().pane,
    read: (url, signal) => browser.call<PageRead | undefined>("hidden-read", { url }, signal),
    // Driven tabs (desktop browser-pane.ts readerTab): one for the chat list, then a fresh one per chat, each read itself.
    open: async (url, signal) => {
      const r = await browser.call<{ tabId: number; page: PageRead } | undefined>("reader-open", { url }, signal);
      if (!r || typeof r.tabId !== "number" || !r.page) return undefined;
      const tabId = r.tabId;
      return {
        page: r.page,
        click: (ref, s) => browser.call<PageRead | undefined>("reader-click", { tabId, ref }, s),
        scroll: (where, s) => browser.call<PageRead | undefined>("reader-scroll", { tabId, where }, s),
        read: (s) => browser.call<PageRead | undefined>("reader-read", { tabId }, s),
        go: (u, s) => browser.call<PageRead | undefined>("reader-go", { tabId, url: u }, s),
        close: () => void browser.call("reader-close", { tabId }).catch(() => undefined),
      };
    },
    cpuAsk: () => {
      const cpu = services.cpuModels;
      return cpu?.enabled() ? (system, user, schema, signal) => cpu.complete("chat", [{ role: "system", content: system }, { role: "user", content: user }], { temperature: 0, maxTokens: 1500, schema }, signal) : undefined;
    },
    gpuAsk: () => engineAsk({ baseUrl: () => engine.baseUrl, apiKey: engine.apiKey, ready: () => engine.status().running && !!engine.status().modelPath, maxTokens: 1500 }),
    notify: (title, body, o) => void notifier.send({ title, body, path: o?.path ?? "#/settings/task-inbox", tags: o?.research ? ["microscope"] : ["books"], ...(o?.research ? { kind: "research" as const } : {}) }).catch(() => undefined),
    openGemini: async () => void (await browser.call("open", { url: "https://gemini.google.com/app" })),
    record: (i) => taskInbox.recordResearch(i),
    unrecord: (sources) => taskInbox.dropResearch(sources),
    queue: async (items, source, category) => (await taskInbox.addResearchTasks(items, source, category)).map((t) => t.id),
    // Waiting research tasks for Gemini get a prompt in Tasks › Research at once; one sent by hand leaves the inbox queue.
    inboxResearch: async () => (await taskInbox.list()).filter((t) => t.kind === "research" && (t.executor === "gemini" || t.runBy === "gemini") && ["waiting", "queued", "deferred-quota"].includes(t.status)).map((t) => ({ id: t.id, title: t.title, kind: "research", executor: "gemini", status: t.status })),
    closeInboxTask: (id, note) => taskInbox.skip(id, note),
    inboxTitles: async () => (await taskInbox.list()).filter((t) => !(t.kind === "research" && t.executor === "gemini")).map((t) => t.title),
    // Open tasks skipped or waiting until their research arrives: the research queue's refill asks for that research.
    // The project's work list, read only: the refill's topics when the reader keeps its files in the data folder.
    workList: async () => { const repo = config.taskInbox.repo; return repo ? readFile(join(repo, "docs", "WORK_LIST.md"), "utf8") : ""; },
    researchWaits: async () => (await taskInbox.list()).filter((t) => t.kind !== "research" && !["done", "partial", "failed", "declined"].includes(t.status) && /\b(?:wait|skip)\w*\b[^.]{0,40}\bresearch\b/i.test(t.note ?? "")).map((t) => t.title),
    // The research agents' outbox (docs/GEMINI_MCP.md, "Research agents"): published again when the queue changes, and
    // every prompt passes the privacy scan (with this computer's names and the "never send" list) before it goes.
    agentsChanged: () => void services.hub?.pushResearchOutbox().catch(() => undefined),
    // The design queue (design-queue.ts): design tasks and designs sent back with a note, shared with the same outbox.
    designQueue: async ({ done, leaks }) => buildDesignQueue({ tasks: await taskInbox.list(), proposals: (await services.designProposals?.list()) ?? [], boards: await readBoards(), leaks, done }),
    // The code queue (chat-code.ts): small low-risk tasks for a Gemini chat agent, and the leases that hold them.
    codeQueue: async ({ done, leaks }) => taskInbox.chatCodeQueue({ done, leaks }),
    codeLeases: (events) => taskInbox.chatCodeLeases(events),
    designFromChat: async (d) => {
      const sub = chatDesignSubmission(d);
      if (!sub || !services.designProposals) return false;
      await services.designProposals.add(sub);
      return true;
    },
    leaks: (text) => findLeaks(text, privacyContext().ctx).some((h) => !(h.kind === "key" && looksFakeKey(text.slice(h.start, h.end)))),
    log: (line) => console.info(`[gemini-reader] ${line}`),
  });
  services.geminiReader = geminiReader;
  geminiReader.start();
  // Screen designs from Gemini's connector (kesher_submit_design): saved, rendered locked down, reviewed on #/research/designs.
  // The pictures: the PC's own browser (Edge on Windows), Playwright only in a source checkout without one (design-proposals.ts).
  const designShots = designShooter([findDesignRepo([config.taskInbox?.repo])]);
  services.designProposals = new DesignProposals({
    dir: join(paths.root, "design-proposals"),
    kesherd: kesherdStore,
    shoot: designShots.shoot,
    canShoot: designShots.available,
    // Where the Gemini design intake saves boards (gemini-reader.ts saveDesign).
    incomingDirs: async () => [await geminiReader.designIncomingDir()],
    // "Also upload to Google Drive": the app's own sign-in and its existing upload (google.ts), nothing new stored.
    drive: google,
    addTask: (t) => taskInbox.add(t),
    notify: (title, body) => void notifier.send({ title, body, path: "#/research/designs", tags: ["art"] }).catch(() => undefined),
    // The pictures wait while a game runs (read each time: the light profile writes the signal once the engines start).
    whenNoGame: () => waitForNoGame(() => services.gameSignal),
    // A new tools/design/out/kesher/BASE_VERSION (Claude published the design doc) marks the accepted designs published.
    baseVersionFile: () => {
      const out = findDesignSources([config.taskInbox?.repo], { resourcesPath: (process as { resourcesPath?: string }).resourcesPath, dataDir: paths.root })?.out;
      return out ? join(out, "BASE_VERSION") : undefined;
    },
  });
  // The design-task duplicate guard: a screen whose proposal waits for review gets no new design task (design-auto.ts).
  // Designs left "waiting" (a restart) or "no-browser" (before a browser was found) render again, a minute after start.
  services.designProposals.scheduleResume(60_000);
  taskInbox.useDesignProposals(async () => (await services.designProposals?.list()) ?? []);
  // "Copy many for Gemini" (gemini-batch.ts): design, research and Gemini code tasks as one batch prompt in copies, and which ones were copied.
  const askedFile = join(paths.root, "gemini-batch-asked.json");
  services.geminiBatches = new GeminiBatches({
    // Read together; the boards never hold a press up (the last good copy, or none while the first read is out).
    source: async () => {
      const [tasks, proposals, boards] = await Promise.all([taskInbox.list(), services.designProposals?.list() ?? [], readBoards.now()]);
      return { tasks, proposals, boards };
    },
    cacheMs: 5000,
    research: () => geminiReader.batchSource(),
    markResearch: (ids) => geminiReader.markBatchSent(ids),
    unmarkResearch: (ids) => geminiReader.unmarkBatchSent(ids),
    researchDone: (ids) => geminiReader.batchDone(ids),
    code: () => taskInbox.chatCodeQueue({ done: [], leaks: () => false }),
    leaks: (text) => findLeaks(text, privacyContext().ctx).some((h) => !(h.kind === "key" && looksFakeKey(text.slice(h.start, h.end)))),
    load: async () => ({ marks: {}, ...(JSON.parse(await readFile(askedFile, "utf8").catch(() => "{}")) as object) }),
    save: (state) => writeFileSafe(askedFile, JSON.stringify(state)),
    // The paired hub (connector and link modes, gemini-batch-remote.ts); read at each build, so pairing later counts.
    hubUrl: () => services.hub?.batchLinkBase(),
  });
  // Runs (runs.ts). Once: the run chats the task inbox made before runs had a mark leave the chat list for the Runs page
  // (only chats whose folder is a worktree of a task the inbox knows). Then, at start and every 24 hours: finished runs
  // older than 30 days are archived and the worktrees the inbox left behind are swept (clean and pushed ones only).
  const runsHousekeeping = async (): Promise<void> => {
    const folders = await archiveOldRuns(library, (id, patch) => services.conversations.setRun(id, patch));
    if (folders.length) await taskInbox.sweepWorktreesOnce();
    await deleteArchivedRunLogs(library);
  };
  void taskInbox.list().then((tasks) => markOldRunChats(library, join(paths.root, "runs-migrated.json"), tasks.length ? new Set(tasks.map((t) => t.id)) : undefined)).catch((e: Error) => console.warn(`[runs] could not mark old run chats: ${e.message}`)).finally(() => void runsHousekeeping().catch((e: Error) => console.warn(`[runs] archive failed: ${e.message}`)));
  setInterval(() => void runsHousekeeping().catch(() => undefined), 24 * 3600_000).unref?.();
  services.updateDrain = updateDrain;
  // "Continue what was running" after a restart (resume-board.ts): the main app only; a worker has no card.
  if (!options.worker) services.resume = resumeDesk(buildResume(paths.root, services), work);
  // The temp janitor (temp-janitor.ts): KesherAI's own temp leftovers older than a day go, soon after start and daily.
  if (!options.worker) startTempJanitor((l) => console.warn(l));
  if (!options.worker) startRetention(dataLayout, (l) => console.warn(l));
  // Watch the system drive (every minute): below 20 GB the agents pause with one phone notice (and the janitor runs at
  // once to make room), above 30 GB they go on by themselves. The worker (self-work) reads the same guard.
  services.driveGuard = driveGuard;
  // The system drive itself: the temp folder may have moved to the data drive (data-drive.ts).
  const systemDrive = process.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : tmpdir();
  watchDrive(driveGuard, (paused, free) => {
    if (options.worker) return;
    const n = paused ? LOW_SPACE_NOTICE : RESUMED_NOTICE;
    void notifier.send({ phone: true, title: n.title, body: `${n.body} (${(free / 1024 ** 3).toFixed(1)} GB free)`, path: DISK_ALERT_PATH }).catch(() => undefined);
    if (paused) void runTempJanitor((l) => console.warn(l), { maxAgeMs: 30 * 60_000 }, true).then(() => taskInbox.cleanForSpace()).then(() => freeBytesOf(systemDrive)).then((f) => driveGuard.update(f)).catch(() => undefined);
  }, systemDrive);
  // The chat's @antigravity agent asks the same "Run this in Antigravity?" before each message it sends.
  services.conversations.helpers.askAntigravity = (info) => taskInbox.askMessage(info);
  // Live agent activity for the hub page and the phone's Cloud tab (agent-activity.ts): off until the PC's opt-in.
  const hubRef: { client?: HubClient } = {};
  const activity = new AgentActivity({
    send: (batches) => void hubRef.client?.sendActivity(batches).catch(() => undefined),
    enabled: () => config.hub.enabled && config.hub.optIn.reportActivity,
    fileNames: () => config.hub.optIn.reportFileNames,
  });
  const helperRuns = services.conversations.helpers.runs;
  // The owner's names and notes for agent runs (agent-labels.ts): this PC keeps them; every screen and device shows them.
  const agentLabels = new AgentLabels(join(paths.root, "agent-labels.json"));
  await agentLabels.load();
  services.agentLabels = agentLabels;
  helperRuns.labelOf = (id) => agentLabels.get(id);
  /** An inbox run's snapshot with the owner's label. */
  const labelled = (snap: RunSnapshot): RunSnapshot => {
    const l = agentLabels.get(snap.runId);
    return l ? { ...snap, ...(l.name ? { name: l.name } : {}), ...(l.note ? { note: l.note } : {}), ...(l.at ? { labelAt: l.at } : {}) } : snap;
  };
  // A new name or note: the chat's cards update, and the run's state goes again to the phones and to Google Drive.
  agentLabels.on("change", (runId: string) => {
    const h = helperRuns.get(runId);
    if (h) {
      helperRuns.touch(runId);
      const snap = helperSnapshot(h, INBOX_ASKS);
      activity.relabel(snap);
      services.tasksSync?.observeAgent(snap, undefined, true);
      return;
    }
    void taskInbox.list().then((tasks) => {
      const t = tasks.find((x) => inboxRunId(x.id) === runId);
      const snap = t && inboxSnapshot(t, t.runAsk, INBOX_ASKS);
      if (!t || !snap) return;
      activity.relabel(labelled(snap));
      services.tasksSync?.observeAgent(labelled(snap), t.summary, true);
    }, () => undefined);
  });
  // "Who does it": the same steps from the app's routes and from the hub (task-assign.ts).
  const assignDeps: AssignDeps = {
    task: (id) => taskInbox.task(id).catch(() => undefined),
    fromDrive: async (id) => services.tasksSync?.inboxIdOf(id),
    workItem: async (id) => {
      const text = await taskInbox.workList().catch(() => undefined);
      const item = text === undefined ? undefined : parseWorkList(text).find((i) => i.id === id);
      return item && { title: item.title, text: item.text };
    },
    stop: (id) => taskInbox.stop(id),
    reassign: (id, to, again) => taskInbox.reassign(id, to, { again }),
    add: (input) => taskInbox.add(input),
    toChat: async (role, title, text) => {
      const repo = config.taskInbox.repo;
      if (!repo) throw new Error("Pick the git project for the task inbox in Settings > Task inbox first.");
      const chatTitle = `${ASSIGN_CHOICES.find((c) => c.to === `helper:${role}`)?.icon ?? "🔎"} ${title}`.slice(0, 120);
      const chat = await services.conversations.create({ kind: "code", workspace: repo, title: chatTitle });
      void services.conversations.send(chat.id, helperHandoff(role, title, text)).catch(() => undefined);
      return chatTitle;
    },
    handToChat: (id, who, open) => taskInbox.handToChat(id, who, open),
  };
  services.assignTask = (taskId, to, confirm) => assignTask(assignDeps, taskId, to, confirm);
  // Outside Claude helpers the lead reports (POST /api/agents/external): hub row, phone progress note, commit steps (external-agents.ts).
  services.externalAgents = new ExternalAgents({
    observe: (snap) => activity.observe(snap),
    phone: (n) => void notifier.phone({ title: n.title, body: n.body, ref: n.ref, path: "#/task-inbox", tags: ["robot"], category: "bigTasks", ...(n.progress ? { progress: n.progress } : {}) }).catch(() => undefined),
    git: () => (config.taskInbox.repo ? gitIn(config.taskInbox.repo) : undefined),
    // The last origin/main commit looked at, kept across restarts, so a catch-up starts where the app stopped.
    store: {
      load: async () => (JSON.parse(await readFile(join(paths.root, "external-agents.json"), "utf8")) as { base?: string }).base,
      save: (base) => void writeFileSafe(join(paths.root, "external-agents.json"), JSON.stringify({ base })).catch(() => undefined),
    },
  });
  services.claudeWork = new ClaudeWorkReader(() => (config.taskInbox.repo ? gitIn(config.taskInbox.repo) : undefined));
  services.claudeStatus = new ClaudeStatusReader(() => (config.taskInbox.repo ? gitIn(config.taskInbox.repo) : undefined));
  // A chat's helper that ended in the background or waits for an answer: on this computer and the phone (notify.ts).
  const chatTitle = (id: string) => library.summary(id)?.title ?? "KesherAI";
  helperRuns.on("end", (r: HelperRunInfo & { chatId: string }) => notifier.onHelperEnd(r, chatTitle(r.chatId)));
  helperRuns.on("ask", (r: HelperRunInfo & { chatId: string }) => notifier.onHelperAsk(r, chatTitle(r.chatId)));
  helperRuns.on("answered", (r: HelperRunInfo & { chatId: string }) => notifier.onHelperAnswered(r));
  helperRuns.on("change", (chatId: string) => {
    for (const r of helperRuns.list(chatId)) {
      const snap = helperSnapshot(r, INBOX_ASKS);
      activity.observe(snap, async () => helperRuns.stop(r.id));
      // Its last state also goes to the user's Google Drive, for "last seen" while this PC is off (tasks-sync.ts).
      services.tasksSync?.observeAgent(snap);
    }
  });
  taskInbox.onChange(() => {
    // The hub page's Tasks list follows the inbox too (metadata, sealed to the phones; hub-client.ts).
    hubRef.client?.scheduleInbox();
    void taskInbox.list().then((tasks) => {
      for (const t of tasks) {
        const found = inboxSnapshot(t, t.runAsk, INBOX_ASKS);
        if (!found) continue;
        const snap = labelled(found);
        activity.observe(snap, () => taskInbox.stop(t.id));
        services.tasksSync?.observeAgent(snap, t.summary);
      }
    }, () => undefined);
  });
  // Kesher Cloud hub: off until the user turns it on; tasks from it land on this board (hub-client.ts).
  /**
   * What is left of each provider (provider-quotas.ts: names, numbers and times only): one snapshot for the hub page's
   * Quotas section, the connector's kesher_quotas and the Provider usage page (GET /api/provider-quotas).
   */
  const burn = new BurnTracker();
  /** A chat model's provider is on this computer (an unknown model counts as not local). */
  const isLocalModel = (id: string): boolean => {
    try {
      return registry.resolve(id).provider.location !== "cloud";
    } catch {
      return false;
    }
  };
  /**
   * kesher_ask (quick-ask.ts, r-20261213-13): one short answer, no task. The local model only in the autonomous hours
   * and while no game blocks it; else the free cloud pool, then the active chat model when it is a cloud one (GhostCLI).
   */
  // Its own small model (config.quickAsk, 14.12): a GGUF KesherAI lists, on the graphics card or the processor, chosen
  // in Settings or per ask (device, model). Loaded on the first ask (never at start); a small one may run in the
  // daytime, a large one only in the autonomous hours, none while a game runs.
  const findGguf = async (want: string): Promise<{ path: string; size: number; name: string } | undefined> => {
    const list = await localGgufs();
    const w = want.trim().toLowerCase();
    const stem = (p: string) => basename(p).replace(/\.gguf$/i, "").toLowerCase();
    const exact = list.find((m) => m.path.toLowerCase() === w) ?? list.find((m) => stem(m.path) === w.replace(/\.gguf$/i, ""));
    if (exact) return exact;
    const part = list.filter((m) => stem(m.path).includes(w));
    return part.length === 1 ? part[0] : undefined;
  };
  const quickIdOf = (device: QuickDevice, path: string): string => `quickask|${device}|${path}`;
  const quickParse = (id: string): { device: QuickDevice; path: string } | undefined => {
    const m = /^quickask\|(gpu|cpu)\|(.+)$/.exec(id);
    return m ? { device: m[1] as QuickDevice, path: m[2]! } : undefined;
  };
  const quickSizes = new Map<string, number>();
  const quickAsk = new QuickAsk({
    localAllowed: async (id) => {
      const game = (services.gameSignal?.blocksLocal() ?? false) || ((await services.gameSignal?.playing())?.length ?? 0) > 0;
      const inWindow = !heldByHours("local", new Date(), config.taskInbox.autonomousHours);
      const q = id ? quickParse(id) : undefined;
      if (q) return quickLocalAllowed({ game, inWindow, bytes: quickSizes.get(q.path), daytime: config.quickAsk.daytime, largeNow: (config.quickAsk.largeUntil ?? 0) > Date.now() });
      return !game && inWindow;
    },
    localSlots: (id) => {
      const q = id ? quickParse(id) : undefined;
      if (!q) return 1;
      return quickEngines.loaded(q.device)?.slots ?? (q.device === "cpu" ? 1 : config.quickAsk.parallel);
    },
    localModel: async (choice) => {
      if (worker) return undefined;
      const device = choice?.device ?? config.quickAsk.device;
      const want = choice?.model ?? config.quickAsk.localModel;
      if (!want) {
        if (choice?.device) return { error: "No quick-answer model is set (Settings › Connector › Quick answers, or send model)." };
        return config.activeModels.chat && isLocalModel(config.activeModels.chat) ? config.activeModels.chat : undefined;
      }
      const hit = await findGguf(want);
      if (!hit) return { error: `No local model matches "${want.slice(0, 80)}" (GET /v1/ask/models lists them).` };
      quickSizes.set(hit.path, hit.size);
      return quickIdOf(device, hit.path);
    },
    // prefer "phone" (r-20261220-19): the CPU model, the GPU model only when already loaded, else a provider.
    phone: async () => {
      const game = (services.gameSignal?.blocksLocal() ?? false) || ((await services.gameSignal?.playing())?.length ?? 0) > 0;
      const inWindow = !heldByHours("local", new Date(), config.taskInbox.autonomousHours);
      const cpuLoaded = quickEngines.loaded("cpu");
      const gpuLoaded = quickEngines.loaded("gpu");
      const want = config.quickAsk.localModel ? await findGguf(config.quickAsk.localModel) : undefined;
      if (want) quickSizes.set(want.path, want.size);
      const allowedToLoad = !!want && quickLocalAllowed({ game, inWindow, bytes: want.size, daytime: config.quickAsk.daytime, largeNow: (config.quickAsk.largeUntil ?? 0) > Date.now() });
      return {
        state: { game, ...(want || cpuLoaded ? { cpu: { loaded: !!cpuLoaded, allowedToLoad } } : {}), ...(gpuLoaded ? { gpu: { loaded: true } } : {}) },
        ...(cpuLoaded ? { cpuId: quickIdOf("cpu", cpuLoaded.path) } : want ? { cpuId: quickIdOf("cpu", want.path) } : {}),
        ...(gpuLoaded ? { gpuId: quickIdOf("gpu", gpuLoaded.path) } : {}),
      };
    },
    cloudModels: () => [`${FREE_POOL_PROVIDER}/auto`, ...(config.activeModels.chat && !isLocalModel(config.activeModels.chat) ? [config.activeModels.chat] : [])],
    // A provider whose usage limit is remembered (the inbox's limit memory) is skipped for a phone question.
    cloudQuotaOut: (id) => {
      const provider = id.split("/")[0] ?? id;
      const keys = limitKeysOf(provider);
      return keys.length && taskInbox.limitsView().some((l) => keys.includes(l.provider)) ? provider : undefined;
    },
    // prefer "<provider>" (Roee 14.12: every provider answers quick asks, as Codex does for the Bootkeh simulations).
    named: namedQuick({
      chatModels: async () => (await registry.listAllModels()).models.filter((m) => m.category === "chat" && !m.providerId.startsWith("device-")).map((m) => m.id),
      turn: (id, effort) => modelTurnFor(registry, id, undefined, undefined, { unattended: () => true, ...(effort === "medium" ? { thinking: () => "low" as const } : {}) }),
      codex: (used) => taskInbox.codexQuick(used),
      claude: (o) => {
        const cli = findClaude({ platform: process.platform, env: process.env, home: homedir(), exists: claudeFileExists });
        return cli ? runClaudeAsk({ cli, env: claudeEnv(process.env), ...o }) : undefined;
      },
      scratch: join(paths.root, "quick-ask"),
      limitUntil: (executor) => taskInbox.limitsView().find((l) => l.provider === executor)?.until,
      cap: (provider) => config.quickAsk.providerCaps[provider] ?? config.quickAsk.providerCap,
    }),
    turn: (id, think) => {
      // Thinking only when the caller asks (think); off otherwise, as for every helper call.
      const opts = { unattended: () => true, ...(think ? { thinking: () => think } : {}) };
      const q = quickParse(id);
      if (!q) return modelTurnFor(registry, id, undefined, undefined, opts);
      return async (req, signal, onText) => {
        quickUsed[q.device] = Date.now();
        quickRunning[q.device]++;
        try {
          const modelId = await quickEngines.ensure(q.device, q.path, config.quickAsk.parallel);
          return await modelTurnFor(registry, modelId, undefined, undefined, opts)(req, signal, onText);
        } finally {
          quickRunning[q.device]--;
          quickUsed[q.device] = Date.now();
        }
      };
    },
    log: (line) => console.info(`[quick-ask] ${line}`),
  });
  services.quickModels = async () => {
    const list = await localGgufs();
    return {
      device: config.quickAsk.device,
      ...(config.quickAsk.localModel ? { model: config.quickAsk.localModel } : {}),
      loaded: QUICK_DEVICES.flatMap((d) => {
        const l = quickEngines.loaded(d);
        return l ? [{ device: d, path: l.path, slots: l.slots }] : [];
      }),
      models: list.map((m) => ({ name: basename(m.path).replace(/\.gguf$/i, ""), path: m.path, sizeGiB: Math.round((m.size / 1024 ** 3) * 10) / 10, small: m.size <= QUICK_SMALL_MAX_BYTES })).sort((a, b) => a.sizeGiB - b.sizeGiB),
    };
  };
  services.quickAsk = quickAsk;
  // Who used the Claude plan this week (r-20261220-72): Claude Code's session files, read on demand and kept 10 minutes.
  let sessionsWeek: { at: number; value: Promise<SessionsUsage | undefined> } | undefined;
  const claudeWeek = (): Promise<SessionsUsage | undefined> => {
    if (!sessionsWeek || Date.now() - sessionsWeek.at > 600_000) sessionsWeek = { at: Date.now(), value: readSessionsUsageFast(join(homedir(), ".claude"), Date.now(), { enabled: config.kesherd.enabled === true, target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) }).catch(() => undefined) };
    return sessionsWeek.value;
  };
  const providerQuotas = async () => {
    const st = await taskInbox.state(false);
    const week = await claudeWeek();
    const eng = engine.status();
    return burn.annotate(buildProviderQuotas({
      now: Date.now(),
      inbox: { ...(st.batch ? { batch: st.batch } : {}), agQuota: st.agQuota, agOkAt: lastAntigravityOkAt(st.tasks), relay: st.relay, opencode: st.opencode, opencodeDailyCap: st.settings.opencode?.dailyCap, geminiCode: st.geminiCode, geminiCodeDailyCap: st.settings.geminiCode?.dailyCap, geminiChat: st.geminiChat, geminiChatDailyCap: (st.settings.geminiChat ?? GEMINI_CHAT_DEFAULTS).dailyCap, claude: st.claude, ...(st.codex ? { codex: st.codex, codexEnabled: st.settings.codex?.enabled === true, codexDailyCap: st.settings.codex?.dailyCap } : {}), free: st.free, quota: st.quota, moves: await taskInbox.quotaMoves(), limits: taskInbox.limitsView() },
      freeCloud: freeCloud.status().map((p) => ({ ...p, name: freeProvider(p.id)?.name ?? p.id })),
      ...(week ? { claudeWeek: { week: week.week, sources: week.sources } } : {}),
      local: { loaded: eng.running && !!eng.modelPath, ...(eng.modelPath ? { model: eng.modelPath } : {}) },
    }).concat(quickAsk.quota() ?? []), Date.now());
  };
  // "Was the PC down?": the last-alive time is written every minute; the start compares it with the system's boot time.
  const pcAlive = new PcAlive(paths.root);
  if (!options.worker) await pcAlive.start().catch(() => undefined);
  const hub = new HubClient({
    activity,
    direct: () => tailscaleWatch.current(),
    downtime: () => pcAlive.latest(),
    quiet: () => cleanQuietHint({ schedule: config.notifications.quietHours, tz: new Date().getTimezoneOffset() }),
    settings: () => config.hub,
    persist,
    commandsFile: join(paths.root, "hub-commands-taken.json"),
    providers: () =>
      config.providers
        .filter((p) => p.type !== "free-cloud" && (p.location ?? registry.list().find((r) => r.config.id === p.id)?.provider.location) === "cloud" && p.apiKey)
        .map((p) => ({ id: p.id, type: p.type === "anthropic" ? ("anthropic" as const) : ("openai-compatible" as const), name: p.name ?? p.id, ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}), apiKey: p.apiKey! })),
    board: taskBoard,
    inbox: (t, boardId) => taskInbox.fromHub(t, boardId),
    leadSeen: () => services.leadSession?.seen(),
    inboxTasks: () => taskInbox.list(),
    workList: () => taskInbox.workList(),
    promptRows: () => geminiReader.promptRows(),
    nightReport: async () => (await services.nightSelfCheck?.report()) ?? "No night self-check on this PC.",
    inboxAskNext: () => ({ antigravity: config.taskInbox.askBeforeNext.antigravity, local: config.taskInbox.askBeforeNext.local }),
    // Run / Cancel pressed on the owner's phone or hub page (hub-client.ts checks the sender; hub-commands.ts).
    inboxCommand: (action, taskId, from, on, note) =>
      inboxCommand(
        {
          ids: async () => (await taskInbox.list()).map((t) => t.id),
          fromDrive: async (id) => services.tasksSync?.inboxIdOf(id),
          run: (id, by) => taskInbox.run(id, { approvedBy: by }),
          running: async (id) => ["running", "needs-approval"].includes((await taskInbox.task(id)).status),
          stop: (id) => taskInbox.stop(id),
          skip: (id) => taskInbox.skip(id),
          built: (id, n) => taskInbox.markBuilt(id, n),
          ask: (id) => taskInbox.askRun(id),
          queue: (id, by) => taskInbox.queueAdd(id, by),
          unqueue: (id) => taskInbox.queueRemove(id),
          askNext: async (executor, on) => {
            config.taskInbox.askBeforeNext = { ...config.taskInbox.askBeforeNext, [executor]: on };
            await persist();
          },
        },
        action,
        taskId,
        from,
        on,
        note,
      ),
    // "Who does it" for a task or a work-list item, from the owner's phone or hub page (task-assign.ts).
    assign: (taskId, to, confirm) => assignTask(assignDeps, taskId, to, confirm),
    setModel: (taskId, model) => taskInbox.setModel(taskId, model),
    // The model an Antigravity task runs on, picked on the phone or the hub page (inbox-models.ts).
    inboxModels: () => taskInbox.modelNames(),
    inboxAgQuota: () => taskInbox.agQuotaSummary(),
    inboxModel: (taskId, model) =>
      taskInbox.setModel(taskId, model).then(
        (t) => ({ ok: true, text: t.model ? `It runs on ${t.model}.` : "It runs on the default model for its kind." }),
        (e: Error) => ({ ok: false, text: e.message }),
      ),
    // Reopen, a higher priority, "for self-work" and a note on a board task, from the owner's phone or hub page (hub-board.ts).
    boardCommand: (taskId, cmd) => boardCommand(taskBoard, taskId, cmd),
    // A name and note for an agent, from the owner's phone or hub page (hub-commands.ts).
    agentLabel: (runId, label) =>
      agentLabelCommand(
        {
          known: async (id) => !!helperRuns.get(id) || (await taskInbox.list()).some((t) => inboxRunId(t.id) === id),
          set: (id, l) => agentLabels.set(id, l),
        },
        runId,
        label,
      ),
    version: CORE_VERSION,
    notify: (title, body) => void notifier.send({ title, body, path: "#/settings", tags: ["inbox_tray"] }).catch(() => undefined),
    busy: () => services.selfWork?.current?.status === "running",
    // What Claude's helper agents did this week (git only), for the hub page's Agents' work list.
    claudeWork: async () => {
      const w = (await services.claudeWork?.read())?.sessions ?? [];
      const running = ((await services.claudeStatus?.read())?.agents ?? []).filter((a) => a.state === "running").map((a) => ({ id: a.id, title: a.title, model: a.model, startedAt: a.startedAt, ...(a.updatedAt ? { updatedAt: a.updatedAt } : {}), ...(a.lastNote ? { lastNote: a.lastNote } : {}) }));
      return { running, sessions: w.map((x) => ({ id: x.id, title: x.title, at: x.at, commits: x.commits.map((c) => ({ sha: c.sha, title: c.title, files: c.files, at: c.at, ...(c.release ? { release: c.release } : {}), ...(c.url ? { url: c.url } : {}) })) })) };
    },
    // What is left of each provider, for the hub page's Quotas section (the same snapshot as GET /api/provider-quotas).
    quotas: providerQuotas,
    // Another device wrote to the user's Google Drive: pull now (tasks-sync.ts).
    onSync: () => services.tasksSync?.onPing(),
    // The Task chat's category / order / bring-back changes and its 24-hour action log (hub-task-chat.ts), kept in a file.
    taskChatEdit: {
      // The lead chat's research prompts (gemini-reader.ts) and Kesher Companion commands (routes/companion.ts).
      addResearch: async (topic) => (await geminiReader.makePrompt({ topic })).id,
      removeResearch: async (id) => { await geminiReader.queueAction(id, "remove"); },
      companion: (name) => runCompanionCommand(paths.root, name),
      setCategory: (id, category) => taskInbox.setCategory(id, category),
      setPriority: (id, priority) => taskInbox.setPriority(id, priority),
      unskip: (id) => taskInbox.unskip(id),
      logStore: {
        load: async () => JSON.parse(await readFile(join(paths.root, "task-chat-log.json"), "utf8")) as TaskChatLogEntry[],
        save: (rows) => writeFileSafe(join(paths.root, "task-chat-log.json"), JSON.stringify(rows)),
      },
    },
    // The lead chat's context: HANDOFF, WORK_LIST and the research index (read through git, cached for five minutes), the waiting research
    // prompts' titles and Claude Code's last usage (lead-chat.ts; titles and counts only reach the pack).
    lead: {
      docs: (() => {
        let cached: { at: number; v: { handoff?: string; workList?: string; researchIndex?: string } } | undefined;
        return async () => {
          if (cached && Date.now() - cached.at < 5 * 60_000) return cached.v;
          const d = await taskInbox.docFiles(["HANDOFF.md", "WORK_LIST.md", "research/INDEX.md"]);
          cached = { at: Date.now(), v: { ...(d["HANDOFF.md"] ? { handoff: d["HANDOFF.md"] } : {}), ...(d["WORK_LIST.md"] ? { workList: d["WORK_LIST.md"] } : {}), ...(d["research/INDEX.md"] ? { researchIndex: d["research/INDEX.md"] } : {}) } };
          return cached.v;
        };
      })(),
      research: async () => (await geminiReader.agentQueue()).queue.map((q) => q.title),
      claudeQuota: async () => (await taskInbox.state(false)).claude?.quota,
      forClaude: (kind, text) => void services.leadInbox?.send(kind, text),
    },
    // The hub's Task chat answers with the CPU pool's `chat` model (hub-task-chat.ts); proposals only, applied by the owner.
    taskChat: {
      complete: (messages, { signal, ...o }) => {
        const cpu = services.cpuModels;
        if (!cpu?.enabled()) return Promise.reject(new Error("no cpu model"));
        return cpu.complete("chat", messages, o, signal);
      },
      hasModel: () => services.cpuModels?.enabled() === true,
      // The model's file is missing: the chat offers it, and only the owner's tap starts the download.
      modelOffer: async () => (services.cpuModels?.enabled() && !(await chatRoleFile()) ? { name: ROUTER_MODEL.name, sizeGb: ROUTER_MODEL.sizeGb } : undefined),
      downloadModel: () =>
        (chatModelDownload ??= downloadRouterModel(services)
          .then(({ done }) => {
            void done.catch(() => undefined).finally(() => (chatModelDownload = undefined));
          })
          .catch((err: Error) => {
            chatModelDownload = undefined;
            throw err;
          })),
    },
    // The Claude connector's "+ Task" (only while Settings › Kesher Cloud › "Claude connector may read and run" is on).
    // Gemini takes only research, so a connector task sent to it is a research task (the connector has no kind field).
    // A research result Gemini sent through the hub's submit-only connector: the reader's own save pipeline.
    research: (sub) => geminiReader.submitted(sub),
    // A screen design Gemini sent (kesher_submit_design): saved under design-proposals/ and rendered for review.
    design: async (d) => {
      const ids = await services.designProposals?.add(d);
      // The design left the queue (a task's proposal waits for a decision): the outbox is published again.
      if (ids?.length) void services.hub?.pushResearchOutbox().catch(() => undefined);
      return ids;
    },
    // A diff a Gemini chat agent sent (kesher_submit_code): checked, applied on a gem/* branch, tested and pushed by the task inbox.
    code: async (c) => {
      void taskInbox.chatCodeSubmit(c).catch(() => undefined);
    },
    // The research agents: the outbox the hub hands out, and its lease events back (gemini-reader.ts).
    researchAgents: { outbox: () => geminiReader.researchOutbox(), leases: (events) => geminiReader.leaseEvents(events) },
    addTask: (t) => taskInbox.add(t.executor === "gemini" ? { ...t, kind: "research" } : t),
    codeLimits: () => codeLimitsOf(config.taskInbox),
    geminiBatch: { list: async () => services.geminiBatches!.list(), build: async (sel) => services.geminiBatches!.build(sel), claim: async (a) => services.geminiBatches!.claim(a), finish: async (a) => services.geminiBatches!.finish(a), get: async (a) => services.geminiBatches!.get(a) },
    // One at a time, and the same topic within 30 minutes gives the number it already has (a call that timed out may have queued it).
    addResearch: (r) =>
      researchAdd.run(async () => {
        const again = await geminiReader.recentResearch(r.topic, 30 * 60_000, { deep: r.deep, ...(r.ref ? { ref: r.ref } : {}) });
        if (again) return { ...again, existing: true };
        const p = await geminiReader.makePrompt({ topic: r.topic, ...(r.ref ? { ref: r.ref } : {}), deep: r.deep });
        return { id: p.id, title: p.title, deep: p.deep };
      }),
    // Research kinds, "move between Research and Deep Research" (the same code as the card's button) and cancel of a waiting prompt.
    researchModes: () => geminiReader.researchModes(),
    // At most 5 s for the work list (a git read); after that the last read serves.
    ...(taskInbox
      ? {
          timeLeft: async () => {
            const st = await taskInbox.state(false);
            const modes = (await geminiReader.researchModes().catch(() => undefined)) ?? [];
            return inboxEta(st.tasks, Math.floor(Date.now() / 60_000) * 60_000, modes, taskInbox.workItems.now(), { ...(st.claude?.quota ? { quota: st.claude.quota } : {}), ...(st.claude?.cost ? { measuring: st.claude.cost } : {}), ...(st.settings.claude ? { ceilings: { fiveHourMax: st.settings.claude.fiveHourMax, weekMax: st.settings.claude.weekMax } } : {}) });
          },
          planClaude: async () => {
            const st = await taskInbox.state(false);
            return { ...(st.claude?.quota ? { quota: st.claude.quota } : {}), ...(st.claude?.cost ? { measuring: st.claude.cost } : {}), ...(st.settings.claude ? { ceilings: { fiveHourMax: st.settings.claude.fiveHourMax, weekMax: st.settings.claude.weekMax } } : {}) };
          },
        }
      : {}),
    ...(taskInbox ? { workItems: () => Promise.race([taskInbox.workItems.fresh(), new Promise<ReturnType<typeof taskInbox.workItems.now>>((r) => setTimeout(() => r(taskInbox.workItems.now()), 5_000).unref())]) } : {}),
    review: (id) => taskInbox.review(id),
    moveResearch: async (ref, deep) => {
      const id = await geminiReader.promptIdFor(ref);
      if (id === undefined) throw new Error("No research prompt with that id (a prompt's number or its inbox task's id).");
      await geminiReader.setDeep(id, deep);
      const p = (await geminiReader.promptList()).prompts.find((x) => x.id === id);
      return { id, title: p?.title ?? `KesherAI#${id}`, deep };
    },
    cancelResearch: (id) => geminiReader.cancelPrompt(id),
    // The "Model jobs" view: ComfyUI's queue and history; retry only while no game blocks local work.
    modelJobs: {
      list: () => readComfyJobs({ url: () => comfy.status().url, kesherd: (url) => askKesherdFor("/api/comfy/jobs", services, { "x-kesher-comfy": JSON.stringify({ url }) }, undefined, 3000) }),
      act: (id, action) => {
        const env = { url: () => comfy.status().url };
        return action === "cancel" ? cancelComfyJob(env, id) : retryComfyJob(env, id, () => (services.gameSignal?.blocksLocal() ? "A game is running on the PC, so no model job starts now." : undefined));
      },
    },
    // KesherAI's tools for other apps: find, call, follow a job (tool-exposure.ts; its own gates apply).
    tools: {
      directory: (f) => exposureDirectory(services.toolExposure!, f),
      call: async (name, args, o) => services.toolExposure?.call(name, args, o) ?? { ok: false as const, error: "Not ready." },
      job: (id) => services.toolExposure?.job(id),
      cancel: (id) => services.toolExposure?.cancel(id),
    },
    // kesher_updates: the version and the Updates page's two buttons, through the server's own update routes.
    // kesher_ask: one quick answer from a chat model (no task, branch or file).
    ask: (q) => quickAsk.ask(q),
    quickLarge,
    usageStop: usageStop({
      current: () => config.taskInbox?.claude,
      save: async (claude) => {
        const r = await localCall<{ error?: string }>(config.port, "PUT", "/api/task-inbox/settings", { claude });
        if (r.status >= 400) throw new Error(r.json.error ?? `error ${r.status}`);
      },
      cards: () => services.toolExposure,
      notify: (text) => void services.notifier.send({ phone: true, title: fromHe("מחבר Claude", "Claude connector"), body: text, path: "#/settings/connector" }).catch(() => undefined),
    }),
    updates: connectorUpdates(<T,>(method: "GET" | "POST", path: string, body?: unknown) => localCall<T>(config.port, method, path, body)),
    // The connector's approval cards also need "let the connected app answer approval cards" (Settings › MCP server).
    allowApprovals: () => config.mcpServer.allowApprovals === true,
    // Each connector request goes to the app's log (op, task id, outcome; never a title or text).
    log: (line) => {
      try {
        appendFileSync(join(paths.root, "logs", "main.log"), `${new Date().toISOString()} ${line}\n`);
      } catch {
        // a log that cannot be written never stops the server
      }
    },
    // The hub's own problem log goes to logs/hub-diag.json (and its newest error to main.log): hub-diag.ts.
    saveDiag: (snap, reason) => void saveHubDiag(join(paths.root, "logs"), snap, reason),
    approvals: {
      pending: () => [
        // A chat's own steps and its sub-agents' steps (`helper` names who asks; the hub page shows it as "who").
        ...services.conversations.pendingApprovals().map((a) => {
          const helper = a.helper;
          return { conversationId: a.conversationId, requestId: a.requestId, title: helper ? `${helper} (sub-agent) · ${a.title}`.slice(0, 200) : a.title, tool: a.tool, preview: a.preview, reason: a.purpose ? `${a.reason} ${a.purpose}`.trim() : a.reason, ...(helper ? { who: helper } : {}), forWhile: !isDangerousReason(a.reason) && !services.conversations.engineCard(a.conversationId, a.requestId), ...(userOnlyApproval(a) ? { userOnly: true } : {}), ...(a.editField ? { editField: a.editField } : {}), at: a.at };
        }),
        // A background task's step at a Needs-approval gate (0b approval cards): Approve once / Edit / Deny on the phone.
        // No "Allow for a while": every step is asked on its own; Always-allow and Block stay on the PC's own card.
        ...taskInbox.openSteps().map(({ title, pending: p }) => ({ conversationId: INBOX_APPROVALS, requestId: p.requestId, title: `${title} · step`.slice(0, 200), tool: "antigravity", preview: p.what, reason: [p.why, p.rule ? `(${p.rule})` : ""].filter(Boolean).join(" ") || "This step needs your approval.", who: "Antigravity", forWhile: false, ...(p.editable ? { editable: true } : {}), until: new Date(p.until).toISOString() })),
        // The PC's "Run this task in Antigravity?" asks, so the phone can answer away from home.
        ...taskInbox.openAsks().map(({ title, text, where, ask }) => ({ conversationId: INBOX_ASKS, requestId: ask.requestId, title: ask.next ? nextInLineTitle(ask.next.done, title) : `Run in Antigravity? ${title}`.slice(0, 200), ...(ask.next ? { next: true as const } : {}), tool: "antigravity", preview: [text.slice(0, 1200), "", `Project: ${config.taskInbox.repo ? basename(config.taskInbox.repo) : "?"} · ${where} · Left today: ${ask.left}`].join("\n"), reason: "One tap runs this once. The ask expires in 30 minutes.", who: "Antigravity", kind: "run" as const, at: new Date(ask.at).toISOString(), until: new Date(ask.until).toISOString() })),
      ],
      edit: async (conversationId, requestId, edited) => editFromApp((await services.conversations.open(conversationId))?.session, requestId, edited),
      answer: async (conversationId, requestId, decision, from, forMinutes, edited) => {
        // An agent card's yes/no (a helper's ask) or an Antigravity step's approval: only from a paired phone.
        if (conversationId === HELPER_ASKS) return from?.kind === "phone" && helperRuns.answer(requestId, decision === "allow");
        if (conversationId === INBOX_APPROVALS) {
          if (from?.kind !== "phone") return false;
          const t = (await taskInbox.list()).find((x) => x.pending?.requestId === requestId);
          if (!t) return false;
          // "Edit": the PC checks the edited command with the same policy and tiers; a refused edit leaves the step waiting.
          if (edited !== undefined) return decision === "allow" && (await taskInbox.editStep(t.id, requestId, edited)).ok;
          return await taskInbox.answer(t.id, requestId, decision === "allow" ? "allow" : "deny");
        }
        // A run answer counts only from a paired phone (its sealed, signed message); one answer is one task.
        if (conversationId === INBOX_ASKS) {
          if (from?.kind !== "phone") return false;
          if (await taskInbox.answerMessage(requestId, decision === "allow" ? "allow" : "deny", `hub:${from.id}`)) return true;
          return !!(await taskInbox.answerRun(requestId, decision, `hub:${from.id}`).catch(() => undefined));
        }
        // A card of a chat kesherd runs: this once only, and checked as from another device.
        if (services.conversations.engineCard(conversationId, requestId)) return services.conversations.approveCard(conversationId, requestId, decision === "allow" ? "allow" : "deny");
        // A chat's step: as its own card answers it ("Allow for a while" keeps a timed rule for the chat's tool).
        return answerFromHub(
          {
            find: async (convId, reqId) => {
              const session = (await services.conversations.open(convId))?.session;
              const ev = session?.events.find((e) => e.type === "approval_request" && e.requestId === reqId);
              if (!session || !ev || ev.type !== "approval_request") return undefined;
              return { request: { name: ev.name, reason: ev.reason, ...(ev.scope ? { scope: ev.scope } : {}), ...(ev.helper ? { helper: ev.helper } : {}) }, approve: (d) => session.approve(reqId, d) };
            },
            config: () => config,
            saveConfig: persist,
          },
          conversationId,
          requestId,
          decision === "allow" ? "allow" : "deny",
          forMinutes,
        );
      },
    },
  });
  services.hub = hub;
  // The `manage_tasks` tool of every chat talks to the same task chat desk as the hub page and the Tasks page.
  services.taskChat = (ask) => hub.taskChat(ask);
  services.pcAlive = pcAlive;
  hubRef.client = hub;
  // Autonomy loop 4/5: the self-check and rollback after an update, and the engine plugins updated at free moments.
  if (!options.worker) {
    services.updateGuard = buildUpdateGuard({ paths, config, updater, hub, notifier, webDir: options.webDir });
    let appVersion = "0.0.0";
    void updater.version().then((v) => (appVersion = v.version), () => undefined);
    services.components = buildComponents({ config, appVersion: () => appVersion, godot });
  }
  // The hub page's "Shared board" follows the board: reported on change only, sealed to the phones (hub-client.ts).
  taskBoard.onChange(() => hub.scheduleBoard());
  // Tasks on all your devices: the inbox's tasks as sealed records in the user's Google Drive (off until turned on).
  services.tasksSync = new TasksSync({
    settings: () => config.tasksSync,
    setEnabled: async (on) => {
      config.tasksSync.enabled = on;
      await persist();
    },
    setWorkList: async (on) => {
      config.tasksSync.workList = on;
      await persist();
    },
    google,
    inbox: taskInbox,
    file: join(paths.root, "tasks-sync.json"),
    log: (m) => console.warn(`[tasks-sync] ${m}`),
    // The other devices pull at once instead of at their next timer (a bare ping through the hub).
    onWrote: () => hub.pingSync(),
  });

  // 25 MB for a request (model APIs with pictures); the few routes that take more say so themselves.
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 25 * 1024 * 1024 });
  // Server errors go into the fault log (the route, the message and the top of the stack; never the request's body).
  app.addHook("onError", async (req, _reply, err) => {
    // Only real failures: an answer like "not set up yet" (a 4xx the page explains) is not a fault (audit 2026-11:
    // a Unity project without the Bridge package filled the log).
    if ((err.statusCode ?? 500) < 500) return;
    services.faults.add({ kind: "server", where: `${req.method} ${req.routeOptions?.url ?? req.url.split("?")[0]}`, message: `${err.message}\n${(err.stack ?? "").split("\n").slice(1, 7).join("\n")}`.trim() });
  });
  // A feature that needs an optional package that is not installed: 424 with what the page needs for its Install card
  // (the id, both languages). Every other error goes on the way it always did.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof MissingDependencyError) {
      return reply.code(424).send({ error: err.message, errorHe: err.messageHe, code: err.code, installId: err.installId, pkg: err.pkg });
    }
    // Routes open to guests or to people not signed in: no folder names in an error.
    if (/^\/api\/(guest|join|pair|hello|watch\/redeem|quick-)/.test(req.routeOptions?.url ?? "")) {
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      return reply.code(status).send({ error: status >= 500 ? GUEST_ERROR : publicError((err as Error).message) });
    }
    return reply.send(err);
  });
  // The groups of the move to Rust that are kesherd's: their listed routes are answered there, after every check here
  // (rust-forward.ts). Before any route is registered.
  installRustForward(app, { settings: () => config.kesherd, where: () => ({ target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) }), dataDir: paths.root, ...(options.rustForwards ? { groups: options.rustForwards } : {}) });
  hostedTurns.install(app);
  void hostedTurns.start();
  // `[perf] slow route=… ms=…` for any answer over a second (the route pattern, never ids or query strings).
  logSlowRoutes(app);
  injectRef.app = app;
  // Before any route: another device may not name a path on a third computer (remote-path-guard.ts).
  registerRemotePathGuard(app);
  // Cross-origin access: the model API (/v1) for web apps of any origin (they need an access key);
  // KesherAI's own API only for its own pages, the Android app and, for /api/browser, the extension.
  // Smaller answers over Wi-Fi and the tunnel (a long chat's JSON shrinks about tenfold). Only text:
  // never live streams (they must arrive as they are written), models or pictures.
  await app.register(compress, {
    global: true,
    threshold: 2048,
    encodings: ["br", "gzip"],
    brotliOptions: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } },
    customTypes: /^(application\/json|text\/(html|css|javascript|plain|markdown)|application\/javascript|image\/svg\+xml)(;|$)/,
  });
  await app.register(cors, {
    delegator: (req, cb) => {
      const path = (req.url ?? "").split("?")[0] ?? "";
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
      const open = path.startsWith("/v1");
      cb(null, { origin: open ? true : !!origin && allowedOrigin(origin, req.headers.host, path, isLocalRequest(req)) });
    },
  });
  const apiKeys = new ApiKeys(() => config.apiKeys, persist);
  services.lastServed = () => apiKeys.lastServedAt;
  if (options.focusApp) services.focusApp = options.focusApp;
  if (options.appMetrics) services.appMetrics = options.appMetrics;
  if (options.restartApp) services.restartApp = options.restartApp;
  if (options.kesherd) services.kesherd = options.kesherd;
  // The data stores the settings give to kesherd (kesherd-stores.ts); nothing is asked when they give none.
  if (!worker) void startKesherdStores({ settings: () => config.kesherd, kesherd: () => ({ enabled: true, target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) }), dataDir: paths.root });
  // The computer for kesherd, only once the settings hand the machine group over (kesherd-computer.ts).
  const rustComputer = startKesherdComputer({ wire: { target: kesherdTarget(config.kesherd, process.env), link: () => services.kesherd, dataDir: paths.root, name: "Computer control" }, computer, handedOver: () => machineHandedOver(config.kesherd), worker: !!options.worker });
  if (rustComputer) app.addHook("onClose", () => rustComputer.close());
  if (rustModels) {
    app.addHook("onClose", async () => {
      await rustModels.close();
      LlamaEngine.elsewhere = undefined;
    });
  }
  // New downloads go through kesherd while `kesherd.enabled` is on (docs/KESHERD.md, "The download run").
  downloads.external = kesherdDownloader(() => ({ config, paths, kesherd: services.kesherd }));
  // The voice programs too, while it is on (docs/KESHERD.md, "The voice runs").
  whisper.kesherd = new KesherdVoice(() => ({ config, paths, kesherd: services.kesherd }));
  // A log of model-API requests (who, which model, how long), shown in Settings.
  // preHandler (not onResponse) so streamed answers, which take over the reply, are logged too.
  app.addHook("preHandler", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (!(path.startsWith("/v1/") || path === "/mcp") || request.method === "OPTIONS") return;
    const started = Date.now();
    const xKey = request.headers["x-api-key"];
    const given = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? (typeof xKey === "string" ? xKey : undefined);
    const body = request.body as { model?: unknown; method?: unknown; params?: { name?: unknown } } | undefined;
    const model = typeof body?.model === "string" ? body.model : path === "/mcp" && body?.method === "tools/call" ? `mcp: ${String(body.params?.name ?? "")}` : undefined;
    const caller = apiKeys.identify(given, isLocalRequest(request));
    reply.raw.once("finish", () => apiKeys.record({ at: new Date(started).toISOString(), caller, method: request.method, path, ...(model ? { model } : {}), status: reply.raw.statusCode, ms: Date.now() - started }));
  });
  // Pages the API itself answers with (sign-in results, printable chats): nothing from outside, no connections.
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.url.startsWith("/api/") && String(reply.getHeader("content-type") ?? "").startsWith("text/html") && !reply.getHeader("content-security-policy")) {
      reply.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    }
    return payload;
  });
  // Training models from KesherAI: a picture LoRA through ComfyUI's training nodes (training.ts).
  const voiceCloner = new VoiceCloner(join(paths.engines, "chatterbox"), async () => uvPath());
  voiceCloner.kesherd = whisper.kesherd;
  if (services.f5Hebrew) services.f5Hebrew.kesherd = whisper.kesherd;
  const training = new Training({
    voice: async () => {
      const v = await voiceCloner.status();
      return { installed: v.installed, voices: v.voices.length };
    },
    comfy: () => comfy.status(),
    vramGb: async () => Math.max(0, ...(await nvidiaGpus()).map((g) => g.vramTotal / 1024 ** 3)),
    objectInfo: async () => (await fetch(`${comfy.status().url}/object_info`, { signal: AbortSignal.timeout(15_000) })).json() as Promise<Record<string, { input?: { required?: Record<string, unknown[]> } }>>,
    runFlow: (flow, signal) => new ComfyUIProvider({ id: "comfyui-train", type: "comfyui", name: "ComfyUI", baseUrl: comfy.status().url, location: "local" }).runFlow(flow, signal, 4 * 60 * 60_000),
    loraDir: () => sd.loraDir,
    interrupt: async () => void (await fetch(`${comfy.status().url}/interrupt`, { method: "POST" })),
    chats: async () =>
      (await Promise.all(library.listConversations().map((c) => library.getConversation(c.id)))).filter((c): c is NonNullable<typeof c> => !!c).map((c) => ({
        id: c.id,
        title: c.title,
        turns: c.events.flatMap((e): Array<{ role: "user" | "assistant"; text: string }> => (e.type === "user" || e.type === "assistant" ? [{ role: e.type, text: (e as { text: string }).text }] : [])),
      })),
    documents: async () => {
      const pg = new Pages(join(paths.root, "pages"));
      return (await Promise.all((await pg.list()).map((p) => pg.get(p.id)))).filter((p): p is NonNullable<typeof p> => !!p).map((p) => ({ title: p.title, content: p.content }));
    },
    datasetDir: () => join(paths.root, "training", "datasets"),
  });
  // Step 3 (experimental): a chat-model LoRA with unsloth, in its own Python (chat-trainer.ts).
  const chatTrainer = new ChatTrainer(join(paths.engines, "unsloth"), {
    uv: async () => {
      await runtimes.install("uv");
      const dir = (await runtimes.paths()).find((p) => existsSync(join(p, process.platform === "win32" ? "uv.exe" : "uv")));
      if (!dir) throw new Error("uv was not found after installing it.");
      return join(dir, process.platform === "win32" ? "uv.exe" : "uv");
    },
    modelsDir: () => paths.models,
  });
  chatTrainer.kesherd = new KesherdVoice(() => ({ config, paths, kesherd: services.kesherd }));
  // The generic runner: what each kind needs, and results plugged into their category. The chat trainer is one of its
  // trainers (once set up). The real trainers for embeddings
  // and music need a GPU run to check and are not given yet, so those kinds say "no trainer" until they are.
  const trainRunner = new TrainingRunner({
    hardware: async () => ({ vramGb: Math.max(0, ...(await nvidiaGpus()).map((g) => g.vramTotal / 1024 ** 3)), gameRunning: (await gameWatch.running()).length > 0, engines: { "chat-lora": chatTrainer.status().installed } }),
    categoryDir: (c) => ({ images: sd.loraDir, chat: join(paths.models, "chat"), knowledge: join(paths.models, "embedding"), audio: join(paths.models, "audio") })[c],
    datasetRoot: () => join(paths.root, "training", "datasets"),
    workRoot: () => join(paths.root, "training", "work"),
    runners: { "chat-lora": chatTrainer.asRunner() },
  });
  await trainingRoutes(app, { fast: (url) => askKesherdFor(url, { config, paths, kesherd: services.kesherd }), training, chatTrainer, runner: trainRunner, datasetDir: () => join(paths.root, "training", "datasets"), vramGb: async () => Math.max(0, ...(await nvidiaGpus()).map((g) => g.vramTotal / 1024 ** 3)) });
  // A voice of her own: Chatterbox Multilingual (Hebrew too), from a short clip, in its own Python (voice-clone.ts).
  // The most free memory on any card (the guard's last reading), for the engines that need room on it.
  // Read the card now (the guard reads every 15 s when idle: a model unloaded a moment ago still looked loaded).
  const freeGpu = async () => { await guard.check().catch(() => undefined); const cards = guard.status().cards; return cards.length ? Math.max(...cards.map((c) => c.memTotal - c.memUsed)) : undefined; };
  // uv (installed when first needed): the engines below each set up their own Python with it.
  const uvPath = async () => {
    await runtimes.install("uv");
    const dir = (await runtimes.paths()).find((p) => existsSync(join(p, process.platform === "win32" ? "uv.exe" : "uv")));
    if (!dir) throw new Error("uv was not found after installing it.");
    return join(dir, process.platform === "win32" ? "uv.exe" : "uv");
  };
  await voiceCloneRoutes(app, voiceCloner, services.assets);
  // Splitting a 3D model into parts by meaning: P3-SAM in its own Python (part-seg.ts), set up when she asks for it.
  await partSegRoutes(app, new PartSegmenter(join(paths.engines, "p3sam"), uvPath, freeGpu, partSegInKesherd(services)));
  // Removing a picture's background (the image editor): rembg + BiRefNet in its own Python (bg-remove.ts).
  const bgRemover = new BgRemover(join(paths.engines, "rembg"), uvPath, freeGpu);
  await bgRemoveRoutes(app, bgRemover);
  // The chat's inline buttons Upscale and Remove background (chat-quick-actions.ts) use the same engines as the editor.
  services.conversations.quickServices = {
    upscale: (png, signal) => sd.upscale(png, signal),
    upscaleReady: async () => (await sd.upscaleStatus()).ready,
    removeBackground: (picture) => bgRemover.remove(picture),
    removeBackgroundReady: () => bgRemover.status().installed,
  };
  // Reset: settings back to default, or start over (both keep a backup), or install the latest version again.
  // The Claude plan's usage (Roee 27.11): checked every 30 minutes when Claude Code is installed and signed in.
  const claudeUsage = new ClaudeUsageWatch({ root: paths.root, log: (l) => app.log.info(l) });
  claudeUsage.start();
  // Readings and Claude run times, kept for the measured quota cost per agent-hour (the deadline planner).
  const quotaRecord = setInterval(() => void taskInbox?.recordClaudeQuota().catch(() => undefined), 5 * 60_000);
  quotaRecord.unref();
  // Anthropic usage telemetry (r-20261203-35/62): every answer, preflight and prompt-cache keep-alive becomes a row
  // in telemetry.db (TelemetryDb.cacheKeepAlive reads the keep-alive measurement); 30 days are kept.
  // Loaded on demand: `node:sqlite` needs Node 22.13+, and the desktop app's Electron 33 runs Node 20, where a static
  // import would stop the whole server from starting. There the telemetry is simply not recorded.
  const telemetry = await import("./telemetry-db.js").then((m) => new m.TelemetryDb(join(paths.root, "telemetry.db"))).catch(() => undefined);
  if (telemetry) {
    telemetry.prune(Date.now() - 30 * 24 * 3600_000);
    onUsageTelemetry((e) => telemetry.log(e.surface, e.usage, e.tokens));
    app.addHook("onClose", async () => { onUsageTelemetry(undefined); telemetry.close(); });
  }
  // The PC's local history (r-20261203-17): every chat, inbox task and research report is copied into history.db
  // (node:sqlite) or, on the desktop app's Node 20, into the history/ folder; GET /api/history reads it back.
  const history = await openHistoryStore(paths.root).catch(() => undefined);
  if (history) {
    historyWire = wireHistory(history, { library, inbox: taskInbox, researchDir: () => geminiReader.researchDir(), log: (l) => app.log.warn(l) });
    const backfill = historyWire.backfill().catch((e) => app.log.warn(`history backfill: ${String(e)}`));
    app.addHook("onClose", async () => { await backfill; await historyWire?.stop(); history.close(); });
  }
  await historyRoutes(app, history, { dataDir: paths.root, options: () => ({ enabled: config.kesherd.enabled === true, target: kesherdTarget(config.kesherd, process.env), ...(services.kesherd ? { link: services.kesherd } : {}) }) });
  // Background work started before the app existed: the reader's timer stops, and the gate's plan restore is awaited,
  // so nothing touches the data folder after close (tests remove it right after; Windows refused while it was open).
  app.addHook("onClose", async () => { services.geminiReader?.stop(); await gateRestore; });
  app.addHook("onClose", async () => {
    services.leadSession?.stop();
    services.workFeeder?.stop();
    services.nightLeadWatchdog?.stop();
    services.nightSelfCheck?.stop();
    work.stop();
  });
  app.addHook("onClose", async () => {
    clearInterval(quotaRecord);
    claudeUsage.stop();
  });
  app.addHook("onClose", async () => pcAlive.stop());
  const stopKesherdRoots = keepKesherdRoots(services);
  godot.finder = () => godotEditorsInKesherd(services);
  godot.runner = (project, script, checkOnly) => godotExecInKesherd(services, project, script, checkOnly, execGodot);
  unrealBridge.engineRun = (project, mode) => engineRunInKesherd(services, { kind: "unreal-headless", project, mode }, 900_000);
  setEngineFinder(() => unrealEnginesInKesherd(services));
  app.addHook("onClose", async () => setEngineFinder(undefined));
  setUnityFinder(() => unityEditorsInKesherd(services));
  app.addHook("onClose", async () => setUnityFinder(undefined));
  setUnityFastChecks((body) => askKesherdUnityFast(services, body));
  app.addHook("onClose", async () => setUnityFastChecks(undefined));
  app.addHook("onClose", async () => stopKesherdRoots());
  app.addHook("onClose", async () => closeSettingsFile(paths));
  app.addHook("onClose", async () => closeTaskInbox(taskInbox));
  app.addHook("onClose", async () => services.cpuModels?.stop());
  app.addHook("onClose", async () => dispatchEngine.stop());
  app.addHook("onClose", async () => taskInbox.flushCommits().catch(() => undefined));
  app.addHook("onClose", async () => services.autonomy?.stop());
  app.addHook("onClose", async () => services.leadMorning?.stop());
  // The watch status's once-a-minute check and debounce timer end with the server (a restart in the same process must not leave them running).
  app.addHook("onClose", async () => { offWatchNote(); services.watchStatus?.stop(); });
  await claudeUsageRoutes(app, claudeUsage, (url) => askKesherdFor(url, { config, paths, kesherd: services.kesherd }));
  // The Provider usage page (ProviderUsage.tsx): the same quota snapshot the hub shows, read on the PC or through remote.
  // Reading the quotas takes a second (inbox state, session logs): the screen gets the last answer and a new one is read behind it.
  const lastQuotas = lastValue(providerQuotas, { file: join(paths.root, "last-provider-quotas.json"), freshMs: 10_000 });
  app.get("/api/provider-quotas", async () => ({ items: await lastQuotas() }));
  await companionRoutes(app, paths.root);
  await resetRoutes(app, { root: paths.root, justReset: resetBackup, restartApp: options.restartApp, canReinstall: !!options.updates, reinstall: () => updater.reinstall() });
  const { accessLog, deviceKeys, watchTokens } = setupRemoteAccess(app, { paths, config, persist, notifier, apiKeys });
  services.deviceKeys = deviceKeys;
  // Paired devices (their own keys) and how the internet link lets them in: Settings → Phone.
  await remoteDeviceRoutes(app, services, deviceKeys, accessLog);
  // Paired watches: scoped keys for approvals only, and "Revoke watch" (Settings → Phone → Watches).
  await watchPairingRoutes(app, {
    tokens: watchTokens,
    remoteEnabled: () => config.remote.enabled,
    port: () => config.port,
    approvals: () => services.conversations.pendingApprovals(),
    controlIds: () => new Set(services.conversations.pendingControl().map((c) => c.ev.requestId)),
    answer: async (conversationId, requestId, decision) => services.conversations.approveCard(conversationId, requestId, decision),
    // The same gate as a phone's yes (library.ts phoneBlockedAsk): a step the phone may not approve, a watch may not either.
    phoneBlocked: (conversationId, requestId) => {
      const ev = services.conversations.cardEvent(conversationId, requestId);
      return !!ev && phoneApproveBlocked(ev, { setting: config.blockHighRiskPhone, local: false, decision: "allow", forceHigh: !!askRisk(ev) });
    },
  });
  // The watch's chats, relayed by the phone with its own key (Roee 12.12; a watch's own key never opens them).
  await watchChatRoutes(app, {
    list: () => library.listConversations(),
    summary: (id) => library.summary(id),
    events: async (id) => services.conversations.liveEvents(id) ?? (await library.getConversation(id))?.events,
    // A chat that is not open: kesherd, when it runs, parses the big file instead of this process.
    saved: async (id) => {
      if (services.conversations.liveEvents(id)) return undefined;
      const read = await askClosedChat(`/api/watch/chats/${encodeURIComponent(id)}`, id, services);
      return read === undefined ? undefined : (JSON.parse(read) as { messages: WatchMessage[] }).messages;
    },
    busy: (id) => services.conversations.isBusy(id),
    send: async (id, text) => {
      services.conversations.touch(id);
      await services.conversations.send(id, text, { web: false });
      services.notifier.messageFromPhone(id);
    },
    stop: async (id) => {
      if (!(await services.conversations.open(id))) return false;
      services.conversations.stop(id);
      return true;
    },
  });
  await guestRoutes(app, services);
  await homeNetRoutes(app, services);

  // Every area's routes, in their order (after the key check for remote access, above).
  await registerRoutes(app, services, { paths, library, apiKeys, chatTimers, canvases, telegram, travel, background });

  if (options.webDir && existsSync(options.webDir)) {
    await app.register(fastifyStatic, {
      root: options.webDir,
      // Our own cache headers (setHeaders) instead of the library's.
      cacheControl: false,
      // The build puts a maximum-brotli copy next to the first paint's files (apps/web/vite.config.ts).
      preCompressed: true,
      // (@fastify/static 10 passes the reply here.)
      setHeaders: (reply: { header(name: string, value: string): unknown }, path: string) => {
        if (path.endsWith(".html")) {
          reply.header("content-security-policy", WEB_CSP);
          // After an update the page must load the new version's files (their names change), never a kept copy.
          reply.header("cache-control", "no-cache");
        } else if (/[\\/]assets[\\/]/.test(path)) reply.header("cache-control", "public, max-age=31536000, immutable");
      },
    });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith("/api/") || req.url.startsWith("/v1/")
        ? reply.code(404).send({ error: "Not found" })
        // A missing code, style or image file is a 404, never the page's HTML: after an update an old page asks for
        // files that are gone, and an HTML answer to a script is an unreadable MIME error (and could be kept as the file).
        : /\.(?:m?js|css|map|png|jpe?g|svg|webp|woff2?|json)(?:\?|$)/i.test(req.url) && req.url.startsWith("/assets/")
        ? reply.code(404).send({ error: "Not found" })
        : reply.header("content-security-policy", WEB_CSP).header("cache-control", "no-cache").sendFile("index.html"),
    );
  }

  // Bring this computer's library up to date with Google Drive, in the background.
  if (google.connected) void driveSync.syncNow().catch(() => undefined);
  if (onedrive.connected) void onedriveSync.syncNow().catch(() => undefined);
  // Find the user's other computers (same Google account) and keep their connections in step.
  devices.start();

  // Protect the graphics card, close left-over engines, and bring back the last model (server/start-engines.ts).
  startEngines({ app, services, guard, engine, comfy, config, faults, registry, afterTerminate, games: gameWatch });
  // Unfinished downloads come back after the app was closed and opened (downloads.json; running ones start again from
  // their .part files, paused ones wait for Resume). A Hugging Face download gets the current token, never one from the file.
  downloads.headersFor = (req) => (req.hub && config.huggingFaceToken ? { authorization: `Bearer ${config.huggingFaceToken}` } : undefined);
  // With `kesherd.enabled` on, kesherd holds this list and the app is its client (docs/KESHERD.md, "The download list").
  downloads.useKesherd({ options: () => kesherdStore(), dataDir: paths.root, token: () => config.huggingFaceToken, modelsOwned: () => config.kesherd.owners?.models === "kesherd" });
  void downloads.restore(join(paths.root, "downloads.json")).catch(() => 0);
  app.addHook("onClose", async () => downloads.flush());

  let linkWatch: LinkWatch | undefined;
  let linkBeacon: LinkBeaconPoster | undefined;
  return {
    app,
    services,
    async listen() {
      const host = features.remote && config.remote.enabled ? "0.0.0.0" : "127.0.0.1";
      await app.listen({ port: config.port, host });
      // After an update: the self-check within 3 minutes, and the rollback when it fails (update-guard.ts).
      if (!options.worker) void services.updateGuard?.onStart().catch((err: Error) => console.warn(`[update-guard] ${err.message}`));
      // The game origin: bound like the main server, on the next port (or a free one); shown in Settings › Phone.
      if (!options.worker) await webBuilds.listen(host, config.port + 1).catch((err: Error) => console.warn(`[games] web build server: ${err.message}`));
      // Kesher Cloud: a paired PC that was on connects again when the app starts (before 0.6.402 it waited for the
      // On switch, so the hub page showed it Off). The main app only, never a worker.
      helloAgain = hub;
      if (!options.worker && features.remote) void tailscaleWatch.start().catch((err: Error) => console.warn(`[tailscale] ${err.message}`));
      if (!options.worker) hub.start();
      if (!options.worker) setTimeout(() => void services.externalAgents?.catchUp().catch(() => undefined), 20_000).unref();
      if (!options.worker) services.tasksSync?.start();
      // Helpers a restart stopped continue (and the ended ones show again); the main app only, never a worker.
      // Then the "Continue what was running" card reads the record of the last close (it lists those helpers too).
      if (!options.worker)
        void services.conversations.helpers
          .resumeSaved()
          .catch((err: Error) => console.warn(`[helpers] ${err.message}`))
          .then(() => services.resume?.start())
          .catch((err: Error) => console.warn(`[resume] ${err.message}`));
      if (config.remote.anywhere) {
        services.tunnel.start(config.port).catch((err: Error) => console.warn(`[tunnel] ${err.message}`));
      }
      // A new "anywhere" address: the link goes to the user's Telegram bot and phone, so the phone is never left with an
      // old one (link-watch.ts). The main app only.
      if (!options.worker && features.remote) {
        linkWatch = new LinkWatch(join(paths.root, "anywhere-link.json"), () => (config.remote.anywhere ? services.tunnel.status().url : undefined), async (link, address) => {
          await services.notifier.send({ title: fromEn("קישור חדש למחשב שלך", "A new link to your computer"), body: fromEn(`כתובת האינטרנט של KesherAI במחשב הזה השתנתה ל-${address}. הקישור המלא (עם מפתח הגישה) נשלח לבוט הטלגרם שלך; או פתחו את האפליקציה והתחברו בכתובת החדשה.`, `The internet address of KesherAI on this computer changed to ${address}. The full link (with the access key) was sent to your Telegram bot; or open the app and connect with the new address.`), tags: ["link"], priority: 4 }, true).catch(() => undefined);
          await telegram.broadcast(`🔗 KesherAI: the link to your computer changed. Open this on the phone to connect again (it holds the access key; keep it private):\n${link}`).catch(() => undefined);
        }, () => config.remote.token ?? "");
        void linkWatch.start();
        linkBeacon = new LinkBeaconPoster(
          () => (config.remote.anywhere && config.remote.linkBeacon ? services.tunnel.status().url : undefined),
          async () => [...config.remote.devices.filter((d) => !d.scope).map((d) => d.hash), ...(config.remote.token ? [await beaconSecret(config.remote.token)] : [])],
          () => hostname(),
          // The paired hub first (Roee 12.12 "hub route"); ntfy.sh only without a hub, or when the hub refuses.
          beaconPost(() => services.hub),
        );
        linkBeacon.start();
      }
      return `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${config.port}`;
    },
    async close() {
      linkWatch?.stop();
      linkBeacon?.stop();
      // A restart (from the phone, or to install an update) keeps the tunnel, so its address stays the same.
      if (services.restarting) services.tunnel.detach();
      else services.tunnel.stop();
      stopSpawnStats?.();
      stopLoopLag?.();
      services.externalAgents?.close();
      await webBuilds.close();
      mcp.close();
      devices.close();
      journal.close();
      knowledge.close();
      notifier.close();
      phonePush.close();
      telegram.stop();
      void background.stopAll();
      hub.stop();
      void comfy.stop();
      services.f5Hebrew.stop();
      routines.close();
      void semantic?.stop();
      // What is running now goes into the record first (a chat's tool, the inbox run, a sync), while it can still be seen.
      await services.resume?.save(services.restarting ? "restart" : "shutdown").catch(() => undefined);
      await services.conversations.closeAll();
      await app.close();
      await engine.stop();
      plugins.stopWatching();
      await plugins.deactivateAll();
    },
  };
}
