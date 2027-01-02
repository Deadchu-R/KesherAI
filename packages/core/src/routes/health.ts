import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { attemptLines, branding, cleanAttempts, nodeOnlyMemory, summarizeAppMemory, type AppMemory } from "@kesher/shared";
import { redact } from "../fault-log.js";
import { isLocalRequest } from "../auth.js";
import { heavyGate } from "../heavy-gate.js";
import { loopLagSnapshot, slowRouteTally } from "../perf-monitor.js";
import { readShutdownInfo } from "../shutdown-info.js";
import { installNoctaliaPlugin, noctaliaStatus } from "../noctalia.js";
import { healthDigest, healthItems, healthPrompt, readHealth } from "../pc-health.js";
import { HealthReadings, type HealthAnswer } from "../health-reading.js";
import { LastReading } from "../single-flight.js";
import { runHeavy } from "../heavy-jobs.js";
import { scanBigFoldersInKesherd } from "../kesherd-runs.js";
import { driveName, otherWorkDrive } from "../work-drive.js";
import { folderRegistry } from "../folder-registry.js";
import { getWorktreesRoot } from "../session-worktrees.js";
import { DISK_ALERT_PATH, growingFast, scanRoots, shouldWarnLowDisk, wholeDriveRoots, type BigFoldersScan, type ScanProgress } from "../big-folders.js";
import { freeDrop, pushFree, readSystemDisk, type FreePoint, type SystemDisk } from "../disk-system.js";
import { isRecord, readJsonOr, writeJsonAtomic } from "../safe-json.js";
import { fixActions, liveUse, parseGpuApps, processParent, runFixes, type FixContext } from "../pc-fix.js";
import { waitForNoGame } from "../game-signal.js";
import { kesherdTarget, probeKesherd } from "../kesherd-probe.js";
import { kesherdStoresChanged } from "../kesherd-stores.js";
import { folderSizesFromKesherd } from "../kesherd-folder-sizes.js";
import { bi, fromHe } from "../ui-lang.js";

/** What runs on the PC now, for the health screen (the phone shows it): counts, and the running tasks' titles. */
export interface RunningNow {
  /** Downloads moving now (downloading or checking). */
  downloads: number;
  /** Task-inbox tasks running now: their titles (at most 5, each at most 80 characters). */
  tasks: string[];
  /** Self-work is running. */
  selfWork: boolean;
}

/**
 * Reads what runs on the PC now: downloads, running task-inbox tasks and self-work. Cheap (in-memory lists).
 *
 * @param s - Services.
 */
export async function runningNow(s: Pick<KesherServices, "downloads" | "taskInbox" | "selfWork">): Promise<RunningNow> {
  const downloads = s.downloads.list().filter((j) => j.status === "downloading" || j.status === "verifying").length;
  const tasks = s.taskInbox ? (await s.taskInbox.list().catch(() => [])).filter((t) => t.status === "running").slice(0, 5).map((t) => t.title.slice(0, 80)) : [];
  return { downloads, tasks, selfWork: s.selfWork?.current?.status === "running" };
}

/**
 * The Health page: the computer's reading and what to do (fixed rules), and on request the chat model's short
 * list in plain words. Read only. The phone sees the computer's health too.
 */
