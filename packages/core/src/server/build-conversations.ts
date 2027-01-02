/**
 * The conversation manager and everything a chat can reach (docs/ARCHITECTURE_REVIEW.md B4): the providers, the
 * library, tools from every part (browser, Google, knowledge, speech, Unity, Unreal, ComfyUI flows, the canvas,
 * timers, memory), and what a chat reports back (notifications, Telegram). Built once by createKesherServer from the
 * services made before it; the body is the same as when it stood in server.ts.
 */
import type { EngineCards } from "../hosted-cards.js";
import { sessionHostSwitch } from "../session-host-switch.js";
import { flowRunKind, localRuns } from "../local-runs.js";
import type { FreeCloudPool } from "../free-cloud.js";
import { shotSaver, withShotAssets } from "../shot-store.js";
import { aboutUserNote } from "../user-profile.js";
import { engineAsk } from "../tool-router.js";
import { ConversationManager } from "../conversations.js";
import { browserTools } from "../browser-bridge.js";
import { visionServiceOf } from "../vision-service.js";
import { fabTools } from "../fab-tools.js";
import { canvasTools } from "../canvas.js";
import { deckStoreFor, deckTools } from "../decks.js";
import { docStoreFor, docTools } from "../docs.js";
import { docxRoots, docxTools } from "../docx-service.js";
import { versionNumber } from "../versions.js";
import { sheetStoreFor, sheetTools } from "../sheets.js";
import { rollTools } from "../roll-tools.js";
import { rollMidiTools } from "../roll-midi-tool.js";
import { soundAutomateTools } from "../sound-automate-tool.js";
import { soundMasterTools } from "../sound-master-tool.js";
import { soundAlignTools } from "../sound-align-tool.js";
import { soundEffectTools } from "../sound-effect-tool.js";
import { timerTools } from "../chat-timers.js";
import type { BackgroundCommands } from "../background-commands.js";
import { scheduleTools } from "../chat-schedule.js";
import { startCheckpointTidy } from "../checkpoint-tidy.js";
import { Checkpoints } from "../checkpoints.js";
import { resolveCheckpointsDir } from "../data-drive.js";
import { flowState, folderNames, readyFlows, setupFlow, withCheckpoints } from "../comfy-flows.js";
import { redact } from "../fault-log.js";
import { ensureFfmpeg, findFfmpeg } from "../ffmpeg.js";
import { videoEditTools } from "../video-edit-tools.js";
import { mediaRangeTools } from "../media-range.js";
import { ffmpegRunner } from "../media-prep.js";
import { googleTools } from "../google-tools.js";
import { knowledgeTools } from "../knowledge.js";
import { appUri, mcpResultText } from "../mcp.js";
import { memoryTools } from "../memory-tools.js";
import { buildTravel, socialVideoReader, travelTools } from "../travel/index.js";
import { pastChatTools } from "../past-chat-tools.js";
import { setAppearance } from "../routes/parts.js";
import { queueUnityMoves, unitySceneOf, unityScenes } from "../routes/unity-scene.js";
import { ensureImageModel, ensureVideoModel } from "../sdcpp.js";
import { readMedia, speechTools } from "../speech-tools.js";
import { planGpus } from "../gpus.js";
import { modelSize, nvidiaGpus } from "./build-engines.js";
import { SideEngine, sideEngineOf, smallerBeside, translatorModelId } from "../side-engine.js";
import { distillAsk, llamaOnDemand } from "../distill-model.js";
import { parkChatFor, vramShort } from "../slot-park.js";
import { type AgentTool } from "@kesher/agent";
import { ComfyUIProvider } from "@kesher/providers";
import { cleanAppearance, type JobProgress } from "@kesher/shared";
import { existsSync, statSync } from "node:fs";
import { readFile as readFileFs, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AssetStore } from "../assets.js";
import type { PdfRenderer } from "../doc-export.js";
import type { HelperEngine } from "../chat-helpers.js";
import type { BrowserBridge } from "../browser-bridge.js";
import type { CanvasStore } from "../canvas.js";
import type { ChatTimers } from "../chat-timers.js";
import type { Coach } from "../coach.js";
import type { ComfyManager } from "../comfy-manager.js";
import type { ComputerControl } from "../computer.js";
import type { DataPaths, KesherConfig } from "../config.js";
import type { FaultLog } from "../fault-log.js";
import type { GoogleDrive } from "../google.js";
import type { GpuGuard } from "../gpu-guard.js";
import type { Knowledge } from "../knowledge.js";
import type { Library } from "../library.js";
import type { LlamaEngine } from "../llamacpp.js";
import type { McpManager } from "../mcp.js";
import type { MemoryStore } from "../memory-store.js";
import type { Notifier } from "../notify.js";
import type { Personas } from "../personas.js";
import type { PluginHost } from "../plugins.js";
import type { ProjectFacts } from "../project-facts.js";
import type { SdEngine } from "../sdcpp.js";
import type { Translator } from "../translate.js";
import type { SkillStore } from "../skill-store.js";
import type { TaskBoard } from "../task-board.js";
import type { TelegramBridge } from "../telegram.js";
import type { Tor } from "../tor.js";
import type { UnityCli } from "../unity-cli.js";
import type { UnrealBridge } from "../unreal-bridge.js";
import type { Updater } from "../updates.js";
import type { WhisperEngine } from "../whisper.js";
import type { DownloadManager } from "@kesher/downloads";
import type { ProviderRegistry } from "@kesher/providers";
import { reportClaudeError } from "../cooldown-handoff.js";
import { bi } from "../ui-lang.js";


