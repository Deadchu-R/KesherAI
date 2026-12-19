/**
 * What runs once the server is made (docs/ARCHITECTURE_REVIEW.md B8): the graphics card guard (holds local work while
 * the card is too hot or paused, unloads idle models), closing KesherAI's own engines left running by an update or a
 * crash, and bringing back the model loaded last time without delaying start-up.
 */
import { cpus } from "node:os";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { ProviderRegistry } from "@kesher/providers";
import type { ComfyManager } from "../comfy-manager.js";
import type { KesherConfig } from "../config.js";
import type { FaultLog } from "../fault-log.js";
import type { GpuGuard } from "../gpu-guard.js";
import type { LlamaEngine } from "../llamacpp.js";
import type { CpuRole } from "../cpu-pool.js";
import type { GameWatch } from "../game-watch.js";
import { GpuReader } from "../gpu-watch.js";
import { LightProfile, readFullscreen, resolveThresholds } from "../heavy-app.js";
import { sumByProgram, UsageTracker } from "../proc-usage.js";
import { GameSignal } from "../game-signal.js";
import { CPU_PROVIDER } from "./build-cpu-pool.js";
import { PlayStandby } from "../play-standby.js";
import { unityInPlay } from "../unity-play.js";
import { closeLeftOverEngines, parseGpuApps, processParent } from "../pc-fix.js";
import { loadModel } from "../routes/engine.js";
import { backgroundLoadVerdict, unloadAtDay } from "@kesher/shared";
import { userAsked } from "../user-asked.js";
import type { KesherServices } from "../services.js";
import { PriorityHold } from "../priority-hold.js";

/**
 * Starts the guard and the start-up load.
 *
 * @param p - The server (the guard stops with it), the services, the guard, the chat engine, ComfyUI, the settings,
 *   the fault log, the models, whether this start follows Terminate (then nothing is loaded until asked), and the one
 *   game watch the shared game signal holds (`services.gameSignal`, made with it in server.ts).
 */
