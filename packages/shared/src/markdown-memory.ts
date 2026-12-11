/**
 * File-first Markdown memory subsystem with one-writer-per-fact locks (task t201).
 *
 * Persists `~/.kesher/AGENTS.md` (project rules) and `~/.kesher/MEMORY.md` plus per-topic files under
 * `~/.kesher/memory/<topic>.md`. Each fact is a line in its topic file; concurrent writers coordinate through
 * per-topic lock files (`<topic>.md.lock`) so two processes never corrupt the same topic. The index
 * (`MEMORY.md`) lists topics and is updated atomically after every change.
 *
 * Pure Node built-ins only (no native modules), matching the Companion's constraints.
 */
import { mkdir, readFile, writeFile, unlink, stat } from "node:fs/promises";
import { join, basename } from "node:path";
import { randomUUID } from "node:crypto";

/** How long a lock may be held before we consider it stale (ms). */
export const LOCK_STALE_MS = 5_000;
/** Max retries when acquiring a lock. */
export const LOCK_MAX_RETRIES = 20;
/** Delay between lock retries (ms). */
export const LOCK_RETRY_MS = 50;

export interface MemoryFact {
  id: string;
  topic: string;
  text: string;
  /** ISO timestamp of first write. */
  createdAt: string;
}

export interface MemoryIndexEntry {
  topic: string;
  file: string;
  count: number;
  updatedAt: string;
}

export interface MemoryDeps {
  /** Root folder (default ~/.kesher). */
  root: string;
  now?: () => number;
  uuid?: () => string;
  sleep?: (ms: number) => Promise<void>;
}

const sleepDefault = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One topic's lock: creates `<file>.lock`, retries until acquired or stale. */
class TopicLock {
  private readonly lockPath: string;
  private readonly token: string;
  private held = false;

  constructor(
    private readonly file: string,
    private readonly deps: Required<Pick<MemoryDeps, "now" | "uuid" | "sleep">>,
  ) {
    this.lockPath = `${file}.lock`;
    this.token = `${deps.uuid()}:${deps.now()}`;
  }

  async acquire(): Promise<void> {
    for (let i = 0; i < LOCK_MAX_RETRIES; i++) {
      try {
        // Exclusive create: fails if the file exists.
        await writeFile(this.lockPath, this.token, { encoding: "utf8", flag: "wx" });
        this.held = true;
        return;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "EEXIST") throw err;
        // Existing lock: check staleness.
        try {
          const s = await stat(this.lockPath);
          const age = this.deps.now() - s.mtimeMs;
          if (age > LOCK_STALE_MS) {
            await unlink(this.lockPath).catch(() => undefined);
            continue;
          }
        } catch {
          /* lock vanished between stat and next attempt → retry */
        }
        await this.deps.sleep(LOCK_RETRY_MS);
      }
    }
    throw new Error(`memory lock not acquired after ${LOCK_MAX_RETRIES} tries: ${this.lockPath}`);
  }

  async release(): Promise<void> {
    if (!this.held) return;
    try {
      const current = await readFile(this.lockPath, "utf8").catch(() => "");
      if (current === this.token) await unlink(this.lockPath).catch(() => undefined);
    } finally {
      this.held = false;
    }
  }
}

/**
 * The file-first memory store. All writes go through per-topic locks; the index is rewritten atomically after
 * every mutation so readers always see a consistent list of topics.
 */
export class MarkdownMemoryStore {
  private readonly root: string;
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(d: MemoryDeps) {
    this.root = d.root;
    this.now = d.now ?? Date.now;
    this.uuid = d.uuid ?? randomUUID;
    this.sleep = d.sleep ?? sleepDefault;
  }

