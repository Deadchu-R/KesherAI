/**
 * Local peer pairing: a QR code carries a one-time 128-bit secret and the scanned device's Ed25519 EndpointId. Both
 * peers run a password-authenticated key exchange built from node:crypto only (no new dependency): each side sends an
 * ephemeral X25519 key with an HMAC under the QR secret, derives a ChaCha20-Poly1305 session key with HKDF, and then
 * proves its long-term Ed25519 identity by signing the transcript. Because the QR secret is high-entropy, the HMAC
 * binding gives the same guarantee SPAKE2 gives for a low-entropy password: an observer or an unpaired device cannot
 * take part, and nothing offline can be guessed. Paired EndpointIds go into a {@link TrustedPeers} group; connections
 * from anyone else are rejected by {@link TrustedPeers.accept}.
 *
 * Node only: not exported from the shared index (the web bundle must not import it).
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

/** A device's long-term Ed25519 identity. */
export interface PeerIdentity {
  /** The private key (never leaves the device). */
  privateKey: KeyObject;
  /** The public key. */
  publicKey: KeyObject;
  /** The EndpointId: the raw 32-byte public key, base64url. */
  endpointId: string;
}

/** One handshake message (sent in both directions). */
export interface PairHello {
  /** The sender's EndpointId. */
  endpointId: string;
  /** The sender's ephemeral X25519 public key (DER SPKI, base64url). */
  eph: string;
  /** HMAC under the QR secret over role, eph and endpointId (base64url). */
  mac: string;
}

/** The proof sent after the hellos: an Ed25519 signature over the transcript. */
export interface PairProof {
  /** Signature, base64url. */
  sig: string;
}

const ED_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const QR_PREFIX = "kesher-pair:v1:";

/**
 * Makes a new Ed25519 identity.
 *
 * @returns The key pair and its EndpointId.
 */
export function generateIdentity(): PeerIdentity {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey, endpointId: endpointIdOf(publicKey) };
}

/**
 * The EndpointId of an Ed25519 public key.
 *
 * @param publicKey - The key.
 * @returns The raw public key, base64url.
 */
export function endpointIdOf(publicKey: KeyObject): string {
  const der = publicKey.export({ type: "spki", format: "der" });
  return der.subarray(ED_SPKI_PREFIX.length).toString("base64url");
}

/**
 * Reads an EndpointId back into a public key.
 *
 * @param endpointId - Base64url raw key.
 * @returns The key, or null when it is not a valid 32-byte key.
 */
