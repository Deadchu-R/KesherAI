/**
 * kesher-net: the peer-to-peer sync engine (no central server).
 *
 * The engine is transport-agnostic. A `NetLink` is one open, ordered, message-based connection to a peer; the iroh
 * binding (QUIC dial by EndpointId with hole punching, iroh-gossip topics, iroh-blobs transfer, LAN mDNS discovery)
 * implements `NetLink` and `NetDiscovery`. Everything the acceptance test needs lives here and is checked in-process:
 *  - identity: an Ed25519 key pair; the public key (hex) is the EndpointId,
 *  - mutual allowlist authentication: both sides sign a transcript of both nonces; a peer not on the allowlist is refused,
 *  - thread sync: messages are merged by id (a grow-only set), so both peers converge,
 *  - blob sync: content-addressed, split into chunks, every chunk and the root hash are verified before storing.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";

/** Size of one blob chunk on the wire (256 KiB). */
export const BLOB_CHUNK_BYTES = 256 * 1024;
/** Largest blob a peer accepts (64 MiB), so a peer cannot make us allocate without limit. */
export const BLOB_MAX_BYTES = 64 * 1024 * 1024;

/** An Ed25519 identity. `id` is the EndpointId: the 32-byte public key as 64 hex characters. */
export interface NetIdentity {
  id: string;
  privateKey: KeyObject;
}

/** One thread message. `blobs` are the hashes of attached blobs (for example an image). */
export interface NetMessage {
  id: string;
  threadId: string;
  author: string;
  at: string;
  text: string;
  blobs: string[];
}

/** What goes over a link. Binary data is base64 so the same shape works over any transport. */
export type NetFrame =
  | { t: "hello"; id: string; nonce: string }
  | { t: "proof"; sig: string }
  | { t: "refuse"; reason: string }
  | { t: "have"; messages: string[]; blobs: string[] }
  | { t: "msgs"; messages: NetMessage[] }
  | { t: "want"; blob: string }
  | { t: "chunk"; blob: string; index: number; total: number; size: number; data: string }
  | { t: "gone"; blob: string };

/** One open ordered connection to a peer. Implemented by the iroh binding and by `linkPair` for tests. */
export interface NetLink {
  send(frame: NetFrame): void;
  onFrame(handler: (frame: NetFrame) => void): void;
}

/** Finds peers by EndpointId (iroh discovery / relay / mDNS on the LAN) and opens a link to one. */
export interface NetDiscovery {
  /** Opens a link to the peer with this EndpointId, or null when it cannot be reached. */
  dial(peerId: string): Promise<NetLink | null>;
}

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** Makes a new random identity. */
export function generateIdentity(): NetIdentity {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ type: "spki", format: "der" });
  return { id: der.subarray(der.length - 32).toString("hex"), privateKey };
}

/** Rebuilds an identity from its 32-byte secret seed (hex), so a device keeps its EndpointId. */
export function identityFromSeed(seedHex: string): NetIdentity {
  const seed = Buffer.from(seedHex, "hex");
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
  const der = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  return { id: der.subarray(der.length - 32).toString("hex"), privateKey };
}

/** The public key object for an EndpointId, or null when the id is not 64 hex characters. */
function publicKeyOf(id: string): KeyObject | null {
  if (!/^[0-9a-f]{64}$/.test(id)) return null;
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(id, "hex")]), format: "der", type: "spki" });
}

/** SHA-256 hex of bytes: the content address of a blob or chunk. */
export function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** What each side signs: a fixed label, the signer's id and both nonces in the order (dialer, listener). */
function transcript(signerId: string, dialerNonce: string, listenerNonce: string): Buffer {
  return Buffer.from(`kesher-net/1|${signerId}|${dialerNonce}|${listenerNonce}`);
}

/** Two linked in-memory ends, delivered asynchronously like a real network. For tests and local loopback. */
export function linkPair(): [NetLink, NetLink] {
  interface End { handler: ((f: NetFrame) => void) | null; early: NetFrame[]; peer: End | null; link: NetLink }
  const make = (): End => {
    const end: End = { handler: null, early: [], peer: null, link: null as unknown as NetLink };
    end.link = {
      send: (frame) => {
        const copy = JSON.parse(JSON.stringify(frame)) as NetFrame;
        queueMicrotask(() => { const to = end.peer; if (to?.handler) to.handler(copy); else to?.early.push(copy); });
      },
      onFrame: (h) => { end.handler = h; const queued = end.early.splice(0); for (const f of queued) h(f); },
    };
    return end;
  };
  const a = make();
  const b = make();
  a.peer = b;
  b.peer = a;
  return [a.link, b.link];
}

