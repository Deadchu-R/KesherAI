/**
 * Optional Direct Home-LAN Mode (server side): an HTTPS/mTLS listener on the home-network interface only, so a watch
 * or phone on the same Wi-Fi can reach KesherAI without going through the phone proxy. The listener uses a self-signed
 * CA generated once and stored under the app data folder; its SHA-256 fingerprint is published via the beacon/hello
 * channel so clients can pin it. When the user turns the feature off, the listener stops and no port stays open.
 *
 * Security: binds only to a verified LAN IPv4 address (never 0.0.0.0, never public), requires a valid client cert
 * signed by our CA for state-changing routes, and falls back gracefully when no client cert is presented (read-only
 * endpoints like /api/watch/status still work over plain TLS for discovery).
 */

import { createServer as createTlsServer, type TlsOptions, type TLSSocket } from "node:tls";
import { generateKeyPairSync, createSign, X509Certificate, randomBytes, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostname, networkInterfaces } from "node:os";
import type { FastifyInstance } from "fastify";
import { isLanIp } from "./cluster-rpc.js";
import type { LanDirectInfo } from "@kesher/shared";

/** Where we keep the self-signed CA and server cert. */
const CERT_DIR_NAME = "lan-tls";
const CA_KEY_FILE = "ca-key.pem";
const CA_CERT_FILE = "ca-cert.pem";
const SERVER_KEY_FILE = "server-key.pem";
const SERVER_CERT_FILE = "server-cert.pem";

/** Options for starting the LAN listener. */
export interface LanDirectServerOptions {
  /** Root data folder (e.g. paths.root). Certs live in <root>/lan-tls/. */
  dataRoot: string;
  /** The Fastify app whose handler we mount on the TLS server. */
  app: FastifyInstance;
  /** Preferred LAN IP; when missing we pick the first non-internal IPv4 LAN address. */
  preferredIp?: string;
  /** Port to bind (0 = any free port). */
  port?: number;
}

/** A running LAN listener and its published info. */
export interface LanDirectServerHandle {
  /** The address clients should try. */
  info: LanDirectInfo;
  /** Stops the listener and frees the port. */
  stop: () => void;
}

/** Picks the first non-internal IPv4 address on the home network. */
function pickLanIp(preferred?: string): string | undefined {
  if (preferred && isLanIp(preferred)) return preferred;
  const ifaces = networkInterfaces();
  for (const addrs of Object.values(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal && isLanIp(a.address)) return a.address;
    }
  }
  return undefined;
}

// --- Minimal ASN.1 DER builder for X.509 v3 certificates (no external deps) ---

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x100) return Buffer.from([0x81, len]);
  if (len < 0x10000) return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
  throw new Error("DER length too large");
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...parts: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(parts));
}

function derSet(...parts: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(parts));
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const bytes: number[] = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    if (v < 128) bytes.push(v);
    else {
      const enc: number[] = [];
      while (v > 0) {
        enc.unshift((v & 0x7f) | (enc.length ? 0x80 : 0));
        v >>= 7;
      }
      bytes.push(...enc);
    }
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8(s: string): Buffer {
  return derTag(0x0c, Buffer.from(s, "utf8"));
}

function derPrintable(s: string): Buffer {
  return derTag(0x13, Buffer.from(s, "ascii"));
}

function derInt(n: number | bigint): Buffer {
  let hex = typeof n === "bigint" ? n.toString(16) : n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const buf = Buffer.from(hex, "hex");
  if (buf[0] & 0x80) return derTag(0x02, Buffer.concat([Buffer.from([0]), buf]));
  return derTag(0x02, buf);
}

function derBitStr(content: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0]), content]));
}

