import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { decodePsd, decodeTga, encodePng, flatToPng, MAX_PIXELS } from "./flat-image.js";
import { iconLinks, privateIp, publicSite } from "./site-icon.js";
// @ts-expect-error a plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

const run = <T>(f: () => T): T | { error: string } => {
  try {
    return f();
  } catch (e) {
    return { error: (e as Error).message };
  }
};

const CRC = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc = (parts: Uint8Array[]) => {
  let c = 0xffffffff;
  for (const p of parts) for (const x of p) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A PNG as what a reader sees (zlib's bytes differ from Rust's stored blocks, the pixels do not). */
const pngSummary = (png: Uint8Array) => {
  const b = Buffer.from(png);
  const sig = hex(b.subarray(0, 8));
  const chunks: string[] = [];
  let ihdr = "";
  let idat = Buffer.alloc(0);
  let crcOk = sig === "89504e470d0a1a0a";
  for (let at = 8; at < b.length; ) {
    const len = b.readUInt32BE(at);
    const type = b.subarray(at + 4, at + 8);
    const body = b.subarray(at + 8, at + 8 + len);
    crcOk &&= b.readUInt32BE(at + 8 + len) === crc([type, body]);
    chunks.push(type.toString("latin1"));
    if (type.toString("latin1") === "IHDR") ihdr = hex(body);
    if (type.toString("latin1") === "IDAT") idat = Buffer.concat([idat, body]);
    at += 12 + len;
  }
  return { chunks, crcOk, ihdr, raw: hex(inflateSync(idat)) };
};

const tga = (type: number, w: number, h: number, bpp: number, desc: number, body: number[], id: number[] = [], map = 0) =>
  new Uint8Array([id.length, map, type, 0, 0, 0, 0, 0, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, bpp, desc, ...id, ...body]);

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const psd = (o: { channels: number; w: number; h: number; depth?: number; mode?: number; version?: number; comp: number; body: number[]; res?: number[] }) =>
  new Uint8Array([
    0x38, 0x42, 0x50, 0x53, ...u16(o.version ?? 1), 0, 0, 0, 0, 0, 0, ...u16(o.channels), ...u32(o.h), ...u32(o.w), ...u16(o.depth ?? 8), ...u16(o.mode ?? 3),
    ...u32(0), ...u32(o.res?.length ?? 0), ...(o.res ?? []), ...u32(0), ...u16(o.comp), ...o.body,
  ]);

const cases: unknown[] = [];

const tgaCases: Array<[string, Uint8Array]> = [
  ["bottom-left 24 bit", tga(2, 2, 2, 24, 0, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])],
  ["top-left 32 bit", tga(2, 2, 2, 32, 0x28, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])],
  ["grey", tga(3, 2, 1, 8, 0x20, [10, 200])],
  ["id field", tga(2, 1, 1, 24, 0x20, [9, 8, 7], [65, 66])],
  ["rle colour", tga(10, 3, 1, 24, 0x20, [0x81, 1, 2, 3, 0x00, 4, 5, 6])],
  ["rle grey", tga(11, 4, 1, 8, 0x20, [0x82, 7, 0x00, 9])],
  ["rle repeat runs past the end", tga(10, 2, 1, 8, 0x20, [0x85, 33])],
  ["rle raw packet runs past the end", tga(10, 2, 1, 8, 0x20, [0x04, 1, 2, 3, 4, 5])],
  ["rle cut pixel", tga(10, 2, 1, 24, 0x20, [0x81, 1, 2])],
  ["raw cut short", tga(2, 2, 2, 24, 0, [1, 2, 3])],
  ["rle cut short", tga(10, 3, 1, 24, 0x20, [0x00, 1, 2, 3])],
  ["too short", new Uint8Array([0, 0, 2])],
  ["empty", new Uint8Array(0)],
  ["colour map", tga(1, 1, 1, 8, 0, [1], [], 1)],
  ["type 1", tga(1, 1, 1, 8, 0, [1])],
  ["16 bit", tga(2, 1, 1, 16, 0, [1, 2])],
  ["grey 24 bit", tga(3, 1, 1, 24, 0, [1, 2, 3])],
  ["zero width", tga(2, 0, 1, 24, 0, [])],
  ["too big", tga(2, 65535, 65535, 24, 0, [])],
];
for (const [name, b] of tgaCases) cases.push({ fn: "decodeTga", name, in: { hex: hex(b) }, out: run(() => { const r = decodeTga(b); return { width: r.width, height: r.height, hex: hex(r.data) }; }) });

