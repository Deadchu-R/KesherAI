/**
 * R155: writes (with `KESHER_GOLDEN_WRITE=1`) and checks the fixture that the Rust port of `design-publish.ts` replays
 * (apps/kesherd/crates/kesher-core/tests/design_publish.rs). Made-up data only; no machine path gets into the fixture:
 * the temporary root is written as `<root>`, the home folder as `<home>`, and every separator as `/`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path, { join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { DRIVE_TOP_FOLDER, batchFolderName, checkPublishDir, cleanPublishDir, defaultPublishDir, listIncoming, newBatchId, readIncoming, uploadBatchToDrive, writeBatchIndex, writeBoardFolder, type BatchIndex, type DriveTarget, type PublishEntry } from "./design-publish.js";
import type { DriveLedger } from "./design-drive-ledger.js";

const NOW = Date.parse("2026-12-04T10:00:00.123Z");
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const slashed = (p: string) => p.replace(/\\/g, "/");
/** A path as the fixture holds it: under `base` as `mark`, with `/` (and no drive letter). */
const hide = (p: string, base: string, mark: string) => {
  const bare = (x: string) => slashed(x).replace(/^[A-Za-z]:/, "");
  const [full, root] = [bare(p), bare(base)];
  return full === root || full.startsWith(`${root}/`) ? mark + full.slice(root.length) : full;
};
const caught = (e: unknown) => {
  const x = e as Error & { statusCode?: number };
  return { error: x.message, status: x.statusCode ?? null };
};

function pureCases(): void {
  add("const", null, DRIVE_TOP_FOLDER);
  add("default", null, hide(defaultPublishDir(), homedir(), "<home>"));
  const long = `/${"a".repeat(399)}`;
  const inputs: unknown[] = [null, 5, true, {}, [], "", "   ", "\u0001\u007f", "relative/dir", "./x", "~x", "/", "/..", "/a/..", "~", "~/", "~/out", "~\\out", "~/a/../b", " /made/up/pub/ ", "/made/./up//pub", "/made/up/../other", "/ma\u0000de/\u001fup", "/תיקייה/עיצובים", "~/הכונן שלי/kesher", long, `${long}a`, `/${"א".repeat(399)}`, `~/${"😀".repeat(199)}`, `~/${"😀".repeat(200)}`, "\ufeff/made/bom\u00a0"];
  for (const input of inputs) {
    let out: unknown;
    try {
      out = { ok: hide(cleanPublishDir(input), homedir(), "<home>") };
    } catch (e) {
      out = caught(e);
    }
    add("clean", input, out);
  }
  // Node's own path functions, which the Rust does by hand.
  const win = ["C:\\", "C:\\a\\..", "c:/a/./b/", "C:\\a\\\\b\\..\\..\\..\\d", "D:\\עיצובים\\x", "\\\\host\\share", "\\\\host\\share\\", "\\\\host\\share\\a\\..\\..", "//host/share/a/b", "\\\\host", "\\a\\b", "/a/b", "\\", "C:a", "a\\b", "", "1:\\x"];
  const posix = ["/", "/a/b/", "//a//b", "/a/../../b", "/a\\b", "C:\\a", "a/b", "", "/.", "/..."];
  for (const [windows, list] of [[true, win], [false, posix]] as const) {
    const p = windows ? path.win32 : path.posix;
    for (const input of list) {
      const full = p.isAbsolute(input);
      // Without a drive or share, the answer depends on the working folder's drive.
      const out = full && (!windows || /^([A-Za-z]:|[\\/]{2}[^\\/]+[\\/]+[^\\/])/.test(input)) ? p.resolve(p.normalize(input)) : null;
      add("resolve", { windows, path: input }, { absolute: full, resolved: out, root: out !== null && out === p.resolve(out, "..") });
    }
    for (const pieces of windows ? [["C:\\h", "a/b"], ["C:\\h", ""], ["~/x", "index.json"], ["\\\\s\\sh", "a", "f.png"]] : [["/h", "a/b"], ["/h", ""], ["~/x", "index.json"], ["../x", "..", "..", "y"], ["a", ".."], ["/h", "..", "..", "x"]]) {
      add("join", { windows, pieces }, p.join(...pieces));
    }
  }
  const names: Array<{ screen: string; task: string; variant?: string }> = [
    { screen: "Designs tab", task: "r-20261204-71" }, { screen: "Designs", task: "t1", variant: "B" }, { screen: "מסך עיצובים", task: "../x" }, { screen: "", task: "", variant: "" },
    { screen: "a".repeat(200), task: "b".repeat(200), variant: "c".repeat(50) }, { screen: "--Réduire № 2 ½--", task: "ｆｕｌｌ ǅ ﬁx 𝐀𝐁 ① ²", variant: "א" }, { screen: "e\u0301 İ Å K ™", task: "Ⅻ ㎒ ℌ 😀" }, { screen: `${"a".repeat(39)} b`, task: "-", variant: "!!" },
  ];
  for (const i of names) add("batchName", i, batchFolderName(i));
  // Every character that NFKD turns into something with an ASCII letter or digit, and both neighbours of each.
  const chars: number[] = [];
  for (let c = 128; c <= 0x10ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    if (/[A-Za-z0-9]/.test(String.fromCodePoint(c).normalize("NFKD"))) chars.push(c);
  }
  const all = [...new Set(chars.flatMap((c) => [c - 1, c, c + 1]))].filter((c) => c < 0xd800 || c > 0xdfff);
  for (let i = 0; i < all.length; i += 200) {
    const codes = all.slice(i, i + 200);
    add("nfkd", codes, codes.map((c) => batchFolderName({ screen: `q${String.fromCodePoint(c)}z`, task: "t" })));
  }
  for (const now of [0, NOW, Date.parse("2026-12-31T23:59:59.999Z")]) add("batchId", now, newBatchId(now).replace(/[0-9a-f]{4}$/, "xxxx"));
}