export async function healthRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  // Answered from the last reading at once; the folder walks run in the background (health-reading.ts).
  const readings = new HealthReadings(
    s.paths.root,
    // The folder walks in kesherd when it is on.
    (walks) => readHealth({ dataRoot: s.paths.root, guard: s.guard.status(), agentsPaused: s.driveGuard?.paused === true, walks, known: async (path) => folderRegistry()?.sizeOf(path), sizes: (dirs) => folderSizesFromKesherd("/api/pc-health/sizes", dirs, s, 6000) }),
    () => s.guard.status(),
    (err) => s.faults.add({ kind: "server", where: "GET /api/pc-health (reading)", message: `${err.message}\n${(err.stack ?? "").split("\n").slice(1, 7).join("\n")}`.trim() }),
  );

  // Every timer of these routes, cleared when the server closes: nothing writes into the data folder after that.
  const timers: NodeJS.Timeout[] = [];
  let closed = false;
  const after = (ms: number, run: () => unknown) => timers.push(setTimeout(() => void run(), ms).unref());
  const every = (ms: number, run: () => unknown) => timers.push(setInterval(() => void run(), ms).unref());

  // The daily check: a fresh reading every 6 hours (the first 10 minutes after start); a note only when something
  // needs attention (healthDigest). What was told last is kept, so a restart does not tell it again.
  const toldFile = join(s.paths.root, "pc-health-told.json");
  const check = async () => {
    try {
      const told = await readJsonOr<{ at: number; titles: string[] } | null>(toldFile, null, (v): v is { at: number; titles: string[] } => isRecord(v) && typeof v.at === "number" && Array.isArray(v.titles));
      const r = await readings.fresh();
      const note = healthDigest(healthItems(r, false), told ?? undefined);
      if (!note || closed) return;
      await s.notifier.send({ title: note.title, body: note.body, path: "#/health", tags: ["computer"] });
      await writeJsonAtomic(toldFile, { at: Date.now(), titles: note.titles });
    } catch {
      /* the next check tries again */
    }
  };
  after(10 * 60_000, check);
  every(6 * 3_600_000, check);

  // "What's big on C" (big-folders.ts): the largest folders in the places that fill the system drive, scanned in the
  // background (at most 4 min, one at a time), the last two kept on disk so "growing fast" survives a restart.
  const scanFile = join(s.paths.root, "disk-scan.json");
  let scans: { last?: BigFoldersScan; prev?: BigFoldersScan; system?: SystemDisk } | undefined;
  let scanning: Promise<void> | undefined;
  let progress: (ScanProgress & { startedAt: string }) | undefined;
  // A missing, empty or cut-off file (the drive was full when it was written) counts as "no scan yet".
  // A scan of another shape (an older version's) is dropped as well: the next scan writes a good one.
  const isScan = (v: unknown): v is BigFoldersScan => isRecord(v) && typeof v.at === "string" && Number.isFinite(Date.parse(v.at)) && Array.isArray(v.roots);
  const loadScans = async () => {
    if (scans) return scans;
    const raw = await readJsonOr<Record<string, unknown>>(scanFile, {}, isRecord);
    return (scans = { ...(isScan(raw.last) ? { last: raw.last } : {}), ...(isScan(raw.prev) ? { prev: raw.prev } : {}), ...(isRecord(raw.system) ? { system: raw.system as unknown as SystemDisk } : {}) });
  };
  const scanDisk = (): Promise<void> =>
    (scanning ??= (async () => {
      const had = await loadScans();
      const startedAt = new Date().toISOString();
      // The usual places in detail plus (Windows) every top-level folder of the system drive; up to 10 minutes.
      const roots = [...scanRoots(), ...(await wholeDriveRoots())];
      const maxMs = process.platform === "win32" ? 600_000 : undefined;
      const onProgress = (p: unknown) => (progress = { ...(p as ScanProgress), startedAt });
      // In kesherd when it is on; else in a low-priority child process (heavy-jobs.ts).
      const cur = (await scanBigFoldersInKesherd(s, roots, maxMs, onProgress)) ?? (await runHeavy({ kind: "bigFolders", roots, ...(maxMs ? { maxMs } : {}) }, { onProgress }));
      const system = await readSystemDisk().catch(() => undefined);
      scans = { last: cur, ...(had.last ? { prev: had.last } : {}), ...((system ?? had.system) ? { system: (system ?? had.system)! } : {}) };
      if (!closed) await writeJsonAtomic(scanFile, scans);
    })()
      .catch(() => undefined)
      .finally(() => {
        scanning = undefined;
        progress = undefined;
      }));
  const diskView = async () => {
    const { last, prev, system } = await loadScans();
    const sep = process.platform === "win32" ? "\\" : "/";
    const history = await loadFree();
    const drop = freeDrop(history);
    return {
      ...(last ? { scan: last, growing: growingFast(prev, last, undefined, sep) } : {}),
      // Complete-vs-complete only (growingFast leaves out places cut off by the time limit), from 256 MB.
      grewSince: last && prev ? growingFast(prev, last, 256 * 1024 ** 2, sep, 12).map((g) => ({ ...g, since: prev.at })) : [],
      system: system ?? null,
      freeHistory: history,
      ...(drop ? { freeDrop: drop } : {}),
      scanning: !!scanning, ...(scanning && progress ? { progress } : {}) };
  };
  // Free space of the system drive every 10 minutes, 48 hours back (survives a restart): "C: dropped X GB since HH:MM".
  const freeFile = join(s.paths.root, "disk-free-history.json");
  let freeHistory: FreePoint[] | undefined;
  const loadFree = async () => (freeHistory ??= (await readJsonOr<FreePoint[]>(freeFile, [], Array.isArray)).filter((p) => Number.isFinite(p?.at) && Number.isFinite(p?.free)));
  const sampleFree = async () => {
    try {
      const st = await statfs(process.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : "/");
      const was = await loadFree();
      freeHistory = pushFree(was, { at: Date.now(), free: st.bavail * st.bsize });
      if (freeHistory !== was) await writeJsonAtomic(freeFile, freeHistory);
    } catch {
      /* the next sample tries again */
    }
  };
  // A sample already under way is awaited on close (its write must not land after it).
  let sampling: Promise<void> | undefined;
  const sample = () => (sampling = sampleFree());
  after(5_000, sample);
  every(10 * 60_000, sample);
  // Every 6 hours (first one 15 minutes after start), so "growing fast" has two scans to compare.
  // The timed scans wait while a game runs (game-signal.ts); a scan the user asks for does not.
  const timedScan = () => waitForNoGame(() => s.gameSignal).then(() => (closed ? undefined : scanDisk()));
  after(15 * 60_000, timedScan);
  every(6 * 3_600_000, timedScan);

  // The system drive almost full (under 30 GB): the phone is told, at most every 12 hours, every 15 minutes checked
  // (drive C went from fine to 0 bytes in a few days, 2026-12).
  // The drive of the task folders too, when it is another one (they filled E: while C: looked fine).
  const lowToldAt = new Map<string, number>();
  const systemDrive = process.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : "/";
  const checkDrive = async (drive: string, what: "system" | "work") => {
    try {
      const st = await statfs(drive);
      const free = st.bavail * st.bsize;
      if (!shouldWarnLowDisk(free, lowToldAt.get(drive))) return;
      lowToldAt.set(drive, Date.now());
      const gbFree = (free / 1024 ** 3).toFixed(1);
      const name = driveName(drive);
      const body = what === "system" ? bi("בריאות המחשב מראה מה גדול ומה גדל מהר.", "The system drive is almost full: PC Health shows what is big and what grows fast.") : bi("שם נמצאות תיקיות המשימות. KesherAI מפנה עכשיו תיקיות שבטוח למחוק.", "The task folders are on this drive: KesherAI is now removing the ones that are safe to remove.");
      await s.notifier.send({ title: fromHe(`💽 ${name} כמעט מלא: ${gbFree} GB פנויים`, `💽 ${name} is almost full: ${gbFree} GB free`), body, path: DISK_ALERT_PATH, tags: ["computer"], phone: true });
      if (what === "system") void scanDisk();
      else void s.taskInbox?.cleanForSpace().catch(() => undefined);
    } catch {
      /* the next check tries again */
    }
  };
  const checkLowDisk = async () => {
    await checkDrive(systemDrive, "system");
    const work = await otherWorkDrive(getWorktreesRoot() ?? s.config.selfWorkDir, systemDrive);
    if (work) await checkDrive(work, "work");
  };
  after(60_000, checkLowDisk);
  every(15 * 60_000, checkLowDisk);
  app.addHook("onClose", async () => {
    closed = true;
    readings.close();
    for (const t of timers) clearTimeout(t); // clears intervals too
    await sampling;
  });

  // The programs on the graphics card (NVIDIA only; empty elsewhere).
  const gpuApps = () =>
    new Promise<ReturnType<typeof parseGpuApps>>((done) =>
      execFile("nvidia-smi", ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 8000 }, (err, out) => done(err ? [] : parseGpuApps(String(out)))),
    );

  // nvidia-smi can take seconds on a busy card: the page gets the last list, read again in the background.
  const cardPrograms = new LastReading(gpuApps, 5_000);

  app.get<{ Querystring: { lang?: string; fresh?: string } }>("/api/pc-health", async (req, reply) => {
    // The reading itself is the page's core: when it fails the page gets a readable reason (and the fault log the stack).
    let answer: HealthAnswer;
    try {
      answer = await readings.page(req.query.fresh === "1");
      JSON.stringify(answer);
    } catch (err) {
      s.faults.add({ kind: "server", where: "GET /api/pc-health (reading)", message: `${(err as Error).message}\n${((err as Error).stack ?? "").split("\n").slice(1, 7).join("\n")}`.trim() });
      return reply.code(503).send({ error: `The computer could not be read: ${(err as Error).message}` });
    }
    // Each part stands alone: one that fails (an exception, or a value JSON cannot carry) is left out and named in
    // `unavailable`, with its stack in the fault log, and the rest of the page still shows.
    const unavailable: string[] = [];
    const part = async <T,>(name: string, make: () => T | Promise<T>): Promise<T | undefined> => {
      try {
        const v = await make();
        JSON.stringify(v); // a BigInt or a cycle would otherwise fail the whole answer later, in the serializer
        return v;
      } catch (err) {
        unavailable.push(name);
        s.faults.add({ kind: "server", where: `GET /api/pc-health (${name})`, message: `${(err as Error).message}\n${((err as Error).stack ?? "").split("\n").slice(1, 7).join("\n")}`.trim() });
        return undefined;
      }
    };
    // The loaded model and what is on the card are live (not part of the cached reading); the phone shows them too.
    const live = await part("live", async () => liveUse(s.engine.status().modelPath, await cardPrograms.get(), s.guard.ownPids()));
    const r = answer.reading;
    const items = (await part("items", () => healthItems(r, req.query.lang === "he"))) ?? [];
    // How the last run ended, what the heavy-job gate runs and holds back, and what runs now (downloads, tasks,
    // self-work) are shown by the phone's health screen and the chat's health card too.
    const shutdown = await part("shutdown", () => readShutdownInfo(s.paths.root));
    const heavy = await part("heavy", () => heavyGate.status());
    const running = await part("running", () => runningNow(s));
    const disk = await part("disk", () => diskView());
    const taskSpace = await part("taskSpace", () => s.taskInbox?.spaceStatus());
    // Slow answers counted per route pattern since the app started (perf-monitor.ts), for the page's later line.
    const slowRoutes = await part("slowRoutes", () => slowRouteTally());
    return { reading: r, measuring: answer.measuring, refreshing: answer.refreshing, items, live, shutdown, heavy, running, disk, slowRoutes: slowRoutes ?? [], ...(taskSpace ? { taskSpace } : {}), ...(unavailable.length ? { unavailable } : {}) };
  });
  /** KesherAI's own memory by process (Electron's metrics from the desktop; else only the core's Node process). */
  app.get("/api/pc-health/app-memory", async (): Promise<AppMemory> => {
    try {
      const raw = s.appMetrics?.();
      if (raw && raw.length) return summarizeAppMemory(raw);
    } catch {
      // the desktop could not read its metrics: fall back to the core's own process
    }
    return nodeOnlyMemory(process.pid, process.memoryUsage().rss);
  });
  /** "What's big on C": the last scan and "growing fast"; POST starts a new scan (answers at once, scans in the background). */
  app.get("/api/pc-health/disk", async () => diskView());
  app.post("/api/pc-health/disk/scan", async () => {
    void scanDisk();
    return diskView();
  });

  // "Fix it for me": what KesherAI can safely do itself, then the chosen ones (ids only; looked up again here).
  // From the phone too: the remote token is the owner's, and the page asks before doing anything.
  const fixContext = async (): Promise<FixContext> => {
    const st = s.engine.status();
    const g = s.guard.status();
    const run = s.selfWork?.current;
    return {
      ...(st.modelPath ? { loadedModel: st.modelPath } : {}),
      busy: Object.keys(s.conversations.activity()).length > 0,
      memoryShort: g.system.ramTotal > 0 && g.system.ramUsed / g.system.ramTotal > 0.85,
      modelsDir: s.paths.models,
      modelUse: (await s.modelUse?.all()) ?? {},
      ...(run ? { selfWork: { repo: run.repo, worktree: run.worktree } } : {}),
      ownPids: s.guard.ownPids(),
      parentOf: processParent,
      enginesDir: s.paths.engines,
      gpuApps,
      unload: async () => {
        await s.modelsEngine?.stop();
        await s.engine.stop();
      },
    };
  };
  app.get("/api/pc-health/fixes", async () => ({ actions: await fixActions(await fixContext()) }));
  let fixing = false;
  app.post<{ Body: { ids?: unknown } }>("/api/pc-health/fix", async (req, reply) => {
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : [];
    if (!ids.length) return reply.code(400).send({ error: "Nothing chosen." });
    if (fixing) return reply.code(409).send({ error: "Already fixing." });
    fixing = true;
    try {
      const r = await runFixes(ids, await fixContext());
      // What was freed shows once the new folder sizes are read.
      void readings.fresh().catch(() => undefined);
      return r;
    } finally {
      fixing = false;
    }
  });

  // KesherAI's own recent faults (already cleaned of secrets and home paths), for the Health page.
  app.get("/api/faults", async () => s.faults.recent({ limit: 15 }));
  // How held up the server's event loop was lately (numbers only; perf-monitor.ts): the first thing to read when the connector says "busy".
  app.get("/api/loop-lag", async () => loopLagSnapshot());

  // kesherd (docs/KESHERD.md): one line on the health page; only probed when `kesherd.enabled` is on. The desktop app
  // starts its own kesherd when asked with the setting on (s.kesherd) and stops it once the setting is off. The answer
  // never carries the token (only the line, the version and who started it).
  const kesherdNow = async () => {
    const enabled = s.config.kesherd.enabled === true;
    if (!enabled) {
      // The chats kesherd holds (`kesherd.sessions`) come back to the app before it stops.
      await s.conversations.endHosting();
      // The connector sign-ins it holds come back and leave its memory.
      await s.signIns?.release(s.config.kesherd.owners?.connectors === "kesherd");
      // Then the plugins it runs come back here.
      await s.plugins?.leaveKesherd();
      // The stores kesherd owns come back too, before it stops.
      await kesherdStoresChanged(s.paths.root);
      s.kesherd?.stop?.();
    }
    const status = await probeKesherd({ enabled, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) });
    // Only then does the interface show "Stop background tasks".
    return (await s.kesherd?.background?.()) ? { ...status, background: true } : status;
  };
  app.get("/api/kesherd", async () => kesherdNow());
  app.post("/api/kesherd/stop-background", async () => {
    // A Stop: no sign-in is handed to kesherd again until the owner turns the connectors switch back on.
    const held = s.config.kesherd.owners?.connectors === "kesherd";
    if (held) {
      s.config.kesherd.owners = { ...s.config.kesherd.owners, connectors: "app" };
      await s.saveConfig();
    }
    await s.signIns?.release(held);
    await s.plugins?.leaveKesherd();
    const stopped = (await s.kesherd?.stopBackground?.()) === true;
    if (stopped) s.signIns?.gone();
    return { stopped };
  });
  app.put<{ Body: { enabled?: boolean } }>("/api/kesherd", async (req, reply) => {
    if (typeof req.body?.enabled !== "boolean") return reply.code(400).send({ error: "kesherd: on or off." });
    s.config.kesherd.enabled = req.body.enabled;
    await s.saveConfig();
    return kesherdNow();
  });
  /**
   * A page of the web interface that crashed or could not load its code (the error boundary sends it), so it shows in
   * the Health page's faults and in faults.jsonl. Body: `{ where, error, stack?, device? }`. At most 20 a minute, so a
   * page that keeps failing cannot flood the log; the fault log redacts secrets and the home folder's path.
   */
  let webFaults: number[] = [];
  app.post<{ Body: { where?: string; error?: string; stack?: string; device?: string } }>("/api/faults", async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.error !== "string" || !b.error) return reply.code(400).send({ error: "No error to report." });
    const now = Date.now();
    webFaults = webFaults.filter((t) => now - t < 60_000);
    if (webFaults.length >= 20) return reply.code(429).send({ error: "Too many reports." });
    webFaults.push(now);
    s.faults.add({ kind: "web", where: `${String(b.where ?? "page").slice(0, 80)} · ${String(b.device ?? "").slice(0, 80)}`, message: `${b.error.slice(0, 500)}\n${String(b.stack ?? "").slice(0, 1400)}` });
    return { ok: true };
  });
  /**
   * The phone app's last crash, sent when it connects again (its native part writes it down: found when the app
   * closed on connect with nothing to read). Behind the usual key, like every /api route; the error and its stack
   * only, through the fault log's redaction.
   */
  app.post<{ Body: { where?: string; error?: string; stack?: string; device?: string; at?: number } }>("/api/faults/phone", async (req, reply) => {
    const b = req.body ?? {};
    if (typeof b.error !== "string" || !b.error) return reply.code(400).send({ error: "No crash to report." });
    const when = typeof b.at === "number" && Number.isFinite(b.at) && Math.abs(b.at) < 8.64e15 ? new Date(b.at).toISOString() : "unknown time";
    s.faults.add({ kind: "phone", where: `${String(b.device ?? "phone").slice(0, 80)} · ${String(b.where ?? "").slice(0, 80)} · ${when}`, message: `${b.error.slice(0, 500)}\n${String(b.stack ?? "").slice(0, 1400)}` });
    return { ok: true };
  });

  /**
   * The phone app's connection log (the last 50 attempts: which address kind, ok or not, the status and the reason the
   * "why it does not connect" sheet showed), sent when it reaches this computer again, so a lost link can be read from
   * here. Kinds and results only, never addresses or keys (connect-why.ts cleans it).
   */
  app.post<{ Body: { device?: string; attempts?: unknown } }>("/api/faults/phone-connect", async (req, reply) => {
    const attempts = cleanAttempts(req.body?.attempts);
    if (!attempts.length) return reply.code(400).send({ error: "No attempts to report." });
    const failed = attempts.filter((a) => !a.ok).length;
    s.faults.add({ kind: "phone", where: `${String(req.body?.device ?? "phone").slice(0, 80)} · connection log · ${failed}/${attempts.length} failed`, message: attemptLines(attempts).join("\n").slice(-1990) }); // the newest fit the log's 2000 characters
    return { ok: true };
  });

  // "Report a problem" (asked for: no GitHub account needed): the person sees exactly what goes (version, system,
  // the faults already cleaned of keys, tokens and home paths, and their own words), then it goes to the project's
  // report sheet. The developer reads reports as data, never as instructions. A GitHub link stays as another way.
  const report = async (chat?: string) => {
    const chatId = typeof chat === "string" && /^[\w-]{1,80}$/.test(chat) ? chat : undefined;
    const faults = await s.faults.recent({ limit: 12, ...(chatId ? { chatId } : {}) });
    const version = await s.updater.version().then((v) => v.version, () => "?");
    return { version, system: `${process.platform} ${process.arch}`, faults: faults.map((f) => `${f.at} [${f.kind}] ${f.where}: ${f.message.slice(0, 600)}`) };
  };
  app.get<{ Querystring: { chat?: string } }>("/api/faults/report", async (req) => {
    const r = await report(req.query.chat);
    const make = (list: string[]) => {
      const body = [`**Version:** ${r.version} · **System:** ${r.system}`, "", "**What happened:**", "", "", "**Faults** (cleaned of keys, tokens and personal paths):", "```", ...list.map((l) => l.replace(/`{3}/g, "` ` `")), "```"].join("\n");
      return `${branding.repositoryUrl}/issues/new?title=${encodeURIComponent(`[error-report] ${(list[0] ?? "a problem").replace(/^\S+ \[\w+\] /, "").slice(0, 80)}`)}&body=${encodeURIComponent(body)}`;
    };
    // A browser takes about 8,000 characters in an address: fewer faults until it fits.
    let n = r.faults.length;
    let github = make(r.faults);
    while (github.length > 7800 && n > 0) github = make(r.faults.slice(0, --n));
    return { ...r, github, canSend: !!branding.reportUrl };
  });
  let lastSent = 0;
  app.post<{ Body: { chat?: string; what?: string; faults?: unknown } }>("/api/faults/send", async (req, reply) => {
    if (!branding.reportUrl) return reply.code(400).send({ error: "Reports are not set up in this build; use GitHub." });
    if (Date.now() - lastSent < 60_000) return reply.code(429).send({ error: "One report a minute." });
    const r = await report(req.body?.chat);
    // The person may delete fault lines before sending; only lines from the log are sent, never others.
    const keep = Array.isArray(req.body?.faults) ? new Set((req.body.faults as unknown[]).map(String)) : undefined;
    const faults = keep ? r.faults.filter((f) => keep.has(f)) : r.faults;
    const what = redact(String(req.body?.what ?? "")).slice(0, 2000);
    lastSent = Date.now();
    try {
      const res = await fetch(branding.reportUrl, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ version: r.version, system: r.system, what, faults: faults.join("\n").slice(0, 12_000) }), signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`The report service answered ${res.status}.`);
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  // "Connect to Noctalia": the bar plugin, in one click (Linux, on this computer only).
  app.get("/api/integrations/noctalia", async () => noctaliaStatus());
  app.post("/api/integrations/noctalia/install", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Connect Noctalia on the computer itself." });
    try {
      return { message: await installNoctaliaPlugin(), ...noctaliaStatus() };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Body: { lang?: string; phone?: Record<string, unknown> } }>("/api/pc-health/advice", async (req, reply) => {
    const he = req.body?.lang === "he";
    const chat = s.config.activeModels.chat;
    if (!chat) return reply.code(400).send({ error: "Choose a chat model first.", code: "no-model" });
    const r = (await readings.page(false)).reading;
    try {
      const out = await modelTurnFor(s.registry, chat)({ messages: [{ role: "user", content: healthPrompt(r, healthItems(r, he), he) + phoneNote(req.body?.phone) }], tools: [] }, AbortSignal.timeout(180_000), () => undefined);
      return { text: out.text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim(), model: chat };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
}

/** The phone's own reading (from the phone app), for the model's list: numbers only. */
function phoneNote(p: Record<string, unknown> | undefined): string {
  if (!p || typeof p !== "object") return "";
  const keep = ["storageFree", "storageTotal", "ramFree", "ramTotal", "lowMemory", "batteryPercent", "batteryTempC", "batteryHealth", "charging", "modelsBytes", "batteryCycles", "batteryNowFullMah", "batteryDesignMah", "batteryVoltageMv", "thermal", "powerSave", "uptimeHours", "securityPatch", "android", "model"];
  const clean = Object.fromEntries(Object.entries(p).filter(([k, v]) => keep.includes(k) && (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length < 20))));
  return Object.keys(clean).length ? `\n\nThe user's phone (bytes; mAh; thermal is Android's 0 none … 6 shutdown; add phone items to the list too, with the battery's wear and charging habits): ${JSON.stringify(clean)}` : "";
}
