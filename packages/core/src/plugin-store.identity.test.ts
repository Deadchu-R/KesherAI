import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { PluginManifestSchema } from "@kesher/plugin-sdk";
import { strToU8, zipSync } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  InstallRequests, acceptedAll, compareVersions, downloadRelease, loadStoreIndex, parseStoreIndex, permissionsOfManifest,
  releaseUrl, safeEntryName, unpackVerified, verifySha256, type StoreEntry,
} from "./plugin-store.js";

type Case = Record<string, unknown>;

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
/** The value, or the error's message. */
const attempt = (f: () => unknown) => {
  try {
    return { ok: f() ?? null };
  } catch (e) {
    return { error: (e as Error).message };
  }
};

const entry = (over: Case = {}): Case => ({
  id: "demo", name: { he: "דמו", en: "Demo" }, description: { he: "תיאור", en: "Description" }, version: "1.0.0", author: "someone",
  repo: "someone/kesherai-demo", permissions: [], size: 100, sha256: "a".repeat(64), ...over,
});
const manifest = (over: Case = {}): Case => ({ id: "demo", name: "דמו", version: "1.0.0", kesher: { apiVersion: 1 }, permissions: [], ...over });
const program = { id: "p_1", name: "n", description: "d", command: "c" };
const surface = (over: Case) => manifest({ ui: { surfaces: [{ id: "s", title: { he: "א", en: "a" }, kinds: ["note"], panel: "a.html", ...over }] } });

function indexCases(): Case[] {
  const index = (...plugins: unknown[]) => ({ schema: 1, plugins });
  const inputs: unknown[] = [
    null, [], "x", 7, true, {}, { schema: "1", plugins: {} }, { schema: 2, plugins: [1, null, "שלום", []] },
    index(), index(entry()), { ...index(entry({ extra: 1 })), more: 2 }, index(entry(), entry()), index(entry({ permissions: undefined, asset: "x.zip" })),
    index(entry({ id: "-a", version: "1.0", author: "", repo: "https://evil.example/x", sha256: "ABC", asset: "a/b.zip", name: { en: "only English" } })),
    index(entry({ id: "a".repeat(61), version: "1.0.0\n", author: "😀".repeat(41), repo: "a/b\n", sha256: "a".repeat(63) })),
    index(entry({ id: "a".repeat(62), version: "١.0.0", author: "א".repeat(80), repo: `${"a".repeat(61)}/b`, asset: ".zip" })),
    index(entry({ name: { he: "", en: "a".repeat(401) }, description: null, asset: null, permissions: ["root", 1] })),
    index(entry({ permissions: ["x", 1, "files", "files", "files"] })), index(entry({ permissions: "files" })),
    index(entry({ author: [], name: { he: {}, en: { length: 0 } }, description: { he: { length: "x" }, en: Array(401).fill("") } })),
    index(entry({ permissions: { length: 9 } })), { schema: 1, plugins: "x".repeat(501) },
    index(entry({ author: "א".repeat(80) })), index(entry({ author: "😀".repeat(80) })), index(entry({ author: "😀".repeat(81) })),
    index({}), { schema: 1, plugins: Array(501).fill(1) },
    ...[0, -1, 1.5, 0.5, 52428800, 52428801, 1e20, 2 ** 53, "1", null, true].map((size) => index(entry({ size }))),
  ];
  const texts = inputs.map((v) => JSON.stringify(v));
  texts.push(`{"schema":1,"plugins":[${JSON.stringify(entry()).replace('"size":100', '"size":1e400')}]}`, '{"schema":3,"schema":1.0,"plugins":[]}');
  return texts.map((text) => ({ fn: "parseStoreIndex", text, out: attempt(() => parseStoreIndex(JSON.parse(text))) }));
}