export function startEngines(p: { app: FastifyInstance; services: KesherServices; guard: GpuGuard; engine: LlamaEngine; comfy: ComfyManager; config: KesherConfig; faults: FaultLog; registry: ProviderRegistry; afterTerminate: boolean; games: GameWatch }): void {
  const { app, services, guard, engine, comfy, config, faults, registry, afterTerminate, games } = p;
  // The automatic light profile: a heavy app (a game, a full-screen program) frees the card like a game in Play does.
  // One look every 10 s; the process list is the game watch's own (cached 30 s), the full-screen read is one PowerShell.
  // The graphics rule's reader: nvidia-smi (pmon), at most every 10 s, only while the light profile is on.
  const priority = new PriorityHold(() => guard.ownPids());
  const usageTracker = new UsageTracker(cpus().length);
  const gpuReader = new GpuReader({ names: () => games.programPids(), ownPids: () => guard.ownPids() });
  // "A game is running" (game-signal.ts): the light profile writes it, the guard, the watchdog, the CPU pool and the
  // inbox read it. Made in server.ts with the same game watch; one here only when it was not.
  const signal = (services.gameSignal ??= new GameSignal(Date.now, games));
  // While a game runs every local provider is refused except the small chat model on the processor (chat on CPU).
  guard.gameExempt = (id) => id === CPU_PROVIDER;
  const light = (services.lightProfile = new LightProfile({
    settings: () => config.lightProfile,
    signal,
    actions: {
      // Everything on the card goes, the run watchdog's loaned model too (Roee 07.12: it stayed resident during GTA).
      unloadGpu: async () => {
        await services.watchdogModel?.stop().catch(() => undefined);
        return guard.unloadLoaded();
      },
      gpuLoaded: () => guard.anyLoaded(),
      // The local run in progress is paused and put back (routes/self-work.ts), and goes on after the game.
      stopRuns: (on, apps) => services.pauseRunsForGame?.(on, apps) ?? Promise.resolve([]),
      // After the game only the main chat model comes back by itself; the others load when something asks.
      reloadGpu: (names) => guard.reloadNamed(names.filter((n) => n === "chat model")),
      // The full game mode: the CPU models off and no job on them; all new local work waits (media jobs, local tasks).
      stopCpu: async (on, keep) => (await services.cpuModels?.pool.setStopped(on, (keep ?? []) as CpuRole[])) ?? [],
      holdLocal: (on) => guard.holdForGame(on, signal.apps()),
      // ComfyUI and any model server still running yield the cores to the game; their own priority comes back after.
      lowPriority: (on) => void (on ? priority.lower() : priority.restore()),
    },
    look: async () => {
      const [g, fullscreen, gpu] = await Promise.all([games.running(), readFullscreen(config.lightProfile.fullscreenOff), config.lightProfile.enabled ? gpuReader.read() : []]);
      // The processor and memory rules read the process list the game watch just refreshed (no extra process).
      const t = resolveThresholds(config.lightProfile.thresholds);
      const sample = games.programSample();
      const usage = t.cpuOn || t.ramOn ? usageTracker.update(sumByProgram(sample.list), sample.at, t.cpuPct) : [];
      return { games: g, programs: games.programNames(), ...(fullscreen ? { fullscreen } : {}), ...(gpu.length ? { gpu } : {}), ...(usage.length ? { usage } : {}) };
    },
    log: (line) => app.log.info(line),
  }));
  light.start();
  // The processor's limits slow the CPU models down (half the threads) before they stop them.
  guard.onCpuStage = (stage) => services.cpuModels?.pool.setPressure(stage);
  app.addHook("onClose", async () => light.stop());
  // Protect the graphics card: hold local work while it is too hot or paused, unload idle models.
  /** The last model's load at start-up, while it runs. */
  let startLoad: Promise<unknown> | undefined;
  guard.add({
    name: "chat model",
    providers: ["llamacpp"],
    // While the start-up load is still going, a message waits for it instead of failing.
    loaded: () => engine.status().running && !startLoad,
    unload: async () => {
      await engine.stop("unused for a while (Settings → graphics card: unload after)");
      // Remembered, so a restart (an update) does not load it again into a card nobody is using.
      config.engines.lastUnloaded = true;
      await services.saveConfig().catch(() => undefined);
    },
    reload: async () => {
      if (startLoad) return void (await startLoad);
      const path = config.engines.lastModel;
      if (!path || !existsSync(path) || !engine.status().installed) return;
      // Which part asked, so the engine's line says it (Roee, 2026-11-18: "loaded again in the background" with nothing
      // of his running; it was a start-up routine's chat).
      const busy = Object.keys(services.conversations.activity());
      const titles = busy.map((id) => services.library.listConversations().find((c) => c.id === id)?.title).filter(Boolean).slice(0, 2);
      // No one's chat asked (a background job did): while a game runs it waits for the game to close instead of
      // taking the card (Roee, 27.11: the 27B model loaded itself as Slay the Spire 2 started). A chat the user opens
      // still loads it.
      if (!titles.length && config.guard.freeForPlay !== false) {
        const playing = await signal.playing();
        if (playing.length) {
          app.log.info(`chat model: not loaded for a background request while a game runs (${playing.slice(0, 2).join(", ")})`);
          throw new Error(`A game is running (${playing[0]}): the chat model loads after it closes.`);
        }
      }
      // By day the chat model loads only for the user (Roee 15.12, WORK_LIST 0a): a background job waits for the night.
      if (!titles.length && !userAsked()) {
        const day = backgroundLoadVerdict(Date.now(), { autonomousHours: config.taskInbox.autonomousHours, backgroundByDay: config.guard.backgroundByDay });
        if (!day.ok) {
          app.log.info(`chat model: not loaded for a background request by day (from ${callSites(new Error().stack)})`);
          throw new Error(day.en);
        }
      }
      // A background load says where it came from in the log (Roee 27.11: the 27B model loaded twice with no chat open
      // and nothing in the log said why): the first few of KesherAI's own call sites, no arguments or text.
      if (!titles.length) app.log.info(`chat model: loading for a background request from ${callSites(new Error().stack)}`);
      await loadModel(services, path, undefined, titles.length ? { kind: "chat", chats: titles as string[] } : { kind: "request" });
    },
    pids: () => (engine.pid ? [engine.pid] : []),
    // Load on demand: unloaded after its idle minutes (Settings → graphics card), 0 keeps it loaded.
    idleMinutes: () => config.guard.unloadAfterMinutes,
  });
  guard.add({
    name: "ComfyUI",
    providers: ["comfyui"],
    loaded: () => comfy.status().running,
    // Load on demand: a picture, video or music job starts ComfyUI when it is not running.
    reload: async () => {
      if (config.parts.nodes !== false && comfy.status().installed) await comfy.start();
    },
    // Frees ComfyUI's memory, then stops it (it starts again for the next job). Its own editor open in a page keeps
    // it running, with only the models freed.
    unload: async () => {
      await fetch(`${comfy.status().url}/free`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
      if (!comfy.editors) await comfy.stop();
    },
    // Started by hand (Models → ComfyUI) counts as a use, so it is not stopped at the next check.
    lastUsed: () => comfy.startedAt,
    // A job queued in ComfyUI's own editor runs without the guard seeing it: kept while the editor is open and busy.
    busy: () => comfy.editors > 0 && Date.now() - comfy.editorActiveAt < 60_000,
    idleMinutes: () => config.guard.idleComfy ?? 5,
    pids: () => (comfy.pid ? [comfy.pid] : []),
  });
  registry.setGate(guard);
  wirePlayStandby(app, services, guard, config);
  // KesherAI's own engines left running (an update or a crash) are closed before the card is used, and at start.
  const closeStale = async () => {
    const closed = await closeLeftOverEngines({
      ownPids: guard.ownPids(),
      parentOf: processParent,
      gpuApps: () => new Promise((done) => execFile("nvidia-smi", ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 8000 }, (err, out) => done(err ? [] : parseGpuApps(String(out))))),
    });
    if (closed.length) faults.add({ kind: "engine", where: "left-over engines", message: `Closed ${closed.length} KesherAI engine(s) left running: ${closed.map((c) => `${c.name.split(/[\\/]/).pop()} (${Math.round(c.bytes / 1024 ** 3)} GB)`).join(", ")}` });
  };
  guard.beforeUse = closeStale;
  setTimeout(() => void closeStale().catch(() => undefined), 5_000).unref();
  guard.start();
  app.addHook("onClose", async () => guard.stop());
  // When the day starts, a model a background job loaded at night goes (none stays loaded from 08:00 unless the user
  // keeps it or uses it): checked every minute.
  const dayCheck = setInterval(() => {
    const st = engine.status();
    if (!st.running) return;
    const busy = Object.values(services.conversations.activity()).includes("running");
    if (!unloadAtDay({ kind: st.loadedFor?.kind, busy, keepLoaded: config.guard.unloadAfterMinutes === 0 }, Date.now(), { autonomousHours: config.taskInbox.autonomousHours, backgroundByDay: config.guard.backgroundByDay })) return;
    app.log.info(`chat model: unloaded at the start of the day (it was loaded for a background job: ${st.loadedFor?.by ?? st.loadedFor?.kind})`);
    void engine.stop("The day started: a model a background job loaded is freed").catch(() => undefined);
  }, 60_000);
  dayCheck.unref();
  app.addHook("onClose", async () => clearInterval(dayCheck));

  // Bring back the model that was loaded last time, without delaying start-up.
  const last = config.engines.lastModel;
  // The engine is chosen from the start, so a message sent while the model loads (or after Terminate, when it is
  // not loaded) waits for it through the guard instead of failing with "No provider llamacpp" (found on the phone,
  // and on the PC half a minute after an update).
  if (last && existsSync(last) && engine.status().installed) services.registerEngineProvider();
  // Nothing heavy at start (Roee, 2026-11-21): the last model comes back at start only when it is kept loaded
  // (Settings → load on demand → chat model: keep loaded); otherwise the first message loads it through the guard.
  if (config.engines.autoLoadLast && config.guard.unloadAfterMinutes === 0 && !afterTerminate && !config.engines.lastUnloaded && last && existsSync(last) && engine.status().installed) {
    startLoad = loadModel(services, last, undefined, { kind: "startup" })
      .catch((err) => engine.fail(err))
      .finally(() => (startLoad = undefined));
  }
}