const psdCases: Array<[string, Uint8Array]> = [
  ["raw rgb", psd({ channels: 3, w: 2, h: 1, comp: 0, body: [1, 2, 3, 4, 5, 6] })],
  ["raw rgba", psd({ channels: 4, w: 1, h: 2, comp: 0, body: [1, 2, 3, 4, 5, 6, 7, 8] })],
  ["raw five channels", psd({ channels: 5, w: 1, h: 1, comp: 0, body: [1, 2, 3, 4, 5] })],
  ["raw grey", psd({ channels: 1, w: 3, h: 1, mode: 1, comp: 0, body: [10, 20, 30] })],
  ["raw grey alpha", psd({ channels: 2, w: 2, h: 1, mode: 1, comp: 0, body: [10, 20, 99, 98] })],
  ["rgb with one channel", psd({ channels: 1, w: 2, h: 1, comp: 0, body: [5, 6] })],
  ["no channels", psd({ channels: 0, w: 1, h: 1, comp: 0, body: [] })],
  ["image resources", psd({ channels: 1, w: 1, h: 1, mode: 1, comp: 0, body: [77], res: [1, 2, 3] })],
  ["rle grey", psd({ channels: 1, w: 4, h: 1, mode: 1, comp: 1, body: [...u16(5), 1, 0x0a, 0x0b, 0xff, 0x0c] })],
  ["rle rgb", psd({ channels: 3, w: 2, h: 1, comp: 1, body: [...u16(3), ...u16(3), ...u16(3), 1, 1, 2, 1, 3, 4, 1, 5, 6] })],
  ["rle no-op and long repeat", psd({ channels: 1, w: 3, h: 1, mode: 1, comp: 1, body: [...u16(4), 0x80, 0xfe, 0x21, 0x00] })],
  ["rle cut short", psd({ channels: 1, w: 3, h: 1, mode: 1, comp: 1, body: [...u16(9), 1, 2] })],
  ["raw cut short", psd({ channels: 3, w: 2, h: 1, comp: 0, body: [1, 2, 3] })],
  ["zip compression", psd({ channels: 1, w: 1, h: 1, mode: 1, comp: 2, body: [0] })],
  ["psb", psd({ channels: 1, w: 1, h: 1, mode: 1, version: 2, comp: 0, body: [0] })],
  ["16 bit", psd({ channels: 1, w: 1, h: 1, mode: 1, depth: 16, comp: 0, body: [0, 0] })],
  ["cmyk", psd({ channels: 4, w: 1, h: 1, mode: 4, comp: 0, body: [0, 0, 0, 0] })],
  ["zero height", psd({ channels: 1, w: 1, h: 0, mode: 1, comp: 0, body: [] })],
  ["too big", psd({ channels: 1, w: 70000, h: 70000, mode: 1, comp: 0, body: [] })],
  ["sections cut short", psd({ channels: 1, w: 1, h: 1, mode: 1, comp: 0, body: [] }).subarray(0, 32)],
  ["no compression field", psd({ channels: 1, w: 1, h: 1, mode: 1, comp: 0, body: [] }).subarray(0, 40)],
  ["not psd", new Uint8Array([1, 2, 3])],
  ["wrong signature", new Uint8Array(30)],
];
for (const [name, b] of psdCases) cases.push({ fn: "decodePsd", name, in: { hex: hex(b) }, out: run(() => { const r = decodePsd(b); return { width: r.width, height: r.height, hex: hex(r.data) }; }) });

const pngs: Array<[number, number, string]> = [
  [1, 1, "01020304"],
  [2, 1, "ff000080" + "00ff00ff"],
  [1, 2, "10203040" + "50607080"],
  [2, 2, "000000ff" + "ffffffff" + "ff0000ff" + "0000ffff"],
];
for (const [width, height, h] of pngs) cases.push({ fn: "encodePng", in: { width, height, hex: h }, out: pngSummary(encodePng({ width, height, data: bytes(h) })) });

const flat: Array<[Uint8Array, string]> = [
  [tgaCases[0]![1], "tga"],
  [tgaCases[2]![1], "TGA"],
  [psdCases[0]![1], "psd"],
  [psdCases[3]![1], "PSD"],
  [tgaCases[0]![1], "psd"],
  [psdCases[0]![1], "tga"],
  [psdCases[0]![1], "png"],
  [psdCases[0]![1], "tga\n"],
  [new Uint8Array(0), "tga"],
];
for (const [b, ext] of flat) cases.push({ fn: "flatToPng", in: { hex: hex(b), ext }, out: run(() => pngSummary(flatToPng(b, ext))) });

