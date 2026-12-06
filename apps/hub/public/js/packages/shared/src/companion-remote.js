/**
 * Reaching the Kesher Companion from the phone while KesherAI is down: the commands, their checks and the sealing.
 *
 * The phone seals a small command (`companion_cmd`) to the Companion's own hub device; the hub only queues it. The
 * Companion (a separate tiny program, Node built-ins only) polls the hub over HTTPS, opens what is for it, checks it,
 * runs it and seals a short `companion_result` back to the phone. No port is opened on the PC.
 *
 * This file has NO imports on purpose: tools/sync-companion-helpers.mjs copies it byte for byte into the Companion
 * (which ships a flat `dist`), so the phone, the hub and the Companion share one set of rules. The sealing here is the
 * same construction as hub-crypto.ts (ECDH P-256, HKDF-SHA-256 salted with the message id, AES-GCM-256, the header as
 * authenticated data); companion-remote.test.ts proves the two interoperate.
 *
 * The rules, all checked on the Companion after opening (the hub is not trusted):
 * - Only a small allow-list of actions ({@link COMPANION_ACTIONS}); anything else is refused.
 * - The command carries an expiry (`exp`, ms) and a one-use id (`cmdId`): an old or replayed command does nothing,
 *   and the expiry may not be far in the future ({@link COMPANION_MAX_AHEAD_MS}).
 * - At most {@link COMPANION_RATE_MAX} commands per {@link COMPANION_RATE_WINDOW_MS}.
 * - The sender must be a phone whose key was pinned the first time it was seen ({@link pinPhones}).
 */
/** The actions a phone may ask of the Companion (a small allow-list; nothing else is ever run). */
export const COMPANION_ACTIONS = ["companion-open", "companion-update", "companion-repair", "companion-restart", "companion-stop"];
/** The Companion's own command each action runs (the names in packages/companion/src/types.ts). */
export const COMPANION_ACTION_COMMAND = {
    "companion-open": "start",
    "companion-update": "update",
    "companion-repair": "repair",
    "companion-restart": "restart",
    "companion-stop": "stop",
};
/** How long a command the phone makes stays valid. */
export const COMPANION_CMD_LIFE_MS = 5 * 60_000;
/** The furthest ahead an expiry may be (a phone clock a few minutes fast still works; a forged far-future one does not). */
export const COMPANION_MAX_AHEAD_MS = 10 * 60_000;
/** Commands the Companion runs per window, so a stuck loop or a flood cannot keep restarting KesherAI. */
export const COMPANION_RATE_MAX = 6;
/** The rate window. */
export const COMPANION_RATE_WINDOW_MS = 10 * 60_000;
/** The hub's envelope kinds for this channel. */
export const COMPANION_KIND_CMD = "companion_cmd";
/** The result's kind. */
export const COMPANION_KIND_RESULT = "companion_result";
const ID = /^[\w-]{1,64}$/;
/** @returns Whether `s` is an action of the allow-list. */
export function isCompanionAction(s) {
    return typeof s === "string" && COMPANION_ACTIONS.includes(s);
}
/**
 * Checks the shape of a command body (a wrong one is refused, never fixed).
 *
 * @param x - Untrusted input (the opened body).
 * @returns The command, or null.
 */
export function parseCompanionCmd(x) {
    if (!x || typeof x !== "object")
        return null;
    const b = x;
    if (b.type !== "companion_cmd" || typeof b.cmdId !== "string" || !ID.test(b.cmdId) || !isCompanionAction(b.action))
        return null;
    if (typeof b.exp !== "number" || !Number.isFinite(b.exp))
        return null;
    return { type: "companion_cmd", cmdId: b.cmdId, action: b.action, exp: Math.floor(b.exp) };
}
/**
 * Checks the shape of a result body, and shortens its words.
 *
 * @param x - Untrusted input.
 * @returns The result, or null.
 */
