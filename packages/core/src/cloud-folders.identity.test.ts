/**
 * R207: what cloud-folders.ts and dep-store.ts give, recorded for
 * apps/kesherd/crates/kesher-core/tests/cloud_folders.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { cloudFolders } from "./cloud-folders.js";
import { depFolder, getDepsDir, installedDep, installedEntry, setDepsDir } from "./dep-store.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** A name ending in "/" is a folder; the others are files with that text. */
type Tree = Record<string, string>;

const CLOUD: Array<{ env: Record<string, string>; tree: Tree }> = [
  { env: {}, tree: {} },
  { env: { OneDrive: "od", OneDriveConsumer: "od", OneDriveCommercial: "work" }, tree: { "od/": "", "work/": "", "home/OneDrive/": "", "home/Dropbox/": "" } },
  { env: { OneDrive: "gone", OneDriveCommercial: "" }, tree: { "home/Library/CloudStorage/GoogleDrive-a/My Drive/": "", "home/Library/CloudStorage/googledrive-b/": "", "home/Library/CloudStorage/OneDrive-X/": "", "home/Library/CloudStorage/Dropbox/": "", "home/Library/CloudStorage/Other/": "", "home/Library/Mobile Documents/com~apple~CloudDocs/": "" } },
];

const PACKAGES: Array<Record<string, unknown> | string | null> = [
  null,
  "{",
  "null",
  {},
  { main: "lib/a.js" },
  { module: "m.mjs", main: "a.js" },
  { exports: "./e.js" },
  { exports: { ".": { import: "./i.mjs", require: "./r.cjs" } } },
  { exports: { require: "./r.cjs", default: "./d.js" } },
  { exports: { ".": [{ browser: "./b.js" }, "", "./second.js"] } },
  { exports: { "./sub": "./s.js" }, main: "main.js" },
  { exports: { node: { require: "./deep.cjs" } } },
  { exports: 5, module: null, main: "n.js" },
  { main: 5 },
  { exports: "" },
];

const slash = (path: string, root: string) => relative(root, path).replaceAll("\\", "/");

async function cases(): Promise<unknown[]> {
  const root = await mkdtemp(join(tmpdir(), "kesher-cloud-"));
  const out: unknown[] = [];
  const before = getDepsDir();
  try {
    for (const [i, c] of CLOUD.entries()) {
      const base = join(root, `c${i}`);
      for (const [name, text] of Object.entries(c.tree)) {
        await mkdir(name.endsWith("/") ? join(base, name) : dirname(join(base, name)), { recursive: true });
        if (!name.endsWith("/")) await writeFile(join(base, name), text);
      }
      const env = Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, v && join(base, v)]));
      const found = cloudFolders(env, join(base, "home")).filter((x) => !/^[A-Z]:/.test(x.folder) || x.folder.startsWith(root));
      out.push({ op: "cloud", in: c, out: found.map((x) => ({ service: x.service, folder: slash(x.folder, base) })) });
    }
    for (const [i, pkg] of ["plain", "@scope/name"].flatMap((p) => PACKAGES.map(() => p)).entries()) {
      const json = PACKAGES[i % PACKAGES.length]!;
      const marker = i % PACKAGES.length !== 3 || pkg === "plain";
      const deps = join(root, `d${i}`);
      setDepsDir(deps);
      const folder = depFolder(pkg)!;
      const inner = join(folder, "node_modules", ...pkg.split("/"));
      await mkdir(inner, { recursive: true });
      if (marker) await writeFile(join(folder, ".kesher-dep.json"), "{}");
      const text = json === null ? null : typeof json === "string" ? json : JSON.stringify(json);
      if (text !== null) await writeFile(join(inner, "package.json"), text);
      const entry = installedEntry(pkg);
      out.push({ op: "dep", in: { pkg, marker, text }, out: { folder: slash(folder, deps), installed: installedDep(pkg), entry: entry === undefined ? null : slash(entry, deps) } });
    }
    setDepsDir(undefined);
    out.push({ op: "none", in: "x", out: { folder: depFolder("x") ?? null, installed: installedDep("x"), entry: installedEntry("x") ?? null, dir: getDepsDir() ?? null } });
  } finally {
    setDepsDir(before);
    await rm(root, { recursive: true, force: true });
  }
  return out;
}

test("the sync folders and installed packages are as recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("cloud_folders", now);
  assert.deepEqual(readGolden("cloud_folders").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