/** Every file and folder under `dir`, with a file's text. */
async function tree(dir: string, rel = ""): Promise<Array<[string, string | null]>> {
  const out: Array<[string, string | null]> = [];
  for (const e of (await readdir(join(dir, rel), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push([at, null], ...(await tree(dir, at)));
    else out.push([at, e.isSymbolicLink() ? "<link>" : await readFile(join(dir, at), "utf8")]);
  }
  return out;
}

interface Seed {
  dirs?: string[];
  files?: Array<[string, string]>;
  links?: Array<[string, string]>;
}

async function seed(root: string, s: Seed): Promise<void> {
  for (const d of s.dirs ?? []) await mkdir(join(root, d), { recursive: true });
  for (const [f, text] of s.files ?? []) await writeFile(join(root, f), text);
  // A junction needs no privilege on Windows; elsewhere the type is ignored.
  for (const [at, to] of s.links ?? []) await symlink(join(root, to), join(root, at), "junction");
}

type Given = Omit<PublishEntry, "shots"> & { shots?: Array<[string, string | null]> };

async function withRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "kesher-id-"));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeCases(): Promise<void> {
  const e = (id: string, more: Partial<Given> = {}): Given => ({ id, title: "T", state: "accepted", html: "<p/>", ...more });
  const scenarios: Array<{ seed: Seed; entries: Given[]; tree?: boolean }> = [
    { seed: {}, entries: [e("d-1", { title: "לוח ראשון", html: "<main>שלום</main>", shots: [["desktop.png", "D"], ["phone.png", "P"]] }), e("d-2", { shots: [["desktop.png", ""], ["other.png", "o"], ["../x", "o"]] })] },
    { seed: { dirs: ["same", "x", "bad", "num", "twice"], files: [["same/board.html", "FOREIGN"], ["x/meta.json", '{"id":"someone-else"}'], ["bad/meta.json", "{not json"], ["num/meta.json", '{"id":5}'], ["twice/meta.json", '{"id":"no","id":"twice"}']] }, entries: [e("same"), e("same", { title: "again" }), e("x"), e("bad"), e("num"), e("twice")] },
    { seed: { files: [["f", "a file"], ["f-2", "another"]] }, entries: [e("f")] },
    { seed: {}, entries: [e("d-3", { shots: [["phone.png", "old"]] }), e("d-3", { shots: [["desktop.png", null]] })] },
    { seed: { dirs: ["elsewhere"], files: [["elsewhere/meta.json", '{"id":"d-1"}']], links: [["d-1", "elsewhere"]] }, entries: [e("d-1")] },
    { seed: {}, entries: [e("d-4", { name: "Designs-t-9-variant-B", meta: { screen: "מסך", kind: "change", "2": 2, variant: undefined, approved: false, id: "other", time: "never", n: 1.5 } })] },
    { seed: {}, entries: ["../x", "a/b", "", ".hidden", "a..b", "board.", "CON", "nul.txt", "COM1", "lpt9", "שלום", "a b", "a\n", "a".repeat(121)].map((id) => e(id)) },
    { seed: {}, entries: [e("ok", { name: "../x" }), e("ok", { name: "" }), e("console-1"), e("a".repeat(120)), e("com10")] },
    { seed: { dirs: ["z", ...Array.from({ length: 998 }, (_, i) => `z-${i + 2}`)] }, entries: [e("z")], tree: false },
  ];
  for (const s of scenarios) {
    await withRoot(async (root) => {
      const pub = join(root, "pub");
      await mkdir(pub);
      await seed(pub, s.seed);
      const results: unknown[] = [];
      for (const given of s.entries) {
        const shots = given.shots && Object.fromEntries(given.shots.map(([f, d]) => [f, d === null ? undefined : Buffer.from(d)]));
        try {
          const r = await writeBoardFolder(pub, { ...given, shots }, () => NOW);
          results.push({ ...r, path: hide(r.path, root, "<root>") });
        } catch (x) {
          results.push(caught(x));
        }
      }
      // `JSON.stringify` would drop an `undefined` member of meta, which is what the writer does too.
      add("write", { seed: s.seed, entries: s.entries, tree: s.tree ?? true }, { results, tree: s.tree === false ? null : await tree(pub) });
    });
  }
}

