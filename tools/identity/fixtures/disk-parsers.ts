/** Golden cases for disk_parsers.rs (SH2.1): disk-explain.ts and disk-system.ts. Made-up data only. */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { anonPath, anonSegment, explainFolder, folderProfile, parseExplanation } from "../../../packages/core/src/disk-explain.js";
import { freeDrop, parseShadowStorage, parseSystemDisk, pushFree, readSystemDisk, type FreePoint } from "../../../packages/core/src/disk-system.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const segs = [
  "", "Dana", "DANA", "dana's cache", "xDaNaDanay", "da", "a@b.co", "mail dana@example.com here", "x@y.z", "a@b.co.il,c@d.ORG", "a@b@c.de", "a b@c d.com", "a\u00a0b@c.io", "1234567890abcdef", "1234567890abcde", "DEADBEEFDEADBEEF00", "{01234567-89ab-cdef-0123-456789abcdef}", "01234567-89AB-CDEF-0123-456789abcdef", "S-1-5-21-111-222", "s-1-5", "S-1-", "a.b+c", "x".repeat(100), "שלום", "ש".repeat(90), "node_modules",
];
for (const seg of segs) for (const user of ["", "dana", "da", "a.b+c", "שלום"]) add("segment", { seg, user }, anonSegment(seg, user));
const homes = ["", "C:\\Users\\Dana", "C:\\Users\\Dana\\\\", "/home/dana", "/home/דנה/"];
const paths = [
  "", "/", "C:\\Users\\Dana", "C:\\Users\\Dana\\AppData\\Local\\Temp", "c:\\users\\dana\\x", "C:\\Users\\Danabel\\x", "d:\\one\\two\\three\\four\\five", "c:\\x", "c:", "C:/ProgramData/dana@example.com/0123456789abcdef0", "/home/dana/.cache/pip/http", "/home/Dana/x", "/var/lib/a/b/c/d/e", "relative/path", "/home/דנה/מסמכים/dana", "\\\\server\\share\\dir",
];
for (const home of homes) for (const path of paths) for (const plat of ["win32", "linux"]) add("path", { path, home, windows: plat === "win32" }, anonPath(path, { home, plat: plat as never }));

const replies = [
  "", "nothing", "{", "{bad}", "[1]", "{}", '```json\n{"owner":"npm","category":"rebuildable_dev","reason":"cache","confidence":0.8}\n```', '{"owner":"","category":"x","confidence":"0.9"}', '{"owner":null,"reason":null,"category":"safe_cache","confidence":7}', '{"owner":5,"reason":[1,2],"category":"user_data","confidence":-3}', '{"owner":{"a":1},"reason":true,"confidence":1e999}',
  `{"owner":"${"n".repeat(100)}","reason":"${"ר".repeat(400)}","category":"unknown","confidence":0.333}`, '{"owner":"a","owner":"b","category":"user_data","category":"safe_cache"}', 'a {"category":"safe_cache"} b {"x":1}',
];
for (const reply of replies) add("explain", reply, parseExplanation(reply));
for (const lang of ["he", "en"] as const) {
  let sent: unknown;
  const p = { name: "Temp", parent: "~/AppData", bytes: 5, files: 1, exts: [], age: { week: 1, month: 0, year: 0, older: 0 }, sampled: false };
  await explainFolder(async (system, user, schema) => ((sent = [system, user, JSON.stringify(schema)]), "{}"), p, lang, new AbortController().signal);
  add("ask", lang === "he", sent);
}

// The walk, on a made-up tree: [path, size, age in days].
const now = 1_700_000_000_000;
const trees: Array<Array<[string, number, number]>> = [
  [],
  [["a.log", 100, 1], ["B.LOG", 50, 10], ["c.tmp", 150, 100], ["sub/d", 10, 1000], ["sub/.hidden", 5, 7], ["sub/e.", 6, 30], ["sub/deeper/f.averylongextension", 20, 365], ["g.we ird", 3, 3], ["h.tar.gz", 100, 8]],
  Array.from({ length: 12 }, (_, i): [string, number, number] => [`f${String(i).padStart(2, "0")}.e${i}`, 10 + (i % 3), i * 40]),
  [["z/one.a", 1, 1], ["y/two.b", 2, 1], ["x.c", 3, 1]],
  [["empty.dat", 0, 1]],
];
const root = mkdtempSync(join(tmpdir(), "disk-"));
for (const [i, tree] of trees.entries()) {
  const dir = join(root, "home", "dana", `tree${i}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, size, days] of tree) {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "x".repeat(size));
    const t = new Date(now - days * 86_400_000);
    utimesSync(p, t, t);
  }
  for (const maxEntries of [30_000, 0, 1]) {
    const profile = await folderProfile(dir, { home: join(root, "home", "dana"), plat: "linux" }, { now, maxEntries });
    add("walk", { tree, name: `tree${i}`, maxEntries }, profile);
  }
}
rmSync(root, { recursive: true, force: true });

const shadows = [
  "", "no sizes here", "vssadmin 1.1\r\n\r\nFor volume: (C:)\r\n   Used Shadow Copy Storage space: 1.5 GB (2%)\r\n   Allocated: 2 GB\r\n\r\nFor volume: (D:)\r\n   Used: 512 MB\r\n", "a 1,234.5 MB\n\nb 1.234,5 mb\n \t\nc 12,5 KB\n\nd 7 bytes\n\ne 1 byte\n\nf 2TB", "1.2.3 GB\n\n4 GBx\n\n5 KBש", "3 bytess", "9 9 GB", "12\u00a0GB", "1,000,000 bytes", "0.3 bytes\n\n0.5 bytes", "x\nGB\n5\nMB",
];
for (const text of shadows) add("shadow", text, parseShadowStorage(text));
const at = "2026-01-02T03:04:05.000Z";
const answers = [
  "", "not json", "null", "5", "[]", "{}", "  \ufeff{\"pagefile\":10}\r\n", '{"pagefile":1,"hiberfil":-1,"swapfile":"2","memoryDmp":null,"swDistribution":0,"windowsTemp":2.5,"vss":"Used 1 GB","vhdx":{"path":"C:\\\\v.vhdx","bytes":5,"lastWrite":"2026"}}',
  '{"vhdx":[null,0,{"path":1,"bytes":2},{"path":"a","bytes":"2"},{"path":"b","bytes":1},{"path":"c","bytes":9,"lastWrite":null},{"path":"d","bytes":1,"lastWrite":7}],"vss":5}', '{"vhdx":[],"vss":null}', '{"vhdx":"x"}', '{"pagefile":1,"pagefile":2}',
];
for (const json of answers) {
  let out: unknown = null;
  try {
    out = parseSystemDisk(json, at) ?? null;
  } catch {
    out = null;
  }
  add("system", json, out);
}
const calls: unknown[] = [];
await readSystemDisk(async (file, args) => (calls.push(file, args), "{}"), "win32");
add("call", null, calls);

const hour = 3_600_000;
const gb = 1024 ** 3;
const points: FreePoint[] = [[0, 100], [1, 99], [600_000, 101], [hour, 90], [hour + 1, 80], [2 * hour, 95], [48 * hour, 50], [49 * hour, 101], [49 * hour + 539_999, 1], [49 * hour + 540_000, 100], [200 * hour, 100], [199 * hour, 3]].map(([t, f]) => ({ at: t!, free: f! * gb }));
let history: FreePoint[] = [];
add("free", points, points.map((p) => ((history = pushFree(history, p)), [history, freeDrop(history) ?? null, freeDrop(history, 0) ?? null])));
writeGolden("disk-parsers", cases);
