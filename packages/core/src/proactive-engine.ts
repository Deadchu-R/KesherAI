/**
 * The proactive task engine: long-running jobs that write a checkpoint after each step and so survive an app restart,
 * and the digests (a daily reflection, and one per finished job) posted to the Task Inbox's digest list.
 *
 * Scheduled tasks and reminders already live in timers.json (chat-timers.ts) and fire again after a restart. This
 * file adds what that store lacks: a job that was running when the app closed is found on the next start, resumed
 * from its last checkpoint (`step`, `data`), and its result is posted as a digest entry, read at GET
 * /api/task-inbox/proactive. No model call is made here; the job's `resume` handler does the work.
 */
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { ScheduledRun } from "./chat-timers.js";

/** One long-running job with its last checkpoint. */
export interface ProactiveJob {
  id: string;
  /** Which handler resumes it (e.g. "research"). */
  kind: string;
  title: string;
  status: "running" | "done" | "failed";
  /** Steps finished so far; the job resumes at this step. */
  step: number;
  /** Small JSON state the handler needs to go on (no secrets). */
  data: Record<string, unknown>;
  startedAt: number;
  checkpointAt: number;
  /** How many times it was resumed after a restart. */
  resumed: number;
  /** The result or error, once it ends. */
  note?: string;
}

/** One digest entry in the Task Inbox. */
export interface ProactiveDigest {
  id: string;
  at: number;
  kind: "job" | "reflection";
  title: string;
  body: string;
}

/** The most digest entries and finished jobs kept. */
export const PROACTIVE_KEPT = 60;
/** A job is not resumed more often than this (a job that kills the app each time must not loop for ever). */
export const PROACTIVE_MAX_RESUMES = 3;
/** The daily reflection is posted from this local hour on. */
export const REFLECTION_HOUR = 20;

/** Resumes one job from its checkpoint; it calls `checkpoint` after each step and returns the result line. */
export type JobHandler = (job: ProactiveJob, checkpoint: (step: number, data?: Record<string, unknown>) => Promise<void>) => Promise<string>;

/** What the engine runs on. */
export interface ProactiveDeps {
  /** The past runs of scheduled tasks, for the reflection. */
  runs?: () => ScheduledRun[];
  /** Called after a digest is posted (e.g. to tell the phone). */
  onDigest?: (d: ProactiveDigest) => void;
}

interface Stored {
  jobs: ProactiveJob[];
  digests: ProactiveDigest[];
  /** The local day ("2026-12-20") the reflection was last posted. */
  reflectionDay?: string;
}

/** @returns The local day as "YYYY-MM-DD". */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Reads the stored digests (the route uses it; no engine needed).
 *
 * @param file - proactive.json.
 * @returns The digests, newest first.
 */
export async function readDigests(file: string): Promise<ProactiveDigest[]> {
  const s = await load(file);
  return [...s.digests].reverse();
}

async function load(file: string): Promise<Stored> {
  try {
    const j = JSON.parse(await readFile(file, "utf8")) as Partial<Stored>;
    return {
      jobs: Array.isArray(j.jobs) ? j.jobs.filter((x) => x && typeof x.id === "string" && typeof x.step === "number") : [],
      digests: Array.isArray(j.digests) ? j.digests.filter((x) => x && typeof x.id === "string" && typeof x.at === "number") : [],
      ...(typeof j.reflectionDay === "string" ? { reflectionDay: j.reflectionDay } : {}),
    };
  } catch {
    return { jobs: [], digests: [] };
  }
}

/** Keeps the jobs and digests in one file and resumes unfinished jobs on start. */
export class ProactiveEngine {
  private s: Stored = { jobs: [], digests: [] };
  private saving = Promise.resolve();
  private clock?: NodeJS.Timeout;
  private handlers = new Map<string, JobHandler>();

  /**
   * @param file - proactive.json in KesherAI's data folder.
   * @param deps - Past runs and the digest hook.
   * @param now - The clock (tests move it).
   */
  constructor(
    private readonly file: string,
    private readonly deps: ProactiveDeps = {},
    private readonly now: () => number = Date.now,
  ) {}

  /** Registers the handler that runs and resumes jobs of `kind`. */
  register(kind: string, handler: JobHandler): void {
    this.handlers.set(kind, handler);
  }

  /** Reads the file, resumes the jobs the last run left "running", and starts the hourly reflection check. */
  async start(): Promise<void> {
    this.s = await load(this.file);
    for (const j of this.s.jobs.filter((x) => x.status === "running")) void this.run(j, true);
    this.clock = setInterval(() => void this.reflect().catch(() => undefined), 3_600_000);
    this.clock.unref?.();
    void this.reflect().catch(() => undefined);
  }

