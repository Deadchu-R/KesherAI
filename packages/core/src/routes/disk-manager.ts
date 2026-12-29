import { readdir, readFile, rm, stat, statfs } from "node:fs/promises";
import { isAbsolute, join, parse } from "node:path";
import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { askKesherdFor, kesherdOr, sendFromKesherd } from "../kesherd-port.js";
import { runHeavy } from "../heavy-jobs.js";
import { browse, loadIndex, saveIndex, type DiskIndex, type IndexProgress } from "../disk-index.js";
import { buildIndexInKesherd, findDuplicatesInKesherd } from "../kesherd-runs.js";
import { growthFromKesherd } from "../kesherd-disk-growth.js";
import { diskEnv, guardPath, GUARD_TEXT, MIN_REC_BYTES, recommend, riskOf, type DiskRec } from "../disk-rules.js";
import { drivesHolding, envForDrive, listDrives, pickDrive, type DriveInfo } from "../disk-drives.js";
import { checkDevArtifacts, fsProbe, type Withheld } from "../disk-dev-projects.js";
import { importedRulesView, importedSource, MAX_RULES_BYTES, rulesFileOf, parseRulesFile, type ImportedFile } from "../disk-import-rules.js";
import type { DupeProgress, DupeResult } from "../disk-dupes.js";
import { hardlinkCopies } from "../disk-hardlink.js";
import { explainFolder, folderProfile, type FolderExplanation, type FolderProfile } from "../disk-explain.js";
import { engineAsk } from "../tool-router.js";
import { dataLayout } from "../data-drive.js";
import { getWorktreesRoot } from "../session-worktrees.js";
import { AutoCleanDrives, autoCleanSettings, outsideWorkTemp } from "../disk-auto-clean.js";
import { cleanRuns, type CleanKind } from "../clean-progress.js";
import { fastestGrowing, openSnapshots, recordSnapshot, type SnapshotStore } from "../disk-snapshots.js";
import { bytesOf, emptyRecycleBin, note, purgeTrash, readLedger, runDiskFixes, runElevated, runElevatedScript, undoDiskFix, type FixDeps } from "../disk-fix.js";
import { runWinTask, winTaskCards } from "../disk-win-tasks.js";
import { runVhdxCompact, vhdxPlan } from "../disk-vhdx.js";
import { isLocalRequest } from "../request-origin.js";
import { driveLetterOf, findDiskScanner, mftFiles, readGrowth, readLiveIndex, stopWatch } from "../disk-mft.js";
import { DiskScanTask } from "../disk-task.js";
import { diskScanPermissionRoutes } from "./disk-scan-permission.js";
import { writeFileSafe } from "../replace-file.js";

/**
 * PC Health's disk manager API (works from the phone too, behind the usual key): the whole-drive index, browsing any
 * folder from it, recommendations with their risk, one-tap fixes (confirm for anything not safe), undo and the log.
 * See disk-rules.ts (what is safe), disk-index.ts (the scan) and disk-fix.ts (doing it).
 */
