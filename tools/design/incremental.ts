/**
 * Fast publish of the design site (README "Fast publish"): render only the boards that changed since the last
 * published set and reuse the other pictures, checked by their SHA-256 in the last set's boards.json.
 *
 *   node --conditions=source --import tsx tools/design/incremental.ts plan  --prev <dir> --shots <dir> [--pc <dir> --pc-sha <sha>] [--live <baseUrl>] [--full] --out plan.json
 *   node --conditions=source --import tsx tools/design/incremental.ts check --plan plan.json --rendered <dir> --shots <dir>
 *   node --conditions=source --import tsx tools/design/incremental.ts fill  --prev <dir> --shots <dir> [--pc <dir> --pc-sha <sha>] --out plan.json
 *
 * `plan` decides quick or full: quick when the last set is there, verified and knows its commit, and at most
 * {@link QUICK_LIMIT} boards need a picture. It seeds the shots folder with the verified old pictures and the PC's
 * pictures (Roee's own renders, from the `design-shots` branch), and lists the ids to render. `check` (after the render)
 * moves the new pictures in and turns the run to full when any board is still missing a picture (never a partial set).
 * `fill` (after a full render) fills boards that failed to render with their last verified picture (listed as stale, so
 * the next run renders them again). Each writes `mode` and `ids` to $GITHUB_OUTPUT when it is set.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { PATHS, selectBoards, toPosix, webMap, type ScenarioFileJson } from "./changed-boards.js";

/** More boards than this to render: use the sharded full render (it is faster than one job for many boards). */
export const QUICK_LIMIT = 40;
/** The largest PC picture taken (a board picture is well under this). */
const MAX_PNG_BYTES = 25 * 1024 * 1024;

/** What a run decided, passed from step to step (and to publish-site.ts). */
export interface Plan {
  mode: "quick" | "full";
  /** Boards to render in quick mode. */
  ids: string[];
  /** The commit the published set will show (HEAD). */
  commit: string;
  /** The design-shots commit whose PC pictures are in the set. */
  pc?: string;
  /** Boards whose picture is older than `commit` (a failed render kept the last one). */
  stale: string[];
  /** Boards the last set had no picture for (a broken scenario); not a reason to go full again. */
  failed: string[];
  reasons: string[];
}

/** The parts of a published boards.json this reads. */
export interface PrevSet {
  commit?: string;
  pc?: string;
  stale?: string[];
  failed?: string[];
  groups: Array<{ slug: string; pdf?: string; pdfKey?: string; boards: Array<{ id: string; images: Array<{ file: string; sha256?: string }> }> }>;
}

/** SHA-256 of some bytes, as hex. */
export function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Whether the bytes start like a PNG. */
export function isPng(buf: Buffer): boolean {
  return buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString("latin1", 12, 16) === "IHDR";
}

/**
 * Every picture the scenarios ask for: file name (`<id>.png`, `<id>Phone.png`) to its board id.
 * @param scenarios The scenario files' JSON.
 */
export function expectedFiles(scenarios: ScenarioFileJson[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of scenarios) for (const b of f.boards ?? []) {
    const viewports = (b.viewports as Array<"desktop" | "phone"> | undefined) ?? ["desktop", "phone"];
    for (const v of viewports) out.set(`${b.id}${v === "phone" ? "Phone" : ""}.png`, b.id);
  }
  return out;
}

/**
 * The boards with at least one picture missing.
 * @param expected From {@link expectedFiles}.
 * @param has Whether a picture file is in the shots folder.
 */
export function missingBoards(expected: Map<string, string>, has: (file: string) => boolean): string[] {
  const ids = new Set<string>();
  for (const [file, id] of expected) if (!has(file)) ids.add(id);
  return [...ids].sort();
}

/**
 * The old pictures that may be reused: listed in the last boards.json with a hash that matches the file on disk.
 * @param prevDir The last site (boards.json and img/).
 * @param prev Its boards.json.
 * @returns Picture file name (`X.png`) to its hash; pictures without a hash or with a wrong one are left out.
 */
