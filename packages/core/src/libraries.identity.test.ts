import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { Knowledge } from "./knowledge.js";
import { Libraries, catalog, githubZipUrl, pickFiles } from "./libraries.js";

/** One made-up run of the store: what the disk and the server hold, then steps taken in order. */
interface Scenario {
  name: string;
  installed?: string;
  disk?: [string, string][];
  unreal?: string[];
  status?: number;
  length?: string;
  entries?: [string, string][];
  saveFails?: string;
  steps: ({ install: string | { name: string; repo: string; ref: string; path?: string } } | { remove: string } | { list: true })[];
}

const attempt = async (f: () => unknown) => {
  try {
    return { ok: (await f()) ?? null };
  } catch (e) {
    return { err: (e as Error).message };
  }
};

async function run(s: Scenario) {
  const root = await mkdtemp(join(tmpdir(), "kesher-lib-id-"));
  // Paths take the system's separator, as the store's own do (`remove` compares them as text).
  const real = (p: string) => p.replace(/^<dir>(.*)$/, (_, rest: string) => join(root, rest));
  const realJson = (text: string) => text.replace(/<dir>([^"]*)/g, (_, rest: string) => JSON.stringify(join(root, rest)).slice(1, -1));
  const calls: unknown[] = [];
  let bases = 0;
  const knowledge = {
    save: async (input: { id?: string }) => {
      calls.push({ save: input });
      if (s.saveFails) throw new Error(s.saveFails);
      return { id: input.id ?? `base-${++bases}` };
    },
    remove: async (id: string) => void calls.push({ removeBase: id }),
  } as unknown as Knowledge;
  const fakeFetch = (async (url: string) => {
    calls.push({ fetch: url });
    const zip = zipSync(Object.fromEntries((s.entries ?? []).map(([n, t]) => [n, strToU8(t)])));
    return new Response(zip, { status: s.status ?? 200, headers: s.length === undefined ? {} : { "content-length": s.length } });
  }) as unknown as typeof fetch;
  try {
    for (const [path, text] of s.disk ?? []) {
      await mkdir(dirname(real(path)), { recursive: true });
      await writeFile(real(path), text);
    }
    if (s.installed !== undefined) {
      await mkdir(join(root, "libraries"), { recursive: true });
      await writeFile(join(root, "libraries", "installed.json"), realJson(s.installed));
    }
    const libs = new Libraries(join(root, "libraries"), knowledge, async () => s.unreal?.map(real), fakeFetch);
    const results = [];
    for (const step of s.steps) {
      if ("install" in step) results.push(await attempt(() => libs.install(step.install)));
      else if ("remove" in step) results.push(await attempt(() => libs.remove(step.remove)));
      else results.push(await attempt(() => libs.list()));
    }
    const files: [string, string][] = [];
    const walk = async (rel: string) => {
      for (const x of await readdir(join(root, rel), { withFileTypes: true })) {
        const p = rel ? `${rel}/${x.name}` : x.name;
        if (x.isDirectory()) await walk(p);
        else if (p !== "libraries/installed.json") files.push([p, await readFile(join(root, p), "utf8")]);
      }
    };
    await walk("");
    files.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const record = join(root, "libraries", "installed.json");
    const saved = existsSync(record) ? await readFile(record, "utf8") : null;
    // The temporary folder, the system's separator and the time never reach the fixture.
    const clean = (text: string) =>
      text
        .replaceAll(JSON.stringify(root).slice(1, -1), "<dir>")
        .replaceAll("\\\\", "/")
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "<now>");
    const out = JSON.parse(clean(JSON.stringify({ results, calls, files }))) as object;
    return { ...out, saved: saved === null ? null : clean(saved) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const docs: [string, string][] = [
  ["repo-main/", ""],
  ["repo-main/README.md", "top"],
  ["repo-main/src/content/a.md", "# A"],
  ["repo-main/src/content/שלום/ב.RST", "שלום עולם"],
  ["repo-main/src/content/tool.exe", "MZ"],
  ["repo-main/src/content/../../../evil.md", "x"],
  ["repo-main/src/other.md", "no"],
];
const custom = { name: "  ספרייה שלי  ", repo: "Some.Owner/My_Repo", ref: "refs/tags/v1.0", path: "/src/content/" };
const old = JSON.stringify([
  { id: "react-docs", name: "React documentation", version: "old", folders: ["<dir>/libraries/react-docs", "<dir>/outside", "<dir>/libraries/gone"], files: 1, bytes: 2, baseId: "base-old", installedAt: "then", extra: "נשמר" },
  { id: "custom-x", folders: [], baseId: "base-x", files: 0.5 },
]);

const scenarios: Scenario[] = [
  { name: "github", entries: docs, steps: [{ install: "react-docs" }, { list: true }, { remove: "react-docs" }, { list: true }] },
  { name: "custom", entries: docs, steps: [{ install: custom }, { install: custom }, { list: true }] },
  { name: "custom-blank-name", entries: docs, steps: [{ install: { name: "   ", repo: "a//b", ref: "main" } }, { install: { name: "n", repo: "עברית/x y", ref: "refs/heads/main" } }, { install: { name: "", repo: `o/${"r".repeat(100)}`, ref: "refs/heads/main" } }] },
  { name: "zip", entries: [["python/a.txt", "A"], ["b.txt", ""], ["/root.txt", "no"], ["C:/c.txt", "no"]], steps: [{ install: "python-docs" }] },
  { name: "reinstall", installed: old, disk: [["<dir>/libraries/react-docs/stale.md", "stale"]], entries: docs, steps: [{ install: "react-docs" }, { list: true }] },
  { name: "remove-old", installed: old, disk: [["<dir>/libraries/react-docs/a.md", "a"], ["<dir>/outside/keep.md", "k"]], steps: [{ remove: "none" }, { remove: "react-docs" }, { list: true }] },
  { name: "not-found", status: 404, steps: [{ install: "react-docs" }, { list: true }, { install: "no-such" }, { install: "אין" }] },
  { name: "too-big", length: "524288000", steps: [{ install: "react-docs" }] },
  { name: "bad-length", length: "lots", entries: docs, steps: [{ install: "react-docs" }] },
  { name: "nothing-kept", entries: [["repo-main/x.md", "x"]], steps: [{ install: "react-docs" }, { list: true }] },
  { name: "save-fails", entries: docs, saveFails: "No room.", steps: [{ install: "react-docs" }, { list: true }] },
  { name: "no-engine", steps: [{ install: "unreal-api-local" }, { list: true }] },
  { name: "empty-engine", unreal: [], steps: [{ install: "unreal-api-local" }] },
  {
    name: "engine",
    unreal: ["<dir>/engine", "<dir>/missing"],
    disk: [["<dir>/engine/a.h", "abc"], ["<dir>/engine/b.dll", "MZ"], ["<dir>/engine/deep/1/2/3/4/5/6/7/8/9/10/11/in.h", "12345"], ["<dir>/engine/deep/1/2/3/4/5/6/7/8/9/10/11/12/out.h", "no"]],
    steps: [{ install: "unreal-api-local" }, { remove: "unreal-api-local" }],
  },
  { name: "broken-record", installed: "{not json", steps: [{ remove: "react-docs" }, { list: true }] },
  { name: "record-not-a-list", installed: "{}", steps: [{ list: true }, { remove: "react-docs" }] },
  { name: "record-null", installed: "null", steps: [{ list: true }, { remove: "react-docs" }] },
  { name: "record-null-item", installed: "[null]", steps: [{ list: true }] },
];

const urls: [string, string][] = [
  ["godotengine/godot-docs", "refs/heads/stable"],
  ["a.b_c-d/e", "refs/tags/v1.0/x"],
  ["a/b/c", "refs/heads/main"],
  ["a/b", "main"],
  ["a/b", "refs/heads/../x"],
  ["a/b", "refs/heads/"],
  ["a/b\n", "refs/heads/main"],
  ["a/b", "refs/heads/main\n"],
  ["", ""],
  ["עברית/b", "refs/heads/main"],
  ["a/b", "refs/heads/ענף"],
];

const picks: { names: string[]; paths: string[]; strip: boolean }[] = [
  { names: ["repo-main/docs/a.md", "repo-main/docs/sub/b.rst", "repo-main/docs/tool.exe", "repo-main/src/c.md", "repo-main/docs/../../evil.md"], paths: ["docs"], strip: true },
  { names: ["r\\docs\\w.MD", "r/docs\\x.Yml", "r/docs/x.yaml", "r/docs/y.htm", "r/docs/y.html", "r/docs/z.md.exe", "r/docs/md", "r/docs/dir.md/", "r/docsx/a.md", "r/docs/.md", "r/docs/a.mſ", "r/docs/a.md\n"], paths: ["\\docs\\", "//"], strip: true },
  { names: ["docs/a.md", "docs//b.md", "docs/./c.md", "docs/q/../a.md", "docs/../s.md", "docs/..t.md", "/abs.md", "C:/d.md", "c:e.md", "a/../../f.md", "../g.md", "שלום/קובץ.txt"], paths: [""], strip: false },
  { names: ["flat.md", "top//root.md", "top/.../h.md"], paths: [""], strip: true },
  { names: ["a/x.md", "a.md"], paths: ["a.md", "a/"], strip: false },
  { names: ["a.md"], paths: [], strip: false },
  { names: [], paths: [""], strip: true },
];

test("libraries: the fixture the Rust port is held to", async () => {
  const cases: unknown[] = [{ fn: "catalog", out: catalog(async () => undefined) }];
  for (const [repo, ref] of urls) cases.push({ fn: "url", repo, ref, out: await attempt(() => githubZipUrl(repo, ref)) });
  for (const { names, paths, strip } of picks) {
    const files = Object.fromEntries(names.map((n, i) => [n, strToU8(`${i}`)]));
    const out = [...pickFiles(files, paths, strip)].map(([k, v]) => [k.replace(/\\/g, "/"), new TextDecoder().decode(v)]);
    cases.push({ fn: "pick", names, paths, strip, out });
  }
  for (const s of scenarios) cases.push({ fn: "run", ...s, out: await run(s) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("libraries", cases);
  assert.deepEqual(readGolden("libraries").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
