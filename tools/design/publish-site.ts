/**
 * Builds the public design site (GitHub Pages /design/) from a finished `pnpm design:render`, so an outside reader
 * (a model with no access to this repo, such as Gemini) can look at every board by URL:
 *   node --conditions=source --import tsx tools/design/publish-site.ts <siteDir> <baseUrl>
 * Reads tools/design/out/kesher/shots/*.png, tools/design/scenarios/*.json and tools/design/waiting.json (the boards
 * that wait for the owner's approval), writes into <siteDir>:
 *   img/<Board>.png, img/<Board>Phone.png   one picture per board and size (desktop, 390 px phone)
 *   index.html + canvas.css/js              the design document: a zoomable canvas per category (site-html.ts, site/)
 *   boards-index.json                       the canvas's small boards index (index.html is only the frame)
 *   index.md, boards.json                   the same with absolute image URLs, easy for a model to read
 *   pdf/<category>.pdf                      one combined PDF per category (when `img2pdf` is installed)
 * Before anything is written, the scenarios and the generated text are scrubbed: an email, a Windows user path or a
 * token-like string stops the build (nothing personal or secret goes on a public site).
 *
 * Fast publish (incremental.ts): `--meta plan.json` adds the commit the set shows, the PC pictures in it and the stale
 * boards to boards.json; every picture gets its SHA-256 so the next run can reuse it. `--prev <dir>` (the last site)
 * lets a category whose pictures did not change keep its PDF instead of building it again.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, open, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { CANVAS_INDEX_FILE, canvasIndexJson, renderIndexHtml } from "./site-html.js";
import { buildThumbs, loadSiteSharp } from "./site-thumbs.js";

/** The canvas page's own files (tools/design/site/), copied next to index.html. */
export const SITE_ASSETS = ["canvas.css", "canvas.js", "canvas-math.js"];

/**
 * canvas.js with its import of canvas-math.js versioned (`./canvas-math.js?v=…`), so a cached old canvas-math.js is
 * never paired with a new canvas.js.
 *
 * @param js - canvas.js.
 * @param v - The asset version.
 */
export function versionImports(js: string, v: string): string {
  return js.replace(/from "\.\/canvas-math\.js"/g, `from "./canvas-math.js?v=${v}"`);
}