async function intakeCases(): Promise<void> {
  const files: Array<[string, string, number]> = [
    ["one/my-board.html", "<board/>", 1_700_000_000], ["one/cut.PARTIAL.html", "<cut", 1_700_000_100], ["one/readme.txt", "x", 1_700_000_200], ["one/.html", "empty stem", 1_700_000_000],
    ["one/לוח my__board--.html", "<he/>", 1_700_000_000], ["one/א.html", "1", 1_700_000_300], ["one/ב.html", "2", 1_700_000_300], ["one/B.html", "3", 1_700_000_300], ["one/a.html", "4", 1_700_000_300],
    [`one/${"x".repeat(150)}.html`, "long", 1_600_000_000], ["one/a 😀 b.PARTIAL.PARTIAL.html", "astral", 1_600_000_000], ["one/upper.HTML", "no", 1_700_000_000], ["one/bom.html", "\ufeffbom", 1_500_000_000],
    ["two/my-board.html", "<second/>", 1_800_000_000], ["two/only-two.html", "<two/>", 1_700_000_000], ["two/folder.html", "<behind a folder/>", 1_400_000_000], ["outside.html", "outside", 1_700_000_000],
  ];
  await withRoot(async (root) => {
    await mkdir(join(root, "one", "folder.html"), { recursive: true });
    await mkdir(join(root, "two"));
    for (const [f, text, at] of files) {
      await writeFile(join(root, f), text);
      await utimes(join(root, f), at, at);
    }
    for (const dirs of [["one", "two"], ["two", "one"], ["missing", "two"], []]) {
      const full = dirs.map((d) => join(root, d));
      add("incoming", { files, folders: ["one/folder.html"], dirs }, await listIncoming(full));
      for (const file of ["my-board.html", "folder.html", "bom.html", "לוח my__board--.html", "readme.txt", "nothing.html", "../outside.html", "a/b.html", "a\\b.html", "..html", ""]) {
        add("read", { files, folders: ["one/folder.html"], dirs, file }, await readIncoming(full, file));
      }
    }
  });
}

async function checkCases(): Promise<void> {
  const paths = ["pub", "new/sub", "afile", "afile/inside", "G/My Drive/kesher", "G/google drive", "GOOGLEDRIVE", "הכונן שלי/x", "my drive2/x", "x-My Drive", "My Drive", ""];
  for (const probe of [false, true]) {
    for (const p of paths) {
      await withRoot(async (root) => {
        await mkdir(join(root, "pub"));
        await writeFile(join(root, "afile"), "x");
        const check = await checkPublishDir(p ? join(root, p) : root, probe);
        add("check", { path: p, probe }, { check, tree: await tree(root) });
      });
    }
  }
}