/** A file's size in bytes, or undefined when it cannot be read (model size per turn compares model files). */
const fileSize = (path: string): number | undefined => {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
};

/** The services the conversation manager is built from (all made earlier in createKesherServer). */
export interface ConversationParts {
  freeCloud?: FreeCloudPool;
  taskBoard: TaskBoard;
  registry: ProviderRegistry;
  library: Library;
  /** Search by meaning for past chats (the embeddings model), when one is set. */
  embedder?: () => import("../knowledge.js").Embedder | undefined;
  assets: AssetStore;
  /** The desktop app's PDF printer (ServerOptions.renderPdf), for the document tool's export. */
  renderPdf?: PdfRenderer;
  /** The laptop guard for pictures, video and music (heavy-route.ts, CH-15). */
  heavyRoute?: import("../heavy-route.js").HeavyRouteDeps;
  plugins: PluginHost;
  config: KesherConfig;
  paths: DataPaths;
  personas: Personas;
  skills: SkillStore;
  projectFacts: ProjectFacts;
  engine: LlamaEngine;
  browser: BrowserBridge;
  tor: Tor;
  faults: FaultLog;
  /** The desktop app's own kesherd (ServerOptions.kesherd). */
  kesherd?: import("../kesherd-probe.js").KesherdLink;
  updater: Updater;
  guard: GpuGuard;
  sd: SdEngine;
  notifier: Notifier;
  telegram: TelegramBridge;
  downloads: DownloadManager;
  computer: ComputerControl;
  google: GoogleDrive;
  knowledge: Knowledge;
  whisper: WhisperEngine;
  mcp: McpManager;
  unityCli: UnityCli;
  unrealBridge: UnrealBridge;
  gameCheckpoints: import("../game-checkpoints.js").GameCheckpoints;
  godot: import("../godot-bridge.js").GodotBridge;
  comfy: ComfyManager;
  coach: Coach;
  memory: MemoryStore;
  canvases: CanvasStore;
  chatTimers: ChatTimers;
  background: BackgroundCommands;
  /** Travel search and price watches (travel/). */
  travel: ReturnType<typeof buildTravel>;
  /** The Gemini research reader's chat tools (gemini-reader.ts). */
  readerTools?: () => AgentTool[];
  /** The provider usage tool (provider-usage-tool.ts). */
  usageTools?: () => AgentTool[];
  /** Quick answers and task model tools in chat. */
  quickChatTools?: (code?: () => import("../quick-ask.js").AskCode | undefined) => AgentTool[];
  /** The disk tools (disk-tools.ts), read only. */
  diskTools?: () => AgentTool[];
  /** kesherd holds the chat turns (hosted-turns.ts). */
  turnsAway?: (id: string, text: string, later: () => Promise<unknown>) => Promise<boolean>;
  engineCards?: EngineCards;
  /** The worker's link to the main app (a window-less KesherAI that runs self-work), if this is the worker. */
  worker: { mainUrl: string; mainRoot: string; version: string } | undefined;
  /** The main app's context share, as the worker last read it. */
  mainSlot: () => number | undefined;
  /** The engine as helpers need it (absent in a self-work worker). */
  helperEngine?: HelperEngine;
  /** KesherAI's translator (translate.ts): English prompts for image, video and music models. */
  translator?: Translator;
  /** Saves the settings. */
  persist: () => Promise<void>;
  /** True while a game runs on this PC (game-signal.ts), read on each light job. */
  gameRunning?: () => boolean | Promise<boolean>;
}