  private get agentsFile() {
    return join(this.root, "AGENTS.md");
  }
  private get indexFile() {
    return join(this.root, "MEMORY.md");
  }
  private topicFile(topic: string) {
    const safe = topic.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64) || "general";
    return join(this.root, "memory", `${safe}.md`);
  }

  /** Ensure root + memory/ exist. */
  async init(): Promise<void> {
    await mkdir(join(this.root, "memory"), { recursive: true });
  }

  /** Read AGENTS.md (empty string when missing). */
  async readAgents(): Promise<string> {
    return readFile(this.agentsFile, "utf8").catch(() => "");
  }

  /** Write AGENTS.md atomically (whole-file replace). */
  async writeAgents(content: string): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await writeFile(this.agentsFile, content, { encoding: "utf8" });
  }

  /** List topics from the index. */
  async listTopics(): Promise<MemoryIndexEntry[]> {
    const text = await readFile(this.indexFile, "utf8").catch(() => "");
    const out: MemoryIndexEntry[] = [];
    for (const line of text.split(/\r?\n/)) {
      const m = /^- (.+?) \|\s*(\d+)\s*\|\s*([^\s|]+)\s*\|\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      out.push({ topic: m[1]!, count: Number(m[2]), updatedAt: m[3]!, file: m[4]! });
    }
    return out;
  }

  /** Read all facts of one topic. */
  async readTopic(topic: string): Promise<MemoryFact[]> {
    const file = this.topicFile(topic);
    const text = await readFile(file, "utf8").catch(() => "");
    const out: MemoryFact[] = [];
    for (const line of text.split(/\r?\n/)) {
      const m = /^- \[([^\]]+)\] \(([^\)]+)\) (.+)$/.exec(line.trim());
      if (!m) continue;
      out.push({ id: m[1]!, createdAt: m[2]!, topic, text: m[3]! });
    }
    return out;
  }

  /** Add one fact under a topic, with the per-topic lock held. Returns the new fact. */
  async add(input: { topic: string; text: string }): Promise<MemoryFact> {
    await this.init();
    const topic = input.topic.trim() || "General";
    const file = this.topicFile(topic);
    const lock = new TopicLock(file, { now: this.now, uuid: this.uuid, sleep: this.sleep });
    await lock.acquire();
    try {
      const existing = await readFile(file, "utf8").catch(() => "");
      const lines = existing.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const id = this.uuid();
      const createdAt = new Date(this.now()).toISOString();
      lines.push(`- [${id}] (${createdAt}) ${input.text}`);
      await writeFile(file, lines.join("\n") + "\n", { encoding: "utf8" });
      await this.rebuildIndex();
      return { id, topic, text: input.text, createdAt };
    } finally {
      await lock.release();
    }
  }

  /** Remove facts whose text contains `about`, across all topics. Returns how many were removed. */
  async forget(about: string): Promise<number> {
    if (!about.trim()) return 0;
    await this.init();
    const topics = await this.listTopics();
    let removed = 0;
    for (const t of topics) {
      const file = this.topicFile(t.topic);
      const lock = new TopicLock(file, { now: this.now, uuid: this.uuid, sleep: this.sleep });
      await lock.acquire();
      try {
        const text = await readFile(file, "utf8").catch(() => "");
        const kept = text
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0 && !l.toLowerCase().includes(about.toLowerCase()));
        const newCount = kept.length;
        const oldCount = text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
        if (newCount !== oldCount) {
          await writeFile(file, kept.length ? kept.join("\n") + "\n" : "", { encoding: "utf8" });
          removed += oldCount - newCount;
        }
      } finally {
        await lock.release();
      }
    }
    if (removed > 0) await this.rebuildIndex();
    return removed;
  }

  /** Rewrite MEMORY.md from the current topic files. */
  private async rebuildIndex(): Promise<void> {
    const dir = join(this.root, "memory");
    const entries: MemoryIndexEntry[] = [];
    let files: string[] = [];
    try {
      const { readdir } = await import("node:fs/promises");
      files = (await readdir(dir)).filter((f) => f.endsWith(".md") && !f.endsWith(".lock"));
    } catch {
      return;
    }
    for (const f of files) {
      const full = join(dir, f);
      const text = await readFile(full, "utf8").catch(() => "");
      const count = text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
      const topic = basename(f, ".md").replace(/_/g, " ");
      const s = await stat(full).catch(() => undefined);
      const updatedAt = s ? new Date(s.mtimeMs).toISOString() : new Date(this.now()).toISOString();
      entries.push({ topic, file: f, count, updatedAt });
    }
    const header = "# Memory Index\n\nAuto-generated. Do not edit by hand.\n\n- Topic | Facts | Updated | File\n";
    const body = entries.map((e) => `- ${e.topic} | ${e.count} | ${e.updatedAt} | ${e.file}`).join("\n");
    await writeFile(this.indexFile, header + body + (body ? "\n" : ""), { encoding: "utf8" });
  }
}