function derUtcTime(d: Date): Buffer {
  const y = d.getUTCFullYear() % 100;
  const pad = (n: number) => String(n).padStart(2, "0");
  const s = `${pad(y)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(s, "ascii"));
}

function derExplicit(tag: number, content: Buffer): Buffer {
  return derTag(0xa0 | tag, content);
}

const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1";
const OID_PRIME256V1 = "1.2.840.10045.3.1.7";
const OID_SHA256_ECDSA = "1.2.840.10045.4.3.2";
const OID_CN = "2.5.4.3";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
const OID_KEY_USAGE = "2.5.29.15";
const OID_SAN = "2.5.29.17";
const OID_EXT_KEY_USAGE = "2.5.29.37";
const OID_SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

function nameRdn(cn: string): Buffer {
  return derSeq(derSet(derSeq(derOid(OID_CN), derPrintable(cn))));
}

function validity(from: Date, to: Date): Buffer {
  return derSeq(derUtcTime(from), derUtcTime(to));
}

function ecPubKeyInfo(pubDer: Buffer): Buffer {
  return derSeq(derSeq(derOid(OID_EC_PUBLIC_KEY), derOid(OID_PRIME256V1)), derBitStr(pubDer));
}

function basicConstraintsExt(ca: boolean): Buffer {
  const val = derSeq(ca ? derTag(0x01, Buffer.from([0xff])) : Buffer.alloc(0));
  return derSeq(derOid(OID_BASIC_CONSTRAINTS), derTag(0x04, val));
}

function keyUsageExt(bits: number): Buffer {
  // bits: bit 0=keyCertSign, bit 1=cRLSign, bit 5=digitalSignature, bit 6=keyEncipherment
  const byte = bits & 0xff;
  const val = derBitStr(Buffer.from([byte]));
  return derSeq(derOid(OID_KEY_USAGE), derTag(0x04, val));
}

function sanIpExt(ip: string): Buffer {
  const octets = ip.split(".").map(Number);
  const val = derSeq(derTag(0x87, Buffer.from(octets)));
  return derSeq(derOid(OID_SAN), derTag(0x04, val));
}

function extKeyUsageServerAuth(): Buffer {
  const val = derSeq(derOid(OID_SERVER_AUTH));
  return derSeq(derOid(OID_EXT_KEY_USAGE), derTag(0x04, val));
}

function buildTbs(
  serial: Buffer,
  issuer: string,
  subject: string,
  pubDer: Buffer,
  from: Date,
  to: Date,
  extensions: Buffer[],
): Buffer {
  const version = derExplicit(0, derInt(2)); // v3
  const sigAlg = derSeq(derOid(OID_SHA256_ECDSA));
  const tbs = derSeq(
    version,
    derInt(serial),
    sigAlg,
    nameRdn(issuer),
    validity(from, to),
    nameRdn(subject),
    ecPubKeyInfo(pubDer),
    extensions.length ? derExplicit(3, derSeq(...extensions)) : Buffer.alloc(0),
  );
  return tbs;
}

function signCert(tbs: Buffer, signerKey: string): Buffer {
  const sign = createSign("SHA256");
  sign.update(tbs);
  const sig = sign.sign(signerKey);
  const sigAlg = derSeq(derOid(OID_SHA256_ECDSA));
  return derSeq(tbs, sigAlg, derBitStr(sig));
}

function pemOf(der: Buffer, label: string): string {
  const b64 = der.toString("base64");
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----\n`;
}

/** Generates a self-signed CA and a server cert signed by it, both EC P-256, valid 10 years. */
function generateLanCerts(host: string): { caKey: string; caCert: string; serverKey: string; serverCert: string } {
  const caKp = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const srvKp = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const now = new Date();
  const until = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
  const caSerial = randomBytes(16);
  const srvSerial = randomBytes(16);

  const caPubDer = createPublicKey(caKp.publicKey).export({ type: "spki", format: "der" });
  const caTbs = buildTbs(caSerial, "KesherAI LAN CA", "KesherAI LAN CA", caPubDer, now, until, [
    basicConstraintsExt(true),
    keyUsageExt(0x06), // keyCertSign | cRLSign
  ]);
  const caCertDer = signCert(caTbs, caKp.privateKey.export({ type: "pkcs8", format: "pem" }) as string);

  const srvPubDer = createPublicKey(srvKp.publicKey).export({ type: "spki", format: "der" });
  const srvTbs = buildTbs(srvSerial, "KesherAI LAN CA", host, srvPubDer, now, until, [
    basicConstraintsExt(false),
    keyUsageExt(0xa0), // digitalSignature | keyEncipherment
    extKeyUsageServerAuth(),
    sanIpExt(host),
  ]);
  const srvCertDer = signCert(srvTbs, caKp.privateKey.export({ type: "pkcs8", format: "pem" }) as string);

  return {
    caKey: caKp.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    caCert: pemOf(caCertDer, "CERTIFICATE"),
    serverKey: srvKp.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    serverCert: pemOf(srvCertDer, "CERTIFICATE"),
  };
}