function manifestCases(): Case[] {
  const inputs: unknown[] = [
    null, {}, manifest(), manifest({ zz: 1, main: "m.js", description: "ד", author: "a", homepage: "https://example.com" }),
    manifest({ id: "A", name: 1, version: null, description: null, homepage: 5, main: 1, kesher: { apiVersion: 1.5 }, permissions: ["x"], uses: "a" }),
    manifest({ kesher: {} }), manifest({ kesher: null }), manifest({ kesher: { apiVersion: -(2 ** 60) } }), manifest({ kesher: { apiVersion: 2 ** 60 } }),
    manifest({ programs: [program] }), manifest({ id: "A", programs: [program] }), manifest({ programs: [program], homepage: "x" }),
    manifest({ programs: [program], permissions: ["shell"] }), manifest({ programs: [program], permissions: ["x"] }), manifest({ name: 1, programs: [program] }),
    manifest({ programs: [{ timeoutSeconds: 3601, extraArgs: "a", args: [1] }] }), manifest({ programs: [{ ...program, id: "a-b", timeoutSeconds: -1.5 }] }),
    manifest({ programs: [{ ...program, timeoutSeconds: -1 }], permissions: ["shell"] }),
    manifest({ ui: {} }), manifest({ ui: 1 }), manifest({ uses: ["chat", "image", "nope"] }),
    manifest({ ui: { pages: [{}], panels: 1, styles: ["/a"], composerActions: [1] } }),
    manifest({ ui: { pages: [{ id: "a", title: "ט", file: "a.html", icon: "abcde", layout: "x" }] } }),
    manifest({ ui: { pages: [{ id: "a", title: "t", file: "p/a.html", icon: "🙂" }], panels: [{ id: "A", title: 1, file: "" }], composerActions: [{}] } }),
    surface({ kinds: "" }), surface({ title: { he: [], en: { length: 61 } }, fileTypes: "x".repeat(17) }),
    surface({}), surface({ title: { he: "", en: "a".repeat(61) }, kinds: [], fileTypes: [".a"], phone: "z", panel: "../a", card: "C:a" }),
    surface({ kinds: Array(9).fill("A") }), surface({ fileTypes: Array(17).fill("A"), phone: 1 }),
    ...["a\n..", "..\na", "a/..b", "a\u0000", "a:b", "ab:c", "\\a"].map((panel) => surface({ panel })),
    ...[
      "http://a", "a:b", "mailto:x@y", "http://", "  http://x  ", "https:x", "file:///", "//x", "ht tp://x", "", "x", "1a:b", "http://a b", "http://a:65535",
      "http://a:65536", "http://a:x", "http://u@", "http://[::1]:80/", "http://[zz]", "http://1.2.3.4", "http://1.2.3.256", "http://999999999999", "http://0x7f.1",
      "http://דוגמה.קום", "http://a%20b", "http://a<b", "foo://", "foo://a b", "file://host/x", "file:c:/x", "ws:\\\\a", "http://?q",
    ].map((homepage) => manifest({ homepage })),
  ];
  const texts = inputs.map((v) => JSON.stringify(v));
  texts.push(JSON.stringify(manifest()).replace('"apiVersion":1', '"apiVersion":1e400'));
  return texts.map((text) => ({ fn: "parseManifest", text, out: attempt(() => PluginManifestSchema.parse(JSON.parse(text))) }));
}

function smallCases(): Case[] {
  const urls = [entry(), entry({ asset: "other.zip", version: "10.2.3" })].map((e) => ({ fn: "releaseUrl", entry: e, out: releaseUrl(e as unknown as StoreEntry) }));
  const perms = [
    { permissions: [], uses: [], programs: [] }, { permissions: ["filesystem", "shell"], uses: ["chat", "image"], programs: [] },
    { permissions: ["network", "network"], uses: ["chat"], programs: [program] }, { permissions: ["shell", "network", "filesystem"], uses: ["sound"], programs: [] },
  ].map((m) => ({ fn: "permissionsOfManifest", manifest: m, out: permissionsOfManifest(m as never) }));
  const versions = [
    ["1.0.0", "1.0.0"], ["1.2.0", "1.10.0"], ["2", "1.9.9"], ["", ""], ["a.b.c", "0.0.0"], [" 3x.0.0", "1"], ["-1.0", "+1.0"], ["-0", "0"],
    ["1.0.0.5", "1.0.0.9"], ["1.0.0-beta", "1.0.0"], ["100000000000000000000.0.0", "1"], ["א.1", "0.2"],
  ].map(([a, b]) => ({ fn: "compareVersions", a, b, out: compareVersions(a!, b!) }));
  const accepts: Array<[string[], unknown]> = [
    [["network", "files"], undefined], [["network", "files"], null], [["network", "files"], "network,files"], [["network", "files"], ["network"]],
    [["network", "files"], ["network", "files", "engines"]], [["network", "files"], ["files", "network"]], [["network", "files"], [["files"], "network", "files"]],
    [[], []], [[], [""]], [["files"], [1, true, null, {}]], [["files"], { 0: "files" }], [["network"], ["רשת"]],
  ];
  const accepted = accepts.map(([permissions, accept]) => ({ fn: "acceptedAll", entry: { permissions }, ...(accept === undefined ? {} : { accept }), out: acceptedAll({ permissions } as never, accept) }));
  const names = ["", "a", "ui/page.html", "a//b/", "/", "//", "../x", "a/../b", "./a", "a/.", "...", "..a", "a\\b", "a\0", "C:/x", "c:", "ab:c", "1:x", "תיקיה/קובץ.txt"].map(
    (name) => ({ fn: "safeEntryName", name, out: safeEntryName(name) ?? null }),
  );
  const data = strToU8("שלום");
  const hashes = [sha(data), sha(data).toUpperCase(), "0".repeat(64), ""].map((h) => ({ fn: "verifySha256", data: hex(data), sha256: h, out: attempt(() => verifySha256(data, h)) }));
  return [...urls, ...perms, ...versions, ...accepted, ...names, ...hashes];
}

