/**
 * Tasks sync through the owner's own Google Drive (docs/RESEARCH_LOG.md, "Tasks in Roee's Google Drive instead of
 * the hub", 2026-11-20).
 *
 * - {@link DriveRest}: the {@link DriveStore} over Drive v3 REST, only in the app's hidden `appDataFolder` (scope
 *   `drive.appdata`), with `fetch` only, so it runs in Node (core), a browser page and the phone's WebView. The access
 *   token comes from an injected getter and is never stored or logged here.
 * - {@link ensureAccountKey}: reads the account key K from its `key.<kid>` file, or creates it on the first device.
 * - {@link DriveSync}: the sync loop of one device: pull (full listing once, then the changes feed), write (sealed,
 *   create-only, through an outbox that survives being offline) and compaction.
 *
 * Merging is idempotent, so a replayed or overlapping page is harmless; a removed file in the feed is compaction, not
 * the deletion of a task (that is a tombstone revision).
 */
import { fromB64url, randomB64url, toB64url } from "./hub-crypto.js";
import { beats, importAccountKey, keyFileName, KEY_FILE_PREFIX, mergeRecord, newAccountKeyBytes, openRecord, parseKeyFileName, parseRecordFileName, RECORD_FILE_PREFIX, recordFileContent, recordFileName, recordFromFile, sealRecord, SINGLE_WRITER_KINDS, SYNC_LIMITS, } from "./hub-sync.js";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
/** Drive file ids, page tokens and generated ids are short and URL-safe; anything else is refused. */
const DRIVE_ID_RE = /^[\w-]{1,200}$/;
const TOKEN_RE = /^[\w.~-]{1,500}$/;
/** 403 reasons that mean "slow down" rather than "not allowed". */
const RATE_REASONS = new Set(["userRateLimitExceeded", "rateLimitExceeded"]);
// ---- REST ----
/** A Drive call that failed. `status` 0 means no answer (offline). The access token is never part of it. */
export class DriveError extends Error {
    status;
    reason;
    /**
     * @param status - HTTP status, or 0 when the request did not get through.
     * @param reason - Drive's reason, or a short local one.
     */
    constructor(
    /** HTTP status, or 0 when the request did not get through. */
    status, 
    /** Drive's reason (`notFound`, `rateLimitExceeded`, ...) or a short local one. */
    reason) {
        super(`Google Drive: ${status || "no connection"} ${reason}`.trim());
        this.status = status;
        this.reason = reason;
        this.name = "DriveError";
    }
    /** The request itself is wrong (retrying the same one cannot help). */
    get permanent() {
        return this.status === 400 || this.status === 413;
    }
}
/** Reads Drive's error reason from a failed answer (short, never the body as a whole). */
async function errorReason(res) {
    try {
        const j = (await res.json());
        const r = j.error?.errors?.[0]?.reason ?? j.error?.status;
        return typeof r === "string" ? r.slice(0, 60) : "";
    }
    catch {
        return "";
    }
}
/** A file from a Drive answer, or undefined when it does not look like one. */
function fileInfo(x) {
    if (!x || typeof x !== "object")
        return undefined;
    const f = x;
    if (typeof f.id !== "string" || !DRIVE_ID_RE.test(f.id) || typeof f.name !== "string")
        return undefined;
    const at = typeof f.createdTime === "string" ? Date.parse(f.createdTime) : NaN;
    return { id: f.id, name: f.name.slice(0, 300), createdAt: Number.isFinite(at) ? at : 0 };
}
const pageToken = (x) => (typeof x === "string" && TOKEN_RE.test(x) ? x : undefined);
/**
 * The {@link DriveStore} over Google Drive v3 REST, kept to the app's hidden `appDataFolder`. Retries 429, 5xx and
 * rate-limit 403 with truncated exponential backoff (min(2^n s + jitter, 32 s)), and asks for a fresh token once on 401.
 */