  /** Stops the clock. */
  stop(): void {
    if (this.clock) clearInterval(this.clock);
  }

  /** @returns The jobs, newest first. */
  jobs(): ProactiveJob[] {
    return [...this.s.jobs].reverse();
  }

  /** @returns The digests, newest first. */
  digests(): ProactiveDigest[] {
    return [...this.s.digests].reverse();
  }

  /**
   * Starts a job: it is saved first (so a crash right away still finds it), then run in the background.
   *
   * @param kind - The registered handler.
   * @param title - Shown in the digest.
   * @param data - The handler's starting state.
   * @returns The job.
   */
  async begin(kind: string, title: string, data: Record<string, unknown> = {}): Promise<ProactiveJob> {
    const t = this.now();
    const job: ProactiveJob = { id: randomUUID().slice(0, 8), kind, title: title.slice(0, 120), status: "running", step: 0, data, startedAt: t, checkpointAt: t, resumed: 0 };
    this.s.jobs.push(job);
    await this.save();
    void this.run(job, false);
    return job;
  }

  /** Runs (or resumes) a job and posts its digest when it ends. */
  async run(job: ProactiveJob, resuming: boolean): Promise<void> {
    const handler = this.handlers.get(job.kind);
    if (resuming) job.resumed += 1;
    if (!handler || job.resumed > PROACTIVE_MAX_RESUMES) {
      await this.end(job, "failed", handler ? `Stopped after ${PROACTIVE_MAX_RESUMES} resumes.` : `No handler for "${job.kind}".`);
      return;
    }
    try {
      const note = await handler(job, async (step, data) => {
        job.step = step;
        if (data) job.data = data;
        job.checkpointAt = this.now();
        await this.save();
      });
      await this.end(job, "done", note);
    } catch (e) {
      await this.end(job, "failed", (e as Error).message);
    }
  }

  private async end(job: ProactiveJob, status: "done" | "failed", note: string): Promise<void> {
    job.status = status;
    job.note = note.slice(0, 400);
    const where = job.resumed ? ` (resumed ${job.resumed}× from step ${job.step})` : "";
    await this.post({ kind: "job", title: `${status === "done" ? "Done" : "Failed"}: ${job.title}`, body: `${job.note}${where}` });
  }

  /**
   * Posts the daily reflection once a day, from {@link REFLECTION_HOUR} on: the scheduled runs of the last 24 hours
   * and the jobs that ended or still run. Nothing is posted on a quiet day.
   *
   * @returns The digest, or undefined when it is not time, was posted today, or nothing happened.
   */
  async reflect(): Promise<ProactiveDigest | undefined> {
    const now = this.now();
    if (new Date(now).getHours() < REFLECTION_HOUR || this.s.reflectionDay === dayOf(now)) return undefined;
    const since = now - 86_400_000;
    const runs = (this.deps.runs?.() ?? []).filter((r) => r.at >= since);
    const jobs = this.s.jobs.filter((j) => j.checkpointAt >= since);
    this.s.reflectionDay = dayOf(now);
    if (!runs.length && !jobs.length) {
      await this.save();
      return undefined;
    }
    const lines = [
      ...runs.map((r) => `- ${r.name}: ${r.status}${r.late ? " (late)" : ""}${r.excerpt ? ` — ${r.excerpt.replace(/\s+/g, " ").slice(0, 100)}` : ""}`),
      ...jobs.map((j) => `- ${j.title}: ${j.status}, step ${j.step}${j.resumed ? `, resumed ${j.resumed}×` : ""}`),
    ];
    return this.post({ kind: "reflection", title: `Daily reflection ${dayOf(now)}`, body: lines.join("\n") });
  }

  private async post(d: Omit<ProactiveDigest, "id" | "at">): Promise<ProactiveDigest> {
    const digest: ProactiveDigest = { id: randomUUID().slice(0, 8), at: this.now(), ...d };
    this.s.digests.push(digest);
    this.s.digests = this.s.digests.slice(-PROACTIVE_KEPT);
    const open = this.s.jobs.filter((j) => j.status === "running");
    this.s.jobs = [...this.s.jobs.filter((j) => j.status !== "running").slice(-PROACTIVE_KEPT), ...open];
    await this.save();
    this.deps.onDigest?.(digest);
    return digest;
  }

  private save(): Promise<void> {
    const data = JSON.stringify(this.s, null, 1);
    this.saving = this.saving.then(() => writeFile(this.file, data, "utf8")).catch(() => undefined);
    return this.saving;
  }
}
