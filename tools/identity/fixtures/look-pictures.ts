/** Golden cases for look_pictures.rs (TO2.3): look-pictures.ts, with made-up search answers; no network. */
import { downloadPicture, findPictures, findWebPictures, LOOK_ICON_PAGES, parseCommons, parseWebPictures, sniffPicture, styleLook, type FoundPicture } from "../../../packages/core/src/look-pictures.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

const png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4];
const jpeg = [0xff, 0xd8, 0xff, 0];
const webp = [...Buffer.from("RIFF0000WEBPxx")];
for (const b of [png, png.slice(0, 7), jpeg, jpeg.slice(0, 2), webp, webp.slice(0, 11), [...Buffer.from("<svg/>")], []]) add("sniff", b, sniffPicture(Uint8Array.from(b)) ?? null);

const info = (mime: string, url: string, more: Record<string, unknown> = {}) => ({ mime, url, width: 2000, height: 1000, ...more });
const pic = "https://upload.wikimedia.org/a.jpg";
const commons = {
  query: {
    pages: {
      "9": { index: 3, imageinfo: [info("image/jpeg", pic, { thumburl: "https://upload.wikimedia.org/thumb.jpg", thumbwidth: 1920, thumbheight: "960", descriptionurl: "https://commons.wikimedia.org/wiki/File:A", extmetadata: { LicenseShortName: { value: "<b>CC</b>  BY" }, Artist: { value: "<a href='x'>Example\n Artist</a> <" + "y".repeat(200) } } })] },
      "7": { index: 1, imageinfo: [info("image/png", pic, { width: 128, height: 128 })] },
      "1": { index: 2, imageinfo: [info("image/svg+xml", "https://upload.wikimedia.org/a.svg", { thumburl: "https://upload.wikimedia.org/a.svg.PNG" })] },
      "2": { imageinfo: [info("image/svg+xml", pic)] },
      "3": { index: 4, imageinfo: [info("image/jpeg", "https://example.com/a.jpg")] },
      "4": { index: 5, imageinfo: [info("image/jpeg", "http://upload.wikimedia.org/a.jpg")] },
      "5": { index: 6, imageinfo: [info("image/gif", pic)] },
      "6": { index: 7, imageinfo: [] },
      "8": { index: 8, imageinfo: [info("image/webp", "not a url")] },
      "10": { index: 9, imageinfo: [info("image/webp", pic, { width: "wide", height: null })] },
    },
  },
};
for (const json of [commons, null, {}, { query: {} }]) add("commons", json, parseCommons(json));
const web = {
  results: [
    { image: "https://images.example.com/one two.jpg?a=1&b=שלום", url: "https://Site.example.com:8080/page", width: 1920, height: 1080 },
    { image: "HTTP://example.com/icon.png", url: "", width: "128", height: 128 },
    { image: "ftp://example.com/x.png", url: "https://example.com" },
    { image: `https://example.com/${"x".repeat(2000)}` },
    { image: "https://example.com/b.png", url: "not a url" },
    { url: "https://example.com" },
    { image: "https://example.com/tall.png", url: "https://tall.example.com/", width: 100, height: 400 },
  ],
};
for (const json of [web, null, { results: [] }]) add("web", json, parseWebPictures(json));

type Reply = { status?: number; length?: string; text?: string; bytes?: number[] };
let table: [string, Reply][] = [];
const calls: unknown[] = [];
const fetchImpl = (async (input: unknown, init: { headers?: Record<string, string>; redirect?: string }) => {
  const url = String(input);
  calls.push({ url, headers: init.headers, follow: init.redirect !== "error" });
  const r = table.find(([part]) => url.includes(part))?.[1] ?? { status: 404 };
  const body = r.bytes ? Uint8Array.from(r.bytes) : (r.text ?? "");
  return new Response(body, { status: r.status ?? 200, ...(r.length ? { headers: { "content-length": r.length } } : {}) });
}) as typeof fetch;
const run = async (fn: string, input: Record<string, unknown>, answers: [string, Reply][], f: () => Promise<unknown>) => {
  table = answers;
  let out: unknown;
  try {
    out = { ok: await f() };
  } catch (e) {
    out = { err: (e as Error).message };
  }
  add(fn, { ...input, answers }, { out, calls: calls.splice(0) });
};
const commonsReply: [string, Reply] = ["commons.wikimedia.org", { text: JSON.stringify(commons) }];
const webReplies: [string, Reply][] = [["duckduckgo.com/?", { text: "x vqd=abc; vqd='4-12-9'&y" }], ["duckduckgo.com/i.js", { text: JSON.stringify(web) }]];
for (const [query, opts, answers] of [["One \"Piece\"  \\x", { width: 1920, wide: true }, [commonsReply]], ["a & b+c~d*é", { width: 256, drawings: true }, [commonsReply]], ["  ", { width: 256 }, []], ["x", { width: 256 }, [["commons", { status: 503 }]]]] as const) {
  await run("find", { query, ...opts }, answers as [string, Reply][], () => findPictures(query, { ...opts, fetchImpl }));
}
for (const [query, shape, answers] of [["a  wallpaper", "wide", webReplies], ["icons", "square", webReplies], [" ", "wide", []], ["x", "wide", [["duckduckgo.com/?", { text: "no token" }]]], ["x", "wide", [webReplies[0]!, ["i.js", { status: 500 }]]]] as const) {
  await run("findWeb", { query, shape }, answers as [string, Reply][], () => findWebPictures(query, { shape, fetchImpl }));
}
const found = (url: string): FoundPicture => ({ url, width: 1, height: 1, page: "p", license: "l", artist: "a", from: "web" });
const proxy = "https://external-content.duckduckgo.com/iu/?u=x&f=1&nofb=1";
const downloads: [string, Reply, number?][] = [
  [pic, { bytes: png }],
  [proxy, { bytes: jpeg }],
  [proxy.replace("/iu/", "/other/"), { bytes: jpeg }],
  ["https://example.com/a.png", { bytes: png }],
  [pic.replace("https", "http"), { bytes: png }],
  [pic, { status: 301 }],
  [pic, { bytes: png, length: "100" }, 50],
  [pic, { bytes: png }, 7],
  [pic, { text: "<svg/>" }],
];
for (const [url, reply, max] of downloads) {
  await run("download", { url, max: max ?? null }, [["http", reply]], async () => {
    const got = await downloadPicture(found(url), { fetchImpl, ...(max ? { maxBytes: max } : {}) });
    return { mimeType: got.mimeType, data: [...got.data] };
  });
}
const pictures: [string, Reply] = ["external-content", { bytes: png }];
const upload: [string, Reply] = ["upload.wikimedia.org", { bytes: jpeg }];
for (const [style, background, answers] of [["Example", true, [...webReplies, commonsReply, pictures, upload]], ["Example", true, [commonsReply, upload]], ["Example", false, [...webReplies, pictures]], ["Example", true, []]] as [string, boolean, [string, Reply][]][]) {
  const saved: unknown[] = [];
  await run("look", { style, background }, answers, async () => {
    const out = await styleLook(style, { background, iconPages: LOOK_ICON_PAGES, fetchImpl, save: async (p, use) => `id${saved.push([p.url, use])}` });
    return { look: out, saved };
  });
}

writeGolden("look-pictures", cases);
