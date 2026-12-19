/**
 * Provider batch jobs (task r-20261219-47): Anthropic Message Batches and the OpenAI Batch API behind one
 * SQLite-backed submitter/poller. Each request goes out with a `custom_id`; the store keeps `custom_id → task id`,
 * so results that come back hours later (in any order, after a restart) land on the right task.
 *
 * Safety rules:
 * - The job row is written before the provider call, so a crash mid-submit leaves a trace (`submitting`).
 * - A job past its local deadline is cancelled (best effort) and its unfinished items become `expired`, so the
 *   caller can resubmit them; nothing throws out of {@link BatchRunner.poll}.
 * - Results are stored once; polling an ended job again returns the stored results without a network call.
 *
 * `node:sqlite` (built into Node 22.13+) needs no package. `fetch` is injectable, so tests never touch the network.
 */

import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** Which batch API a job goes to. */
export type BatchProvider = "anthropic" | "openai";

/** A job's state in the store. */
export type BatchJobStatus = "submitting" | "in_progress" | "ended" | "expired" | "failed";

/** An item's state in the store. */
export type BatchItemState = "pending" | "succeeded" | "errored" | "expired" | "canceled";

/** One request to batch: the task it belongs to and the provider request body. */
export interface BatchInput {
  taskId: string;
  /** Anthropic: the Messages `params`. OpenAI: the endpoint's request `body`. */
  request: Record<string, unknown>;
}

/** One item's outcome, rehydrated onto its task. */
export interface BatchTaskResult {
  jobId: string;
  taskId: string;
  customId: string;
  state: BatchItemState;
  /** The message / response body (succeeded) or the error object (errored), as the provider sent it. */
  result?: unknown;
}

/** A job row. */
export interface BatchJob {
  id: string;
  provider: BatchProvider;
  remoteId: string | null;
  status: BatchJobStatus;
  createdAt: number;
  deadlineAt: number;
  error: string | null;
}

/** What a provider adapter reports for one item when results come back. */
export interface RemoteItemResult {
  customId: string;
  state: Exclude<BatchItemState, "pending">;
  result?: unknown;
}

/** The remote batch's state, mapped to three cases. */
export type RemoteStatus = "running" | "ended" | "failed";