async function downloadCases(): Promise<Case[]> {
  const out: Case[] = [];
  const runs: Array<[number, string[] | null, number]> = [[200, ["אב", "cd"], 6], [299, [], 1], [200, ["abc", "def"], 5], [404, ["x"], 9], [200, null, 9], [301, ["a"], 9]];
  for (const [status, chunks, size] of runs) {
    let asked: unknown;
    const fetchFn = (async (url: string, init: RequestInit) => {
      asked = { url, headers: init.headers };
      const body = chunks && (async function* () {
        for (const c of chunks) yield strToU8(c);
      })();
      return { ok: status >= 200 && status < 300, status, body };
    }) as unknown as typeof fetch;
    const e = entry({ size });
    const result = await downloadRelease(e as unknown as StoreEntry, fetchFn).then((b) => ({ ok: hex(b) }), (err: Error) => ({ error: err.message }));
    out.push({ fn: "downloadRelease", entry: e, status, chunks, asked, out: result });
  }
  return out;
}

/** A zip with a fixed local time, so its bytes are the same every time and in every time zone. */
const zip = (files: Record<string, string>, level: 0 | 6 = 6) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { mtime: new Date(2020, 5, 15, 12, 0, 0), level });

/** The first central directory record's offset. */
const directory = (z: Uint8Array) => new DataView(z.buffer, z.byteOffset).getUint32(z.length - 6, true);
const patch = (z: Uint8Array, at: number, value: number, bytes: number) => {
  const out = z.slice();
  for (let i = 0; i < bytes; i++) out[at + i] = (value >>> (8 * i)) & 255;
  return out;
};

async function walk(root: string, dir = root): Promise<string[][]> {
  const out: string[][] = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, d.name);
    if (d.isDirectory()) out.push(...(await walk(root, path)));
    else out.push([relative(root, path).split(sep).join("/"), hex(await readFile(path))]);
  }
  return out.sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
}

async function unpackCases(temp: string): Promise<Case[]> {
  const m = JSON.stringify(manifest());
  const ok = zip({ "kesher-plugin.json": m, "ui/page.html": "<p>שלום</p>".repeat(20), "תיקיה/קובץ.txt": "א", "7": "seven", "3": "three" });
  const zips: Array<[string, Uint8Array, Case?]> = [
    ["good", ok], ["stored", zip({ "kesher-plugin.json": m, "a//b.txt": "x" }, 0)],
    ["wrapped", zip({ "demo/": "", "demo/kesher-plugin.json": m, "demo/ui/page.html": "<p>hi</p>" })],
    ["two tops", zip({ "demo/kesher-plugin.json": m, "other/a": "x" })], ["no manifest", zip({ "a.txt": "x" })], ["empty zip", zip({})],
    ["not a zip", strToU8("hello, this is not a zip file at all")], ["short", strToU8("x")],
    ...["../evil.txt", "a/../../evil.txt", "/etc/evil", "C:/evil.txt", "a\\..\\evil.txt", `${"a".repeat(79)}😀/..`].map(
      (evil): [string, Uint8Array] => [`evil ${evil}`, zip({ "kesher-plugin.json": m, [evil]: "x" })],
    ),
    ["wrapped evil", zip({ "demo/kesher-plugin.json": m, "demo/C:/x": "x", "demo/ok": "y" })],
    ["wrong version", zip({ "kesher-plugin.json": JSON.stringify(manifest({ version: "2.0.0" })) })],
    ["wrong id", zip({ "kesher-plugin.json": JSON.stringify(manifest({ id: "other" })) })],
    ["sneaky", zip({ "kesher-plugin.json": JSON.stringify(manifest({ permissions: ["network", "filesystem"], uses: ["image"] })) })],
    ["honest", zip({ "kesher-plugin.json": JSON.stringify(manifest({ permissions: ["network"] })) }), { permissions: ["network"] }],
    ["invalid manifest", zip({ "kesher-plugin.json": JSON.stringify(manifest({ name: 1 })) })],
    ["not json", zip({ "kesher-plugin.json": "{nope" })], ["bom", zip({ "kesher-plugin.json": `\ufeff${m}` })],
    ["checksum", ok, { sha256: "0".repeat(64) }],
    ["latin1 name", patch(zip({ "é.txt": "x", "kesher-plugin.json": m }), directory(zip({ "é.txt": "x", "kesher-plugin.json": m })) + 8, 0, 2)],
    ["unknown method", patch(ok, directory(ok) + 10, 12, 2)],
    ["too big", patch(ok, directory(ok) + 24, 200 * 1024 * 1024, 4)],
    ["cut size", patch(zip({ "a.txt": "abcdef".repeat(9), "kesher-plugin.json": m }), directory(zip({ "a.txt": "abcdef".repeat(9), "kesher-plugin.json": m })) + 24, 4, 4)],
  ];
  const out: Case[] = [];
  const run = async (e: Case, z: Uint8Array) => {
    const into = await mkdtemp(join(temp, "into-"));
    try {
      const { dir, manifest: parsed } = await unpackVerified(e as unknown as StoreEntry, z, into);
      return { ok: { manifest: parsed, files: await walk(dir) } };
    } catch (err) {
      assert.deepEqual(await readdir(into), [], "nothing is left after a refusal");
      const message = (err as Error).message;
      // V8's own words for text that is not JSON cannot be repeated.
      return { error: message.replace(/(is invalid: )(?!\[).*$/s, "$1") };
    }
  };
  for (const [name, z, over] of zips) {
    const e = entry({ size: z.length, sha256: sha(z), ...over });
    out.push({ fn: "unpackVerified", name, entry: e, zip: hex(z), out: await run(e, z) });
  }
  // 2001 files: the Rust test builds its own zip, so only the answer is kept.
  const many = zip(Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`f${i}`, ""])), 0);
  out.push({ fn: "unpackMany", files: 2001, out: await run(entry({ sha256: sha(many) }), many) });
  // A file and a folder of the same name: the write fails and the staging folder is removed.
  const clash = zip({ "kesher-plugin.json": m, a: "x", "a/b": "y" });
  const e = entry({ sha256: sha(clash) });
  out.push({ fn: "unpackClash", entry: e, zip: hex(clash), out: "error" in (await run(e, clash)) });
  return out;
}

