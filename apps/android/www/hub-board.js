/* global window, document, localStorage, crypto, DecompressionStream, Blob, TextEncoder, TextDecoder, atob, Response, fetch */
// The PC's board on the phone, read only (docs/WORK_PARTS.md O1, first slice). The hub keeps the PC's sealed `board`
// snapshots for this phone and hands them over as they are (GET /api/board); this page opens them here, with the
// phone's own key, so the hub never sees a title. Adding or running a task is a later slice.

const HUB_PROTOCOL = 1;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Base64url to bytes. */
function fromB64url(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/** Gunzips bytes when they start with gzip's magic; plain JSON bytes pass through. */
async function unpack(bytes) {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return dec.decode(bytes);
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

/**
 * Opens one sealed envelope (the same scheme as packages/shared/src/hub-crypto.ts: ECDH P-256, HKDF-SHA-256, AES-GCM).
 *
 * @param env - The sealed envelope.
 * @param privateKey - This phone's ECDH private CryptoKey.
 * @param senderPublic - The sender's raw public key, base64url.
 * @returns The parsed body.
 */
export async function openBoardEnvelope(env, privateKey, senderPublic) {
  const pub = await crypto.subtle.importKey("raw", fromB64url(senderPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, privateKey, 256);
  const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(env.id), info: enc.encode("kesher-hub v1") }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const aad = enc.encode(`${HUB_PROTOCOL}|${env.id}|${env.from}|${env.to}|${env.kind}`);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(env.iv), additionalData: aad }, key, fromB64url(env.ct));
  return JSON.parse(await unpack(new Uint8Array(plain)));
}

/**
 * Splits board items into what runs and what waits (finished ones are left out).
 *
 * @param items - The board's items (`status`: open, claimed, blocked, done).
 * @returns `running` (claimed) and `waiting` (open or blocked), most urgent first.
 */
export function splitBoard(items) {
  const by = (a, b) => (a.priority ?? 0) - (b.priority ?? 0);
  return {
    running: items.filter((i) => i.status === "claimed").sort(by),
    waiting: items.filter((i) => i.status === "open" || i.status === "blocked").sort(by),
  };
}

/**
 * Asks the hub for the PC's board and opens it.
 *
 * @param d - `hubUrl`, `token`, `privateKey` (CryptoKey), `fetch` (default: the global one) and `open` (default: {@link openBoardEnvelope}).
 * @returns `{running, waiting, name, at}` of the newest board, or `{error}`.
 */
export async function loadBoard(d) {
  const f = d.fetch ?? fetch;
  const open = d.open ?? openBoardEnvelope;
  const r = await f(`${d.hubUrl}/api/board`, { headers: { authorization: `Bearer ${d.token}` } });
  if (!r.ok) return { error: `hub ${r.status}` };
  const j = await r.json();
  let best;
  for (const env of j.envs ?? []) {
    const pc = (j.pcs ?? []).find((p) => p.id === env.from);
    if (!pc) continue;
    try {
      const body = await open(env, d.privateKey, pc.publicKey);
      if (body.type === "board" && (!best || body.at > best.body.at)) best = { body, name: pc.name };
    } catch {
      // A snapshot that does not open (changed, or not for this phone) is skipped.
    }
  }
  if (!best) return { running: [], waiting: [], name: "", at: 0 };
  return { ...splitBoard(best.body.items), name: best.name, at: best.body.at };
}

/** Draws the lists into `root` (text only: titles are set as text, never as HTML). */
export function renderBoard(root, b, T) {
  root.textContent = "";
  const add = (title, list) => {
    const h = document.createElement("h2");
    h.textContent = `${title} (${list.length})`;
    root.append(h);
    for (const i of list) {
      const p = document.createElement("p");
      p.setAttribute("dir", "auto");
      p.textContent = i.title;
      root.append(p);
    }
  };
  if (b.error) {
    root.textContent = T("אין חיבור להאב", "Cannot reach the hub") + ` (${b.error})`;
    return;
  }
  add(T("רצות", "Running"), b.running);
  add(T("ממתינות", "Waiting"), b.waiting);
}

/** The phone's saved hub link: `{hubUrl, token, jwk}` (the private key as JWK), or null when this phone is not paired to a hub. */
async function savedLink() {
  let s;
  try {
    s = JSON.parse(localStorage.getItem("kesher.hub") ?? "null");
  } catch {
    return null;
  }
  if (!s || !s.hubUrl || !s.token || !s.jwk) return null;
  const privateKey = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: s.jwk.d, x: s.jwk.x, y: s.jwk.y }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { hubUrl: s.hubUrl, token: s.token, privateKey };
}

if (typeof window !== "undefined" && document.getElementById("board")) {
  const he = (document.documentElement.lang || "he") === "he";
  const T = (h, e) => (he ? h : e);
  const root = document.getElementById("board");
  void savedLink().then((l) => (l ? loadBoard(l) : { error: T("לא מצומד להאב", "not paired") })).then((b) => renderBoard(root, b, T));
}