/**
 * Free the graphics card while the game plays (play-standby.ts): Unreal's plugin tells Play over its WebSocket
 * (`{event:"play", on}`), Unity's package through `Temp/KesherPlay.json`, read every 3 seconds while the setting is on.
 */
function wirePlayStandby(app: FastifyInstance, services: KesherServices, guard: GpuGuard, config: KesherConfig): void {
  // No notification: Play starts and ends all the time; the state shows in Models, the model chip and the chat.
  const standby = new PlayStandby(guard, () => config.guard.freeForPlay !== false);
  services.playStandby = standby;
  guard.playStatus = () => standby.status();
  guard.onIdle = () => void standby.poke().catch(() => undefined);
  // Downloads give way to the chat and to the game: the guard knows a local model answers, standby knows Play.
  services.downloads.busySource = () => ({ chat: guard.runningCount() > 0, playing: standby.isPlaying("unity") || standby.isPlaying("unreal") });
  // The 1 s look at what keeps the PC busy runs only while a download needs it (it starts on any download change).
  let busyTimer: ReturnType<typeof setInterval> | undefined;
  const watchBusy = (): void => {
    if (busyTimer || !services.downloads.needsBusyWatch()) return;
    busyTimer = setInterval(() => {
      services.downloads.refreshBusy();
      if (!services.downloads.needsBusyWatch() && busyTimer) {
        clearInterval(busyTimer);
        busyTimer = undefined;
      }
    }, 1000);
    busyTimer.unref();
  };
  services.downloads.on("update", watchBusy);
  watchBusy();
  app.addHook("onClose", async () => {
    services.downloads.off("update", watchBusy);
    if (busyTimer) clearInterval(busyTimer);
  });
  services.unreal.on((event) => {
    if (event === "play") void standby.setPlay("unreal", services.unreal.playing).catch(() => undefined);
    // A closed editor is not in Play.
    if (event === "disconnected") void standby.setPlay("unreal", false).catch(() => undefined);
  });
  const timer = setInterval(() => {
    if (config.guard.freeForPlay === false && !standby.status()) return;
    const projects = [...new Set([...config.unity.projects, ...(services.unity.activeProject ? [services.unity.activeProject] : [])])];
    if (!projects.length) return;
    void unityInPlay(projects).then((on) => standby.setPlay("unity", on)).catch(() => undefined);
  }, 3000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
}

/**
 * The first few KesherAI call sites in a stack, as `file:line` (node internals and dependencies left out), for a log
 * line that says which part of KesherAI asked for something.
 *
 * @param stack - An `Error().stack`.
 * @returns E.g. "inbox-runner.js:812 < task-inbox.js:40", or "unknown".
 */
export function callSites(stack: string | undefined): string {
  const sites = (stack ?? "").split("\n").slice(1)
    .map((l) => /([\w.-]+\.[cm]?[jt]s):(\d+):\d+\)?\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m && !/node_modules|node:/.test(m.input))
    .map((m) => `${m[1]}:${m[2]}`)
    .filter((x) => !x.startsWith("start-engines.") && !x.startsWith("gpu-guard."));
  return sites.slice(0, 4).join(" < ") || "unknown";
}