export async function diskManagerRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const e = diskEnv();
  const deps: FixDeps = { dataRoot: s.paths.root, e, elevated: (ids) => runElevated(ids, e), ...(e.plat === "win32" ? { emptyRecycle: emptyRecycleBin } : {}) };
  // One index per drive (disk-drives.ts): the system drive keeps the original file, the others `disk-index-<key>.json`.
  interface DriveState {
    index?: DiskIndex;
    scanning?: Promise<void>;
    progress?: IndexProgress;
    /** While the fast scanner watches the drive's change journal: picks up the index it keeps current. */
    follow?: NodeJS.Timeout;
  }
  const states = new Map<string, DriveState>();
  const st = (d: DriveInfo) => states.get(d.key) ?? states.set(d.key, {}).get(d.key)!;
  const driveProbe = { exists: (p: string) => stat(p).then(() => true, () => false), list: (d: string) => readdir(d).catch(() => [] as string[]) };
  let driveList: { at: number; list: DriveInfo[] } | undefined;
  /** The drives that can be scanned (cached for 30 s: probing 24 letters is cheap but not free). */
  const drives = async () => {
    if (!driveList || Date.now() - driveList.at > 30_000) driveList = { at: Date.now(), list: await listDrives(e, driveProbe) };
    return driveList.list;
  };
  /** The drive a request names (the system drive when it names none); only a listed drive is accepted. */
  const driveOf = async (q: unknown) => pickDrive(await drives(), q);
  const current = async (d: DriveInfo) => (st(d).index ??= await loadIndex(s.paths.root, d.key));
  const systemDrive = async () => (await drives())[0]!;
  // Folder sizes of every scan, for "fastest growing folders" (disk-snapshots.ts); opened on first use.
  let snaps: Promise<SnapshotStore> | undefined;
  const snapshots = () => (snaps ??= openSnapshots(s.paths.root));
  app.addHook("onClose", async () => void (await snaps)?.close());

  // Imported rule lists (disk-import-rules.ts): kept as templates in one file, matched through a prebuilt lookup.
  const rulesFile = rulesFileOf(s.paths.root);
  let imported: ImportedFile | null | undefined;
  let importedSrc: ReturnType<typeof importedSource> | undefined;
  const loadImported = async () => {
    if (imported === undefined) imported = await readFile(rulesFile, "utf8").then((t) => JSON.parse(t) as ImportedFile, () => null);
    return imported;
  };
  const extra = async () => {
    const f = await loadImported();
    if (!f) return undefined;
    return (importedSrc ??= importedSource(f.rules, e));
  };

  // The fast scanner (disk-mft.ts): Windows only, NTFS drive letters only, and only when it is packed with the app.
  const scanner = e.plat === "win32" ? findDiskScanner() : undefined;
  const mftDir = join(s.paths.root, "disk-mft");
  const canFast = (d: DriveInfo) => !!scanner && !!driveLetterOf(d.root);
  // Once allowed on the PC, scans run through a scheduled task with no prompt (disk-task.ts), whoever asks.
  const scanTask = new DiskScanTask(scanner ? { binary: scanner } : {});
  const permitted = async (d: DriveInfo) => !!driveLetterOf(d.root) && ["on", "outdated"].includes((await scanTask.status()) ?? "");
  diskScanPermissionRoutes(app, scanTask);
  /** Minutes the fast scanner keeps the index current from the change journal after a scan. */
  const WATCH_MINUTES = 30;
  /** Every minute while the scanner watches: its newer index replaces the cached one (no new scan). */
  const followLive = (d: DriveInfo, letter: string) => {
    const state = st(d);
    clearInterval(state.follow);
    const until = Date.now() + (WATCH_MINUTES + 2) * 60_000;
    state.follow = setInterval(() => {
      if (Date.now() > until || state.scanning) return clearInterval(state.follow);
      void readLiveIndex(mftDir, letter, state.index?.at ?? "").then(async (live) => {
        if (!live || state.scanning) return;
        state.index = live;
        await saveIndex(s.paths.root, live, d.key);
      }).catch(() => undefined);
    }, 60_000);
    state.follow.unref();
  };
  app.addHook("onClose", async () => {
    for (const [, state] of states) clearInterval(state.follow);
    for (const d of (driveList?.list ?? [])) {
      const letter = driveLetterOf(d.root);
      if (letter && st(d).follow) await stopWatch(mftDir, letter);
    }
  });

  /** Scans a drive in the background. `fast`: the person asked on the PC itself, so the one Windows prompt can be answered. */
  const startScan = (d: DriveInfo, fast = false) => {
    const state = st(d);
    const letter = driveLetterOf(d.root);
    const mft = fast && scanner && letter ? { binary: scanner, dir: mftDir, watchMinutes: WATCH_MINUTES } : undefined;
    const onProgress = (p: unknown) => (state.progress = p as IndexProgress);
    // The plain walk may run in kesherd; else in a low-priority child process (heavy-jobs.ts), where the fast scanner always runs.
    const walk = async (fastScan?: typeof mft) => (fastScan ? undefined : await buildIndexInKesherd(s, d.root, onProgress)) ?? runHeavy({ kind: "diskIndex", root: d.root, ...(fastScan ? { mft: fastScan } : {}) }, { onProgress });
    const build = async () => {
      // With the permission there is never a prompt: the task, or else the folder walker.
      if (!(await permitted(d))) return walk(mft);
      // The task does not watch the journal: an earlier prompted watch and its "grew since" are ended.
      clearInterval(state.follow);
      state.follow = undefined;
      if (letter) {
        await stopWatch(mftDir, letter);
        await rm(mftFiles(mftDir, letter).growth, { force: true }).catch(() => undefined);
      }
      return (await scanTask.scan(d.root)) ?? walk();
    };
    return (state.scanning ??= build()
      .then(async (idx) => {
        state.index = idx;
        await saveIndex(s.paths.root, idx, d.key);
        if (mft && idx.engine === "mft" && letter && !(await permitted(d))) followLive(d, letter);
        if (d.system) {
          await recordSnapshot(await snapshots(), idx, e).catch(() => undefined);
          await purgeTrash(deps).catch(() => undefined);
        }
        await auto.check().catch(() => undefined);
      })
      .catch(() => undefined)
      .finally(() => {
        state.scanning = undefined;
        state.progress = undefined;
      }));
  };
  // The quarantine is emptied of what is older than 7 days once a day.
  setInterval(() => void purgeTrash(deps).catch(() => undefined), 24 * 3_600_000).unref();

  const meta = async (d: DriveInfo) => {
    const idx = await current(d);
    const state = st(d);
    const scanPermission = driveLetterOf(d.root) ? await scanTask.status() : undefined;
    return { drive: d.root, scanning: !!state.scanning, fastScan: canFast(d), ...(scanPermission ? { scanPermission } : {}), ...(state.progress ? { progress: state.progress } : {}), ...(idx ? { index: { at: idx.at, ms: idx.ms, root: idx.root, engine: idx.engine, entries: idx.entries, partial: idx.partial, bytes: idx.tree.b } } : {}) };
  };
  const noDrive = { error: "That drive is not in the list." };

  /** The drives that can be scanned, each with its free and total space and whether it has an index. */
  app.get("/api/pc-health/disk/drives", async () => {
    const list = await drives();
    return {
      drives: await Promise.all(
        list.map(async (d) => {
          const sp = await statfs(d.root).then((x) => ({ free: x.bavail * x.bsize, total: x.blocks * x.bsize }), () => undefined);
          const idx = await current(d);
          return { root: d.root, key: d.key, label: d.label, system: d.system, ...(sp ?? {}), indexed: !!idx, scanning: !!st(d).scanning };
        }),
      ),
    };
  });

  app.get<{ Querystring: { drive?: string } }>("/api/pc-health/disk/index", async (req, reply) => {
    const d = await driveOf(req.query.drive);
    return d ? meta(d) : reply.code(400).send(noDrive);
  });
  /** "What just grew" on a drive since its fast scan (the change journal; null without one). */
  app.get<{ Querystring: { drive?: string } }>("/api/pc-health/disk/live", async (req, reply) => {
    const d = await driveOf(req.query.drive);
    if (!d) return reply.code(400).send(noDrive);
    const letter = driveLetterOf(d.root);
    return { watching: !!st(d).follow, growth: (letter && scanner && (await readGrowth(mftDir, letter))) || null };
  });
  app.post<{ Querystring: { drive?: string; fast?: string } }>("/api/pc-health/disk/index", async (req, reply) => {
    const d = await driveOf(req.query.drive);
    if (!d) return reply.code(400).send(noDrive);
    // The fast scan shows a Windows prompt on the PC: only honoured for a request made on the PC itself, so a
    // phone (or anything else reaching the server) cannot pop elevation prompts at the person.
    void startScan(d, req.query.fast === "1" && isLocalRequest(req));
    return { ...(await meta(d)), scanning: true };
  });

  app.get<{ Querystring: { path?: string; drive?: string } }>("/api/pc-health/disk/browse", async (req, reply) => {
    const d = await driveOf(req.query.drive);
    if (!d) return reply.code(400).send(noDrive);
    const idx = await current(d);
    if (!idx) return reply.code(404).send({ error: "The drive has not been indexed yet." });
    const ed = envForDrive(e, d.root);
    const src = await extra();
    const b = browse(idx, req.query.path || undefined, ed);
    if (!b) return reply.code(404).send({ error: "That folder is not in the index (too small, or not scanned)." });
    const now = Date.now();
    return { ...b, entries: b.entries.map((x) => ({ ...x, ...(x.kind === "other" ? {} : { risk: riskOf(x.path, x.kind, ed, x.modified ? (now - x.modified) / 86_400_000 : undefined, src) }) })) };
  });

  /** The fastest growing folders: the newest scan against one `days` back (default 7, 1 to 90). */
  app.get<{ Querystring: { days?: string } }>("/api/pc-health/disk/growth", async (req) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const idx = await current(await systemDrive());
    if (!idx) return { days, growth: null };
    const caseless = e.plat === "win32";
    const store = await snapshots();
    // Compared in kesherd when it is on.
    const there = await growthFromKesherd({ root: idx.root, days, store: store.kind, caseless }, s);
    if (there) return { days, growth: there.growth };
    const g = await fastestGrowing(store, idx.root, days, { caseless }).catch(() => undefined);
    return { days, growth: g ?? null };
  });

  const probe = fsProbe();
  /** The recommendations of one drive: built-in and imported rules, dev artifacts only next to a real project. */
  const recsOf = async (d: DriveInfo): Promise<{ recs: DiskRec[]; withheld: Withheld[] }> => {
    const idx = await current(d);
    if (!idx) return { recs: [], withheld: [] };
    return checkDevArtifacts(recommend(idx, envForDrive(e, d.root), Date.now(), MIN_REC_BYTES, await extra()), probe, e);
  };
  const recs = async (d?: DriveInfo): Promise<DiskRec[]> => (await recsOf(d ?? (await systemDrive()))).recs;
  app.get<{ Querystring: { drive?: string } }>("/api/pc-health/disk/recs", async (req, reply) => {
    const d = await driveOf(req.query.drive);
    if (!d) return reply.code(400).send(noDrive);
    const { recs: list, withheld } = await recsOf(d);
    const sum = (r: DiskRec["risk"], admin?: boolean) => list.filter((x) => x.risk === r && x.action !== "advice" && (admin === undefined || x.admin === admin)).reduce((t, x) => t + x.bytes, 0);
    return { drive: d.root, recs: list, withheld, totals: { safe: sum("safe"), safeNeedsAdmin: sum("safe", true), check: sum("check") } };
  });

  // Imported rule lists (winapp2.ini / CleanerML): text in, declarative rules out, never run; see disk-import-rules.ts.
  const rulesView = async () => importedRulesView(await loadImported());
  app.get("/api/pc-health/disk/rules", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/pc-health/disk/rules", reply), reply, rulesView));
  app.post<{ Body: { text?: unknown; name?: unknown } }>("/api/pc-health/disk/rules", { bodyLimit: MAX_RULES_BYTES + 4096 }, async (req, reply) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!text) return reply.code(400).send({ error: "Send the file's text." });
    try {
      const r = parseRulesFile(text, e);
      if (!r.rules.length) return reply.code(400).send({ error: "No rule in the file can be used here.", skipped: r.skipped.slice(0, 20) });
      imported = { at: new Date().toISOString(), name: String(req.body?.name ?? "rules").replace(/[^\w .()-]/g, "").slice(0, 60) || "rules", total: r.total, rules: r.rules, skipped: r.skipped };
      importedSrc = undefined;
      await writeFileSafe(rulesFile, JSON.stringify(imported));
      return rulesView();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.delete("/api/pc-health/disk/rules", async () => {
    imported = null;
    importedSrc = undefined;
    await writeFileSafe(rulesFile, "null");
    return rulesView();
  });

  let fixing = false;

  /** The fixes with their progress reported (clean-progress.ts); the amount is a total only when every size is known. */
  const fixWithProgress = async (kind: CleanKind, chosen: DiskRec[], confirm: boolean, d: typeof deps, by: "person" | "auto") => {
    const total = chosen.every((r) => r.bytes > 0) ? chosen.reduce((n, r) => n + r.bytes, 0) : undefined;
    const run = cleanRuns.start(kind, chosen.map((r) => ({ id: r.id, he: r.path, en: r.path })), { ...(total ? { total } : {}) });
    try {
      return await runDiskFixes(chosen, confirm, { ...d, report: run }, by);
    } finally {
      run.end();
    }
  };
  /** The latest cleaning of each kind, running or ended. */
  app.get("/api/pc-health/clean-progress", async () => ({ now: Date.now(), runs: cleanRuns.list() }));

  // Tier 1 automatic cleaning when a drive runs low (disk-auto-clean.ts): off until the person turns it on.
  const auto = new AutoCleanDrives({
    settings: () => s.config.diskAutoClean,
    // The system drive, and where KesherAI keeps its data and task folders (the settings can change while running).
    drives: async () => drivesHolding(await drives(), [s.paths.root, s.paths.models, dataLayout()?.root, getWorktreesRoot(), s.config.selfWorkDir], e),
    space: async (d) => {
      const st = await statfs(d.root);
      return { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
    },
    indexAt: async (d) => (await current(d))?.at,
    scan: (d) => void startScan(d),
    recs: async (d) => {
      const layout = dataLayout();
      return outsideWorkTemp(await recs(d), layout && !layout.onSystemDrive ? layout.tmp : undefined, e);
    },
    fix: async (d, chosen) => {
      if (fixing) return { done: [], failed: [], freed: 0 };
      fixing = true;
      try {
        return await fixWithProgress("auto", chosen, false, { ...deps, e: envForDrive(e, d.root) }, "auto");
      } finally {
        fixing = false;
      }
    },
    notify: (title, body) => s.notifier.send({ phone: true, title, body, path: "#/health", tags: ["broom"] }).then(() => undefined),
    lang: () => s.notifier.lang(),
    // The shared game signal: the light profile's resource look (full screen, graphics card) and the known games.
    gameRunning: async () => !!s.gameSignal && (s.gameSignal.active() || (await s.gameSignal.playing()).length > 0),
  });
  const autoTimer = setInterval(() => void auto.check().catch(() => undefined), 30 * 60_000);
  autoTimer.unref();
  app.addHook("onClose", async () => clearInterval(autoTimer));
  app.get("/api/pc-health/disk/auto", async () => ({ ...autoCleanSettings(s.config.diskAutoClean), last: auto.lastRun() ?? null }));
  /** Turns automatic cleaning on or off and sets its thresholds; turning it on checks the drive at once. */
  app.put<{ Body: { on?: unknown; minPct?: unknown; minGB?: unknown; minMB?: unknown } }>("/api/pc-health/disk/auto", async (req) => {
    const b = req.body ?? {};
    const cur = s.config.diskAutoClean ?? {};
    const next = autoCleanSettings({ on: typeof b.on === "boolean" ? b.on : cur.on, minPct: typeof b.minPct === "number" ? b.minPct : cur.minPct, minGB: typeof b.minGB === "number" ? b.minGB : cur.minGB, minMB: typeof b.minMB === "number" ? b.minMB : cur.minMB });
    s.config.diskAutoClean = next;
    await s.saveConfig();
    if (next.on) void auto.check().catch(() => undefined);
    return { ...next, last: auto.lastRun() ?? null };
  });
  // Windows' own cleaning tools from a fixed list (disk-win-tasks.ts): the request carries only an id and the confirmation.
  app.get("/api/pc-health/disk/win-tasks", async () => ({ available: e.plat === "win32", tasks: winTaskCards() }));
  app.post<{ Body: { id?: unknown; confirm?: unknown } }>("/api/pc-health/disk/win-task", async (req, reply) => {
    if (fixing) return reply.code(409).send({ error: "Already fixing." });
    fixing = true;
    try {
      const r = await runWinTask(req.body?.id, req.body?.confirm === true, {
        e,
        elevatedScript: (script) => runElevatedScript(script, e, 60 * 60_000),
        freeBytes: async () => {
          const st = await statfs(e.drive);
          return st.bavail * st.bsize;
        },
        note: ({ task, bytes }) => note(s.paths.root, { id: `${task}@${Date.now()}`, at: Date.now(), path: task, rule: task, bytes, mode: "system-task", by: "person" }),
      });
      return r;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    } finally {
      fixing = false;
    }
  });
  // WSL / Docker virtual disks: a plan (compact or move) for a disk the index found; compact runs only after approval. Never deleted.
  const vhdxOf = async (path: unknown) => {
    for (const d of await drives()) {
      const hit = (await recs(d)).find((r) => r.ruleId === "vhdx" && r.path === path);
      if (hit) return hit;
    }
    return undefined;
  };
  app.get<{ Querystring: { path?: string; kind?: string } }>("/api/pc-health/disk/vhdx", async (req, reply) => {
    const rec = await vhdxOf(req.query.path);
    if (!rec) return reply.code(404).send({ error: "That virtual disk is not in the index." });
    const kind = req.query.kind === "move" ? "move" : "compact";
    const p = vhdxPlan(kind, rec.path, e);
    return p.ok ? { kind, path: rec.path, bytes: rec.bytes, steps: p.steps } : reply.code(400).send(p);
  });
  app.post<{ Body: { path?: unknown; approveStopWsl?: unknown } }>("/api/pc-health/disk/vhdx/compact", async (req, reply) => {
    const rec = await vhdxOf(req.body?.path);
    if (!rec) return reply.code(404).send({ error: "That virtual disk is not in the index." });
    if (fixing) return reply.code(409).send({ error: "Already fixing." });
    fixing = true;
    try {
      return await runVhdxCompact(rec.path, req.body?.approveStopWsl === true, {
        e,
        elevatedScript: (script) => runElevatedScript(script, e, 60 * 60_000),
        sizeOf: (p) => bytesOf(p),
        note: ({ path, bytes }) => note(s.paths.root, { id: `vhdx-compact@${Date.now()}`, at: Date.now(), path, rule: "vhdx", bytes, mode: "vhdx-compact", by: "person" }),
      });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    } finally {
      fixing = false;
    }
  });
  app.post<{ Body: { ids?: unknown; paths?: unknown; confirm?: unknown; drive?: unknown } }>("/api/pc-health/disk/fix", async (req, reply) => {
    const drive = await driveOf(req.body?.drive);
    if (!drive) return reply.code(400).send(noDrive);
    const ed = envForDrive(e, drive.root);
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String).slice(0, 50) : [];
    const paths = Array.isArray(req.body?.paths) ? (req.body.paths as unknown[]).map(String).slice(0, 20) : [];
    if (!ids.length && !paths.length) return reply.code(400).send({ error: "Nothing chosen." });
    if (fixing) return reply.code(409).send({ error: "Already fixing." });
    // Ids are looked up again in the fresh list; a path the person picked while browsing becomes a quarantine move.
    const known = await recs(drive);
    const idx = await current(drive);
    const chosen: DiskRec[] = known.filter((r) => ids.includes(r.id));
    const unknown = ids.filter((id) => !chosen.some((r) => r.id === id)).map((id) => ({ id, error: "Not on the list any more." }));
    for (const p of paths) {
      const g = guardPath(p, ed);
      if (!g.ok) {
        unknown.push({ id: `custom:${p}`, error: GUARD_TEXT[g.reason].en });
        continue;
      }
      chosen.push({ id: `custom:${p}`, ruleId: "custom", path: p, kind: "dir", bytes: (idx && browse(idx, p, ed)?.bytes) || 0, risk: "check", action: "quarantine", admin: false, he: "", en: "" });
    }
    fixing = true;
    try {
      const r = await fixWithProgress("disk", chosen, req.body?.confirm === true, { ...deps, e: ed, ...(idx && !idx.partial ? { indexAt: Date.parse(idx.at) } : {}) }, "person");
      return { ...r, failed: [...r.failed, ...unknown] };
    } finally {
      fixing = false;
    }
  });
  app.post<{ Body: { id?: unknown; all?: unknown } }>("/api/pc-health/disk/undo", async (req, reply) => {
    const r = await undoDiskFix(String(req.body?.id ?? ""), deps);
    return r.ok ? r : reply.code(400).send(r);
  });
  // Duplicate files in folders the person chooses (disk-dupes.ts), in the low-priority child process; only finds.
  const dupesFile = join(s.paths.root, "disk-dupes.json");
  let dupes: DupeResult | undefined;
  let dupesRun: Promise<void> | undefined;
  let dupesProgress: DupeProgress | undefined;
  const lastDupes = async () => (dupes ??= await readFile(dupesFile, "utf8").then((t) => JSON.parse(t) as DupeResult, () => undefined));
  app.get("/api/pc-health/disk/dupes", async () => ({ running: !!dupesRun, ...(dupesProgress ? { progress: dupesProgress } : {}), result: (await lastDupes()) ?? null }));
  /** Starts a search in up to 10 chosen folders (absolute, existing, not a drive root). */
  app.post<{ Body: { folders?: unknown } }>("/api/pc-health/disk/dupes", async (req, reply) => {
    if (dupesRun) return reply.code(409).send({ error: "Already searching." });
    const raw = Array.isArray(req.body?.folders) ? (req.body.folders as unknown[]).map(String).map((f) => f.trim()).filter(Boolean).slice(0, 10) : [];
    const folders: string[] = [];
    for (const f of raw) {
      if (!isAbsolute(f) || f.includes("\0") || parse(f).root === f || !(await stat(f).then((x) => x.isDirectory(), () => false))) return reply.code(400).send({ error: `Not a folder that can be searched: ${f}` });
      folders.push(f);
    }
    if (!folders.length) return reply.code(400).send({ error: "Choose at least one folder." });
    const onProgress = (p: unknown) => (dupesProgress = p as DupeProgress);
    // In kesherd when it is on; else in the low-priority child process.
    dupesRun = (async () => (await findDuplicatesInKesherd(s, folders, onProgress)) ?? runHeavy({ kind: "dupes", folders }, { onProgress }))()
      .then(async (r) => {
        dupes = r;
        await writeFileSafe(dupesFile, JSON.stringify(r));
      })
      .catch(() => undefined)
      .finally(() => {
        dupesRun = undefined;
        dupesProgress = undefined;
      });
    return { running: true, result: (await lastDupes()) ?? null };
  });
  // Identical copies become hard links to the oldest one (disk-hardlink.ts): every name stays, the bytes are stored once.
  // The group comes from the saved search by its content hash (a request never carries a path), and every copy is checked
  // again on disk before it changes.
  app.post<{ Body: { hash?: unknown } }>("/api/pc-health/disk/dupes/link", async (req, reply) => {
    const hash = String(req.body?.hash ?? "");
    const group = (await lastDupes())?.groups.find((g) => g.hash === hash);
    if (!group || group.files.length < 2) return reply.code(404).send({ error: "That group is not in the last search any more." });
    if (fixing || dupesRun) return reply.code(409).send({ error: "Busy: wait for the current job." });
    fixing = true;
    try {
      const [keep, ...rest] = group.files;
      const out = await hardlinkCopies(keep!.path, rest.map((f) => f.path), group.bytes, e);
      const now = Date.now();
      for (const o of out) if (o.result === "linked") await note(s.paths.root, { id: `dupe-link:${o.path}@${now}`, at: now, path: o.path, rule: "dupe-link", bytes: o.freed, mode: "hardlinked", by: "person" });
      // The linked copies are done: the group keeps only the kept copy and the ones that were left alone.
      const left = group.files.filter((f, i) => i === 0 || out[i - 1]?.result !== "linked");
      if (dupes) {
        dupes = { ...dupes, groups: dupes.groups.flatMap((g) => (g.hash !== hash ? [g] : left.length > 1 ? [{ ...g, files: left, wasted: g.bytes * (left.length - 1) }] : [])) };
        dupes.wasted = dupes.groups.reduce((t, g) => t + g.wasted, 0);
        await writeFileSafe(dupesFile, JSON.stringify(dupes));
      }
      return { linked: out.filter((o) => o.result === "linked").length, freed: out.reduce((t, o) => t + o.freed, 0), skipped: out.filter((o) => o.result === "skipped").map((o) => ({ path: o.path, reason: o.reason })) };
    } finally {
      fixing = false;
    }
  });
  // "What is this folder?" for a big folder no rule knows (disk-explain.ts): only an anonymised profile goes to the
  // local model (name, parent pattern, extension and age shares), never contents or the full path. Advice only.
  const explained = new Map<string, { profile: FolderProfile; answer: FolderExplanation }>();
  app.post<{ Body: { path?: unknown; lang?: unknown } }>("/api/pc-health/disk/explain", async (req, reply) => {
    const path = String(req.body?.path ?? "");
    const lang = req.body?.lang === "en" ? "en" : "he";
    const idx = await current(await systemDrive());
    if (!idx) return reply.code(404).send({ error: "The drive has not been indexed yet." });
    // Only a folder the index has, and only one no rule knows (the known ones already say what they are).
    if (!path || !browse(idx, path, e)) return reply.code(404).send({ error: "That folder is not in the index." });
    if (riskOf(path, "dir", e).risk !== "none") return reply.code(400).send({ error: "KesherAI already knows this folder." });
    const key = `${lang}:${path}`;
    const hit = explained.get(key);
    if (hit) return hit;
    const ask = s.worker ? undefined : engineAsk({ baseUrl: () => s.engine.baseUrl, apiKey: s.engine.apiKey, ready: () => s.engine.status().running && !!s.engine.status().modelPath, slots: () => s.engine.slots(), parallelChats: () => s.engine.parallelChats(), maxTokens: 400 });
    if (!ask) return reply.code(503).send({ error: "Load a local model first (Models page): the folder is described to it only, on this computer." });
    const profile = await folderProfile(path, e);
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 60_000);
    try {
      const answer = await explainFolder(ask, profile, lang, ac.signal);
      const out = { profile, answer };
      if (explained.size >= 200) explained.delete(explained.keys().next().value!);
      explained.set(key, out);
      return out;
    } catch (err) {
      return reply.code(502).send({ error: `The model did not answer: ${(err as Error).message}` });
    } finally {
      clearTimeout(t);
    }
  });
  /** Frees the quarantine now (instead of after 7 days). */
  app.post("/api/pc-health/disk/trash/free", async () => ({ freed: await purgeTrash(deps, true) }));
  // Read in kesherd when it is on.
  app.get("/api/pc-health/disk/log", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/pc-health/disk/log", reply), reply, async () => ({ log: await readLedger(s.paths.root, 60) })));
}