/** What the scrub looks for; each hit stops the publish. */
const SCRUB_RULES: Array<{ name: string; re: RegExp }> = [
  // Example/test domains are the mocks' own placeholders, not people.
  { name: "email", re: /[A-Za-z0-9._%+-]+@(?!(?:example\.(?:com|org|net)|[a-z0-9-]+\.invalid|[a-z0-9-]+\.test|localhost)\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/ },
  // C:\Users\<name>, C:/Users/<name>, /home/<name>, /Users/<name> (a placeholder name such as user or runner is fine).
  { name: "user path", re: /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/home\/|\/Users\/)(?!(?:user|me|runner|you|name|username|public|default)\b)[^\s\\/"']+/i },
  { name: "token", re: /\b(?:sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})/ },
  { name: "bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{24,}=*/ },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/**
 * Looks for personal or secret strings in a text.
 * @param text What would be published (a scenario file, the generated index).
 * @param label Where the text came from, for the message.
 * @returns One message per kind of hit (empty when clean). The matched text is shortened, never printed whole.
 */
export function scrub(text: string, label: string): string[] {
  const hits: string[] = [];
  for (const { name, re } of SCRUB_RULES) {
    const m = re.exec(text);
    if (m) hits.push(`${label}: ${name} found (${m[0].slice(0, 6)}…)`);
  }
  return hits;
}

/** One board at one size on the site. */
export interface SiteImage {
  viewport: "desktop" | "phone";
  file: string;
  url: string;
  /** Picture size in pixels, read from the PNG header (lets the canvas reserve the space before it loads). */
  width?: number;
  height?: number;
  /** SHA-256 of the picture (the next fast publish reuses it only when the file still matches). */
  sha256?: string;
  /** The small WebP the canvas shows while the board is drawn small (site-thumbs.ts), when one was made. */
  thumb?: string;
}
/** One board with its sizes. */
export interface SiteBoard {
  id: string;
  title: string;
  titleEn: string;
  route: string;
  images: SiteImage[];
  /** When the board last changed (ISO time of the newest commit touching its scenario lines; absent without git). */
  date?: string;
  /** The newest board of its category. */
  newest?: boolean;
  /** For a redesign: the id of the old board this one replaces (scenario field `replaces`). */
  replaces?: string;
  /** Set on an old board: the id of the board that replaces it (the canvas shows the old one beside the new one). */
  replacedBy?: string;
  /** The board waits for the owner's approval (listed in tools/design/waiting.json). */
  waiting?: boolean;
}
/** One category: every scenario file with the same `group` name. */
export interface SiteGroup {
  group: string;
  /** The first scenario file's name without `.json` (stable: used for the PDF name and the canvas tab). */
  slug: string;
  boards: SiteBoard[];
  pdf?: string;
  /** SHA-256 over the category's picture hashes in order: the same key means the same PDF. */
  pdfKey?: string;
}

/** What a fast publish adds to boards.json (incremental.ts). */
export interface SiteMeta {
  /** The commit the set shows. */
  commit?: string;
  /** The design-shots commit whose PC pictures are in the set. */
  pc?: string;
  /** Boards whose picture is older than `commit` (rendered again next time). */
  stale?: string[];
}

interface ScenarioFile {
  group: string;
  boards: Array<{ id: string; title: string; titleEn?: string; route: string; viewports?: Array<"desktop" | "phone">; replaces?: string }>;
}

/**
 * The categories with their rendered boards, from the scenario files and the pictures that exist. Files with the same
 * `group` become one category; a board's `replaces` pairs it with its old board; the newest board of each category is
 * marked (latest date, ties go to the board added last).
 * @param scenarios The scenario files, in file-name order.
 * @param has Whether a picture (`<id>.png`, `<id>Phone.png`) was rendered.
 * @param base The site's absolute base URL (for the image URLs).
 * @param dateOf When a board last changed (ISO), or undefined when unknown.
 * @param waiting The ids of the boards that wait for the owner's approval.
 */
export function collectGroups(
  scenarios: Array<{ file: string; json: ScenarioFile }>,
  has: (png: string) => boolean,
  base: string,
  dateOf: (file: string, id: string) => string | undefined = () => undefined,
  waiting: ReadonlySet<string> = new Set(),
): SiteGroup[] {
  const root = base.endsWith("/") ? base : base + "/";
  const byName = new Map<string, SiteGroup>();
  for (const { file, json } of scenarios) {
    let g = byName.get(json.group);
    if (!g) byName.set(json.group, (g = { group: json.group, slug: file.replace(/\.json$/, ""), boards: [] }));
    for (const b of json.boards) {
      const images: SiteImage[] = [];
      for (const viewport of b.viewports ?? ["desktop", "phone"]) {
        const png = `${b.id}${viewport === "phone" ? "Phone" : ""}.png`;
        if (has(png)) images.push({ viewport, file: `img/${png}`, url: `${root}img/${png}` });
      }
      if (!images.length) continue;
      const board: SiteBoard = { id: b.id, title: b.title, titleEn: b.titleEn ?? b.id, route: b.route, images };
      const date = dateOf(file, b.id);
      if (date) board.date = date;
      if (b.replaces) board.replaces = b.replaces;
      if (waiting.has(b.id)) board.waiting = true;
      g.boards.push(board);
    }
  }
  const groups = [...byName.values()].filter((g) => g.boards.length);
  const byId = new Map(groups.flatMap((g) => g.boards.map((b) => [b.id, b] as const)));
  for (const b of byId.values()) {
    if (!b.replaces) continue;
    const old = byId.get(b.replaces);
    if (old && old !== b && !old.replacedBy) old.replacedBy = b.id;
    else delete b.replaces; // the old board was not rendered (or is already paired): show the new one alone
  }
  for (const g of groups) {
    const n = newestOf(g.boards.filter((b) => !b.replacedBy));
    if (n) n.newest = true;
  }
  return groups;
}

/** The newest of some boards: the latest date; on a tie (or no dates) the one that comes last. */
export function newestOf(boards: SiteBoard[]): SiteBoard | undefined {
  let best: SiteBoard | undefined;
  for (const b of boards) if (!best || (b.date ?? "") >= (best.date ?? "")) best = b;
  return best;
}

/** The newest board of the whole site (among the categories' newest), with its category. */
export function newestOverall(groups: SiteGroup[]): { group: SiteGroup; board: SiteBoard } | undefined {
  let best: { group: SiteGroup; board: SiteBoard } | undefined;
  for (const group of groups) {
    const board = group.boards.find((b) => b.newest);
    if (board && (!best || (board.date ?? "") > (best.board.date ?? ""))) best = { group, board };
  }
  return best;
}

/**
 * Splits `git blame --line-porcelain` output into the lines with their commit time.
 * @param porcelain The blame output.
 * @returns One entry per file line: its text and the committer time (seconds since 1970).
 */
export function blameLines(porcelain: string): Array<{ time: number; text: string }> {
  const out: Array<{ time: number; text: string }> = [];
  let time = 0;
  for (const l of porcelain.split("\n")) {
    if (l.startsWith("committer-time ")) time = Number(l.slice(15));
    else if (l.startsWith("\t")) out.push({ time, text: l.slice(1) });
  }
  return out;
}

/**
 * When each board of a scenario file last changed: the newest line time between its `"id"` line and the next board's.
 * @param lines The file's lines with their times (from {@link blameLines}).
 * @param ids The file's board ids, in order.
 * @returns Board id to ISO time (boards whose id line is not found are left out).
 */
export function boardDates(lines: Array<{ time: number; text: string }>, ids: string[]): Map<string, string> {
  const out = new Map<string, string>();
  let i = lines.findIndex((l) => /^\s*"boards"\s*:/.test(l.text));
  if (i < 0) return out;
  const starts: Array<[string, number]> = [];
  for (const id of ids) {
    const at = lines.findIndex((l, n) => n > i && idOfLine(l.text) === id);
    if (at < 0) continue;
    starts.push([id, at]);
    i = at;
  }
  starts.forEach(([id, from], n) => {
    const to = n + 1 < starts.length ? starts[n + 1]![1] : lines.length;
    let max = 0;
    for (let k = from; k < to; k++) max = Math.max(max, lines[k]!.time);
    if (max > 0) out.set(id, new Date(max * 1000).toISOString());
  });
  return out;
}

/** The value of a `"id": "…"` line, or undefined. */
function idOfLine(text: string): string | undefined {
  const m = /^\s*"id"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
  if (!m) return undefined;
  try { return JSON.parse(m[1]!) as string; } catch { return undefined; }
}

/** Board dates of one scenario file from git (empty when git or the history is not there). */
function gitBoardDates(repo: string, relFile: string, ids: string[]): Map<string, string> {
  const r = spawnSync("git", ["-C", repo, "blame", "--line-porcelain", "--", relFile], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  return r.status === 0 ? boardDates(blameLines(r.stdout), ids) : new Map();
}

/** Width and height of a PNG from its header, or undefined when it is not a PNG. */
export function pngSize(head: Buffer): { width: number; height: number } | undefined {
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47 || head.toString("latin1", 12, 16) !== "IHDR") return undefined;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

/** index.md: the same list with absolute image URLs, for a model to read. */
export function renderIndexMd(groups: SiteGroup[]): string {
  const lines = ["# KesherAI design boards", "", "Each line: board title (Hebrew), English title, screen route, absolute image URLs, then when it changed, NEWEST, and redesign pairs (old board beside the new one).", ""];
  for (const g of groups) {
    lines.push(`## ${g.group}`, "");
    if (g.pdf) lines.push(`PDF: ${g.pdf}`, "");
    for (const b of g.boards) {
      const extra = [b.date && `changed ${b.date}`, b.newest && "NEWEST in this category", b.waiting && "WAITING for the owner's approval", b.replaces && `redesign of ${b.replaces}`, b.replacedBy && `old version, replaced by ${b.replacedBy}`].filter(Boolean);
      lines.push(`- ${b.title} | ${b.titleEn} | screen ${b.route} | ${b.images.map((i) => `${i.viewport}: ${i.url}`).join(" | ")}${extra.map((e) => ` | ${e}`).join("")}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** The size of a PNG file from its first bytes ({} when unreadable). */
async function readPngSize(path: string): Promise<{ width?: number; height?: number }> {
  const f = await open(path, "r");
  try {
    const head = Buffer.alloc(24);
    await f.read(head, 0, 24, 0);
    return pngSize(head) ?? {};
  } finally {
    await f.close();
  }
}

/**
 * The key of a category's PDF: the same pictures in the same order give the same key.
 * @param g The category with its pictures' hashes.
 */
export function pdfKeyOf(g: SiteGroup): string {
  return createHash("sha256").update(g.boards.flatMap((b) => b.images.map((i) => `${i.file}:${i.sha256 ?? ""}`)).join("\n")).digest("hex");
}

/**
 * The boards.json text.
 * @param failed Boards of the scenarios with no picture in this set.
 */
export function boardsJson(base: string, groups: SiteGroup[], meta: SiteMeta, failed: string[]): string {
  const top = newestOverall(groups);
  return JSON.stringify({ base, ...(meta.commit ? { commit: meta.commit } : {}), ...(meta.pc ? { pc: meta.pc } : {}), stale: meta.stale ?? [], failed, newest: top && { slug: top.group.slug, id: top.board.id }, groups }, null, 1);
}

/**
 * The board ids in tools/design/waiting.json.
 * @param text The file's text: `{ "boards": ["BoardId", …] }`.
 * @throws When the file is not that shape (a silent empty list would hide boards from the owner).
 */
export function waitingIds(text: string): Set<string> {
  const boards = (JSON.parse(text) as { boards?: unknown }).boards;
  if (!Array.isArray(boards) || !boards.every((id) => typeof id === "string")) throw new Error('waiting.json: expected { "boards": ["BoardId"] }');
  return new Set(boards as string[]);
}

/**
 * Builds the site into `siteDir`.
 * @param meta What a fast publish adds to boards.json (commit, PC pictures, stale boards).
 * @param prevDir The last site, for reusing a category's PDF when its pictures are the same.
 * @throws When the scrub finds anything, or there are no pictures.
 */
export async function buildSite(repo: string, siteDir: string, base: string, meta: SiteMeta = {}, prevDir?: string): Promise<SiteGroup[]> {
  const sdir = join(repo, "tools/design/scenarios");
  const shots = join(repo, "tools/design/out/kesher/shots");
  const scenarios: Array<{ file: string; json: ScenarioFile }> = [];
  const problems: string[] = [];
  for (const file of (await readdir(sdir)).filter((f) => f.endsWith(".json")).sort()) {
    const text = await readFile(join(sdir, file), "utf8");
    problems.push(...scrub(text, file));
    scenarios.push({ file, json: JSON.parse(text) as ScenarioFile });
  }
  const waiting = waitingIds(await readFile(join(repo, "tools/design/waiting.json"), "utf8"));
  const have = new Set(existsSync(shots) ? await readdir(shots) : []);
  // When each board last changed, from git blame of its scenario lines (needs the history: fetch-depth 0 in CI).
  const dates = new Map(scenarios.map(({ file, json }) => [file, gitBoardDates(repo, `tools/design/scenarios/${file}`, json.boards.map((b) => b.id))]));
  const groups = collectGroups(scenarios, (p) => have.has(p), base, (file, id) => dates.get(file)?.get(id), waiting);
  for (const g of groups) for (const b of g.boards) for (const i of b.images) {
    const path = join(shots, i.file.slice(4));
    Object.assign(i, await readPngSize(path), { sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
  }
  if (!groups.length) throw new Error("No rendered boards found: run pnpm design:render first.");
  const shown = new Set(groups.flatMap((g) => g.boards.map((b) => b.id)));
  const failed = scenarios.flatMap(({ json }) => json.boards.map((b) => b.id)).filter((id) => !shown.has(id));
  const md = renderIndexMd(groups);
  const json = boardsJson(base, groups, meta, failed);
  const html = renderIndexHtml(groups);
  problems.push(...scrub(md, "index.md"), ...scrub(json, "boards.json"), ...scrub(html, "index.html"), ...scrub(canvasIndexJson(groups), CANVAS_INDEX_FILE));
  if (problems.length) throw new Error(`Scrub failed, nothing published:\n${problems.join("\n")}`);

  await mkdir(join(siteDir, "img"), { recursive: true });
  await mkdir(join(siteDir, "pdf"), { recursive: true });
  for (const g of groups) for (const b of g.boards) for (const i of b.images) await copyFile(join(shots, i.file.slice(4)), join(siteDir, i.file));
  // The canvas's small pictures (a board drawn small loads one instead of its full-page PNG).
  const prevImages = new Map<string, SiteImage>();
  const prevSite = prevDir ? await readFile(join(prevDir, "boards.json"), "utf8").then((t) => JSON.parse(t) as { groups?: SiteGroup[] }).catch(() => undefined) : undefined;
  for (const g of prevSite?.groups ?? []) for (const b of g.boards ?? []) for (const i of b.images ?? []) prevImages.set(i.file, i);
  const thumbs = await buildThumbs(groups, siteDir, await loadSiteSharp(repo), prevDir ? { dir: prevDir, images: prevImages } : undefined);
  console.log(`design site: thumbnails ${thumbs.made} made, ${thumbs.kept} kept`);
  // One PDF per category (img2pdf keeps each picture at its own size); skipped when the tool is not installed. A
  // category whose pictures are the same as in the last site keeps its PDF.
  const prevPdf = new Map<string, string>();
  if (prevDir) {
    for (const g of prevSite?.groups ?? []) if (g.pdfKey && g.pdf === `pdf/${g.slug}.pdf`) prevPdf.set(g.slug, g.pdfKey);
  }
  for (const g of groups) {
    g.pdfKey = pdfKeyOf(g);
    const out = join(siteDir, "pdf", `${g.slug}.pdf`);
    if (prevDir && prevPdf.get(g.slug) === g.pdfKey && existsSync(join(prevDir, "pdf", `${g.slug}.pdf`))) {
      await copyFile(join(prevDir, "pdf", `${g.slug}.pdf`), out);
      g.pdf = `pdf/${g.slug}.pdf`;
      continue;
    }
    const files = g.boards.flatMap((b) => b.images.map((i) => join(siteDir, i.file)));
    const r = spawnSync("img2pdf", [...files, "-o", out], { stdio: "ignore" });
    if (r.status === 0) g.pdf = `pdf/${g.slug}.pdf`;
  }
  // The page's own files are linked with a hash of their contents, so a new canvas.js is never served from an old cache.
  const assetV = createHash("sha256").update(Buffer.concat(await Promise.all(SITE_ASSETS.map((f) => readFile(join(import.meta.dirname, "site", f)))))).digest("hex").slice(0, 10);
  // The canvas's boards index, now with the thumbnails and PDFs; its hash goes into its URL in index.html. Both are
  // rendered again with them and the asset version (the scrub above ran on the same text without them).
  const index = canvasIndexJson(groups);
  await writeFile(join(siteDir, CANVAS_INDEX_FILE), index);
  const indexV = createHash("sha256").update(index).digest("hex").slice(0, 10);
  await writeFile(join(siteDir, "index.html"), renderIndexHtml(groups, assetV, indexV));
  // canvas.js imports canvas-math.js with the same version, so the two always come from the same publish.
  for (const f of SITE_ASSETS) {
    const text = await readFile(join(import.meta.dirname, "site", f), "utf8");
    await writeFile(join(siteDir, f), f === "canvas.js" ? versionImports(text, assetV) : text);
  }
  // Written again now that the PDFs are known (the scrub above ran on the same text without the PDF paths).
  await writeFile(join(siteDir, "index.md"), renderIndexMd(groups));
  await writeFile(join(siteDir, "boards.json"), boardsJson(base, groups, meta, failed));
  return groups;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const metaFile = flag("--meta");
  const prevDir = flag("--prev");
  const [siteDir, base] = args;
  if (!siteDir || !base) throw new Error("Usage: publish-site.ts <siteDir> <baseUrl> [--meta plan.json] [--prev <last site>]");
  const meta = metaFile ? (JSON.parse(await readFile(resolve(metaFile), "utf8")) as SiteMeta) : {};
  const groups = await buildSite(resolve(import.meta.dirname, "../.."), resolve(siteDir), base, { ...(meta.commit ? { commit: meta.commit } : {}), ...(meta.pc ? { pc: meta.pc } : {}), stale: meta.stale ?? [] }, prevDir && existsSync(resolve(prevDir)) ? resolve(prevDir) : undefined);
  console.log(`design site: ${groups.length} categories, ${groups.reduce((n, g) => n + g.boards.length, 0)} boards`);
}