async function loadCases(temp: string): Promise<Case[]> {
  const good = JSON.stringify({ schema: 1, plugins: [entry()] });
  const other = JSON.stringify({ schema: 1, plugins: [entry({ id: "other" })] });
  const runs: Array<[{ json?: string; fails?: true } | null, Array<string | null>]> = [
    [null, []], [null, [null, good]], [null, ["{bad", other, good]], [null, ['{"schema":2}', `\ufeff${good}`]], [{ json: other }, [good]],
    [{ json: '{"schema":1}' }, [good]], [{ fails: true }, [good]], [{ fails: true }, []],
  ];
  const out: Case[] = [];
  for (const [remote, texts] of runs) {
    const roots: string[] = [];
    for (const text of texts) {
      const root = await mkdtemp(join(temp, "root-"));
      if (text !== null) await writeFile(join(root, "index.json"), text);
      roots.push(root);
    }
    const fetchIt = remote
      ? async () => {
          if (remote.fails) throw new Error("offline");
          return JSON.parse(remote.json!) as unknown;
        }
      : undefined;
    out.push({ fn: "loadStoreIndex", remote, roots: texts, out: await loadStoreIndex(roots, fetchIt) });
  }
  return out;
}

function requestCases(): Case[] {
  const scripts: Array<Array<[string, (string | number)?]>> = [
    [["create", "demo"], ["create", "demo"], ["create", "אחר"], ["list"], ["take", "r1"], ["take", "r1"], ["list"]],
    [["create", "a"], ["advance", 3_600_000], ["list"], ["advance", 1], ["list"], ["take", "r1"], ["create", "a"]],
    [["create", "a"], ["advance", -5000], ["create", "b"], ["list"]],
    [...Array.from({ length: 20 }, (_, i): [string, string] => ["create", `p${i}`]), ["create", "p20"], ["create", "p3"], ["take", "r1"], ["create", "p20"]],
  ];
  return scripts.map((script) => {
    let now = 10_000;
    const requests = new InstallRequests(() => now);
    const ids: string[] = [];
    const named = (r: { id: string; pluginId: string; at: number }) => {
      if (!ids.includes(r.id)) ids.push(r.id);
      return { ...r, id: `r${ids.indexOf(r.id) + 1}` };
    };
    const out = script.map(([op, arg]) => {
      if (op === "advance") {
        now += arg as number;
        return null;
      }
      if (op === "create") return attempt(() => named(requests.create(arg as string)));
      if (op === "list") return requests.list().map(named);
      const taken = requests.take(ids[Number(String(arg).slice(1)) - 1] ?? "");
      return taken ? named(taken) : null;
    });
    return { fn: "InstallRequests", script, out };
  });
}

test("plugin-store: the golden cases for the Rust port", async () => {
  const temp = await mkdtemp(join(tmpdir(), "kesher-store-golden-"));
  try {
    const cases = [...indexCases(), ...manifestCases(), ...smallCases(), ...(await downloadCases()), ...(await unpackCases(temp)), ...(await loadCases(temp)), ...requestCases()];
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("plugin_store", cases);
    assert.deepEqual(readGolden("plugin_store").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