/**
 * @param p - The services.
 * @returns The conversation manager.
 */
export function buildConversations(p: ConversationParts): ConversationManager {
  const { renderPdf, taskBoard, registry, library, assets, plugins, config, paths, personas, skills, projectFacts, engine, browser, tor, faults, updater, guard, sd, notifier, telegram, downloads, computer, google, knowledge, whisper, mcp, unityCli, unrealBridge, gameCheckpoints, godot, comfy, coach, memory, canvases, chatTimers, background, travel, worker, mainSlot, persist, helperEngine, translator } = p;
  /** Starts ComfyUI when nothing answers at its address. */
  const comfyUp = async () => {
    if (!registry.permitted("comfyui")) throw new Error("ComfyUI is turned off by business mode.");
    if (comfy.status().running) return;
    const up = await fetch(`${comfy.status().url}/system_stats`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
    if (!up) await comfy.start();
  };
  /** The files ComfyUI lists in one of its model folders. */
  const comfyList = (folder: string) => fetch(`${comfy.status().url}/models/${folder}`).then((r) => (r.ok ? (r.json() as Promise<string[]>) : []), () => [] as string[]);
  /**
   * Runs a ComfyUI graph as a VRAM-heavy job (the ready flows and KesherAI's own graphs): ComfyUI started when needed,
   * the chat model parked, the GPU guard held, and the card freed after. While it runs it is a local run
   * (local-runs.ts; `flowId` gives its kind: music, video, 3D, else a picture), so an update waits for it.
   */
  const runComfyGraph = async (
    build: (upload: (data: Uint8Array, name: string, subfolder?: string) => Promise<string>, list: (folder: string) => Promise<string[]>) => Promise<Record<string, { class_type: string; inputs: Record<string, unknown> }>>,
    signal: AbortSignal,
    onProgress?: (p: JobProgress) => void,
    flowId?: string,
  ) => localRuns.track(flowRunKind(flowId), flowId ?? "comfyui", async () => {
    await comfyUp();
    const provider = new ComfyUIProvider({ id: "comfyui-flows", type: "comfyui", name: "ComfyUI", baseUrl: comfy.status().url, location: "local" });
    const graph = await build((data, name, subfolder) => provider.uploadImage(data, name, subfolder), comfyList);
    // A VRAM-heavy job: the chat model steps aside with its cache saved to disk (slot-park.ts).
    await parkChatFor({ running: () => engine.status().running, busy: () => guard.status().running > 0, short: () => vramShort(guard.status().cards), park: async () => (await engine.parkAllSlots()) > 0, stop: (why) => engine.stop(why) });
    await guard.before("comfyui", signal);
    try {
      return await provider.runFlow(graph, signal, undefined, onProgress);
    } finally {
      guard.after("comfyui");
      // A chat model is loaded too: ComfyUI gives the card back at once (found on the PC: after a song, both
      // shared 24 GB and the chat model answered in minutes, not seconds). The next song loads what it needs.
      if (engine.status().running) void fetch(`${comfy.status().url}/free`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    }
  });
  // Coding-session checkpoints: one shared store per project folder, kept 7 days / 5 GB by default (Settings), none taken
  // below 20 GB free. The owner is told once when they stop for lack of space.
  const checkpoints = new Checkpoints(resolveCheckpointsDir(paths.root), {
    retentionDays: () => config.checkpoints.retentionDays,
    maxBytes: () => config.checkpoints.maxGb * 1024 ** 3,
    // KESHER_CHECKPOINTS_MIN_FREE_GB: for tests and small drives (default 20).
    minFreeBytes: Number(process.env.KESHER_CHECKPOINTS_MIN_FREE_GB ?? 20) * 1024 ** 3,
    onLowSpace: () => void notifier.send({ title: "KesherAI", body: bi("הכונן כמעט מלא (פחות מ-20GB פנויים): שמירת נקודות שחזור לצ'אטים של קוד מושהית עד שיתפנה מקום.", "The drive is almost full (under 20 GB free): coding checkpoints are paused until there is space."), phone: true, tags: ["warning"] }).then(() => undefined, () => undefined),
  });
  // The retention rules apply daily, not right after a start and not while the task inbox is paused (checkpoint-tidy.ts).
  startCheckpointTidy({
    stamp: join(paths.root, "checkpoints-tidy.txt"),
    settings: () => config.taskInbox,
    cleanup: (repack) => checkpoints.cleanup(() => library.listConversations().map((c) => c.id), repack),
  });
  // The gate's model call, for the link reader when the gate itself calls it (the manager gets its gate later).
  const manager: ConversationManager = new ConversationManager({
    ...(p.freeCloud ? { freeCloud: p.freeCloud } : {}),
    board: taskBoard,
    ...(p.turnsAway ? { turnsAway: p.turnsAway } : {}),
    ...(p.engineCards ? { engineCards: p.engineCards } : {}),
    registry,
    library,
    assets,
    plugins,
    config,
    outputsDir: join(paths.root, "outputs"),
    modelListFile: join(paths.root, "last-model-list.json"),
    checkpoints,
    undoDir: join(paths.root, "undo"),
    personas,
    skills,
    projectFacts,
    // A self-work worker uses the main app's engine (main/llamacpp/…): its share comes from there.
    engineSlotTokens: () => (worker ? mainSlot() : engine.slotContext()),
    // Routing by meaning: a tiny call to the model the engine has loaded (never in a self-work worker: not its engine),
    // only when that call has a slot of its own: in the chat's slot it threw the chat's prompt cache away every message.
    routeAsk: () => (worker ? undefined : engineAsk({ baseUrl: () => engine.baseUrl, apiKey: engine.apiKey, ready: () => engine.status().running && !!engine.status().modelPath, slots: () => engine.slots(), parallelChats: () => engine.parallelChats(), ownSlotOnly: true })),
    // "Auto": the router's tiny call goes to the small model beside the main one when one is loaded.
    besideAsk: () => (worker ? undefined : sideEngineOf(registry, () => new SideEngine({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), args: config.engines.llamaServerArgs, gpuPlan: async (modelPath) => planGpus(await nvidiaGpus(), config.engines.gpus, await modelSize(modelPath)), registry })).asker()),
    saveConfig: () => persist(),
    ...(helperEngine ? { helperEngine } : {}),
    ...(translator ? { translator } : {}),
    browserPane: () => browser.status().pane,
    controlLog: browser.decisions,
    saveImage: async (data: Buffer, mimeType: string) => (await assets.save(data, mimeType)).id,
    // "+" → a recording or a video: its speech as text and a few frames, before the model answers.
    ...(config.parts.voice === false ? {} : { readMedia: (path: string) => readMedia({ whisper, speech: () => config.speech, providers: () => config.providers, ffmpeg: () => ensureFfmpeg({ dir: paths.engines, downloads }) }, path) }),
    // Model size per turn: a small model the user loaded beside the main one answers simple messages.
    smallModel: () => smallerBeside(sideEngineOf(registry, () => new SideEngine({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), args: config.engines.llamaServerArgs, gpuPlan: async (modelPath) => planGpus(await nvidiaGpus(), config.engines.gpus, await modelSize(modelPath)), registry })).status(), engine.status().modelPath, fileSize),
    // The translator, when it is a GGUF file (Settings → Chats → Model team): loaded beside the main model.
    translatorModel: (pick: string) => translatorModelId(sideEngineOf(registry, () => new SideEngine({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), args: config.engines.llamaServerArgs, gpuPlan: async (modelPath) => planGpus(await nvidiaGpus(), config.engines.gpus, await modelSize(modelPath)), registry })), pick),
    // The distill layer's small model (agent distill.ts; Settings → Chats → Model team): a chosen GGUF file loaded
    // only for the call, else the model already beside the main one. Not in a self-work worker (not its engine).
    ...(p.gameRunning ? { gameRunning: p.gameRunning } : {}),
    ...(p.kesherd ? { kesherd: p.kesherd } : {}),
    // Who owns the open chats, settled here for the whole run (`kesherd.sessions`, off unless set).
    ...sessionHostSwitch({ config, dataDir: paths.root, worker: !!worker, ...(p.kesherd ? { link: p.kesherd } : {}) }),
    ...(worker ? {} : { distillAsk: distillAsk({ file: () => config.distill?.model, beside: () => sideEngineOf(registry, () => new SideEngine({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), args: config.engines.llamaServerArgs, gpuPlan: async (modelPath) => planGpus(await nvidiaGpus(), config.engines.gpus, await modelSize(modelPath)), registry })).endpoint(), engine: () => llamaOnDemand({ dir: paths.engines, binary: () => engine.status().binaryPath, ...(config.engines.llamaVersion ? { version: config.engines.llamaVersion } : {}), args: config.engines.llamaServerArgs }) }) }),
    tor,
    faults,
    doctorState: async () => {
      const [listing, upd, torSt] = await Promise.all([registry.listAllModels().catch((e: Error) => ({ models: [], errors: [{ providerId: "all", message: e.message }] })), updater.version().catch(() => undefined), tor.status()]);
      const g = guard.status();
      return {
        version: upd?.version,
        platform: `${process.platform} ${process.arch}`,
        activeModels: config.activeModels,
        models: listing.models.length,
        providersNotAnswering: listing.errors,
        guard: { paused: g.paused, cooling: g.cooling, systemHold: g.systemHold, waiting: g.waiting, running: g.running, cards: g.cards.map((c) => `${c.name} ${c.temp}°C ${Math.round(c.memUsed / 2 ** 30)}/${Math.round(c.memTotal / 2 ** 30)} GB`), ramPercent: g.system.ramTotal ? Math.round((g.system.ramUsed / g.system.ramTotal) * 100) : undefined },
        tor: { installed: torSt.installed, running: torSt.running, ...(torSt.job ? { job: torSt.job } : {}) },
        // The image engine's last run (its command and the end of its output), for failed pictures.
        imageEngineLastRun: await readFileFs(sd.logFile, "utf8").then((t: string) => redact(t.split("\n").slice(-30).join("\n").slice(-1900)), () => undefined),
      };
    },
    onEvent: (convId, e, title, lastAnswer) => {
      notifier.onConversationEvent(convId, title, e, lastAnswer);
      telegram.onConversationEvent(convId, e);
      // A Claude chat that hit its usage limit: the local model may carry "local ok" tasks meanwhile.
      if (e.type === "status" && e.status === "error" && e.message) reportClaudeError(library.summary(convId)?.modelId, e.message);
    },
    ensureImageModel: () => ensureImageModel({ sd, downloads, config, modelsDir: () => paths.models, save: persist }),
    // Parts the user turned off (Settings → Parts) give no tools.
    computerTools: (id) => (config.parts.watch === false ? [] : withShotAssets(computer.tools(id), shotSaver(async (data, mimeType) => (await assets.save(data, mimeType)).id))),
    mcpTools: () => [
      ...googleTools(google),
      ...(config.parts.knowledge === false ? [] : knowledgeTools(knowledge)),
      ...(config.parts.browser === false ? [] : browserTools(browser, shotSaver(async (data, mimeType) => (await assets.save(data, mimeType)).id), { ffmpeg: () => findFfmpeg(paths.engines), vision: () => visionServiceOf(config) })),
      ...(config.parts.browser === false || !browser.status().pane ? [] : fabTools(browser)),
      ...videoEditTools({ ffmpeg: () => ensureFfmpeg({ dir: paths.engines, downloads }) }),
      ...mediaRangeTools({ runner: async () => ffmpegRunner(await ensureFfmpeg({ dir: paths.engines, downloads })), assets }),
      ...(config.parts.voice === false ? [] : speechTools({ whisper, get kesherdVoice() { return whisper.kesherd; }, speech: () => config.speech, providers: () => config.providers, ffmpeg: () => ensureFfmpeg({ dir: paths.engines, downloads }) })),
      ...(() => {
                const mcpAll = mcp.tools();
                const byServer = new Map<string, number>();
                for (const t of mcpAll) byServer.set(t.server.id, (byServer.get(t.server.id) ?? 0) + 1);
                return mcpAll.map(({ server, tool, spec }): AgentTool => {
                  const defer = (byServer.get(server.id) ?? 0) >= 10;
                  const fullSpec: typeof spec = defer ? { ...spec, defer_loading: true } : spec;
                  return {
                    spec: fullSpec,
                    // Tools that only read run without asking; the rest ask, like any command.
                    risk: tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint ? ("read" as const) : ("exec" as const),
                    preview: async (input) => `${server.name} → ${tool.annotations?.title ?? tool.name}\n${JSON.stringify(input, null, 2)}`,
                    run: async (input, ctx) => {
                      // Needs a sign-in (or more access): waits for the card in the chat, then runs again by itself.
                      const r = await mcp.callAfterSignIn(server.id, tool.name, input, ctx.signal);
                      const { text, images } = mcpResultText(r);
                      if (r.isError) throw new Error(text);
                      // An MCP App: its view shows under the result, given the input and the result (kept small in the chat).
                      const uri = appUri(tool);
                      const raw = uri ? JSON.stringify({ content: r.content ?? [], structuredContent: r.structuredContent }) : "";
                      const app = uri && raw.length < 512 * 1024 ? { server: server.id, uri, input, result: JSON.parse(raw) as unknown } : undefined;
                      // Large outputs (>50K chars) spill to disk so the model sees only a reference.
                      let output = text;
                      if (output.length > 50_000 && ctx.workspace) {
                        try {
                          const dir = join(ctx.workspace, ".kesher", "mcp-outputs");
                          await mkdir(dir, { recursive: true });
                          const file = join(dir, `${server.id}_${tool.name}_${Date.now()}.txt`);
                          await writeFile(file, output, "utf8");
                          output = `[Output saved to ${file} (${output.length} chars)]`;
                        } catch {
                          // Spill failed: keep the original text (truncate will handle it downstream).
                        }
                      }
                      return { output, ...(images.length ? { images } : {}), ...(app ? { app } : {}) };
                    },
                  };
                });
              })(),
    ],
    // change_look: the chat changes how the app looks (the same as Settings → Appearance).
    unity: unityCli,
    unreal: unrealBridge,
    gameCheckpoints,
    unityScenes: { readUnity: (project, scene) => unitySceneOf(project, scene), unityScenes: (project) => unityScenes(project), queueUnity: (project, scene, moves) => queueUnityMoves(project, scene, moves) },
    godot,
    look: {
      get: () => cleanAppearance(config.appearance),
      set: async (next) => {
        setAppearance({ config }, next);
        await persist();
      },
      undo: async () => {
        const prev = config.appearanceHistory.pop();
        if (prev === undefined) return false;
        config.appearance = prev;
        await persist();
        return true;
      },
    },
    // Music and 3D from the chat: the ready-made ComfyUI flows (comfy-flows.ts).
    flows: {
      state: (id: string) => {
        const flow = readyFlows().find((f) => f.id === id);
        if (!flow) throw new Error(`No flow ${id}`);
        return { ...flowState(flow, paths.models, downloads), installed: comfy.status().installed, allowed: registry.permitted("comfyui") };
      },
      setup: async (id: string) => {
        const flow = readyFlows().find((f) => f.id === id)!;
        await setupFlow(flow, paths.models, downloads);
      },
      run: async (id: string, edit: (flow: Record<string, { class_type: string; inputs: Record<string, unknown> }>, upload: (data: Uint8Array, name: string, subfolder?: string) => Promise<string>) => Promise<void> | void, signal: AbortSignal, onProgress?: (p: JobProgress) => void) => {
        const flow = readyFlows().find((f) => f.id === id)!;
        return runComfyGraph(async (upload, list) => {
          const graph = withCheckpoints(flow, await list("checkpoints"), await folderNames(flow, list));
          await edit(graph, upload);
          return graph;
        }, signal, onProgress, id);
      },
    },
    // Graphs KesherAI builds itself (pbr-flow.ts): the tileable PBR texture and its seam fix.
    comfyGraph: {
      state: () => ({ installed: comfy.status().installed, allowed: registry.permitted("comfyui") }),
      nodes: async (signal: AbortSignal) => {
        await comfyUp();
        const info = await fetch(`${comfy.status().url}/object_info`, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) }).then((r) => (r.ok ? (r.json() as Promise<Record<string, unknown>>) : {}));
        return new Set(Object.keys(info));
      },
      checkpoints: () => comfyList("checkpoints"),
      run: (build, signal, onProgress) => runComfyGraph(async (upload) => build((data, name) => upload(data, name)), signal, onProgress),
    },
    ...(p.heavyRoute ? { heavyRoute: p.heavyRoute } : {}),
    video: {
      // A video model from a connection (ComfyUI's Wan) when that is the active one, else the built-in engine.
      ensure: async () => {
        const active = config.activeModels.video;
        if (active && !existsSync(active)) {
          try {
            if (registry.resolve(active).provider.generateVideo) return { path: active };
          } catch {
            // that connection is gone: fall back to the built-in engine
          }
        }
        return ensureVideoModel({ sd, downloads, config, modelsDir: () => paths.models, save: persist });
      },
      generate: async (path, req, signal, onProgress) => {
        if (!existsSync(path)) {
          const target = registry.resolve(path);
          const [file] = (await target.provider.generateVideo?.({ providerModelId: target.providerModelId, ...req, ...(onProgress ? { onProgress } : {}) }, signal)) ?? [];
          if (!file) throw new Error("The video model made no video.");
          return file;
        }
        // The built-in engine: the chat reads its progress with GET /api/engines/image/progress.
        return sd.generateVideo(path, req, signal);
      },
    },
    aboutUser: () => aboutUserNote(config.user),
    userNotes: async () => (config.coach?.learn === false ? [] : (await coach.profile()).notes),
    memoryTools: (convId) => memoryTools(memory, () => (convId ? library.summary(convId) : undefined)),
    // Past chats: the embeddings role of the CPU pool, when set, ranks by meaning; otherwise keywords.
    pastChatTools: (convId) => pastChatTools({ library, ...(p.embedder ? { embedder: p.embedder } : {}) }, () => (convId ? library.summary(convId) : undefined)),
    // Travel search and price watches (travel/): offered when the message is about flights, hotels or a trip.
    // The link reader asks the loaded model for places, dates and prices (not in a self-work worker; none loaded: the text only).
    travelTools: () => travelTools({ ...travel, video: socialVideoReader({ engines: paths.engines, downloads, whisper, speech: () => config.speech, providers: () => config.providers }), gateAsk: () => manager.gate?.askModel(true), ask: () => (worker ? undefined : engineAsk({ baseUrl: () => engine.baseUrl, apiKey: engine.apiKey, ready: () => engine.status().running && !!engine.status().modelPath, slots: () => engine.slots(), parallelChats: () => engine.parallelChats(), maxTokens: 1500 })) }),
    ...(p.readerTools ? { readerTools: p.readerTools } : {}),
    ...(p.usageTools ? { usageTools: p.usageTools } : {}),
    ...(p.quickChatTools ? { quickChatTools: p.quickChatTools } : {}),
    ...(p.diskTools ? { diskTools: p.diskTools } : {}),
    // None in an incognito chat: a timer is written to disk (scan 65).
    // The chat's canvas and its slide deck (design DeckEditor): none in an incognito chat.
    canvasTools: (convId) => (library.summary(convId)?.incognito ? [] : [...canvasTools(canvases, convId, () => library.summary(convId)?.title ?? ""), ...deckTools(deckStoreFor(join(paths.root, "decks")), convId, () => library.summary(convId)?.title ?? ""), ...docTools(docStoreFor(join(paths.root, "docs")), convId, () => library.summary(convId)?.title ?? "", { assets, ...(renderPdf ? { renderPdf } : {}) }), ...sheetTools(sheetStoreFor(join(paths.root, "sheets")), convId, () => library.summary(convId)?.title ?? ""), ...rollTools(join(paths.root, "plugin-data")), ...rollMidiTools(plugins, join(paths.root, "plugin-data")), ...soundAutomateTools(plugins), ...soundMasterTools(plugins), ...soundAlignTools(plugins), ...soundEffectTools(plugins), ...docxTools({ docs: docStoreFor(join(paths.root, "docs")), assets, roots: docxRoots })]),
    // A deep research's report: a new document of the chat (none in an incognito chat).
    writeReport: async (convId, title, body) => {
      if (library.summary(convId)?.incognito) return undefined;
      const store = docStoreFor(join(paths.root, "docs"));
      const d = await store.create({ title, convId });
      const saved = await store.update(d.id, (x) => {
        x.body = body;
      }, true);
      return { id: saved.id, ver: versionNumber(saved) };
    },
    background: { tools: (convId) => background.tools(convId), wrap: (convId, tool) => background.wrap(convId, tool), forget: (convId) => background.forget(convId), list: (convId) => background.list(convId) },
    timerTools: (convId) => (library.summary(convId)?.incognito ? [] : [...timerTools(chatTimers, convId, (title, body) => notifier.send({ title, body, phone: true, category: "reminders", path: `#/c/${convId}`, tags: ["bell"] }).then(() => undefined)), ...scheduleTools(chatTimers, convId)]),
    memory,
  });
  return manager;
}