cases.push({ fn: "MAX_PIXELS", in: null, out: MAX_PIXELS });

const sites = [
  "https://example.com/a?b=1",
  "http://Example.COM:80/x",
  "https://example.com:8443",
  "  https://example.com/  ",
  "https://sub.example.co.il/שלום?q=עברית",
  "https://172.32.0.1/",
  "http://localhost:7420/",
  "HTTP://LOCALHOST/",
  "http://127.0.0.1/",
  "http://127.1/",
  "http://10.0.0.1/",
  "http://192.168.1.2/",
  "http://169.254.1.1/",
  "http://0.0.0.0/",
  "http://[::1]/",
  "http://172.16.0.1/",
  "http://172.31.255.1/",
  "http://intranet/",
  "ftp://example.com/",
  "file:///etc/passwd",
  "mailto:a@example.com",
  "javascript:alert(1)",
  "localhost:7420",
  "not a url",
  "example.com",
  "",
];
for (const s of sites) cases.push({ fn: "publicSite", in: s, out: run(() => { const u = publicSite(s); return { href: u.href, hostname: u.hostname }; }) });

const pages: Array<[string, string]> = [
  [`<link rel="icon" href="/favicon-16.png" sizes="16x16"><link rel="apple-touch-icon" href="/touch.png" sizes="180x180"><link rel="stylesheet" href="/x.css">`, "https://example.com/a"],
  [`<LINK REL="ICON" HREF="up.png"><link rel="Shortcut Icon" href='single.ico'>`, "https://example.com/a/b/c"],
  [`<link rel="icon" href="/a.svg"><link rel="icon" href="/b.png" sizes="512x512"><link rel="icon" href="/c.svg?v=1">`, "https://example.com/"],
  [`<link rel="icon" href="/p.png" sizes="99999999999999999999999"><link rel="icon" href="/q.png" sizes="256">`, "https://example.com/"],
  [`<link rel=icon href=/x.png><link rel=apple-touch-icon href=/t.png>`, "https://example.com/"],
  [`<link rel="icon" href="/x.png?a=1&amp;b=2">`, "https://example.com/"],
  [`<link rel="icon">`, "https://example.com/"],
  [`<link rel="mask-icon" href="/m.svg"><link rel="iconic" href="/no.png"><linkx rel="icon" href="/no2.png">`, "https://example.com/"],
  [`<link rel="icon" href="//cdn.example.com/i.png"><link rel="icon" href="https://other.example.org/o.png"><link rel="icon" href="../up.png">`, "https://example.com/a/b/c"],
  [`<link rel="icon" href="http://">`, "https://example.com/"],
  ["<!-- שלום --><link rel=\"icon\" href=\"/שלום.png\">", "https://example.com/"],
  ["<link\n rel=\"icon\"\n href=\"/n.png\"\n>", "https://example.com/"],
  [`<link rel="icon" href="/one.png"><link rel="icon" href="/two.png"><link rel="icon" href="/three.png">`, "https://example.com/"],
  [`<link rel = "icon" href = "/sp.png">`, "https://example.com/"],
  ["", "https://example.com/"],
  ["no links at all", "https://example.com/"],
];
for (const [html, base] of pages) cases.push({ fn: "iconLinks", in: { html, base }, out: iconLinks(html, new URL(base)) });

const ips = [
  "127.0.0.1", "10.1.2.3", "192.168.0.5", "172.20.1.1", "169.254.1.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1",
  "8.8.8.8", "142.250.1.1", "2606:4700::1111", "172.15.0.1", "172.32.0.1", "0.1.2.3", "FE80::1", "FC00::1", "fdab::1", "::", "::ffff:10.0.0.1",
  "::FFFF:192.168.1.1", "::ffff:172.16.0.1", "2001:db8::1", "", "1.2.3.4", "100.64.0.1", "110.0.0.1", "11.0.0.1", "x127.0.0.1", "fcbar",
];
for (const ip of ips) cases.push({ fn: "privateIp", in: ip, out: privateIp(ip) });

test("flat image and site icon: the cases match the golden file", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("flat_image", cases);
  const golden = readGolden("flat_image") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i}`));
});