export function publicKeyOf(endpointId: string): KeyObject | null {
  const raw = Buffer.from(endpointId, "base64url");
  if (raw.length !== 32) return null;
  try {
    return createPublicKey({ key: Buffer.concat([ED_SPKI_PREFIX, raw]), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

/**
 * Makes the QR text a device shows to be scanned.
 *
 * @param endpointId - The showing device's EndpointId.
 * @returns The QR text and the one-time secret (keep the secret in memory only).
 */
export function createPairingQr(endpointId: string): { qr: string; secret: Buffer } {
  const secret = randomBytes(16);
  return { qr: `${QR_PREFIX}${secret.toString("base64url")}:${endpointId}`, secret };
}

/**
 * Reads QR text.
 *
 * @param qr - The scanned text.
 * @returns The secret and the showing device's EndpointId, or null when the text is not a pairing QR.
 */
export function parsePairingQr(qr: string): { secret: Buffer; endpointId: string } | null {
  if (!qr.startsWith(QR_PREFIX)) return null;
  const [s, id, extra] = qr.slice(QR_PREFIX.length).split(":");
  if (!s || !id || extra !== undefined) return null;
  const secret = Buffer.from(s, "base64url");
  if (secret.length !== 16 || !publicKeyOf(id)) return null;
  return { secret, endpointId: id };
}

/** A role in the handshake: the device that shows the QR, or the one that scans it. */
export type PairRole = "shower" | "scanner";

const macOf = (secret: Buffer, role: PairRole, eph: string, endpointId: string): string =>
  createHmac("sha256", secret).update(`kesher-pair v1|${role}|${eph}|${endpointId}`).digest("base64url");

/** One side of a pairing handshake. */
export class PairingSession {
  private readonly ephPrivate: KeyObject;
  private readonly ephPublic: string;
  private theirs: PairHello | null = null;
  private key: Buffer | null = null;

  /**
   * Starts a handshake.
   *
   * @param identity - This device's identity.
   * @param secret - The QR secret.
   * @param role - Which side this is.
   */
  constructor(
    private readonly identity: PeerIdentity,
    private readonly secret: Buffer,
    private readonly role: PairRole,
  ) {
    const { privateKey, publicKey } = generateKeyPairSync("x25519");
    this.ephPrivate = privateKey;
    this.ephPublic = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  }

  /** @returns This side's hello message. */
  hello(): PairHello {
    return {
      endpointId: this.identity.endpointId,
      eph: this.ephPublic,
      mac: macOf(this.secret, this.role, this.ephPublic, this.identity.endpointId),
    };
  }

  private other(): PairRole {
    return this.role === "shower" ? "scanner" : "shower";
  }

  private transcript(): Buffer {
    const mine = this.hello();
    const t = this.theirs!;
    const [s, c] = this.role === "shower" ? [mine, t] : [t, mine];
    return Buffer.from(`kesher-pair v1|${s.endpointId}|${s.eph}|${c.endpointId}|${c.eph}`);
  }

  /**
   * Takes the other side's hello and derives the session key.
   *
   * @param hello - The other side's hello.
   * @param expectedEndpointId - When known (the scanner knows it from the QR), the EndpointId it must carry.
   * @returns True when the hello proves knowledge of the QR secret; false otherwise (the session stays unusable).
   */
  receiveHello(hello: PairHello, expectedEndpointId?: string): boolean {
    if (this.theirs) return false;
    if (expectedEndpointId !== undefined && hello.endpointId !== expectedEndpointId) return false;
    if (!publicKeyOf(hello.endpointId)) return false;
    const want = Buffer.from(macOf(this.secret, this.other(), hello.eph, hello.endpointId));
    const got = Buffer.from(hello.mac);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
    try {
      const theirEph = createPublicKey({ key: Buffer.from(hello.eph, "base64url"), format: "der", type: "spki" });
      const shared = diffieHellman({ privateKey: this.ephPrivate, publicKey: theirEph });
      this.theirs = hello;
      this.key = Buffer.from(hkdfSync("sha256", shared, this.secret, this.transcript(), 32));
      return true;
    } catch {
      return false;
    }
  }

  /** @returns This side's Ed25519 proof over the transcript, or null before a valid hello was received. */
  proof(): PairProof | null {
    if (!this.theirs) return null;
    const label = Buffer.from(`|${this.role}`);
    return { sig: sign(null, Buffer.concat([this.transcript(), label]), this.identity.privateKey).toString("base64url") };
  }

  /**
   * Checks the other side's proof.
   *
   * @param proof - The other side's proof.
   * @returns True when it was signed by the EndpointId in their hello.
   */
  verifyProof(proof: PairProof): boolean {
    if (!this.theirs) return false;
    const pub = publicKeyOf(this.theirs.endpointId);
    if (!pub) return false;
    const label = Buffer.from(`|${this.other()}`);
    return verify(null, Buffer.concat([this.transcript(), label]), pub, Buffer.from(proof.sig, "base64url"));
  }

  /** @returns The other side's EndpointId once its hello was accepted, else null. */
  get peerEndpointId(): string | null {
    return this.theirs?.endpointId ?? null;
  }

  /** @returns The 32-byte ChaCha20-Poly1305 session key once the hello was accepted, else null. */
  get sessionKey(): Buffer | null {
    return this.key;
  }
}

/**
 * Seals a message with ChaCha20-Poly1305.
 *
 * @param key - 32-byte key.
 * @param plain - The message.
 * @param aad - Authenticated data (not encrypted).
 * @returns nonce(12) + tag(16) + ciphertext.
 */
export function sealMessage(key: Buffer, plain: Buffer, aad: Buffer = Buffer.alloc(0)): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: 16 });
  c.setAAD(aad, { plaintextLength: plain.length });
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([nonce, c.getAuthTag(), body]);
}

/**
 * Opens a sealed message.
 *
 * @param key - 32-byte key.
 * @param sealed - Output of {@link sealMessage}.
 * @param aad - The same authenticated data.
 * @returns The message, or null when it was altered or the key is wrong.
 */
export function openMessage(key: Buffer, sealed: Buffer, aad: Buffer = Buffer.alloc(0)): Buffer | null {
  if (sealed.length < 28) return null;
  try {
    const d = createDecipheriv("chacha20-poly1305", key, sealed.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(aad, { plaintextLength: sealed.length - 28 });
    d.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
  } catch {
    return null;
  }
}

/** The group of paired devices a device trusts, by EndpointId. */
export class TrustedPeers {
  private readonly peers = new Map<string, Buffer>();

  /**
   * Adds a peer after a completed pairing.
   *
   * @param endpointId - The peer's EndpointId.
   * @param key - The session key from pairing (kept as the peer's pairing secret).
   */
  add(endpointId: string, key: Buffer): void {
    this.peers.set(endpointId, key);
  }

  /**
   * @param endpointId - An EndpointId.
   * @returns Whether it is in the group.
   */
  has(endpointId: string): boolean {
    return this.peers.has(endpointId);
  }

  /**
   * Removes a peer.
   *
   * @param endpointId - The EndpointId.
   * @returns Whether it was there.
   */
  remove(endpointId: string): boolean {
    return this.peers.delete(endpointId);
  }

  /**
   * Challenge for a connecting peer.
   *
   * @returns 32 random bytes the peer must sign.
   */
  challenge(): Buffer {
    return randomBytes(32);
  }

  /**
   * Accepts or rejects an incoming connection: the peer must be in the group and have signed the challenge.
   *
   * @param endpointId - The claimed EndpointId.
   * @param challenge - The challenge that was sent.
   * @param signature - The peer's Ed25519 signature over the challenge, base64url.
   * @returns True only for a trusted peer that proves its key.
   */
  accept(endpointId: string, challenge: Buffer, signature: string): boolean {
    if (!this.peers.has(endpointId)) return false;
    const pub = publicKeyOf(endpointId);
    return !!pub && verify(null, challenge, pub, Buffer.from(signature, "base64url"));
  }
}

/**
 * Signs a connection challenge.
 *
 * @param identity - This device's identity.
 * @param challenge - The challenge from the other side.
 * @returns The signature, base64url.
 */
export function signChallenge(identity: PeerIdentity, challenge: Buffer): string {
  return sign(null, challenge, identity.privateKey).toString("base64url");
}

/**
 * Exports an identity's private key for storage (PKCS8 DER, base64url). The caller must protect the result.
 *
 * @param identity - The identity.
 * @returns The text.
 */
export function exportIdentity(identity: PeerIdentity): string {
  return identity.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
}

/**
 * Restores an identity saved with {@link exportIdentity}.
 *
 * @param text - The saved text.
 * @returns The identity.
 */
export function importIdentity(text: string): PeerIdentity {
  const privateKey = createPrivateKey({ key: Buffer.from(text, "base64url"), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey, endpointId: endpointIdOf(publicKey) };
}
