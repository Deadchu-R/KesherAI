import { cleanSteps } from "../steps-tool.js";
import { askKesherdFor, kesherdOr, sendFromKesherd } from "../kesherd-port.js";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "../auth.js";
import { PHONE_HIGH_RISK_REFUSED, phoneApproveBlocked } from "../approval-broker.js";
import { askRisk } from "../notify.js";
import { pickCodeModel } from "../code-model.js";
import { ensureLmStudioContext } from "../lmstudio-context.js";
import { detectHardwareCached, freeSpace } from "@kesher/downloads";
import type { KesherServices } from "../services.js";
import { GAME_PAUSE_NOTE, type SelfWorkState } from "../self-work.js";
import type { BoardChange } from "../task-board.js";
import { getWorktreesRoot } from "../session-worktrees.js";
import { SelfWorkWatchdog } from "../self-work-watchdog.js";
import { CooldownHandoff, onClaudeError, type HandoffSettings } from "../cooldown-handoff.js";
import { workSwitch } from "../kesherd-work.js";

/**
 * Self-work: start, follow and stop KesherAI working on a git project by itself.
 * A new project folder and its check command are chosen only on the computer;
 * the phone can start again with the same folder and check, follow, and stop.
 *
 * In the desktop app the work runs in a second, window-less KesherAI (the
 * worker), so updating the app never stops it: these routes check the request
 * here and pass it on to the worker on this computer.
 */