export async function verifiedPrevFiles(prevDir: string, prev: PrevSet): Promise<Map<string, string>> {
  const ok = new Map<string, string>();
  for (const g of prev.groups) for (const b of g.boards) for (const i of b.images) {
    const name = i.file.replace(/^img\//, "");
    if (!i.sha256 || !/^[\w.-]+\.png$/.test(name)) continue;
    const buf = await readFile(join(prevDir, "img", name)).catch(() => undefined);
    if (buf && sha256(buf) === i.sha256) ok.set(name, i.sha256);
  }
  return ok;
}

/**
 * The PC's pictures that may be published: listed in its manifest.json with the right hash, a real PNG, not too big,
 * and named after a board picture the scenarios ask for (nothing else from the branch is taken).
 * @param pcDir The `tools/design/pc-shots` folder from the design-shots branch.
 * @param expected From {@link expectedFiles}.
 * @returns The accepted file names and why the others were refused.
 */
export async function verifiedPcFiles(pcDir: string, expected: Map<string, string>): Promise<{ ok: string[]; refused: string[] }> {
  const ok: string[] = [];
  const refused: string[] = [];
  const manifest = await readFile(join(pcDir, "manifest.json"), "utf8").then((t) => JSON.parse(t) as { files?: Record<string, string> }).catch(() => undefined);
  if (!manifest?.files) return { ok, refused: ["manifest.json missing or unreadable"] };
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (!expected.has(name)) { refused.push(`${name}: no such board picture`); continue; }
    const path = join(pcDir, name);
    const size = await stat(path).then((s) => s.size).catch(() => -1);
    if (size < 0 || size > MAX_PNG_BYTES) { refused.push(`${name}: missing or too big`); continue; }
    const buf = await readFile(path);
    if (!isPng(buf)) refused.push(`${name}: not a PNG`);
    else if (sha256(buf) !== hash) refused.push(`${name}: hash does not match the manifest`);
    else ok.push(name);
  }
  return { ok: ok.sort(), refused };
}

/**
 * Downloads the live site's boards.json and pictures (when the last run's artifact is gone). Only `img/*.png` and
 * `pdf/*.pdf` under the site's own base URL are fetched.
 * @param base The site's base URL.
 * @param dir Where to write (boards.json, img/, pdf/).
 */
export async function fetchLive(base: string, dir: string): Promise<boolean> {
  const root = base.endsWith("/") ? base : base + "/";
  const res = await fetch(root + "boards.json").catch(() => undefined);
  if (!res?.ok) return false;
  const text = await res.text();
  let set: PrevSet;
  try { set = JSON.parse(text) as PrevSet; } catch { return false; }
  const files = [...new Set(set.groups.flatMap((g) => [...g.boards.flatMap((b) => b.images.map((i) => i.file)), ...(g.pdf ? [g.pdf] : [])]))].filter((f) => /^(?:img\/[\w.-]+\.png|pdf\/[\w.-]+\.pdf)$/.test(f));
  await mkdir(join(dir, "img"), { recursive: true });
  await mkdir(join(dir, "pdf"), { recursive: true });
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const f = files[next++]!;
      const r = await fetch(root + f).catch(() => undefined);
      if (r?.ok) await writeFile(join(dir, f), Buffer.from(await r.arrayBuffer()));
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  await writeFile(join(dir, "boards.json"), text);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// git and the repo

function git(repo: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

/** Scenario files now (name to text). */
async function scenariosNow(repo: string): Promise<Map<string, string>> {
  const dir = join(repo, PATHS.scenarios);
  const names = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  return new Map(await Promise.all(names.map(async (n) => [n, await readFile(join(dir, n), "utf8")] as const)));
}

/** Every web source file (repo-relative, forward slashes) with its text. */
async function webSources(repo: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (/\.(?:tsx?|jsx?|mjs|css)$/.test(e.name)) files.set(toPosix(relative(repo, p)), await readFile(p, "utf8"));
    }
  };
  await walk(join(repo, PATHS.webSrc));
  return files;
}

/**
 * Which boards changed between a commit and the working tree.
 * @returns The selection, or full when the commit is not in this clone's history.
 */
async function selectSince(repo: string, commit: string, now: Map<string, string>) {
  if (!/^[0-9a-f]{7,64}$/.test(commit) || !git(repo, ["cat-file", "-e", `${commit}^{commit}`]).ok) return { full: true, ids: [], reasons: [`commit ${commit.slice(0, 12)} is not in the history`] };
  const diff = git(repo, ["diff", "--name-only", "-z", commit, "HEAD"]);
  if (!diff.ok) return { full: true, ids: [], reasons: ["git diff failed"] };
  const changed = diff.out.split("\0").filter(Boolean);
  const scenarios = new Map<string, { before?: string; now?: string }>();
  for (const [name, text] of now) scenarios.set(name, { now: text });
  for (const p of changed) {
    if (!p.startsWith(PATHS.scenarios) || !p.endsWith(".json")) continue;
    const name = p.slice(PATHS.scenarios.length);
    const before = git(repo, ["show", `${commit}:${p}`]);
    scenarios.set(name, { ...scenarios.get(name), ...(before.ok ? { before: before.out } : {}) });
  }
  const web = changed.some((p) => p.startsWith(PATHS.webSrc)) ? webMap(await webSources(repo)) : undefined;
  return selectBoards({ changed, scenarios, ...(web ? { web } : {}) });
}

