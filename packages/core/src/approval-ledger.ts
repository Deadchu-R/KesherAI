/**
 * The approvals record (r-20261201-45): every answer to an approval card, append-only. Each row keeps when, which
 * chat, the tool, the answer, the approved file's SHA-256 and its stated provenance (agent approval-artifact.ts), and
 * the hash of the row before it, so a changed or removed row breaks the chain ({@link ApprovalLedger.verify}).
 *
 * Storage: `approvals.db` through `node:sqlite` (Node 22.13+, no package), with triggers that refuse UPDATE and
 * DELETE; where the runtime has no `node:sqlite` (the desktop app's Electron on Node 20) the same rows are appended
 * to `approvals.jsonl`. Writes are best effort: a failing record never blocks an answer.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ApprovalArtifact } from "@kesher/shared";

/** One recorded answer. */
export interface ApprovalRecord {
  at: number;
  conversationId: string;
  requestId: string;
  tool: string;
  /** allow, always, deny, expired. */
  decision: string;
  /** The approved file, when the card had one. */
  sha256?: string;
  path?: string;
  source?: ApprovalArtifact["source"];
  url?: string;
  /** The row's own hash and the one before it (empty for the first). */
  prev: string;
  hash: string;
}

type RecordIn = Omit<ApprovalRecord, "prev" | "hash">;

/** The fields hashed, in a fixed order. */
const body = (r: RecordIn, prev: string) => JSON.stringify([r.at, r.conversationId, r.requestId, r.tool, r.decision, r.sha256 ?? "", r.path ?? "", r.source ?? "", r.url ?? "", prev]);
/**
 * A row's hash: SHA-256 over its fields and the previous row's hash.
 *
 * @param r - The row's fields.
 * @param prev - The previous row's hash ("" for the first).
 */
export const rowHash = (r: RecordIn, prev: string): string => createHash("sha256").update(body(r, prev)).digest("hex");

/** Cuts a stored text to a sane length. */
const cut = (s: unknown, n: number) => String(s ?? "").slice(0, n);

/** The approvals record, append-only. */
export interface ApprovalLedger {
  readonly backend: "sqlite" | "jsonl";
  /** Appends an answer (best effort; returns the stored row, or undefined when the write failed). */
  append(r: RecordIn): ApprovalRecord | undefined;
  /** The newest rows first, at most `limit`. */
  recent(limit?: number): ApprovalRecord[];
  /** Whether the chain is whole: `ok`, and the first broken row's position (oldest = 0) when not. */
  verify(): { ok: boolean; rows: number; brokenAt?: number };
}

const clean = (r: RecordIn): RecordIn => ({
  at: Number.isFinite(r.at) ? Math.round(r.at) : Date.now(),
  conversationId: cut(r.conversationId, 80),
  requestId: cut(r.requestId, 80),
  tool: cut(r.tool, 80),
  decision: cut(r.decision, 20),
  ...(r.sha256 && /^[0-9a-f]{64}$/.test(r.sha256) ? { sha256: r.sha256 } : {}),
  ...(r.path ? { path: cut(r.path, 500) } : {}),
  ...(r.source ? { source: r.source } : {}),
  ...(r.url ? { url: cut(r.url, 500) } : {}),
});

/** Checks a chain, oldest first. */
function verifyRows(rows: ApprovalRecord[]): { ok: boolean; rows: number; brokenAt?: number } {
  let prev = "";
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.prev !== prev || rowHash(r, prev) !== r.hash) return { ok: false, rows: rows.length, brokenAt: i };
    prev = r.hash;
  }
  return { ok: true, rows: rows.length };
}