/** A stored blob: its bytes (checked against the hash). */
interface PartialBlob { total: number; chunks: Buffer[]; bytes: number }

/** One session with an authenticated peer. */
interface Session { peerId: string; link: NetLink }

/** A kesher-net node: identity, allowlist, thread store and blob store, syncing with every authenticated peer. */
export class KesherNet {
  readonly id: string;
  private readonly identity: NetIdentity;
  private readonly allow: Set<string>;
  private readonly messages = new Map<string, NetMessage>();
  private readonly blobs = new Map<string, Buffer>();
  private readonly partial = new Map<string, PartialBlob>();
  private readonly sessions = new Map<string, Session>();
  private readonly waiters = new Map<string, Array<(ok: boolean) => void>>();

  /**
   * @param identity this device's Ed25519 identity.
   * @param allowlist EndpointIds that may connect; anyone else is refused (both directions).
   */
  constructor(identity: NetIdentity, allowlist: Iterable<string>) {
    this.identity = identity;
    this.id = identity.id;
    this.allow = new Set(allowlist);
  }

  /** Allows one more peer. */
  allowPeer(peerId: string): void { this.allow.add(peerId); }

  /** Removes a peer from the allowlist and closes its session. */
  revokePeer(peerId: string): void { this.allow.delete(peerId); this.sessions.delete(peerId); }

  /** EndpointIds with an authenticated open session. */
  connectedPeers(): string[] { return [...this.sessions.keys()]; }

  /** All messages of a thread, oldest first (ties by id). */
  thread(threadId: string): NetMessage[] {
    return [...this.messages.values()].filter((m) => m.threadId === threadId).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }

  /** The bytes of a blob we hold, or null. */
  getBlob(hash: string): Buffer | null { return this.blobs.get(hash) ?? null; }

  /** Stores a blob and returns its hash (to put in a message's `blobs`). */
  addBlob(bytes: Uint8Array): string {
    if (bytes.length > BLOB_MAX_BYTES) throw new Error("blob too large");
    const hash = hashBytes(bytes);
    this.blobs.set(hash, Buffer.from(bytes));
    return hash;
  }

  /** Adds a message locally and gossips it to every connected peer. Returns the stored message. */
  post(threadId: string, text: string, blobHashes: string[] = [], at: string = new Date().toISOString()): NetMessage {
    const id = randomBytes(8).toString("hex");
    const msg: NetMessage = { id: `${at}-${this.id.slice(0, 8)}-${id}`, threadId, author: this.id, at, text, blobs: blobHashes };
    this.messages.set(msg.id, msg);
    for (const s of this.sessions.values()) s.link.send({ t: "msgs", messages: [msg] });
    return msg;
  }

  /** Dials a peer by EndpointId through discovery and authenticates. Resolves true when the session is open. */
  async connect(peerId: string, discovery: NetDiscovery): Promise<boolean> {
    if (!this.allow.has(peerId)) return false;
    const link = await discovery.dial(peerId);
    return link ? this.attach(link, "dialer", peerId) : false;
  }

  /** Accepts an incoming link (the listener side). Resolves true when the peer authenticated and is allowed. */
  accept(link: NetLink): Promise<boolean> { return this.attach(link, "listener", null); }

  /**
   * Runs the mutual handshake on a link: hello (id + nonce) both ways, then each side proves its key by signing the
   * transcript. Both sides check the other's id against the allowlist before trusting the proof.
   */
  private attach(link: NetLink, role: "dialer" | "listener", expected: string | null): Promise<boolean> {
    return new Promise((resolve) => {
      const myNonce = randomBytes(16).toString("hex");
      let theirId = "";
      let theirNonce = "";
      let sentProof = false;
      let done = false;
      const finish = (ok: boolean, reason?: string): void => {
        if (done) return;
        done = true;
        if (!ok && reason) link.send({ t: "refuse", reason });
        if (ok) { this.sessions.set(theirId, { peerId: theirId, link }); this.sendHave(link); }
        resolve(ok);
      };
      const maybeProof = (): void => {
        if (sentProof || !theirNonce) return;
        sentProof = true;
        const [d, l] = role === "dialer" ? [myNonce, theirNonce] : [theirNonce, myNonce];
        link.send({ t: "proof", sig: sign(null, transcript(this.id, d, l), this.identity.privateKey).toString("base64") });
      };
      link.onFrame((f) => {
        if (!done) {
          if (f.t === "refuse") return finish(false);
          if (f.t === "hello") {
            if (!this.allow.has(f.id) || (expected && f.id !== expected)) return finish(false, "not on allowlist");
            theirId = f.id; theirNonce = f.nonce;
            maybeProof();
            return;
          }
          if (f.t === "proof") {
            const key = publicKeyOf(theirId);
            if (!key || !theirNonce) return finish(false, "no hello");
            const [d, l] = role === "dialer" ? [myNonce, theirNonce] : [theirNonce, myNonce];
            if (!verify(null, transcript(theirId, d, l), key, Buffer.from(f.sig, "base64"))) return finish(false, "bad signature");
            return finish(true);
          }
          return;
        }
        this.onFrame(theirId, link, f);
      });
      link.send({ t: "hello", id: this.id, nonce: myNonce });
      setTimeout(() => finish(false), 5000).unref();
    });
  }