export function parseCompanionResult(x) {
    if (!x || typeof x !== "object")
        return null;
    const b = x;
    if (b.type !== "companion_result" || typeof b.cmdId !== "string" || !ID.test(b.cmdId))
        return null;
    const s = (v) => (typeof v === "string" ? v.slice(0, 200) : "");
    return { type: "companion_result", cmdId: b.cmdId, ok: b.ok === true, he: s(b.he), en: s(b.en) };
}
/**
 * Makes a command for the phone to seal.
 *
 * @param action - What to do.
 * @param cmdId - A fresh random id.
 * @param now - The time now, ms.
 * @returns The body, valid for {@link COMPANION_CMD_LIFE_MS}.
 */
export function makeCompanionCmd(action, cmdId, now) {
    return { type: "companion_cmd", cmdId, action, exp: now + COMPANION_CMD_LIFE_MS };
}
/**
 * The words for a refusal (shown on the phone), Hebrew and English.
 *
 * @param why - The refusal.
 * @returns Both languages.
 */
export function refusalSay(why) {
    switch (why) {
        case "expired":
            return { he: "הפקודה פגה (נשלחה מזמן). נסו שוב.", en: "The command expired (sent too long ago). Try again." };
        case "too-far":
            return { he: "שעון הטלפון לא מסונכרן עם המחשב. תקנו את השעה ונסו שוב.", en: "The phone's clock does not match the PC's. Fix the time and try again." };
        case "replay":
            return { he: "הפקודה כבר בוצעה.", en: "This command was already handled." };
        case "rate":
            return { he: "יותר מדי פקודות בזמן קצר. נסו שוב בעוד כמה דקות.", en: "Too many commands in a short time. Try again in a few minutes." };
        default:
            return { he: "פקודה לא תקינה.", en: "Not a valid command." };
    }
}
/** Remembers command ids until they expire, so a replayed envelope does nothing. Small, and it can be saved to disk. */
export class CompanionNonces {
    max;
    seen = new Map();
    /**
     * @param saved - What {@link CompanionNonces.snapshot} gave earlier (so a restart does not forget).
     * @param max - How many ids to keep at most (the soonest to expire go first).
     */
    constructor(saved = [], max = 200) {
        this.max = max;
        for (const [id, exp] of saved)
            if (typeof id === "string" && ID.test(id) && Number.isFinite(exp))
                this.seen.set(id, exp);
    }
    /**
     * Records an id.
     *
     * @param id - The command id.
     * @param exp - When the command expires (it cannot come back valid after that, so the id can go then).
     * @param now - The time now, ms.
     * @returns True the first time, false for a replay.
     */
    first(id, exp, now) {
        for (const [k, until] of this.seen)
            if (until < now)
                this.seen.delete(k);
        if (this.seen.has(id))
            return false;
        if (this.seen.size >= this.max) {
            const oldest = [...this.seen.entries()].sort((a, b) => a[1] - b[1])[0];
            if (oldest)
                this.seen.delete(oldest[0]);
        }
        this.seen.set(id, exp);
        return true;
    }
    /** @returns The ids still remembered, to save. */
    snapshot() {
        return [...this.seen.entries()];
    }
}
/** A sliding-window limit on how many commands run. */
export class CompanionRateLimit {
    max;
    windowMs;
    times = [];
    /**
     * @param max - Commands allowed per window.
     * @param windowMs - The window, ms.
     * @param saved - What {@link CompanionRateLimit.snapshot} gave earlier: without it a "restart" command (which restarts
     *   the Companion itself) would reset the count, and a stuck phone could keep restarting KesherAI for ever.
     */
    constructor(max = COMPANION_RATE_MAX, windowMs = COMPANION_RATE_WINDOW_MS, saved = []) {
        this.max = max;
        this.windowMs = windowMs;
        this.times = saved.filter((t) => typeof t === "number" && Number.isFinite(t)).slice(-max);
    }
    /** @returns The times of the commands counted so far (at most `max`), to save. */
    snapshot() {
        return [...this.times];
    }
    /**
     * Counts one command if the window has room.
     *
     * @param now - The time now, ms.
     * @returns False when the limit is reached (nothing is counted then).
     */
    take(now) {
        this.times = this.times.filter((t) => now - t < this.windowMs);
        if (this.times.length >= this.max)
            return false;
        this.times.push(now);
        return true;
    }
}
/**
 * All the checks on an opened command, in the order that spends the least: shape (done by the parser), expiry,
 * replay, rate. Only a command that passes is remembered and counted.
 *
 * @param cmd - The parsed command.
 * @param now - The time now, ms.
 * @param nonces - The replay memory.
 * @param limit - The rate limit.
 * @returns Null when it may run, else why not.
 */