class SqliteLedger implements ApprovalLedger {
  readonly backend = "sqlite" as const;
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS approvals (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, conversation TEXT NOT NULL, request TEXT NOT NULL, tool TEXT NOT NULL, decision TEXT NOT NULL, sha256 TEXT, path TEXT, source TEXT, url TEXT, prev TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS approvals_no_update BEFORE UPDATE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are append-only'); END;`);
  }
  private static row(x: Record<string, unknown>): ApprovalRecord {
    return {
      at: Number(x.at), conversationId: String(x.conversation), requestId: String(x.request), tool: String(x.tool), decision: String(x.decision),
      ...(x.sha256 ? { sha256: String(x.sha256) } : {}), ...(x.path ? { path: String(x.path) } : {}), ...(x.source ? { source: x.source as ApprovalArtifact["source"] } : {}), ...(x.url ? { url: String(x.url) } : {}),
      prev: String(x.prev), hash: String(x.hash),
    };
  }
  append(input: RecordIn): ApprovalRecord | undefined {
    try {
      const r = clean(input);
      const last = this.db.prepare("SELECT hash FROM approvals ORDER BY seq DESC LIMIT 1").get() as { hash?: string } | undefined;
      const prev = last?.hash ?? "";
      const hash = rowHash(r, prev);
      this.db.prepare("INSERT INTO approvals (at, conversation, request, tool, decision, sha256, path, source, url, prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(r.at, r.conversationId, r.requestId, r.tool, r.decision, r.sha256 ?? null, r.path ?? null, r.source ?? null, r.url ?? null, prev, hash);
      return { ...r, prev, hash };
    } catch { return undefined; }
  }
  recent(limit = 50): ApprovalRecord[] {
    return (this.db.prepare("SELECT * FROM approvals ORDER BY seq DESC LIMIT ?").all(Math.max(1, Math.min(1000, limit))) as Record<string, unknown>[]).map(SqliteLedger.row);
  }
  verify() {
    return verifyRows((this.db.prepare("SELECT * FROM approvals ORDER BY seq").all() as Record<string, unknown>[]).map(SqliteLedger.row));
  }
}

class JsonlLedger implements ApprovalLedger {
  readonly backend = "jsonl" as const;
  constructor(private readonly file: string) {}
  private all(): ApprovalRecord[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ApprovalRecord]; } catch { return []; } });
  }
  append(input: RecordIn): ApprovalRecord | undefined {
    try {
      const r = clean(input), rows = this.all(), prev = rows[rows.length - 1]?.hash ?? "";
      const out = { ...r, prev, hash: rowHash(r, prev) };
      appendFileSync(this.file, `${JSON.stringify(out)}\n`, { mode: 0o600 });
      return out;
    } catch { return undefined; }
  }
  recent(limit = 50): ApprovalRecord[] {
    return this.all().reverse().slice(0, Math.max(1, Math.min(1000, limit)));
  }
  verify() { return verifyRows(this.all()); }
}

/**
 * Opens the approvals record in the data folder: `approvals.db` with `node:sqlite` when the runtime has it, else
 * `approvals.jsonl`.
 *
 * @param root - The data folder.
 * @param sqlite - Loads `node:sqlite` (injectable, so tests can take the fallback).
 */
export async function openApprovalLedger(root: string, sqlite: () => Promise<{ DatabaseSync: typeof DatabaseSync }> = () => import("node:sqlite")): Promise<ApprovalLedger> {
  try {
    const mod = await sqlite();
    return new SqliteLedger(new mod.DatabaseSync(join(root, "approvals.db")));
  } catch {
    return new JsonlLedger(join(root, "approvals.jsonl"));
  }
}

/**
 * Follows a chat's events and records each answer with the card it answered (request first, then result).
 *
 * @param ledger - The record.
 * @returns `observe(conversationId, event)`.
 */
export function ledgerObserver(ledger: ApprovalLedger): (conversationId: string, ev: { type: string } & Record<string, unknown>) => void {
  const open = new Map<string, { tool: string; artifact?: ApprovalArtifact }>();
  return (conversationId, ev) => {
    if (ev.type === "approval_request" && typeof ev.requestId === "string") {
      open.set(ev.requestId, { tool: String(ev.name ?? ""), ...(ev.artifact ? { artifact: ev.artifact as ApprovalArtifact } : {}) });
      if (open.size > 500) open.delete(open.keys().next().value!);
    } else if (ev.type === "approval_result" && typeof ev.requestId === "string") {
      const req = open.get(ev.requestId);
      open.delete(ev.requestId);
      const a = req?.artifact;
      ledger.append({ at: Date.now(), conversationId, requestId: ev.requestId, tool: req?.tool ?? "", decision: String(ev.decision ?? ""), ...(a ? { sha256: a.sha256, path: a.path, source: a.source, ...(a.url ? { url: a.url } : {}) } : {}) });
    }
  };
}