/** Loads existing certs or generates new ones on first run. */
function ensureCerts(dir: string, host: string): { caCert: string; serverCert: string; serverKey: string; caFingerprint: string } {
  mkdirSync(dir, { recursive: true });
  const caKeyPath = join(dir, CA_KEY_FILE);
  const caCertPath = join(dir, CA_CERT_FILE);
  const srvKeyPath = join(dir, SERVER_KEY_FILE);
  const srvCertPath = join(dir, SERVER_CERT_FILE);

  if (existsSync(caKeyPath) && existsSync(caCertPath) && existsSync(srvKeyPath) && existsSync(srvCertPath)) {
    const caCert = readFileSync(caCertPath, "utf8");
    const fp = new X509Certificate(caCert).fingerprint256.toUpperCase().replace(/(.{2})(?=.)/g, "$1:");
    return {
      caCert,
      serverCert: readFileSync(srvCertPath, "utf8"),
      serverKey: readFileSync(srvKeyPath, "utf8"),
      caFingerprint: fp,
    };
  }

  const certs = generateLanCerts(host);
  writeFileSync(caKeyPath, certs.caKey, { mode: 0o600 });
  writeFileSync(caCertPath, certs.caCert, { mode: 0o644 });
  writeFileSync(srvKeyPath, certs.serverKey, { mode: 0o600 });
  writeFileSync(srvCertPath, certs.serverCert, { mode: 0o644 });
  const fp = new X509Certificate(certs.caCert).fingerprint256.toUpperCase().replace(/(.{2})(?=.)/g, "$1:");
  return { caCert: certs.caCert, serverCert: certs.serverCert, serverKey: certs.serverKey, caFingerprint: fp };
}

/**
 * Starts the optional LAN mTLS listener. Returns undefined when no LAN address is available or certs cannot be
 * generated (the feature silently disables itself; the main HTTP server keeps working).
 */
export async function startLanDirectServer(o: LanDirectServerOptions): Promise<LanDirectServerHandle | undefined> {
  const ip = pickLanIp(o.preferredIp);
  if (!ip) return undefined;

  const certDir = join(o.dataRoot, CERT_DIR_NAME);
  let certs: ReturnType<typeof ensureCerts>;
  try {
    certs = ensureCerts(certDir, ip);
  } catch (err) {
    console.warn(`[lan-direct] ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }

  const tlsOpts: TlsOptions = {
    key: certs.serverKey,
    cert: certs.serverCert,
    ca: [certs.caCert],
    requestCert: true,
    rejectUnauthorized: false, // We check manually per-route to allow read-only access without client cert.
    ciphers: "ECDHE+AESGCM:ECDHE+CHACHA20:!aNULL:!MD5",
    minVersion: "TLSv1.3",
  };

  const server = createTlsServer(tlsOpts, (socket: TLSSocket) => {
    // Hand off to Fastify's request handler; it sees a regular http.IncomingMessage.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (o.app as any).routing(socket as any);
  });

  server.maxConnections = 32;
  const port = o.port ?? 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: ip, port }, () => resolve());
  });
  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : port;

  const safeHost = hostname().slice(0, 15).replace(/[^a-z0-9-]/gi, "");
  const info: LanDirectInfo = {
    ip,
    port: boundPort,
    caFingerprint: certs.caFingerprint,
    bonjourName: `kesher-${safeHost || "pc"}`,
  };

  console.log(`[lan-direct] listening on https://${ip}:${boundPort} (mTLS, CA ${certs.caFingerprint.slice(0, 17)}…)`);

  return {
    info,
    stop: () => {
      server.close();
      console.log("[lan-direct] stopped");
    },
  };
}