export async function selfWorkRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const host = s.workerHost;
  /** Asks the worker (only when there is one; never a sender-given address). */
  const toWorker = async <T>(path: string, method: "GET" | "POST", body?: unknown, start = false): Promise<T> => {
    const url = start ? await host!.ensure() : host!.url();
    if (!url) return { run: null } as T;
    const r = await fetch(`${url}${path}`, { method, ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) });
    const data = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (!r.ok) throw Object.assign(new Error(data.error ?? `The worker answered ${r.status}.`), { code: r.status });
    return data;
  };
  /** The worker's last run, read from its file while the worker is not running (after it ended or KesherAI restarted). */
  const lastWorkerRun = async (): Promise<SelfWorkState | null> => {
    const raw = await readFile(join(s.paths.root, "worker", "self-work.json"), "utf8").catch(() => "");
    try {
      return raw ? (JSON.parse(raw) as SelfWorkState) : null;
    } catch {
      return null;
    }
  };
  const current = async (): Promise<SelfWorkState | null> => {
    if (!host) return s.selfWork?.current ?? null;
    if (!host.url()) {
      const last = await lastWorkerRun();
      // Not running now, whatever the file last said (the worker ended or KesherAI restarted).
      return last && (last.status === "running" || last.status === "waiting") ? { ...last, status: "stopped", note: last.note ?? "The worker is not running now." } : last;
    }
    return (await toWorker<{ run: SelfWorkState | null }>("/api/self-work", "GET").catch(() => ({ run: null }))).run ?? (await lastWorkerRun());
  };

  app.get("/api/self-work", async () => ({ run: await current(), ...(host ? { worker: !!host.url() } : {}), ...(s.worker ? { version: s.worker.version } : {}) }));

  app.post<{ Body: { repo?: string; goal?: string; hours?: number; check?: string; modelId?: string; worktrees?: string } }>("/api/self-work/start", async (req, reply) => {
    const b = req.body ?? {};
    const repo = resolve(String(b.repo ?? ""));
    const check = String(b.check ?? "").trim();
    const last = await current();
    if (!isLocalRequest(req) && !(last && last.repo === repo && last.check === check)) {
      return reply.code(403).send({ error: "Choose the project and its check on the computer first; from the phone you can start again with the same ones." });
    }
    const home = resolve(homedir());
    if (!b.repo || !isAbsolute(String(b.repo)) || !(repo + sep).startsWith(home + sep)) return reply.code(400).send({ error: "The project must be a folder inside your home folder." });
    // A run makes a copy of the project and installs its packages: on a full disk every check fails (found on the PC
    // with 0.2 GB left: the tests themselves failed) and Windows itself gets unstable.
    // The copies' folder: this app's setting (a worker gets it from the main app, which is a local request).
    const worktrees = (isLocalRequest(req) && typeof b.worktrees === "string" && isAbsolute(b.worktrees) ? b.worktrees : undefined) ?? s.config.selfWorkDir ?? getWorktreesRoot();
    const free = await freeSpace(worktrees ?? repo).catch(() => undefined);
    // 5 GB; the tests set KESHER_SELF_WORK_MIN_GB=0 (they only check the flow, and build machines are often fuller).
    const minGb = Number(process.env.KESHER_SELF_WORK_MIN_GB ?? 5);
    // The agents' low-space guard (drive-guard.ts): paused below 20 GB of the system drive, back above 30 GB. The tests
    // (minGb 0) skip it, like the line below.
    if (minGb > 0 && s.driveGuard?.paused) return reply.code(507).send({ error: "The drive is almost full — agents paused. / הדיסק כמעט מלא — הסוכנים הושהו." });
    if (free !== undefined && free < minGb * 1024 ** 3) return reply.code(507).send({ error: `The drive has only ${(free / 1024 ** 3).toFixed(1)} GB free. Self-work needs at least ${minGb} GB (a copy of the project and its packages). Free some space first.` });
    if (b.modelId !== undefined && typeof b.modelId !== "string") return reply.code(400).send({ error: "modelId is text." });
    const start = { repo, goal: String(b.goal ?? ""), ...(b.hours !== undefined ? { hours: Number(b.hours) } : {}), check, ...(worktrees ? { worktrees } : {}) };
    try {
      // No model chosen: the best one for long coding runs on this computer (see code-model.ts), else the active chat model.
      const auto = b.modelId ? undefined : pickCodeModel(await s.registry.listAllModels().then((r) => r.models.filter((m) => !m.id.startsWith("main/")), () => []));
      // A local LM Studio model must be loaded with room for hours of tool calls (it often loads with 4096 tokens).
      const chosen = b.modelId || auto?.id || s.config.activeModels.chat;
      let contextNote = "";
      if (chosen) {
        const [providerId, ...rest] = chosen.split("/");
        const prov = s.config.providers.find((p) => p.id === providerId) as { baseUrl?: string; apiKey?: string } | undefined;
        if (prov?.baseUrl) {
          const hw = await detectHardwareCached().catch(() => undefined);
          const vramGb = hw ? Math.max(0, ...hw.gpus.map((g) => g.vramTotal)) / 1024 ** 3 : 0;
          const r = await ensureLmStudioContext(prov.baseUrl, rest.join("/"), vramGb >= 20 ? 65_536 : 32_768, prov.apiKey).catch((e: Error) => {
            contextNote = e.message;
            return undefined;
          });
          if (r?.reloaded) contextNote = `${rest.join("/")} was loaded again with ${r.after} tokens of context (it had ${r.before ?? "none"}).`;
        }
      }
      if (host) {
        // The worker uses this app's models.
        const model = chosen;
        const r = await toWorker<{ run: SelfWorkState }>("/api/self-work/start", "POST", { ...start, ...(model ? { modelId: model.startsWith("main/") ? model : `main/${model}` } : {}) }, true);
        return { ...r, ...(auto && !b.modelId ? { picked: auto } : {}), ...(contextNote ? { contextNote } : {}) };
      }
      const sw = s.selfWork;
      if (!sw) return reply.code(503).send({ error: "Self-work is not ready yet." });
      const model = b.modelId || auto?.id;
      return { run: await sw.start({ ...start, ...(model ? { modelId: model } : {}) }), ...(auto && !b.modelId ? { picked: auto } : {}), ...(contextNote ? { contextNote } : {}) };
    } catch (e) {
      return reply.code((e as { code?: number }).code === 409 ? 409 : 400).send({ error: (e as Error).message });
    }
  });

  // Where self-work makes its copies (e.g. a big second drive). Only from this computer.
  app.get("/api/self-work/folder", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/self-work/folder", reply), reply, () => ({ folder: s.config.selfWorkDir ?? null })));
  app.put<{ Body: { folder?: string | null } }>("/api/self-work/folder", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Choose the folder on the computer that runs KesherAI." });
    const f = req.body?.folder;
    if (f) {
      if (!isAbsolute(f)) return reply.code(400).send({ error: "Give a full path, e.g. E:\\KesherAI\\self-work." });
      await mkdir(f, { recursive: true });
      s.config.selfWorkDir = resolve(f);
    } else delete s.config.selfWorkDir;
    await s.saveConfig();
    return { folder: s.config.selfWorkDir ?? null };
  });

  // Resume the last run where it ended (also from the phone: same project, branch and check).
  app.post<{ Body: { hours?: number; game?: boolean } }>("/api/self-work/resume", async (req, reply) => {
    if (host) return toWorker("/api/self-work/resume", "POST", { hours: req.body?.hours, ...(req.body?.game === true ? { game: true } : {}) }, true).catch((e: Error & { code?: number }) => reply.code(e.code ?? 502).send({ error: e.message }));
    if (!s.selfWork) return reply.code(503).send({ error: "Self-work is not available." });
    try {
      return { run: await s.selfWork.resume(Number(req.body?.hours) || 2, req.body?.game === true ? "The game closed: go on where you stopped" : undefined) };
    } catch (e) {
      return reply.code((e as { code?: number }).code ?? 400).send({ error: (e as Error).message });
    }
  });

  // `game`: paused for a game (game-signal.ts), not stopped by the user: it is resumed after the game.
  app.post<{ Body: { game?: unknown } }>("/api/self-work/stop", async (req, reply) => {
    const game = Array.isArray(req.body?.game) ? req.body.game.filter((x): x is string => typeof x === "string").slice(0, 3).map((x) => x.slice(0, 80)) : undefined;
    if (host) return toWorker("/api/self-work/stop", "POST", game ? { game } : {}).catch((e: Error) => reply.code(502).send({ error: e.message }));
    const sw = s.selfWork;
    const run = sw?.current;
    if (sw && run) {
      if (game) await sw.pauseForGame(game);
      else await sw.stop();
      s.conversations.stop(run.convId);
    }
    return { run: sw?.current ?? null };
  });

  // What the run's chat did lately (tools, answers): the worker's chats live in its own folder, so the panel shows this.
  app.get("/api/self-work/log", async () => {
    if (host) return toWorker<{ lines: string[] }>("/api/self-work/log", "GET").catch(() => ({ lines: [], waiting: [] }));
    const run = s.selfWork?.current;
    const opened = run ? await s.conversations.open(run.convId) : undefined;
    const lines = (opened?.session.events ?? [])
      .flatMap((e) => (e.type === "assistant" ? [`💬 ${e.text.replace(/\s+/g, " ").slice(0, 300)}`] : e.type === "tool_call" ? [`🔧 ${e.name} ${JSON.stringify(e.input).slice(0, 120)}`] : e.type === "tool_result" && !e.ok ? [`⚠ ${e.name}: ${String(e.output).replace(/\s+/g, " ").slice(0, 160)}`] : e.type === "approval_request" ? [`✋ ${e.name} waits for approval`] : []))
      .slice(-60);
    const answered = new Set((opened?.session.events ?? []).flatMap((e) => (e.type === "approval_result" ? [e.requestId] : [])));
    const waiting = (opened?.session.events ?? []).filter((e) => e.type === "approval_request" && !answered.has(e.requestId)).map((e) => (e.type === "approval_request" ? { requestId: e.requestId, name: e.name, preview: e.preview.slice(0, 800), reason: e.reason } : null)).filter(Boolean);
    // The task's steps, as the model set them (the same list a chat's Steps pane shows).
    let steps: ReturnType<typeof cleanSteps> = [];
    for (const e of [...(opened?.session.events ?? [])].reverse()) {
      // The `todo` list (the agent's live task list); set_steps in runs from before it.
      if (e.type === "todo") {
        steps = e.items.map((i) => ({ text: i.title, status: i.state === "in_progress" ? "doing" : i.state }));
        break;
      }
      if (e.type !== "tool_call" || e.name !== "set_steps") continue;
      try {
        steps = cleanSteps((e.input as { steps?: unknown }).steps);
      } catch {
        continue;
      }
      break;
    }
    return { lines: lines.filter((l) => !l.startsWith("🔧 set_steps") && !l.startsWith("🔧 todo ")), waiting, steps };
  });

  // Approve or deny what the run waits for (the worker's chat has no window of its own).
  app.post<{ Body: { requestId?: string; decision?: string; fromPhone?: boolean } }>("/api/self-work/approve", async (req, reply) => {
    const requestId = String(req.body?.requestId ?? "");
    const decision = req.body?.decision === "allow" ? "allow" : "deny";
    if (!/^[\w-]{8,64}$/.test(requestId)) return reply.code(400).send({ error: "Which request?" });
    // The worker sees this app as a local caller, so where the answer came from goes with it (it can only add the check).
    const fromPhone = req.body?.fromPhone === true || !isLocalRequest(req);
    if (host) return toWorker("/api/self-work/approve", "POST", { requestId, decision, ...(fromPhone ? { fromPhone } : {}) }).catch((e: Error & { code?: number }) => reply.code(e.code === 403 ? 403 : 502).send({ error: e.message }));
    const run = s.selfWork?.current;
    const opened = run ? await s.conversations.open(run.convId) : undefined;
    // Settings › Phone › block high-risk approvals, as on the chat's own card.
    const ev = opened?.session.events.find((e) => e.type === "approval_request" && e.requestId === requestId);
    if (ev?.type === "approval_request" && phoneApproveBlocked(ev, { setting: s.config.blockHighRiskPhone, local: !fromPhone, decision, forceHigh: !!askRisk(ev) })) {
      return reply.code(403).send({ error: PHONE_HIGH_RISK_REFUSED, desktopOnly: true });
    }
    if (!opened?.session.approve(requestId, decision)) return reply.code(404).send({ error: "That request is no longer waiting." });
    return { ok: true };
  });

  // The worker's notifications go out through the main app (it has the phone set up). Only from this computer.
  app.post<{ Body: { title?: string; body?: string; path?: string } }>("/api/self-work/notify", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on this computer." });
    const b = req.body ?? {};
    await s.notifier.send({ title: String(b.title ?? "").slice(0, 120), body: String(b.body ?? "").slice(0, 500), path: /^#\/c\/[\w-]+$/.test(String(b.path ?? "")) ? String(b.path) : "#/code", tags: ["robot"] }).catch(() => undefined);
    return { ok: true };
  });

  // Worker only: move to the newer version after the current item (the main app asks after it updated).
  app.post("/api/self-work/upgrade", async (req, reply) => {
    if (!isLocalRequest(req) || !s.worker) return reply.code(403).send({ error: "Only the worker, from this computer." });
    s.worker.upgrade();
    return { ok: true };
  });

  // The shared task board: Roee sees it and can add, reopen or note from KesherAI (and the phone).
  // kesherd reads the same file when it is on; a worker's board is in the main app's folder, so it reads its own.
  app.get("/api/self-work/board", async (_req, reply) => {
    if (!s.board) return reply.code(503).send({ error: "No board." });
    const board = s.board;
    if (s.worker) return board.read();
    return kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/self-work/board", reply), reply, () => board.read());
  });
  // Where the board file is on this computer (the + menu's "the board file itself"), for this computer only.
  app.get("/api/self-work/board/file", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    if (!s.board) return reply.code(503).send({ error: "No board." });
    return { file: s.board.file };
  });
  app.post<{ Body: { changes?: BoardChange[]; rev?: number; as?: string } }>("/api/self-work/board", async (req, reply) => {
    if (!s.board) return reply.code(503).send({ error: "No board." });
    const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
    // Claude works the board through this computer's KesherAI too: it says so, so its tasks show as Claude's and not
    // as Roee's ("In progress · You" looked like self-work had not finished). Only from this computer.
    const by = req.body?.as === "claude" && isLocalRequest(req) ? "claude" : "roee";
    try {
      return await s.board.change(by, changes, typeof req.body?.rev === "number" ? req.body.rev : undefined);
    } catch (e) {
      return reply.code((e as { code?: number }).code === 409 ? 409 : 400).send({ error: (e as Error).message });
    }
  });

  // ---------- The local model carries tasks while Claude cools down (cooldown-handoff.ts) ----------
  // The main app only: a worker runs self-work, it does not decide what to hand over.
  if (!s.worker && s.board) {
    const board = s.board;
    const settings = (): HandoffSettings => ({ ...s.config.cooldownHandoff });
    // Self-work is started and stopped through its own routes, so every check (home folder, disk, model) holds.
    const local = async (method: "POST", url: string, payload: unknown) => {
      const r = await app.inject({ method, url, payload: payload as Record<string, unknown>, headers: { host: "localhost" }, remoteAddress: "127.0.0.1" });
      if (r.statusCode >= 400) throw new Error((r.json() as { error?: string }).error ?? `Self-work answered ${r.statusCode}.`);
    };
    const handoff = new CooldownHandoff({
      file: join(s.paths.root, "cooldown-handoff.json"),
      settings,
      board: async () => (await board.read()).tasks,
      inbox: async () => (s.taskInbox ? await s.taskInbox.list() : []),
      selfWork: async () => {
        const run = await current();
        return { running: !!run && (run.status === "running" || run.status === "waiting"), ...(run ? { goal: run.goal } : {}) };
      },
      startSelfWork: (o) => local("POST", "/api/self-work/start", o),
      stopSelfWork: () => local("POST", "/api/self-work/stop", {}),
      mark: async (t, toLocal) => {
        if (t.inboxId && s.taskInbox) {
          await s.taskInbox.reassign(t.inboxId, toLocal ? "local" : "opus");
          return;
        }
        const now = (await board.read()).tasks.find((x) => x.id === t.boardId);
        const changes: BoardChange[] = [{ op: "edit", id: t.boardId, forKesher: toLocal }];
        // Given back while self-work still held it: free it for Claude.
        if (!toLocal && now?.status === "claimed" && now.owner === "kesher") changes.push({ op: "release", id: t.boardId });
        await board.change("kesher", changes);
      },
      notify: (title, body) => s.notifier.send({ title, body, path: "#/code", tags: ["robot"] }).then(() => undefined),
    });
    onClaudeError((modelId, message) => void handoff.noteError(modelId, message).catch(() => undefined));
    handoff.start();
    app.addHook("onClose", async () => {
      handoff.close();
      onClaudeError(undefined);
    });

    // The banner and the page: whether Claude is cooling down, until when, and what the local model took.
    app.get("/api/cooldown", async () => handoff.view());
    // Claude is cooling down until a time (from the page, the phone, or Claude itself through KesherAI's connector).
    app.put<{ Body: { until?: string; minutes?: number; reason?: string; source?: string } }>("/api/cooldown", async (req, reply) => {
      const b = req.body ?? {};
      const now = Date.now();
      const until = typeof b.until === "string" ? Date.parse(b.until) : now + Number(b.minutes) * 60_000;
      if (!Number.isFinite(until) || until <= now || until > now + 14 * 24 * 3_600_000) return reply.code(400).send({ error: "Give a time in the next 14 days (until, or minutes)." });
      await handoff.set(until, b.source === "claude" ? "claude" : "manual", typeof b.reason === "string" ? b.reason : undefined);
      return handoff.view();
    });
    // Claude is back: what the local model did not finish goes back to it.
    app.delete("/api/cooldown", async () => {
      await handoff.clear();
      return handoff.view();
    });
    // The hand-off's settings. The project and its check are chosen on the computer only (as for self-work); on/off,
    // tasks per day and per run from the phone too.
    app.put<{ Body: Partial<HandoffSettings> }>("/api/cooldown/settings", async (req, reply) => {
      const b = req.body ?? {};
      const c = s.config.cooldownHandoff;
      const here = isLocalRequest(req);
      if ((b.repo !== undefined || b.check !== undefined) && !here) return reply.code(403).send({ error: "Choose the project and its check on the computer." });
      if (b.repo !== undefined) {
        const repo = String(b.repo).trim();
        if (repo && (!isAbsolute(repo) || !(resolve(repo) + sep).startsWith(resolve(homedir()) + sep))) return reply.code(400).send({ error: "The project must be a folder inside your home folder." });
        c.repo = repo ? resolve(repo) : "";
      }
      if (b.check !== undefined) c.check = String(b.check).trim().slice(0, 300);
      if (typeof b.enabled === "boolean") c.enabled = b.enabled;
      const int = (v: unknown, lo: number, hi: number) => (Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : undefined);
      if (b.dailyCap !== undefined) c.dailyCap = int(b.dailyCap, 1, 50) ?? c.dailyCap;
      if (b.batch !== undefined) c.batch = int(b.batch, 1, 10) ?? c.batch;
      await s.saveConfig();
      void handoff.tick().catch(() => undefined);
      return handoff.view();
    });
  }
  // The watchdog (self-work-watchdog.ts): tasks handed to the local model wait for self-work, so a run that died must
  // not stay dead. Restarts it with a growing wait, hands the tasks on when it stays down. Not in the worker itself.
  if (!s.worker) {
    // A game started (heavy-app.ts `stopRuns`): the running self-work run is paused and put back, then resumed after.
    let pausedForGame = false;
    s.pauseRunsForGame = async (on, apps) => {
      const r = await current().catch(() => null);
      if (on) {
        if (!r || (r.status !== "running" && r.status !== "waiting")) return [];
        if (host) await toWorker("/api/self-work/stop", "POST", { game: apps });
        else if (s.selfWork) {
          await s.selfWork.pauseForGame(apps);
          s.conversations.stop(r.convId);
        }
        pausedForGame = true;
        return [`self-work: ${r.goal.slice(0, 60)}`];
      }
      if (!pausedForGame) return [];
      pausedForGame = false;
      // The watchdog may have resumed it already: a run that works again is left alone.
      if (!r || r.status === "running" || r.status === "waiting" || !(r.note ?? "").startsWith(GAME_PAUSE_NOTE)) return [];
      if (host) await toWorker("/api/self-work/resume", "POST", { hours: 2, game: true }, true);
      else await s.selfWork?.resume(2, "The game closed: go on where you stopped");
      return [];
    };
  }
  if (!s.worker && s.taskInbox) {
    const inbox = s.taskInbox;
    const selfWorkRun = async () => {
      const r = await current();
      // The inbox's local line must not wait for a run that is not working (slotFree).
      s.selfWorkDown = !(r && (r.status === "running" || r.status === "waiting"));
      return r ? { status: r.status, ...(r.endedAt ? { endedAt: r.endedAt } : {}), ...(r.note ? { note: r.note } : {}) } : undefined;
    };
    const selfWorkRestart = async (why: string): Promise<void> => {
      const r = await current();
      if (r?.status === "done") {
        // The goal was met but tasks wait for the local model: a new run with the same goal.
        // The run's copy goes where the Start button puts it (the self-work folder setting, else the worktrees drive), never
        // the `<project>-self-work` default next to the project on C: (14.12: a restart left 1.9 GB there).
        const worktrees = s.config.selfWorkDir ?? getWorktreesRoot();
        const again = { repo: r.repo, goal: r.goal, check: r.check, hours: 2, ...(r.modelId ? { modelId: r.modelId } : {}), ...(worktrees ? { worktrees } : {}) };
        if (host) await toWorker("/api/self-work/start", "POST", again, true);
        else if (s.selfWork) await s.selfWork.start(again);
        else throw new Error("Self-work is not available.");
        return;
      }
      if (host) await toWorker("/api/self-work/resume", "POST", { hours: 2 }, true);
      else if (s.selfWork) await s.selfWork.resume(2, `The watchdog restarted this run (${why.slice(0, 120)})`);
      else throw new Error("Self-work is not available.");
    };
    s.selfWorkLoop = { selfWorkRun, selfWorkRestart };
    const dog = new SelfWorkWatchdog({
      localQueued: () => inbox.localQueuedCount(),
      run: selfWorkRun,
      busy: () => inbox.busyNow(),
      restart: selfWorkRestart,
      handOff: (why) => inbox.releaseLocalQueue(why),
      notify: (title, body) => void s.notifier.send({ title, body, path: "#/self-work", tags: ["robot"], ...(title.startsWith("✋") ? { phone: true } : {}) }).catch(() => undefined),
    });
    // Unless kesherd runs it (kesherd-work.ts).
    const work = workSwitch({ config: s.config, dataDir: s.paths.root, link: () => s.kesherd });
    void work.start("self-work-watchdog", () => dog.start());
    app.addHook("onClose", async () => {
      work.stop();
      dog.stop();
    });
  }
}