async function readPrev(prevDir: string): Promise<PrevSet | undefined> {
  return readFile(join(prevDir, "boards.json"), "utf8").then((t) => JSON.parse(t) as PrevSet).catch(() => undefined);
}

/** Copies the given picture files from one folder to another, never over a file already there. */
async function copyIn(from: string, to: string, files: Iterable<string>): Promise<number> {
  await mkdir(to, { recursive: true });
  let n = 0;
  for (const f of files) {
    if (existsSync(join(to, f))) continue;
    await copyFile(join(from, f), join(to, f));
    n++;
  }
  return n;
}

/** Writes `key=value` lines to $GITHUB_OUTPUT (when running in Actions). */
async function output(values: Record<string, string>): Promise<void> {
  const file = process.env.GITHUB_OUTPUT;
  if (file) await appendFile(file, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(""));
}

/** The PC pictures to lay over the set: only when the design-shots commit is new to the last set. */
async function pcLayer(o: Args, prev: PrevSet | undefined, expected: Map<string, string>, log: string[]): Promise<{ files?: string[]; sha?: string }> {
  const sha = o["pc-sha"];
  if (!o.pc || !sha || !existsSync(o.pc)) return {};
  if (prev?.pc === sha) return { sha };
  const { ok, refused } = await verifiedPcFiles(o.pc, expected);
  for (const r of refused) log.push(`PC picture refused: ${r}`);
  log.push(`PC pictures taken: ${ok.length}`);
  return { files: ok, sha };
}

// ---------------------------------------------------------------------------------------------------------------------
// The commands

export type Args = Record<string, string | undefined>;

/** `plan`: quick or full, the ids, and the shots folder seeded with the reusable pictures. */
export async function plan(repo: string, o: Args): Promise<Plan> {
  const log: string[] = [];
  const now = await scenariosNow(repo);
  const expected = expectedFiles([...now.values()].map((t) => JSON.parse(t) as ScenarioFileJson));
  const commit = git(repo, ["rev-parse", "HEAD"]).out.trim();
  const shots = resolve(o.shots!);
  const prevDir = resolve(o.prev!);
  let prev = await readPrev(prevDir);
  if (!prev && o.live) { if (await fetchLive(o.live, prevDir)) prev = await readPrev(prevDir); log.push(`last set from the live site: ${prev ? "yes" : "no"}`); }
  const full = (why: string): Plan => ({ mode: "full", ids: [], commit, stale: [], failed: [], reasons: [...log, why] });
  if (o.full === "true") return full("a full render was asked for");
  if (!prev) return full("no last published set");
  if (!prev.commit) return full("the last set does not say which commit it shows");
  const sel = await selectSince(repo, prev.commit, now);
  if (sel.full) return full(sel.reasons.join("; "));
  const ids = new Set([...sel.ids, ...(prev.stale ?? [])].filter((id) => [...expected.values()].includes(id)));
  log.push(...sel.reasons);
  if (prev.stale?.length) log.push(`stale from the last set: ${prev.stale.length}`);

  // PC pictures first (they win over old ones and need no render), then the verified old ones.
  const pc = await pcLayer(o, prev, expected, log);
  if (pc.files?.length) {
    await copyIn(o.pc!, shots, pc.files);
    const covered = new Set(pc.files.map((f) => expected.get(f)!));
    // A board is only skipped when the PC gave all of its pictures.
    for (const id of covered) if (missingBoards(new Map([...expected].filter(([, b]) => b === id)), (f) => pc.files!.includes(f)).length === 0) ids.delete(id);
  }
  const reuse = await verifiedPrevFiles(prevDir, prev);
  const seeded = await copyIn(join(prevDir, "img"), shots, [...reuse.keys()].filter((f) => expected.has(f) && !ids.has(expected.get(f)!)));
  log.push(`old pictures reused: ${seeded}`);
  const failed = new Set(prev.failed ?? []);
  for (const id of missingBoards(expected, (f) => existsSync(join(shots, f)))) {
    if (ids.has(id) || failed.has(id)) continue;
    ids.add(id);
    log.push(`no verified picture: ${id}`);
  }
  if (ids.size > QUICK_LIMIT) return full(`${ids.size} boards to render (more than ${QUICK_LIMIT})`);
  return { mode: "quick", ids: [...ids].sort(), commit, ...(pc.sha ? { pc: pc.sha } : prev.pc ? { pc: prev.pc } : {}), stale: [], failed: [...failed].sort(), reasons: log };
}

