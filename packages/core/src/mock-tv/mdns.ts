import dgram from "node:dgram";

/** One mDNS service the mock TV announces. */
export interface TvService {
  /** e.g. "_androidtvremote2._tcp" */
  type: string;
  instance: string;
  host: string;
  port: number;
  address: string;
  txt?: string[];
}

/** One decoded mDNS answer record. */
export interface DecodedRecord {
  name: string;
  type: number;
  data: Buffer;
}

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;

function encodeName(n: string): Buffer {
  const parts = n
    .split(".")
    .filter(Boolean)
    .map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)]));
  return Buffer.concat([...parts, Buffer.from([0])]);
}

function record(n: string, type: number, data: Buffer): Buffer {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(0x8001, 2); // IN, cache-flush
  head.writeUInt32BE(120, 4);
  head.writeUInt16BE(data.length, 8);
  return Buffer.concat([encodeName(n), head, data]);
}

/** Builds an unsolicited mDNS response (PTR, SRV, TXT, A) for one service. */
export function encodeAnnouncement(s: TvService): Buffer {
  if (!Number.isInteger(s.port) || s.port < 0 || s.port > 65535) throw new Error("bad port");
  const full = `${s.instance}.${s.type}.local`;
  const srv = Buffer.alloc(6);
  srv.writeUInt16BE(s.port, 4);
  const txtParts = s.txt?.length ? s.txt : [""];
  const txt = Buffer.concat(txtParts.map((t) => Buffer.concat([Buffer.from([t.length]), Buffer.from(t)])));
  const records = [
    record(`${s.type}.local`, TYPE_PTR, encodeName(full)),
    record(full, TYPE_SRV, Buffer.concat([srv, encodeName(`${s.host}.local`)])),
    record(full, TYPE_TXT, txt),
    record(`${s.host}.local`, TYPE_A, Buffer.from(s.address.split(".").map(Number))),
  ];
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, ...records]);
}

function readName(buf: Buffer, at: number): { name: string; next: number } {
  const labels: string[] = [];
  let pos = at;
  let next = -1;
  for (let guard = 0; guard < 64; guard++) {
    const len = buf[pos];
    if (len === undefined) throw new Error("short name");
    if (len === 0) return { name: labels.join("."), next: next < 0 ? pos + 1 : next };
    if ((len & 0xc0) === 0xc0) {
      if (next < 0) next = pos + 2;
      pos = ((len & 0x3f) << 8) | (buf[pos + 1] ?? 0);
      continue;
    }
    labels.push(buf.toString("utf8", pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  throw new Error("name loop");
}

/** Decodes the answer records of an mDNS packet. */
export function decodeRecords(buf: Buffer): DecodedRecord[] {
  const qd = buf.readUInt16BE(4);
  const an = buf.readUInt16BE(6);
  let pos = 12;
  for (let i = 0; i < qd; i++) pos = readName(buf, pos).next + 4;
  const out: DecodedRecord[] = [];
  for (let i = 0; i < an; i++) {
    const n = readName(buf, pos);
    const type = buf.readUInt16BE(n.next);
    const len = buf.readUInt16BE(n.next + 8);
    const start = n.next + 10;
    out.push({ name: n.name, type, data: buf.subarray(start, start + len) });
    pos = start + len;
  }
  return out;
}

/** Reads the first question name of an mDNS query, or undefined. */
export function firstQuestion(buf: Buffer): string | undefined {
  if (buf.length < 12 || buf.readUInt16BE(4) < 1) return undefined;
  return readName(buf, 12).name;
}

/** Handle to stop announcing. */
export interface Advertiser {
  close(): Promise<void>;
}

/** Announces the services on 224.0.0.251:5353 and answers matching PTR queries. */
export async function advertise(services: TvService[]): Promise<Advertiser> {
  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  await new Promise<void>((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(5353, () => {
      sock.off("error", reject);
      try {
        sock.addMembership("224.0.0.251");
      } catch {
        // no multicast interface: announcing is still tried below
      }
      resolve();
    });
  });
  sock.on("error", () => {});
  const send = (s: TvService): void => {
    sock.send(encodeAnnouncement(s), 5353, "224.0.0.251", () => {});
  };
  sock.on("message", (msg) => {
    let q: string | undefined;
    try {
      q = firstQuestion(msg);
    } catch {
      return;
    }
    for (const s of services) if (q === `${s.type}.local`) send(s);
  });
  for (const s of services) send(s);
  return { close: () => new Promise<void>((r) => sock.close(() => r())) };
}