export function checkCompanionCmd(cmd, now, nonces, limit) {
    if (cmd.exp < now)
        return "expired";
    if (cmd.exp > now + COMPANION_MAX_AHEAD_MS)
        return "too-far";
    if (!nonces.first(cmd.cmdId, cmd.exp, now))
        return "replay";
    if (!limit.take(now))
        return "rate";
    return null;
}
/** The first and the longest wait while all is well, and the longest wait after failures. */
export const POLL_MIN_MS = 10_000;
export const POLL_IDLE_MAX_MS = 60_000;
export const POLL_FAIL_MAX_MS = 10 * 60_000;
/**
 * The wait before the next poll: short right after a command (the phone is waiting for the answer), longer and longer
 * while nothing comes (at most a minute, so "start KesherAI" from the phone is felt within a minute), and doubling
 * from 30 seconds to ten minutes while the hub fails. A little jitter keeps polls from lining up.
 *
 * @param s - How the last polls went.
 * @param jitter - A number from 0 to 1 (random in use; fixed in tests).
 * @returns Milliseconds.
 */
export function nextPollDelay(s, jitter = Math.random()) {
    const base = s.failures > 0 ? Math.min(POLL_FAIL_MAX_MS, 30_000 * 2 ** Math.min(s.failures - 1, 5)) : Math.min(POLL_IDLE_MAX_MS, POLL_MIN_MS * 1.5 ** Math.min(s.idle, 8));
    return Math.round(base * (0.9 + 0.2 * jitter));
}
/**
 * Trust on first use for the phones: a phone's key is pinned when first seen; the same id with another key is not
 * trusted (a hub that swaps keys cannot forge a command), and a phone the hub no longer lists is not trusted either
 * (revoked on the hub page).
 *
 * @param listed - The phones the hub lists now.
 * @param pins - The keys pinned so far (id to key).
 * @returns The trusted keys, the pins to save, and the ids whose key changed.
 */
export function pinPhones(listed, pins) {
    const trusted = {};
    const next = { ...pins };
    const changed = [];
    for (const p of listed) {
        if (!ID.test(p.id) || typeof p.publicKey !== "string")
            continue;
        const pinned = next[p.id];
        if (pinned === undefined)
            next[p.id] = p.publicKey;
        else if (pinned !== p.publicKey) {
            changed.push(p.id);
            continue;
        }
        trusted[p.id] = p.publicKey;
    }
    return { trusted, pins: next, changed };
}
const subtle = () => globalThis.crypto.subtle;
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const enc = new TextEncoder();
const dec = new TextDecoder();
function toB64(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = "";
    for (let i = 0; i < u.length; i++)
        s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64(s) {
    const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++)
        out[i] = b.charCodeAt(i);
    return out;
}
/** @returns `n` random bytes as base64url (ids). */
export function companionRandomId(n = 12) {
    return toB64(globalThis.crypto.getRandomValues(new Uint8Array(n)));
}
/**
 * The 6-digit fingerprint of a public key, as hub-crypto.ts's `keyFingerprint` makes it ("123 456"): the Companion
 * shows it at pairing so the owner can compare it with the hub page before approving.
 *
 * @param publicKey - Raw public key, base64url.
 * @returns Six digits with a space in the middle.
 */