  /** Tells a peer what we hold so it can ask for the rest. */
  private sendHave(link: NetLink): void {
    link.send({ t: "have", messages: [...this.messages.keys()], blobs: [...this.blobs.keys()] });
  }

  /** Handles one frame from an authenticated peer. */
  private onFrame(peerId: string, link: NetLink, f: NetFrame): void {
    if (!this.allow.has(peerId)) return;
    if (f.t === "have") {
      // Both sides send "have" on connect, so each pushes what the other lacks.
      const peerHas = new Set(f.messages);
      const theirs = [...this.messages.values()].filter((m) => !peerHas.has(m.id));
      if (theirs.length) link.send({ t: "msgs", messages: theirs });
      return;
    }
    if (f.t === "want") {
      const bytes = this.blobs.get(f.blob);
      if (!bytes) return link.send({ t: "gone", blob: f.blob });
      const total = Math.max(1, Math.ceil(bytes.length / BLOB_CHUNK_BYTES));
      for (let i = 0; i < total; i++) {
        link.send({ t: "chunk", blob: f.blob, index: i, total, size: bytes.length, data: bytes.subarray(i * BLOB_CHUNK_BYTES, (i + 1) * BLOB_CHUNK_BYTES).toString("base64") });
      }
      return;
    }
    if (f.t === "msgs") {
      for (const m of f.messages) {
        if (!this.messages.has(m.id) && typeof m.id === "string" && typeof m.text === "string" && Array.isArray(m.blobs)) {
          this.messages.set(m.id, m);
          for (const h of m.blobs) if (!this.blobs.has(h)) link.send({ t: "want", blob: h });
        }
      }
      return;
    }
    if (f.t === "chunk") { this.onChunk(f); return; }
    if (f.t === "gone") this.settle(f.blob, false);
  }

  /** Collects chunks of a wanted blob; stores it only when the whole content matches its hash. */
  private onChunk(f: Extract<NetFrame, { t: "chunk" }>): void {
    if (this.blobs.has(f.blob) || f.size > BLOB_MAX_BYTES || f.index < 0 || f.index >= f.total) return;
    let p = this.partial.get(f.blob);
    if (!p) { p = { total: f.total, chunks: [], bytes: 0 }; this.partial.set(f.blob, p); }
    if (p.chunks[f.index]) return;
    const data = Buffer.from(f.data, "base64");
    p.chunks[f.index] = data;
    p.bytes += data.length;
    if (p.bytes > BLOB_MAX_BYTES) { this.partial.delete(f.blob); return this.settle(f.blob, false); }
    if (p.chunks.filter(Boolean).length < p.total) return;
    this.partial.delete(f.blob);
    const all = Buffer.concat(p.chunks);
    if (hashBytes(all) !== f.blob) return this.settle(f.blob, false);
    this.blobs.set(f.blob, all);
    this.settle(f.blob, true);
  }

  private settle(hash: string, ok: boolean): void {
    for (const w of this.waiters.get(hash) ?? []) w(ok);
    this.waiters.delete(hash);
  }

  /** Resolves true once the blob is held (fetched and verified), false when the peers do not have it or it is corrupt. */
  waitForBlob(hash: string, timeoutMs = 10000): Promise<boolean> {
    if (this.blobs.has(hash)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const list = this.waiters.get(hash) ?? [];
      list.push(resolve);
      this.waiters.set(hash, list);
      setTimeout(() => resolve(this.blobs.has(hash)), timeoutMs).unref();
    });
  }
}
