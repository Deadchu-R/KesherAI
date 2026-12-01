/**
 * Builds the public design site (GitHub Pages /design/) from a finished `pnpm design:render`, so an outside reader
 * (a model with no access to this repo, such as Gemini) can look at every board by URL:
 *   node --conditions=source --import tsx tools/design/publish-site.ts <siteDir> <baseUrl>
 * Reads tools/design/out/kesher/shots/*.png and tools/design/scenarios/*.json, writes into <siteDir>:
 *   img/<Board>.png, img/<Board>Phone.png   one picture per board and size (desktop, 390 px phone)
 *   index.html                              grouped by category: Hebrew + English title, screen, direct image links
 *   index.md, boards.json                   the same with absolute image URLs, easy for a model to read
 *   pdf/<category>.pdf                      one combined PDF per category (when `img2pdf` is installed)
 * Before anything is written, the scenarios and the generated text are scrubbed: an email, a Windows user path or a
 * token-like string stops the build (nothing personal or secret goes on a public site).
 */
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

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
}
/** One board with its sizes. */
export interface SiteBoard {
  id: string;
  title: string;
  titleEn: string;
  route: string;
  images: SiteImage[];
}
/** One category (a scenario file). */
export interface SiteGroup {
  group: string;
  slug: string;
  boards: SiteBoard[];
  pdf?: string;
}

interface ScenarioFile {
  group: string;
  boards: Array<{ id: string; title: string; titleEn?: string; route: string; viewports?: Array<"desktop" | "phone"> }>;
}

/** The categories with their rendered boards, from the scenario files and the pictures that exist. */
export function collectGroups(scenarios: Array<{ file: string; json: ScenarioFile }>, has: (png: string) => boolean, base: string): SiteGroup[] {
  const root = base.endsWith("/") ? base : base + "/";
  return scenarios.map(({ file, json }) => {
    const boards: SiteBoard[] = [];
    for (const b of json.boards) {
      const images: SiteImage[] = [];
      for (const viewport of b.viewports ?? ["desktop", "phone"]) {
        const png = `${b.id}${viewport === "phone" ? "Phone" : ""}.png`;
        if (has(png)) images.push({ viewport, file: `img/${png}`, url: `${root}img/${png}` });
      }
      if (images.length) boards.push({ id: b.id, title: b.title, titleEn: b.titleEn ?? b.id, route: b.route, images });
    }
    return { group: json.group, slug: file.replace(/\.json$/, ""), boards };
  }).filter((g) => g.boards.length);
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** index.html: boards grouped by category, each with its titles, screen and direct image links. */
export function renderIndexHtml(groups: SiteGroup[], base: string): string {
  const body = groups.map((g) => `<section><h2>${esc(g.group)}</h2>${g.pdf ? `<p><a href="${esc(g.pdf)}">PDF · ${esc(g.group)}</a></p>` : ""}<ul>${g.boards.map((b) => `<li><b dir="auto">${esc(b.title)}</b> · ${esc(b.titleEn)} · screen <code>${esc(b.route)}</code> · ${b.images.map((i) => `<a href="${esc(i.file)}">${i.viewport === "phone" ? "phone 390 px" : "desktop"}</a>`).join(" · ")}</li>`).join("")}</ul></section>`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>KesherAI design boards</title><style>body{font:16px system-ui;max-width:60rem;margin:1rem auto;padding:0 1rem}li{margin:.4rem 0}code{background:#eee;padding:0 .2rem}</style></head><body><h1>KesherAI design boards</h1><p>Every screen as a picture (desktop and 390 px phone). Machine readable: <a href="index.md">index.md</a> · <a href="boards.json">boards.json</a> · base ${esc(base)}</p>\n${body}\n</body></html>\n`;
}

/** index.md: the same list with absolute image URLs, for a model to read. */
export function renderIndexMd(groups: SiteGroup[]): string {
  const lines = ["# KesherAI design boards", "", "Each line: board title (Hebrew), English title, screen route, then absolute image URLs.", ""];
  for (const g of groups) {
    lines.push(`## ${g.group}`, "");
    if (g.pdf) lines.push(`PDF: ${g.pdf}`, "");
    for (const b of g.boards) lines.push(`- ${b.title} | ${b.titleEn} | screen ${b.route} | ${b.images.map((i) => `${i.viewport}: ${i.url}`).join(" | ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Builds the site into `siteDir`. @throws When the scrub finds anything, or there are no pictures. */
export async function buildSite(repo: string, siteDir: string, base: string): Promise<SiteGroup[]> {
  const sdir = join(repo, "tools/design/scenarios");
  const shots = join(repo, "tools/design/out/kesher/shots");
  const scenarios: Array<{ file: string; json: ScenarioFile }> = [];
  const problems: string[] = [];
  for (const file of (await readdir(sdir)).filter((f) => f.endsWith(".json")).sort()) {
    const text = await readFile(join(sdir, file), "utf8");
    problems.push(...scrub(text, file));
    scenarios.push({ file, json: JSON.parse(text) as ScenarioFile });
  }
  const have = new Set(existsSync(shots) ? await readdir(shots) : []);
  const groups = collectGroups(scenarios, (p) => have.has(p), base);
  if (!groups.length) throw new Error("No rendered boards found: run pnpm design:render first.");
  const md = renderIndexMd(groups);
  const json = JSON.stringify({ base, groups }, null, 1);
  problems.push(...scrub(md, "index.md"), ...scrub(json, "boards.json"));
  if (problems.length) throw new Error(`Scrub failed, nothing published:\n${problems.join("\n")}`);

  await mkdir(join(siteDir, "img"), { recursive: true });
  await mkdir(join(siteDir, "pdf"), { recursive: true });
  for (const g of groups) for (const b of g.boards) for (const i of b.images) await copyFile(join(shots, i.file.slice(4)), join(siteDir, i.file));
  // One PDF per category (img2pdf keeps each picture at its own size); skipped when the tool is not installed.
  for (const g of groups) {
    const files = g.boards.flatMap((b) => b.images.map((i) => join(siteDir, i.file)));
    const out = join(siteDir, "pdf", `${g.slug}.pdf`);
    const r = spawnSync("img2pdf", [...files, "-o", out], { stdio: "ignore" });
    if (r.status === 0) g.pdf = `pdf/${g.slug}.pdf`;
  }
  await writeFile(join(siteDir, "index.html"), renderIndexHtml(groups, base));
  await writeFile(join(siteDir, "index.md"), renderIndexMd(groups));
  await writeFile(join(siteDir, "boards.json"), JSON.stringify({ base, groups }, null, 1));
  return groups;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [siteDir, base] = process.argv.slice(2);
  if (!siteDir || !base) throw new Error("Usage: publish-site.ts <siteDir> <baseUrl>");
  const groups = await buildSite(resolve(import.meta.dirname, "../.."), resolve(siteDir), base);
  console.log(`design site: ${groups.length} categories, ${groups.reduce((n, g) => n + g.boards.length, 0)} boards`);
}
