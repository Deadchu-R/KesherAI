/**
 * The app's side of the download list in kesherd (docs/KESHERD.md, "The download list"). With `kesherd.enabled` on,
 * {@link KesherdDownloads.restore} hands the list to kesherd, which then owns it: this class is its client, with the
 * same methods as the app's own queue. kesherd fetches models into the model folders itself; the other downloads it
 * gives back to be fetched here, and hears how they go. With the setting off, or when kesherd cannot take the list,
 * it is the app's own queue, unchanged.
 */
import { randomUUID } from "node:crypto";
import { stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { DownloadManager, classifyDownloadError, freeSpace, removeParts, sha256File, type DownloadJob, type DownloadRequest, type QueueMove } from "@kesher/downloads";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";

/** What the client needs from the app. */
export interface KesherdDownloadsDeps {
  /** Whether and where kesherd runs. */
  options: () => KesherdPortOptions;
  /** The app's data folder. */
  dataDir: string;
  /** The Hugging Face token now. */
  token: () => string | undefined;
  /** Whether `kesherd.owners.models` is `kesherd`: only then kesherd's Check and Repair act as the app's own queue's. */
  modelsOwned?: () => boolean;
}

/** kesherd's lease (20 s) and a margin: after this long without an answer it has let go of the list. */
const GIVE_UP_MS = 25_000;
/** How often a follow is asked again while another kesherd still holds the list. */
const TAKE_EVERY_MS = 2_000;

/** A job as kesherd answers it. */
interface Wire extends Omit<DownloadJob, "label" | "url" | "dest" | "errorKind"> {
  req: DownloadRequest;
  by: "app" | "kesherd";
}

interface View {
  version: number;
  jobs: Wire[];
  fetch: Array<{ id: string; limit: number }>;
}

interface Mirror {
  job: DownloadJob;
  req: DownloadRequest;
  by: "app" | "kesherd";
  /** kesherd has it (an entry only here is never taken as dismissed). */
  known: boolean;
}

/** The app's download queue, or the client of kesherd's. */
export class KesherdDownloads extends DownloadManager {
  private mode: "local" | "attaching" | "remote" = "local";
  private deps?: KesherdDownloadsDeps;
  private readonly mirror = new Map<string, Mirror>();
  /** Fetches what kesherd leaves to the app: no list file, its order and limits are kesherd's. */
  private helper?: DownloadManager;
  private readonly reports = new Map<string, Record<string, unknown>>();
  private readonly hashing = new Map<string, AbortController>();
  private readonly roomChecked = new Set<string>();
  /** The commands, one after another. */
  private chain: Promise<unknown> = Promise.resolve();
  private listFile = "";
  private stopped = false;

  /** The waits between follows; tests shorten them. */
  timing = { giveUpMs: GIVE_UP_MS, takeEveryMs: TAKE_EVERY_MS, idleWait: 4, pauseMs: 200 };

  /** Says whether and where kesherd runs; without it the class is the app's own queue. */
  useKesherd(deps: KesherdDownloadsDeps): void {
    this.deps = deps;
  }

  /** @returns Whether kesherd holds the list now. */
  get inKesherd(): boolean {
    return this.mode === "remote";
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override async restore(file: string): Promise<number> {
    this.listFile = file;
    if (!this.deps?.options().enabled) return super.restore(file);
    this.mode = "attaching";
    const taken = this.take();
    this.chain = taken;
    const view = await taken;
    if (!view) return this.fallBack();
    this.mode = "remote";
    this.apply(view, new Set());
    void this.follow(view.version);
    return view.jobs.length;
  }

  /** One request to kesherd: the answer, `"refused"` (409) or undefined (no answer). */
  private async ask(body: Record<string, unknown>): Promise<View | "refused" | undefined> {
    const deps = this.deps!;
    try {
      const answer = await askKesherdStore("POST", "/v1/downloads", body, deps.dataDir, { ...deps.options(), timeoutMs: 10_000 });
      if (!answer) return undefined;
      return answer.status === 409 ? "refused" : (JSON.parse(answer.body) as View);
    } catch {
      return undefined;
    }
  }

  private settings(): Record<string, unknown> {
    const busy = this.busySource();
    return {
      limit: this.limit,
      parts: this.parts,
      concurrency: this.maxConcurrent,
      slowWhenBusy: this.slowWhenBusy,
      busyShare: this.busyShare,
      verifyBig: this.verifyBig,
      chat: busy.chat,
      playing: busy.playing,
      hfToken: this.deps?.token() ?? "",
      modelsOwned: this.deps?.modelsOwned?.() === true,
    };
  }

  /** Takes the list, waiting out a kesherd that still holds it (an app that was ended). */
  private async take(): Promise<View | undefined> {
    const end = Date.now() + this.timing.giveUpMs;
    for (;;) {
      const view = await this.ask({ op: "take", ...this.settings() });
      if (view !== "refused") return view;
      if (Date.now() >= end) return undefined;
      await sleep(this.timing.takeEveryMs);
    }
  }

  /** The app's own queue takes the list again: kesherd does not hold it (refused, never there, or its lease is over). */
  private async fallBack(): Promise<number> {
    // In case kesherd took the list and only its answer was lost: it lets go before anything here writes.
    await this.ask({ op: "release" });
    this.mode = "local";
    for (const ctrl of this.hashing.values()) ctrl.abort();
    if (this.helper) {
      for (const id of this.helper.list().map((j) => j.id)) this.helper.cancel(id);
      // The stopped downloads close their files.
      await sleep(500);
    }
    const early = [...this.mirror.values()].filter((m) => !m.known);
    this.mirror.clear();
    this.reports.clear();
    const restored = await super.restore(this.listFile);
    for (const m of early) {
      if (!super.list().some((j) => j.dest === m.req.dest)) super.enqueue(m.req, m.job.status === "paused", m.job.id);
    }
    return restored;
  }

  /** Follows kesherd's list while it holds it, and fetches what it leaves to the app. */
  private async follow(since: number): Promise<void> {
    let lost = 0;
    while (this.mode === "remote" && !this.stopped) {
      const known = new Set([...this.mirror].filter(([, m]) => m.known).map(([id]) => id));
      const busy = [...this.mirror.values()].some((m) => ["queued", "downloading", "verifying"].includes(m.job.status));
      const reports = [...this.reports.values()];
      this.reports.clear();
      let view = await this.ask({ op: "follow", since, wait: reports.length ? 0 : busy ? 1 : this.timing.idleWait, settings: this.settings(), ...(reports.length ? { reports } : {}) });
      if (this.mode !== "remote" || this.stopped) return;
      // Not held: kesherd restarted, or the lease ran out while this computer slept.
      if (view === "refused") view = await this.take();
      if (view) {
        lost = 0;
        since = view.version;
        this.apply(view, known);
      } else {
        for (const r of reports) if (!this.reports.has(r.id as string)) this.reports.set(r.id as string, r);
        lost ||= Date.now();
        if (Date.now() - lost >= this.timing.giveUpMs) return void (await this.fallBack());
      }
      await sleep(this.timing.pauseMs);
    }
  }

  /** Takes kesherd's list as it is; `known` are the jobs it had before this answer was asked for. */
  private apply(view: View, known: Set<string>): void {
    const next = new Map<string, Mirror>();
    const changed: DownloadJob[] = [];
    for (const { req, by, ...rest } of view.jobs) {
      const old = this.mirror.get(rest.id);
      const job: DownloadJob = {
        ...rest,
        label: req.label ?? req.dest,
        url: req.url,
        dest: req.dest,
        ...(req.sha256 ? { sha256: req.sha256 } : {}),
        ...(req.hub ? { fromHub: true as const } : {}),
        ...(rest.error ? { errorKind: classifyDownloadError(rest.error) } : {}),
      };
      next.set(job.id, { job, req: old?.req ?? req, by, known: true });
      if (JSON.stringify(old?.job) !== JSON.stringify(job)) changed.push(job);
    }
    // Added here and not yet in kesherd's answer: kept, unless kesherd had it and dropped it.
    for (const [id, m] of this.mirror) if (!next.has(id) && !known.has(id)) next.set(id, m);
    this.mirror.clear();
    for (const [id, m] of next) this.mirror.set(id, m);
    for (const job of changed) this.emit("update", { ...job });
    this.fetchOwn(view.fetch);
    void this.checkRoom();
  }

  /** The app's clear "not enough space" for what kesherd fetches, before it lays the file out. */
  private async checkRoom(): Promise<void> {
    for (const { job, by } of this.mirror.values()) {
      if (by !== "kesherd" || job.status !== "downloading" || !job.total || this.roomChecked.has(job.id)) continue;
      this.roomChecked.add(job.id);
      if (await stat(`${job.dest}.part`).then(() => true, () => false)) continue;
      const free = await freeSpace(dirname(job.dest));
      const need = job.total - job.received;
      if (free !== undefined && free < need + Math.min(256 * 1024 ** 2, need)) {
        this.send({ op: "act", id: job.id, act: "fail", message: `Not enough disk space: this needs ${gb(need)}, and only ${gb(free)} is free on that drive. Free up space or choose another models folder, then press Retry.` });
      }
    }
  }

  /** Starts, limits and stops the downloads kesherd left to the app. */
  private fetchOwn(fetch: View["fetch"]): void {
    if (!fetch.length && !this.helper && !this.hashing.size) return;
    const helper = (this.helper ??= this.newHelper());
    const wanted = new Set(fetch.map((f) => f.id));
    for (const j of helper.list()) if (!wanted.has(j.id) && ["queued", "downloading", "verifying"].includes(j.status)) helper.cancel(j.id);
    for (const [id, ctrl] of this.hashing) if (!wanted.has(id)) ctrl.abort();
    helper.parts = this.parts;
    helper.verifyBig = this.verifyBig;
    // The helper shares its limit between its own jobs; kesherd already said each one's share.
    helper.limit = (fetch[0]?.limit ?? 0) * fetch.length;
    helper.setConcurrency(Math.max(1, fetch.length));
    for (const { id } of fetch) {
      const m = this.mirror.get(id);
      if (!m || this.hashing.has(id)) continue;
      const own = helper.get(id);
      if (own && ["queued", "downloading", "verifying"].includes(own.status)) continue;
      if (m.job.status === "verifying") void this.hash(m);
      else if (own?.status === "done" || own?.status === "failed") this.report(own);
      else if (own) helper.retry(id);
      else {
        const headers = m.req.headers ?? this.headersFor(m.req);
        helper.enqueue({ ...m.req, ...(headers ? { headers } : {}) }, false, id);
      }
    }
  }

  private newHelper(): DownloadManager {
    const helper = new DownloadManager(1);
    helper.slowWhenBusy = false;
    helper.on("update", (job) => this.report(job));
    return helper;
  }

  private report(job: DownloadJob): void {
    if (!["downloading", "verifying", "done", "failed"].includes(job.status)) return;
    const { id, status, received, total, speed, etaSeconds, verified, error, integrity } = job;
    this.reports.set(id, { id, status, received, total, speed, etaSeconds, verified, error, integrity });
  }

  /** The Verify button for a file the app fetched. */
  private async hash(m: Mirror): Promise<void> {
    const { id, dest, sha256 } = m.job;
    const ctrl = new AbortController();
    this.hashing.set(id, ctrl);
    try {
      const got = await sha256File(dest, (verified) => {
        if (ctrl.signal.aborted) throw new Error("Stopped.");
        this.reports.set(id, { id, status: "verifying", verified });
      });
      this.reports.set(id, { id, status: "done", integrity: got === sha256?.toLowerCase() ? "ok" : "bad" });
    } catch (e) {
      if (!ctrl.signal.aborted) this.reports.set(id, { id, status: "failed", error: (e as Error).message });
    } finally {
      this.hashing.delete(id);
    }
  }

  /** A command for kesherd, after the ones before it. */
  private send(body: Record<string, unknown>): void {
    this.chain = this.chain.then(async () => {
      if (this.mode !== "remote") return;
      const answer = await this.ask(body);
      const m = this.mirror.get(body.id as string);
      if (body.op === "add" && m) {
        if (answer && answer !== "refused") m.known = true;
        else {
          m.job = { ...m.job, status: "failed", error: "kesherd did not take this download. Press Retry." };
          this.emit("update", { ...m.job });
        }
      }
    });
  }

  /** Shows a command's effect at once; kesherd's next answer is what counts. */
  private show(m: Mirror, patch: Partial<DownloadJob>): void {
    m.job = { ...m.job, ...patch };
    this.emit("update", { ...m.job });
  }

  private act(id: string, act: string, allowed: (job: DownloadJob) => boolean, patch?: Partial<DownloadJob>, more: Record<string, unknown> = {}): boolean {
    const m = this.mirror.get(id);
    if (!m || !allowed(m.job)) return false;
    if (patch) this.show(m, patch);
    this.send({ op: "act", id, act, ...more });
    return true;
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override enqueue(req: DownloadRequest, paused = false, id: string = randomUUID()): DownloadJob {
    if (this.mode === "local") return super.enqueue(req, paused, id);
    const job: DownloadJob = {
      id,
      label: req.label ?? req.dest,
      url: req.url,
      dest: req.dest,
      status: paused ? "paused" : "queued",
      received: 0,
      ...(req.size !== undefined ? { total: req.size } : {}),
      speed: 0,
      ...(req.sha256 ? { sha256: req.sha256 } : {}),
      ...(req.hub ? { fromHub: true as const } : {}),
    };
    this.mirror.set(id, { job, req, by: "app", known: false });
    this.emit("update", { ...job });
    // Header names only: they tell kesherd whose download it is; the values stay here.
    const headers = req.headers ? Object.fromEntries(Object.keys(req.headers).map((k) => [k, ""])) : undefined;
    this.send({ op: "add", id, paused, req: { ...req, ...(headers ? { headers } : {}) } });
    return { ...job };
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override list(): DownloadJob[] {
    return this.mode === "local" ? super.list() : [...this.mirror.values()].map((m) => ({ ...m.job }));
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override get(id: string): DownloadJob | undefined {
    if (this.mode === "local") return super.get(id);
    const m = this.mirror.get(id);
    return m ? { ...m.job } : undefined;
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override hubOf(id: string): { repo: string; path: string } | undefined {
    return this.mode === "local" ? super.hubOf(id) : this.mirror.get(id)?.req.hub;
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override cancel(id: string): boolean {
    if (this.mode === "local") return super.cancel(id);
    if (this.mirror.get(id)?.job.status === "verifying") return this.act(id, "cancel", () => true);
    return this.act(id, "cancel", (j) => !["done", "failed", "cancelled"].includes(j.status), { status: "cancelled", speed: 0 });
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override pause(id: string): boolean {
    if (this.mode === "local") return super.pause(id);
    return this.act(id, "pause", (j) => j.status === "queued" || j.status === "downloading", { status: "paused", speed: 0 });
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override retry(id: string): DownloadJob | undefined {
    if (this.mode === "local") return super.retry(id);
    this.helper?.dismiss(id);
    this.roomChecked.delete(id);
    this.act(id, "retry", (j) => j.status === "failed" || j.status === "cancelled" || j.status === "paused", { status: "queued", speed: 0 });
    return this.get(id);
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override async restart(id: string): Promise<DownloadJob | undefined> {
    if (this.mode === "local") return super.restart(id);
    const m = this.mirror.get(id);
    if (!m || !["failed", "cancelled", "paused"].includes(m.job.status)) return this.get(id);
    if (m.by === "app") await removeParts(`${m.req.dest}.part`);
    this.helper?.dismiss(id);
    this.act(id, "restart", () => true, { status: "queued", speed: 0, received: 0 });
    return this.get(id);
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override move(id: string, to: QueueMove): boolean {
    if (this.mode === "local") return super.move(id, to);
    const queued = [...this.mirror.values()].filter((m) => m.job.status === "queued");
    if (!queued.some((m) => m.job.id === id) || (typeof to === "number" && !Number.isInteger(to))) return false;
    return this.act(id, "move", () => true, undefined, { to });
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override pauseAll(): number {
    if (this.mode === "local") return super.pauseAll();
    const ids = this.list().filter((j) => j.status === "queued" || j.status === "downloading").map((j) => j.id);
    for (const id of ids) this.show(this.mirror.get(id)!, { status: "paused", speed: 0 });
    this.send({ op: "act", act: "pauseAll" });
    return ids.length;
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override resumeAll(): number {
    if (this.mode === "local") return super.resumeAll();
    const ids = this.list().filter((j) => j.status === "paused").map((j) => j.id);
    for (const id of ids) {
      this.helper?.dismiss(id);
      this.show(this.mirror.get(id)!, { status: "queued" });
    }
    this.send({ op: "act", act: "resumeAll" });
    return ids.length;
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override dismiss(id: string): boolean {
    if (this.mode === "local") return super.dismiss(id);
    const m = this.mirror.get(id);
    if (!m || ["downloading", "verifying", "queued"].includes(m.job.status)) return false;
    this.mirror.delete(id);
    this.helper?.dismiss(id);
    this.send({ op: "act", id, act: "dismiss" });
    return true;
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override setDontSlow(id: string, on: boolean): boolean {
    if (this.mode === "local") return super.setDontSlow(id, on);
    return this.act(id, "dontSlow", () => true, on ? { dontSlow: true } : undefined, { on });
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override async verify(id: string, resolveHash?: () => Promise<string | undefined>): Promise<DownloadJob | "no-hash" | "busy" | undefined> {
    if (this.mode === "local") return super.verify(id, resolveHash);
    const m = this.mirror.get(id);
    if (!m) return undefined;
    if (m.job.status !== "done") return "busy";
    const sha256 = m.job.sha256 ?? (await resolveHash?.().catch(() => undefined));
    if (!sha256) return "no-hash";
    m.req = { ...m.req, sha256 };
    this.helper?.dismiss(id);
    const { integrity: _, ...job } = m.job;
    m.job = job;
    this.act(id, "verify", () => true, { sha256, status: "verifying", verified: 0 }, { sha256 });
    return this.get(id);
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override async repair(id: string): Promise<DownloadJob | "not-bad" | undefined> {
    if (this.mode === "local") return super.repair(id);
    const m = this.mirror.get(id);
    if (!m) return undefined;
    if (m.job.status !== "done" || m.job.integrity !== "bad") return "not-bad";
    // The user pressed Repair: the file that differs is downloaded again whole (kesherd does it for its own).
    if (m.by === "app") await Promise.all([unlink(m.req.dest).catch(() => undefined), removeParts(`${m.req.dest}.part`)]);
    this.helper?.dismiss(id);
    const { integrity: _, repair: __, ...job } = m.job;
    m.job = job;
    this.act(id, "repair", () => true, { status: "queued", received: 0 });
    return this.get(id);
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override refreshBusy(): void {
    // In kesherd the busy state goes with every follow.
    if (this.mode === "local") super.refreshBusy();
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override needsBusyWatch(): boolean {
    return this.mode === "local" && super.needsBusyWatch();
  }

  /** As {@link DownloadManager}, or through kesherd while it holds the list. */
  override async flush(): Promise<void> {
    if (this.mode === "local") return super.flush();
    await this.chain;
    this.stopped = true;
    for (const j of this.helper?.list() ?? []) this.helper!.cancel(j.id);
    for (const ctrl of this.hashing.values()) ctrl.abort();
    if (this.mode === "remote") await this.ask({ op: "release" });
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0)} GB`;