export async function companionFingerprint(publicKey) {
    const h = new Uint8Array(await subtle().digest("SHA-256", fromB64(publicKey)));
    const n = (((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) % 1_000_000;
    const d = String(n).padStart(6, "0");
    return `${d.slice(0, 3)} ${d.slice(3)}`;
}
/** The Companion's key pair (extractable, so it can be kept in its own 0600 file). */
export async function generateCompanionKeys() {
    const pair = (await subtle().generateKey(ECDH, true, ["deriveBits"]));
    const jwk = JSON.stringify(await subtle().exportKey("jwk", pair.privateKey));
    return { privateKey: pair.privateKey, publicKey: toB64(await subtle().exportKey("raw", pair.publicKey)), jwk };
}
/** Reads a private key saved by {@link generateCompanionKeys}. */
export async function importCompanionKeys(jwkText) {
    const j = JSON.parse(jwkText);
    if (j.kty !== "EC" || j.crv !== "P-256" || !j.d || !j.x || !j.y)
        throw new Error("Not a P-256 private key.");
    const privateKey = await subtle().importKey("jwk", { kty: "EC", crv: "P-256", d: j.d, x: j.x, y: j.y }, ECDH, false, ["deriveBits"]);
    const pub = await subtle().importKey("jwk", { kty: "EC", crv: "P-256", x: j.x, y: j.y }, ECDH, true, []);
    return { privateKey, publicKey: toB64(await subtle().exportKey("raw", pub)) };
}
async function importPublic(b64) {
    const raw = fromB64(b64);
    if (raw.length !== 65 || raw[0] !== 4)
        throw new Error("Not a P-256 public key.");
    return subtle().importKey("raw", raw, ECDH, true, []);
}
const aad = (e) => enc.encode(`1|${e.id}|${e.from}|${e.to}|${e.kind}`);
async function messageKey(own, otherPublic, id, use) {
    const shared = await subtle().deriveBits({ name: "ECDH", public: await importPublic(otherPublic) }, own, 256);
    const base = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(id), info: enc.encode("kesher-hub v1") }, base, { name: "AES-GCM", length: 256 }, false, [use]);
}
/**
 * Seals a result for a phone (the phone seals its commands with hub-crypto's `sealMessage`).
 *
 * @param head - Sender, recipient and kind.
 * @param body - The plain body.
 * @param ownPrivate - The sender's private key.
 * @param recipientPublic - The recipient's public key.
 * @returns The envelope, valid for five minutes in the hub's queue.
 */
export async function sealCompanionBody(head, body, ownPrivate, recipientPublic) {
    const id = companionRandomId(16);
    const meta = { id, from: head.from, to: head.to, kind: head.kind };
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await messageKey(ownPrivate, recipientPublic, id, "encrypt");
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad(meta) }, key, enc.encode(JSON.stringify(body)));
    return { v: 1, ...meta, ttl: 300, iv: toB64(iv), ct: toB64(ct) };
}
/**
 * Opens an envelope addressed to this device: authentic only when sealed by the holder of `senderPublic`'s private
 * key for exactly this id, sender, recipient and kind.
 *
 * @param env - The envelope.
 * @param ownPrivate - This device's private key.
 * @param senderPublic - The sender's pinned public key.
 * @returns The parsed body (unchecked: use {@link parseCompanionCmd}); throws when it does not open.
 */
export async function openCompanionEnvelope(env, ownPrivate, senderPublic) {
    const key = await messageKey(ownPrivate, senderPublic, env.id, "decrypt");
    try {
        return JSON.parse(dec.decode(await subtle().decrypt({ name: "AES-GCM", iv: fromB64(env.iv), additionalData: aad(env) }, key, fromB64(env.ct))));
    }
    catch {
        throw new Error("The message could not be opened (changed, or not for this device).");
    }
}