async function indexCases(): Promise<void> {
  const item = { id: "d-1", folder: "A-t1", title: "כותרת \"A\"", screen: "Designs", kind: "new" as const, task: "t1", variant: undefined, approvedAt: "2026-12-04T10:00:00.000Z", files: ["board.html", "meta.json"] };
  const indexes: BatchIndex[] = [
    { batchId: "b-1", at: "2026-12-04T10:00:00.000Z", items: [], failed: [] },
    { batchId: "b-2", at: "2026-12-04T10:00:00.000Z", items: [item, { ...item, kind: "new", files: [] }], failed: [{ id: "d-2", error: "This design has no page to write." }] },
  ];
  for (const index of indexes) {
    await withRoot(async (root) => {
      const file = await writeBatchIndex(join(root, "new", "pub"), index);
      add("index", index, { file: hide(file, root, "<root>"), tree: await tree(root) });
    });
  }
}

interface Script {
  batch: { id: string; dir: string; folders: Array<{ folder: string; files: string[] }> };
  ledger?: DriveLedger;
  chosen?: string;
  /** Each call whose text ends in one of these fails. */
  fail?: string[];
  link?: string;
  runs?: number;
}

async function driveCases(): Promise<void> {
  const folders = [{ folder: "A-t1", files: ["board.html", "phone.png", "meta.json"] }, { folder: "B-t2", files: ["board.html"] }];
  const batch = { id: "b-1", dir: "~/x", folders };
  const scripts: Script[] = [
    { batch }, { batch, fail: ["phone.png"] }, { batch, fail: ["A-t1"], chosen: "chosen-id" }, { batch, fail: ["KesherAI designs"] }, { batch, fail: ["b-1"] }, { batch, fail: ["chosen"] },
    { batch: { id: "b", dir: "/made/up", folders: [] } }, { batch: { id: "b", dir: "/made/up", folders: [{ folder: "123", files: [] }, { folder: "7", files: ["תמונה.png"] }] } },
    { batch, link: "https://drive.google.com/file/d/q/view", ledger: { batchId: "b-1", at: "", plan: folders, folders: { "B-t2": "had-folder" }, files: { "index.json": { id: "i", link: "https://drive.google.com/file/d/i/view", size: 3 } }, errors: { "B-t2/board.html": "old", "A-t1": "old folder" }, batchFolder: "had-batch" } },
    { batch, fail: ["phone.png", "B-t2"], ledger: { batchId: "b-1", at: "at", plan: folders, folders: {}, files: {}, errors: {} }, runs: 2 },
  ];
  for (const s of scripts) {
    const calls: string[] = [];
    const failing = (text: string) => {
      if (s.fail?.some((f) => text.endsWith(f))) throw new Error(`Google answered 403 for ${text} ${"!".repeat(250)}`);
    };
    const drive: DriveTarget = {
      connected: true,
      async ensureFolder(name, fresh, parent) {
        calls.push(`folder ${parent ?? "root"}/${name}${fresh ? "!" : ""}`);
        failing(name);
        return `id:${name}`;
      },
      async uploadFile(p, folderId, _progress, name) {
        calls.push(`file ${folderId} ${slashed(p)} ${name}`);
        failing(slashed(p));
        return { id: `f-${name}`, link: s.link ?? "l", size: 7 };
      },
      chosenFolder: async () => {
        failing("chosen");
        return s.chosen;
      },
    };
    const ledger = s.ledger && (JSON.parse(JSON.stringify(s.ledger)) as DriveLedger);
    const results: unknown[] = [];
    for (let i = 0; i < (s.runs ?? 1); i++) results.push(await uploadBatchToDrive(drive, s.batch, ledger));
    add("drive", s, { results, calls, ledger: ledger ?? null });
  }
}

test("the design publish fixture matches the TypeScript", async () => {
  pureCases();
  await writeCases();
  await intakeCases();
  await checkCases();
  await indexCases();
  await driveCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("design_publish", cases);
  const golden = readGolden("design_publish");
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i}`));
});