export class DriveRest {
    token;
    fetchFn;
    sleep;
    random;
    tries;
    /**
     * @param opts - The token getter and, for tests, fetch, sleep and jitter.
     */
    constructor(opts) {
        this.token = opts.token;
        this.fetchFn = opts.fetch ?? ((...a) => globalThis.fetch(...a));
        this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.random = opts.random ?? Math.random;
        this.tries = Math.max(1, opts.tries ?? 6);
    }
    /** One authorized call with backoff. Throws {@link DriveError}. */
    async call(method, url, body, contentType) {
        let refresh = false;
        let refreshed = false;
        for (let n = 0;; n++) {
            const headers = { authorization: `Bearer ${await this.token({ refresh })}` };
            if (contentType)
                headers["content-type"] = contentType;
            refresh = false;
            let res;
            try {
                res = await this.fetchFn(url, { method, headers, body });
            }
            catch {
                throw new DriveError(0, "offline");
            }
            if (res.ok)
                return res;
            const reason = await errorReason(res);
            if (res.status === 401 && !refreshed) {
                refresh = refreshed = true;
                n--;
                continue;
            }
            const retry = res.status === 429 || res.status >= 500 || (res.status === 403 && RATE_REASONS.has(reason));
            if (!retry || n + 1 >= this.tries)
                throw new DriveError(res.status, reason);
            await this.sleep(Math.min(2 ** n * 1000 + this.random() * 1000, 32_000));
        }
    }
    async json(method, url) {
        const j = (await (await this.call(method, url)).json());
        if (!j || typeof j !== "object")
            throw new DriveError(502, "badAnswer");
        return j;
    }
    /** {@inheritDoc DriveStore.list} */
    async list(token, prefix) {
        if (prefix !== undefined && !/^[\w.-]{0,40}$/.test(prefix))
            throw new Error("Bad name prefix.");
        const q = new URLSearchParams({ spaces: "appDataFolder", pageSize: String(SYNC_LIMITS.driveListPage), fields: "nextPageToken,files(id,name,createdTime)" });
        if (token !== undefined)
            q.set("pageToken", checkToken(token));
        const j = await this.json("GET", `${API}/files?${q}`);
        const files = (Array.isArray(j.files) ? j.files : []).flatMap((f) => fileInfo(f) ?? []).filter((f) => !prefix || f.name.startsWith(prefix));
        const next = pageToken(j.nextPageToken);
        return next ? { files, nextPageToken: next } : { files };
    }
    /** {@inheritDoc DriveStore.startToken} */
    async startToken() {
        const t = pageToken((await this.json("GET", `${API}/changes/startPageToken`)).startPageToken);
        if (!t)
            throw new DriveError(502, "badAnswer");
        return t;
    }
    /** {@inheritDoc DriveStore.changes} */
    async changes(token) {
        const q = new URLSearchParams({
            pageToken: checkToken(token),
            spaces: "appDataFolder",
            pageSize: String(SYNC_LIMITS.driveListPage),
            includeRemoved: "true",
            fields: "nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,createdTime))",
        });
        const j = await this.json("GET", `${API}/changes?${q}`);
        const changes = (Array.isArray(j.changes) ? j.changes : []).flatMap((c) => {
            if (!c || typeof c !== "object")
                return [];
            const r = c;
            if (typeof r.fileId !== "string" || !DRIVE_ID_RE.test(r.fileId))
                return [];
            const file = r.removed === true ? undefined : fileInfo(r.file);
            return [{ fileId: r.fileId, removed: r.removed === true, ...(file ? { file } : {}) }];
        });
        const next = pageToken(j.nextPageToken);
        const start = pageToken(j.newStartPageToken);
        if (!next && !start)
            throw new DriveError(502, "badAnswer");
        return { changes, ...(next ? { nextPageToken: next } : {}), ...(start ? { newStartPageToken: start } : {}) };
    }
    /** {@inheritDoc DriveStore.newIds} */
    async newIds(count) {
        const n = Math.min(1000, Math.max(1, Math.floor(count)));
        const j = await this.json("GET", `${API}/files/generateIds?${new URLSearchParams({ count: String(n), space: "appDataFolder", type: "files" })}`);
        const ids = (Array.isArray(j.ids) ? j.ids : []).filter((x) => typeof x === "string" && DRIVE_ID_RE.test(x));
        if (!ids.length)
            throw new DriveError(502, "badAnswer");
        return ids;
    }
    /** {@inheritDoc DriveStore.create} */
    async create(name, content, id) {
        if (id !== undefined)
            checkId(id);
        const boundary = `kesher-${randomB64url(18)}`;
        const meta = JSON.stringify({ name, parents: ["appDataFolder"], mimeType: "application/json", ...(id ? { id } : {}) });
        const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;
        try {
            const res = await this.call("POST", `${UPLOAD}/files?uploadType=multipart&fields=id,name,createdTime`, body, `multipart/related; boundary=${boundary}`);
            const f = fileInfo(await res.json());
            if (!f)
                throw new DriveError(502, "badAnswer");
            return f;
        }
        catch (e) {
            // The same id again: an earlier try got through and only its answer was lost.
            if (!(id && e instanceof DriveError && e.status === 409))
                throw e;
            const f = fileInfo(await this.json("GET", `${API}/files/${encodeURIComponent(id)}?fields=id,name,createdTime`));
            if (!f || f.name !== name)
                throw e;
            return f;
        }
    }
    /** {@inheritDoc DriveStore.read} */
    async read(id) {
        return (await this.call("GET", `${API}/files/${encodeURIComponent(checkId(id))}?alt=media`)).text();
    }
    /** {@inheritDoc DriveStore.delete} */
    async delete(id) {
        try {
            await this.call("DELETE", `${API}/files/${encodeURIComponent(checkId(id))}`);
        }
        catch (e) {
            if (!(e instanceof DriveError && e.status === 404))
                throw e;
        }
    }
}
function checkId(id) {
    if (!DRIVE_ID_RE.test(id))
        throw new Error("Bad Drive file id.");
    return id;
}
function checkToken(t) {
    if (!TOKEN_RE.test(t))
        throw new Error("Bad Drive page token.");
    return t;
}
/** Every file of the folder whose name starts with `prefix`, all pages. */
async function listAll(drive, prefix) {
    const out = [];
    let token;
    do {
        const page = await drive.list(token, prefix);
        out.push(...page.files.filter((f) => f.name.startsWith(prefix)));
        token = page.nextPageToken;
    } while (token);
    return out;
}
/** The content of a `key.<kid>` file (option (a): K readable by the owner's signed-in devices; a recovery-code wrap comes later). */
function keyFileContent(kid, raw) {
    return JSON.stringify({ v: 1, kid, k: toB64url(raw) });
}
function parseKeyFile(kid, text) {
    try {
        const j = JSON.parse(text);
        if (j.v !== 1 || j.kid !== kid || typeof j.k !== "string")
            return undefined;
        const raw = fromB64url(j.k);
        return raw.length === 32 ? raw : undefined;
    }
    catch {
        return undefined;
    }
}
/** Earliest created first, then the smaller id: every device picks the same file of one key id. */
const firstFile = (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/**
 * Reads the account keys from the folder, or creates key 1 when there is none (the first device). When two devices
 * create key 1 at the same time, both keep the earliest file and the other one is deleted, so they agree on K before
 * either writes a record.
 *
 * @param drive - The store.
 * @returns The newest key id and every key's bytes; throws when no key file can be read.
 */
export async function ensureAccountKey(drive) {
    let files = await listAll(drive, KEY_FILE_PREFIX);
    if (!files.some((f) => parseKeyFileName(f.name) !== undefined)) {
        const mine = await drive.create(keyFileName(1), keyFileContent(1, newAccountKeyBytes()));
        files = await listAll(drive, KEY_FILE_PREFIX);
        if (!files.some((f) => f.id === mine.id))
            files.push(mine);
        const ones = files.filter((f) => f.name === keyFileName(1)).sort(firstFile);
        if (ones[0].id !== mine.id)
            await drive.delete(mine.id).catch(() => undefined);
    }
    const byKid = new Map();
    for (const f of files.sort(firstFile)) {
        const kid = parseKeyFileName(f.name);
        if (kid !== undefined && !byKid.has(kid))
            byKid.set(kid, f);
    }
    const raw = new Map();
    for (const [kid, f] of byKid) {
        const k = parseKeyFile(kid, await drive.read(f.id));
        if (k)
            raw.set(kid, k);
    }
    if (!raw.size)
        throw new Error("The account key in Google Drive could not be read.");
    return { kid: Math.max(...raw.keys()), raw };
}
const facetKey = (kind, id) => `${kind}:${id}`;
const headOfName = (name) => (name.startsWith(RECORD_FILE_PREFIX) ? parseRecordFileName(name) : undefined);
/**
 * One device's sync with the records in Drive. Call {@link DriveSync.pull} on start, every
 * {@link SYNC_LIMITS.pollMs} while the app is open, on focus and on a hub `sync` ping; {@link DriveSync.write} for each
 * change; {@link DriveSync.flush} when back online; {@link DriveSync.compact} now and then (any device, idempotent).
 */
export class DriveSync {
    drive;
    writer;
    opts;
    keys = new Map();
    kid;
    /** The state (mutated in place, saved through `save`). */
    state;
    flushing;
    /** See {@link DriveSync.topRevs}. */
    revs;
    compactLeft = 0;
    constructor(opts) {
        this.opts = opts;
        this.drive = opts.drive;
        this.writer = opts.writer;
        this.kid = opts.keys.kid;
        const s = opts.state;
        this.state = { files: { ...s?.files }, records: { ...s?.records }, outbox: [...(s?.outbox ?? [])], ...(s?.changeToken ? { changeToken: s.changeToken } : {}) };
    }
    /**
     * Makes a device's sync (imports its keys).
     *
     * @param opts - The store, writer id, keys, saved state and callbacks.
     * @returns The sync, not pulled yet.
     */
    static async create(opts) {
        const s = new DriveSync(opts);
        for (const [kid, raw] of opts.keys.raw)
            s.keys.set(kid, await importAccountKey(raw));
        if (!s.keys.has(s.kid))
            throw new Error("The newest account key is missing.");
        return s;
    }
    /** Every record this device has (winning revisions, tombstones included). */
    records() {
        return Object.values(this.state.records);
    }
    async save() {
        await this.opts.save?.(this.state);
    }
    warn(message) {
        this.opts.onWarn?.(message);
    }
    /**
     * Brings in what other devices wrote: the whole folder on the first run (or when the cursor was refused), then only
     * the changes feed. Downloads only each facet's winning revision, and only when it beats what this device has.
     *
     * @returns How many facets changed.
     */
    async pull() {
        if (!this.state.changeToken)
            await this.fullScan();
        else {
            try {
                await this.readChanges(this.state.changeToken);
            }
            catch (e) {
                if (!(e instanceof DriveError && [400, 404, 410].includes(e.status)))
                    throw e;
                this.warn("Drive refused the saved sync position; reading the whole folder again.");
                delete this.state.changeToken;
                await this.fullScan();
            }
        }
        const changed = await this.applyWinners();
        await this.save();
        return changed;
    }
    /** Lists the whole folder (the cursor is read first, so a file written meanwhile is not missed). */
    async fullScan() {
        const token = await this.drive.startToken();
        const files = {};
        for (const f of await listAll(this.drive, RECORD_FILE_PREFIX))
            if (headOfName(f.name))
                files[f.id] = { name: f.name, at: f.createdAt };
        this.state.files = files;
        this.revs = undefined;
        this.state.changeToken = token;
    }
    /** Follows the changes feed to its end and saves the new cursor. */
    async readChanges(start) {
        let token = start;
        for (;;) {
            const page = await this.drive.changes(token);
            for (const c of page.changes) {
                if (c.removed)
                    delete this.state.files[c.fileId];
                else if (c.file && headOfName(c.file.name)) {
                    this.state.files[c.fileId] = { name: c.file.name, at: c.file.createdAt };
                    this.noteRev(c.file.name);
                }
            }
            if (page.newStartPageToken) {
                this.state.changeToken = page.newStartPageToken;
                return;
            }
            token = page.nextPageToken;
        }
    }
    /**
     * The highest revision among the known files of each facet, kept up to date as files are added (a write used to walk
     * every file). Never lowered when a file goes: a revision number only has to be above the others, not next to them.
     */
    topRevs() {
        if (!this.revs) {
            this.revs = new Map();
            for (const f of Object.values(this.state.files))
                this.noteRev(f.name);
        }
        return this.revs;
    }
    /** Counts a file's revision in {@link DriveSync.topRevs} (once that index exists). */
    noteRev(name) {
        const h = headOfName(name);
        if (!h || !this.revs)
            return;
        const k = facetKey(h.kind, h.id);
        if (h.rev > (this.revs.get(k) ?? 0))
            this.revs.set(k, h.rev);
    }
    /** Files compaction found it may delete but left for a later call (its per-call limit); 0 until it first runs. */
    get compactPending() {
        return this.compactLeft;
    }
    /** The files of each facet, the winner first. */
    facets() {
        const out = new Map();
        for (const [id, f] of Object.entries(this.state.files)) {
            const head = headOfName(f.name);
            if (!head)
                continue;
            const k = facetKey(head.kind, head.id);
            const list = out.get(k) ?? [];
            list.push({ id, head, at: f.at });
            out.set(k, list);
        }
        for (const list of out.values())
            list.sort((a, b) => (beats(a.head, b.head) ? 1 : beats(b.head, a.head) ? -1 : 0));
        return out;
    }
    /** Downloads and merges each facet's winning revision when it is new to this device. */
    async applyWinners() {
        let changed = 0;
        for (const [k, list] of this.facets()) {
            const win = list[0];
            const local = this.state.records[k];
            if (local && (local.file === win.id || local.head.deleted || !beats(local.head, win.head)))
                continue;
            let text;
            try {
                text = await this.drive.read(win.id);
            }
            catch (e) {
                if (e instanceof DriveError && e.status === 404) {
                    delete this.state.files[win.id];
                    continue;
                }
                throw e;
            }
            const rec = recordFromFile(win.head, text);
            const key = rec && this.keys.get(rec.kid);
            if (!rec || !key) {
                this.warn(`Skipped a synced record that does not fit or has an unknown key (${win.head.kind}).`);
                continue;
            }
            let body;
            try {
                body = await openRecord(rec, key);
            }
            catch {
                this.warn(`Skipped a synced record that could not be opened (${win.head.kind}).`);
                continue;
            }
            const merged = mergeRecord(local, { head: win.head, body });
            if (merged === local)
                continue;
            this.state.records[k] = { head: win.head, body, file: win.id };
            changed++;
            this.opts.onChange?.({ id: win.head.id, kind: win.head.kind }, this.state.records[k]);
        }
        return changed;
    }
    /**
     * The next revision this device writes for a facet: one above any it knows of (its own record and every file).
     *
     * @param kind - The facet.
     * @param id - The record id.
     */
    nextRev(kind, id) {
        const k = facetKey(kind, id);
        let rev = Math.max(this.state.records[k]?.head.rev ?? 0, this.topRevs().get(k) ?? 0);
        for (const o of this.state.outbox) {
            const h = headOfName(o.name);
            if (h && h.kind === kind && h.id === id)
                rev = Math.max(rev, h.rev);
        }
        return rev + 1;
    }
    /**
     * Writes a new revision of a facet: sealed, merged locally at once, then sent through the outbox (it stays there
     * while offline; {@link DriveSync.flush} sends it later).
     *
     * @param kind - The facet.
     * @param id - The record id (none: a new task with a random id).
     * @param body - The content (its type must be `kind`), or null to delete the facet (a tombstone).
     * @returns The written head and whether it reached Drive now.
     */
    async write(kind, id, body) {
        const local = id ? this.state.records[facetKey(kind, id)] : undefined;
        if (local?.head.deleted)
            throw new Error("This record was deleted.");
        if (local && body && SINGLE_WRITER_KINDS.has(kind) && local.head.writer !== this.writer)
            throw new Error(`Only the device that wrote this ${kind} may change it.`);
        const rec = await sealRecord({ ...(id ? { id } : {}), kind, rev: id ? this.nextRev(kind, id) : 1, writer: this.writer, kid: this.kid }, body, this.keys.get(this.kid));
        const head = { id: rec.id, kind, rev: rec.rev, writer: rec.writer, ...(rec.deleted ? { deleted: true } : {}), ...(rec.done ? { done: true } : {}) };
        const k = facetKey(kind, rec.id);
        const merged = mergeRecord(local, { head, body });
        if (merged !== local) {
            this.state.records[k] = { head, body };
            this.opts.onChange?.({ id: rec.id, kind }, this.state.records[k]);
        }
        this.state.outbox.push({ name: recordFileName(head), content: recordFileContent(rec) });
        await this.save();
        await this.flush();
        const name = recordFileName(head);
        return { head, sent: !this.state.outbox.some((o) => o.name === name) };
    }
    /**
     * Sends the outbox to Drive, oldest first. Stops at the first error that a later try may fix (offline, token,
     * quota); drops a write Drive refuses as malformed (and warns).
     *
     * @returns What was sent and what still waits.
     */
    flush() {
        this.flushing ??= this.doFlush().finally(() => (this.flushing = undefined));
        return this.flushing;
    }
    async doFlush() {
        let sent = 0;
        const box = this.state.outbox;
        try {
            while (box.length) {
                const item = box[0];
                if (!item.fileId) {
                    const need = box.filter((o) => !o.fileId);
                    const ids = await this.drive.newIds(Math.min(need.length, 100));
                    need.forEach((o, i) => ids[i] && (o.fileId = ids[i]));
                    await this.save();
                }
                let info;
                try {
                    info = await this.drive.create(item.name, item.content, item.fileId);
                }
                catch (e) {
                    if (!(e instanceof DriveError && e.permanent))
                        throw e;
                    this.warn(`Google Drive refused a synced write (${e.status}); it was dropped.`);
                    box.shift();
                    await this.save();
                    continue;
                }
                box.shift();
                sent++;
                this.state.files[info.id] = { name: item.name, at: info.createdAt };
                this.noteRev(item.name);
                const head = headOfName(item.name);
                const local = head && this.state.records[facetKey(head.kind, head.id)];
                if (local && head && recordFileName(local.head) === item.name)
                    local.file = info.id;
                await this.save();
            }
        }
        catch (e) {
            if (e instanceof DriveError)
                return { sent, pending: box.length, error: e };
            throw e;
        }
        return { sent, pending: 0 };
    }
    /**
     * Deletes files no device needs any more (any device may run it; a file already gone is fine): a revision once a
     * newer one of its facet has existed for {@link SYNC_LIMITS.compactAfterMs} ({@link SYNC_LIMITS.agentCompactAfterMs} for an
     * agent snapshot); a whole task (every facet) once its
     * run has been done for {@link SYNC_LIMITS.doneKeepMs}; a tombstone after {@link SYNC_LIMITS.tombstoneKeepMs}; an
     * agent snapshot after {@link SYNC_LIMITS.agentKeepMs}. Forgotten facets also leave this device's records.
     *
     * @param maxDeletes - At most this many deletes in one call (quota: 50 units each).
     * @returns How many files were deleted.
     */
    async compact(maxDeletes = 200) {
        const now = (this.opts.now ?? Date.now)();
        const L = SYNC_LIMITS;
        const facets = this.facets();
        const drop = new Set();
        const forget = new Set();
        const doneIds = new Set();
        for (const [k, list] of facets) {
            const win = list[0];
            const age = win.at ? now - win.at : 0;
            if (age >= (win.head.kind === "agent" ? L.agentCompactAfterMs : L.compactAfterMs))
                for (const f of list.slice(1))
                    drop.add(f.id);
            if ((win.head.deleted && age >= L.tombstoneKeepMs) || (win.head.kind === "agent" && age >= L.agentKeepMs)) {
                for (const f of list)
                    drop.add(f.id);
                forget.add(k);
            }
            if (win.head.kind === "run" && win.head.done && age >= L.doneKeepMs)
                doneIds.add(win.head.id);
        }
        for (const [k, list] of facets)
            if (doneIds.has(list[0].head.id)) {
                for (const f of list)
                    drop.add(f.id);
                forget.add(k);
            }
        // A few deletes at once (one at a time, a backlog of 200,000 took days); the first error stops the rest and is
        // thrown after what was deleted is saved, so the next call goes on from there.
        const queue = [...drop].slice(0, maxDeletes);
        let deleted = 0;
        let failed;
        const lane = async () => {
            for (let id = queue.shift(); id !== undefined && failed === undefined; id = queue.shift()) {
                try {
                    await this.drive.delete(id);
                }
                catch (e) {
                    failed ??= e;
                    return;
                }
                delete this.state.files[id];
                deleted++;
            }
        };
        await Promise.all(Array.from({ length: Math.max(1, L.compactParallel) }, lane));
        this.compactLeft = drop.size - deleted;
        if (failed !== undefined) {
            await this.save();
            throw failed;
        }
        // A record whose files are all gone was compacted (here, or by another device: only compaction deletes a facet's
        // winning file). Records still waiting in the outbox, or never sent, stay.
        const left = new Set(Object.values(this.state.files).flatMap((f) => { const h = headOfName(f.name); return h ? [facetKey(h.kind, h.id)] : []; }));
        const waiting = new Set(this.state.outbox.flatMap((o) => { const h = headOfName(o.name); return h ? [facetKey(h.kind, h.id)] : []; }));
        for (const [k, rec] of Object.entries(this.state.records)) {
            if (left.has(k) || waiting.has(k) || !(forget.has(k) || rec.file))
                continue;
            delete this.state.records[k];
            this.opts.onChange?.({ id: rec.head.id, kind: rec.head.kind }, undefined);
        }
        await this.save();
        return deleted;
    }
}