/** `check`: moves the quick render's pictures in; full when a board still has no picture. */
export async function check(repo: string, o: Args): Promise<Plan> {
  const p = JSON.parse(await readFile(o.plan!, "utf8")) as Plan;
  if (p.mode !== "quick") return p;
  const shots = resolve(o.shots!);
  const rendered = o.rendered ? resolve(o.rendered) : undefined;
  const expected = expectedFiles([...(await scenariosNow(repo)).values()].map((t) => JSON.parse(t) as ScenarioFileJson));
  const want = new Set(p.ids);
  if (rendered && existsSync(rendered)) {
    await mkdir(shots, { recursive: true });
    for (const f of await readdir(rendered)) if (expected.has(f) && want.has(expected.get(f)!)) await copyFile(join(rendered, f), join(shots, f));
  }
  const failed = new Set(p.failed);
  // A board that rendered before but not now, or a new one that did not render: never publish without it.
  const missing = missingBoards(expected, (f) => existsSync(join(shots, f))).filter((id) => !failed.has(id) || want.has(id));
  if (missing.length) return { ...p, mode: "full", reasons: [...p.reasons, `no picture after the quick render: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? "…" : ""}`] };
  return p;
}

/** `fill`: after a full render, keep the last verified picture of a board that failed (stale), lay the PC pictures over. */
export async function fill(repo: string, o: Args): Promise<Plan> {
  const log: string[] = [];
  const now = await scenariosNow(repo);
  const expected = expectedFiles([...now.values()].map((t) => JSON.parse(t) as ScenarioFileJson));
  const commit = git(repo, ["rev-parse", "HEAD"]).out.trim();
  const shots = resolve(o.shots!);
  const prevDir = resolve(o.prev!);
  const prev = await readPrev(prevDir);
  const pc = await pcLayer(o, prev, expected, log);
  if (pc.files?.length) for (const f of pc.files) await copyFile(join(o.pc!, f), join(shots, f));
  const stale = new Set<string>();
  if (prev) {
    const reuse = await verifiedPrevFiles(prevDir, prev);
    const gaps = missingBoards(expected, (f) => existsSync(join(shots, f)));
    for (const id of gaps) {
      const files = [...expected].filter(([, b]) => b === id).map(([f]) => f);
      if (!files.every((f) => existsSync(join(shots, f)) || reuse.has(f))) continue;
      await copyIn(join(prevDir, "img"), shots, files.filter((f) => !existsSync(join(shots, f))));
      stale.add(id);
    }
  }
  if (stale.size) log.push(`kept the last picture of ${stale.size} boards that did not render: ${[...stale].slice(0, 10).join(", ")}`);
  const failed = missingBoards(expected, (f) => existsSync(join(shots, f)));
  if (failed.length) log.push(`no picture at all (left out): ${failed.join(", ")}`);
  return { mode: "full", ids: [], commit, ...(pc.sha ? { pc: pc.sha } : prev?.pc ? { pc: prev.pc } : {}), stale: [...stale].sort(), failed, reasons: log };
}

/** Reads `--name value` pairs (and a bare `--full`). */
export function parseArgs(argv: string[]): Args {
  const o: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) o[a.slice(2)] = "true";
    else {
      o[a.slice(2)] = next;
      i++;
    }
  }
  return o;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = parseArgs(rest);
  const repo = resolve(import.meta.dirname, "../..");
  const run = { plan, check, fill }[cmd as "plan" | "check" | "fill"];
  if (!run || (cmd !== "check" && (!o.prev || !o.shots)) || (cmd === "check" && (!o.plan || !o.shots))) throw new Error("Usage: incremental.ts plan|check|fill (see the file's header)");
  const p = await run(repo, o);
  await writeFile(resolve(o.out ?? o.plan ?? "plan.json"), JSON.stringify(p, null, 1));
  for (const r of p.reasons) console.log(r);
  console.log(`mode ${p.mode}, ${p.ids.length} boards to render`);
  await output({ mode: p.mode, ids: p.ids.join(" "), count: String(p.ids.length) });
}