/** One provider's batch API. */
export interface BatchAdapter {
  /** Creates the remote batch; returns its id. */
  create(items: { customId: string; request: Record<string, unknown> }[]): Promise<string>;
  /** The remote batch's state. */
  status(remoteId: string): Promise<RemoteStatus>;
  /** All item results of an ended batch. */
  results(remoteId: string): Promise<RemoteItemResult[]>;
  /** Asks the provider to cancel (best effort). */
  cancel(remoteId: string): Promise<void>;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS batch_jobs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  remote_id TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deadline_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS batch_items (
  job_id TEXT NOT NULL,
  custom_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  request TEXT NOT NULL,
  state TEXT NOT NULL,
  result TEXT,
  PRIMARY KEY (job_id, custom_id)
);
CREATE INDEX IF NOT EXISTS batch_items_task ON batch_items (task_id);`;

/** Both providers' batches run for at most 24 hours. */
export const BATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A `custom_id` both providers accept (`[A-Za-z0-9_-]{1,64}`), made from the task id and unique within the batch.
 *
 * @param taskId - The task id.
 * @param index - The item's place in the batch (keeps ids unique when two task ids clean to the same text).
 * @returns The custom id.
 */
export function customIdFor(taskId: string, index: number): string {
  const suffix = `-${index}`;
  const clean = taskId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64 - suffix.length) || "task";
  return clean + suffix;
}

/** The SQLite store for jobs and items. */
export class BatchStore {
  private readonly db: DatabaseSync;

  /**
   * Opens (or creates) the store.
   *
   * @param file - The SQLite file's path (`:memory:` for tests).
   */
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  /**
   * Adds a job and its items in the `submitting` state.
   *
   * @param job - The job row.
   * @param items - The items, each with its custom id.
   */
  addJob(job: BatchJob, items: { customId: string; taskId: string; request: Record<string, unknown> }[]): void {
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          "INSERT INTO batch_jobs (id, provider, remote_id, status, created_at, deadline_at, updated_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(job.id, job.provider, job.remoteId, job.status, job.createdAt, job.deadlineAt, job.createdAt, job.error);
      const insert = this.db.prepare(
        "INSERT INTO batch_items (job_id, custom_id, task_id, request, state) VALUES (?, ?, ?, ?, 'pending')",
      );
      for (const item of items) insert.run(job.id, item.customId, item.taskId, JSON.stringify(item.request));
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * Updates a job's status (and remote id / error when given).
   *
   * @param id - The job id.
   * @param status - The new status.
   * @param at - The time of the change.
   * @param patch - The remote id and/or error to store.
   */
  setJob(id: string, status: BatchJobStatus, at: number, patch: { remoteId?: string; error?: string } = {}): void {
    this.db
      .prepare(
        "UPDATE batch_jobs SET status = ?, updated_at = ?, remote_id = COALESCE(?, remote_id), error = COALESCE(?, error) WHERE id = ?",
      )
      .run(status, at, patch.remoteId ?? null, patch.error ?? null, id);
  }

  /**
   * One job, or undefined.
   *
   * @param id - The job id.
   * @returns The job row.
   */
  job(id: string): BatchJob | undefined {
    const row = this.db.prepare("SELECT * FROM batch_jobs WHERE id = ?").get(id);
    return row ? toJob(row) : undefined;
  }

  /**
   * Jobs that still need polling (`submitting` or `in_progress`).
   *
   * @returns The open jobs, oldest first.
   */
  openJobs(): BatchJob[] {
    return this.db
      .prepare("SELECT * FROM batch_jobs WHERE status IN ('submitting', 'in_progress') ORDER BY created_at")
      .all()
      .map(toJob);
  }

  /**
   * Stores one item's outcome — only while it is still pending, so a result is never overwritten.
   *
   * @param jobId - The job id.
   * @param item - The outcome.
   */
  settleItem(jobId: string, item: RemoteItemResult): void {
    this.db
      .prepare("UPDATE batch_items SET state = ?, result = ? WHERE job_id = ? AND custom_id = ? AND state = 'pending'")
      .run(item.state, item.result === undefined ? null : JSON.stringify(item.result), jobId, item.customId);
  }

  /**
   * Marks every still-pending item of a job with a final state.
   *
   * @param jobId - The job id.
   * @param state - `expired`, `errored` or `canceled`.
   */
  settlePending(jobId: string, state: Exclude<BatchItemState, "pending" | "succeeded">): void {
    this.db.prepare("UPDATE batch_items SET state = ? WHERE job_id = ? AND state = 'pending'").run(state, jobId);
  }

  /**
   * A job's items as task results.
   *
   * @param jobId - The job id.
   * @returns One result per item.
   */
  itemsOf(jobId: string): BatchTaskResult[] {
    return this.db.prepare("SELECT * FROM batch_items WHERE job_id = ? ORDER BY rowid").all(jobId).map(toResult);
  }

  /**
   * Every item that belongs to a task, across jobs.
   *
   * @param taskId - The task id.
   * @returns The task's results, oldest first.
   */
  itemsForTask(taskId: string): BatchTaskResult[] {
    return this.db.prepare("SELECT * FROM batch_items WHERE task_id = ? ORDER BY rowid").all(taskId).map(toResult);
  }

  /**
   * The stored requests of a job's items (for resubmitting expired ones).
   *
   * @param jobId - The job id.
   * @param state - Only items in this state.
   * @returns The inputs, ready for {@link BatchRunner.submit}.
   */
  inputsOf(jobId: string, state: BatchItemState): BatchInput[] {
    return this.db
      .prepare("SELECT task_id, request FROM batch_items WHERE job_id = ? AND state = ? ORDER BY rowid")
      .all(jobId, state)
      .map((row) => ({ taskId: String(row.task_id), request: JSON.parse(String(row.request)) as Record<string, unknown> }));
  }

  /** Closes the database. */
  close(): void {
    this.db.close();
  }
}

function toJob(row: Record<string, unknown>): BatchJob {
  return {
    id: String(row.id),
    provider: row.provider as BatchProvider,
    remoteId: row.remote_id == null ? null : String(row.remote_id),
    status: row.status as BatchJobStatus,
    createdAt: Number(row.created_at),
    deadlineAt: Number(row.deadline_at),
    error: row.error == null ? null : String(row.error),
  };
}

function toResult(row: Record<string, unknown>): BatchTaskResult {
  return {
    jobId: String(row.job_id),
    taskId: String(row.task_id),
    customId: String(row.custom_id),
    state: row.state as BatchItemState,
    ...(row.result == null ? {} : { result: JSON.parse(String(row.result)) as unknown }),
  };
}

/** Options for the provider adapters. */
export interface AdapterOptions {
  apiKey: string;
  /** API base URL (no trailing slash). */
  baseUrl?: string;
  /** Injectable fetch, for tests. */
  fetch?: typeof fetch;
}

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function jsonLines(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/**
 * The Anthropic Message Batches adapter (`/v1/messages/batches`).
 *
 * @param opts - API key, base URL and fetch.
 * @returns The adapter.
 */
export function anthropicBatchAdapter(opts: AdapterOptions): BatchAdapter {
  const base = opts.baseUrl ?? "https://api.anthropic.com";
  const f = opts.fetch ?? fetch;
  const headers = { "x-api-key": opts.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" };
  const get = async (id: string) =>
    json(await f(`${base}/v1/messages/batches/${encodeURIComponent(id)}`, { headers }), "anthropic batch status");
  return {
    async create(items) {
      const body = { requests: items.map((i) => ({ custom_id: i.customId, params: i.request })) };
      const res = await json(
        await f(`${base}/v1/messages/batches`, { method: "POST", headers, body: JSON.stringify(body) }),
        "anthropic batch create",
      );
      return String(res.id);
    },
    async status(id) {
      return (await get(id)).processing_status === "ended" ? "ended" : "running";
    },
    async results(id) {
      const batch = await get(id);
      const url = typeof batch.results_url === "string" ? batch.results_url : `${base}/v1/messages/batches/${encodeURIComponent(id)}/results`;
      const res = await f(url, { headers });
      if (!res.ok) throw new Error(`anthropic batch results: HTTP ${res.status}`);
      return jsonLines(await res.text()).map((line) => {
        const result = (line.result ?? {}) as Record<string, unknown>;
        const type = result.type;
        const customId = String(line.custom_id);
        if (type === "succeeded") return { customId, state: "succeeded", result: result.message };
        if (type === "errored") return { customId, state: "errored", result: result.error };
        return { customId, state: type === "canceled" ? "canceled" : "expired" };
      });
    },
    async cancel(id) {
      await f(`${base}/v1/messages/batches/${encodeURIComponent(id)}/cancel`, { method: "POST", headers });
    },
  };
}

/**
 * The OpenAI Batch API adapter (`/v1/files` + `/v1/batches`).
 *
 * @param opts - API key, base URL and fetch, plus the endpoint each request goes to.
 * @returns The adapter.
 */
export function openAiBatchAdapter(opts: AdapterOptions & { endpoint?: string }): BatchAdapter {
  const base = opts.baseUrl ?? "https://api.openai.com";
  const endpoint = opts.endpoint ?? "/v1/chat/completions";
  const f = opts.fetch ?? fetch;
  const auth = { authorization: `Bearer ${opts.apiKey}` };
  const get = async (id: string) =>
    json(await f(`${base}/v1/batches/${encodeURIComponent(id)}`, { headers: auth }), "openai batch status");
  const fileLines = async (fileId: unknown): Promise<Record<string, unknown>[]> => {
    if (typeof fileId !== "string" || !fileId) return [];
    const res = await f(`${base}/v1/files/${encodeURIComponent(fileId)}/content`, { headers: auth });
    if (!res.ok) throw new Error(`openai batch file: HTTP ${res.status}`);
    return jsonLines(await res.text());
  };
  return {
    async create(items) {
      const jsonl = items
        .map((i) => JSON.stringify({ custom_id: i.customId, method: "POST", url: endpoint, body: i.request }))
        .join("\n");
      const form = new FormData();
      form.append("purpose", "batch");
      form.append("file", new Blob([jsonl], { type: "application/jsonl" }), "batch.jsonl");
      const file = await json(await f(`${base}/v1/files`, { method: "POST", headers: auth, body: form }), "openai file upload");
      const batch = await json(
        await f(`${base}/v1/batches`, {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ input_file_id: file.id, endpoint, completion_window: "24h" }),
        }),
        "openai batch create",
      );
      return String(batch.id);
    },
    async status(id) {
      const status = (await get(id)).status;
      if (status === "failed") return "failed";
      return status === "completed" || status === "expired" || status === "cancelled" ? "ended" : "running";
    },
    async results(id) {
      const batch = await get(id);
      const lines = [...(await fileLines(batch.output_file_id)), ...(await fileLines(batch.error_file_id))];
      return lines.map((line): RemoteItemResult => {
        const customId = String(line.custom_id);
        const response = line.response as { status_code?: number; body?: unknown } | null | undefined;
        const error = line.error as { code?: string } | null | undefined;
        if (response && !error && (response.status_code ?? 200) < 400) {
          return { customId, state: "succeeded", result: response.body };
        }
        if (error?.code === "batch_expired") return { customId, state: "expired" };
        if (error?.code === "batch_cancelled") return { customId, state: "canceled" };
        return { customId, state: "errored", result: error ?? response?.body };
      });
    },
    async cancel(id) {
      await f(`${base}/v1/batches/${encodeURIComponent(id)}/cancel`, { method: "POST", headers: auth });
    },
  };
}

/** What one poll found. */
export interface BatchPoll {
  job: BatchJob;
  /** The job's items with their current state (results filled in once the job ended). */
  results: BatchTaskResult[];
}

/** Submits batches, polls them, expires stale ones and rehydrates results onto task ids. */
export class BatchRunner {
  /**
   * @param store - The SQLite store.
   * @param adapters - One adapter per provider in use.
   * @param now - The clock; injectable for tests.
   * @param windowMs - How long a job may run before it is cancelled and its pending items expire.
   */
  constructor(
    private readonly store: BatchStore,
    private readonly adapters: Partial<Record<BatchProvider, BatchAdapter>>,
    private readonly now: () => number = Date.now,
    private readonly windowMs: number = BATCH_WINDOW_MS,
  ) {}

  private adapter(provider: BatchProvider): BatchAdapter {
    const adapter = this.adapters[provider];
    if (!adapter) throw new Error(`no batch adapter for ${provider}`);
    return adapter;
  }

  /**
   * Stores the job, then sends it. A failed send marks the job `failed` and its items `errored` (and rethrows).
   *
   * @param provider - Which batch API.
   * @param inputs - The requests, each with its task id.
   * @returns The stored job.
   */
  async submit(provider: BatchProvider, inputs: BatchInput[]): Promise<BatchJob> {
    if (inputs.length === 0) throw new Error("a batch needs at least one request");
    const adapter = this.adapter(provider);
    const created = this.now();
    const id = randomUUID();
    const items = inputs.map((input, i) => ({ ...input, customId: customIdFor(input.taskId, i) }));
    this.store.addJob(
      { id, provider, remoteId: null, status: "submitting", createdAt: created, deadlineAt: created + this.windowMs, error: null },
      items,
    );
    try {
      const remoteId = await adapter.create(items.map(({ customId, request }) => ({ customId, request })));
      this.store.setJob(id, "in_progress", this.now(), { remoteId });
    } catch (err) {
      this.store.setJob(id, "failed", this.now(), { error: err instanceof Error ? err.message : String(err) });
      this.store.settlePending(id, "errored");
      throw err;
    }
    return this.store.job(id)!;
  }

  /**
   * Polls one job: past its deadline it is cancelled and expired; once the remote batch ended, its results are
   * stored on their tasks. Network errors leave the job open for the next poll (they are kept in `job.error`).
   *
   * @param jobId - The job id.
   * @returns The job and its items.
   */
  async poll(jobId: string): Promise<BatchPoll> {
    const job = this.store.job(jobId);
    if (!job) throw new Error(`no batch job ${jobId}`);
    if (job.status !== "in_progress" && job.status !== "submitting") return { job, results: this.store.itemsOf(jobId) };
    const at = this.now();
    if (!job.remoteId) {
      // Never reached the provider (crash mid-submit): nothing to poll; expire it once its window is over.
      if (at >= job.deadlineAt) this.expire(job, at);
      return { job: this.store.job(jobId)!, results: this.store.itemsOf(jobId) };
    }
    const adapter = this.adapter(job.provider);
    try {
      const status = await adapter.status(job.remoteId);
      if (status === "failed") {
        this.store.settlePending(jobId, "errored");
        this.store.setJob(jobId, "failed", at, { error: "the provider failed the batch" });
      } else if (status === "ended") {
        for (const item of await adapter.results(job.remoteId)) this.store.settleItem(jobId, item);
        // An item the provider never reported did not run.
        this.store.settlePending(jobId, "expired");
        this.store.setJob(jobId, "ended", at);
      } else if (at >= job.deadlineAt) {
        await adapter.cancel(job.remoteId).catch(() => undefined);
        this.expire(job, at);
      }
    } catch (err) {
      if (at >= job.deadlineAt) this.expire(job, at);
      else this.store.setJob(jobId, job.status, at, { error: err instanceof Error ? err.message : String(err) });
    }
    return { job: this.store.job(jobId)!, results: this.store.itemsOf(jobId) };
  }

  private expire(job: BatchJob, at: number): void {
    this.store.settlePending(job.id, "expired");
    this.store.setJob(job.id, "expired", at, { error: "the batch passed its deadline" });
  }

  /**
   * Polls every open job.
   *
   * @returns One poll per open job.
   */
  async pollAll(): Promise<BatchPoll[]> {
    const polls: BatchPoll[] = [];
    for (const job of this.store.openJobs()) polls.push(await this.poll(job.id));
    return polls;
  }

  /**
   * A task's results across all its batch jobs.
   *
   * @param taskId - The task id.
   * @returns The task's items, oldest first.
   */
  resultsForTask(taskId: string): BatchTaskResult[] {
    return this.store.itemsForTask(taskId);
  }

  /**
   * Sends a job's expired items again as a new job.
   *
   * @param jobId - The expired (or ended) job.
   * @returns The new job, or undefined when nothing expired.
   */
  async resubmitExpired(jobId: string): Promise<BatchJob | undefined> {
    const job = this.store.job(jobId);
    if (!job) throw new Error(`no batch job ${jobId}`);
    const inputs = this.store.inputsOf(jobId, "expired");
    return inputs.length ? this.submit(job.provider, inputs) : undefined;
  }
}
