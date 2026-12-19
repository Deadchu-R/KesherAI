import { randomBytes } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

/**
 * Play a game's web build from KesherAI (RESEARCH_LOG "Play a web build on the phone", 2026-11-29).
 *
 * A project's web build folder (Unity "Web"/WebGL, Godot "Web") is registered, then served read-only under
 * `/<id>/` on the game origin (web-build-server.ts: its own port, never KesherAI's origin) with the headers browsers need: `application/wasm` for streaming compilation, `Content-Encoding`
 * for pre-compressed `.br`/`.gz` files, and cross-origin isolation (COOP/COEP) when the build uses threads.
 * This file holds the parts without a server: the registry, path containment, headers, ranges, the player page and
 * the build commands, so each can be tested alone. The API routes are in routes/game-web.ts, the file server in
 * web-build-server.ts.
 */

/** One registered build folder. */
export interface WebBuild {
  /** Random 128-bit key: the only thing in the address that opens the build (it is handed out by the signed-in API). */
  id: string;
  /** The project it belongs to (its folder). */
  project: string;
  /** The real (symlinks resolved) build folder; every served file is checked to stay inside it. */
  root: string;
  /** The build needs SharedArrayBuffer (threads), so pages must be cross-origin isolated. */
  threads: boolean;
}

/** Most builds kept at once; the oldest is forgotten first (a phone registers again when it opens one). */
const MAX_BUILDS = 20;

/** Whether `child` is `root` or inside it (both already real paths). */
export function isInside(root: string, child: string): boolean {
  const r = relative(root, child);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

/**
 * Whether a build folder uses threads: Godot writes `GODOT_THREADS_ENABLED = true` into index.html; an Emscripten
 * (Unity) build with pthreads has `*.worker.js` files. Only the top two levels are looked at.
 *
 * @param root - The real build folder.
 */
export async function detectThreads(root: string): Promise<boolean> {
  const index = await readFile(join(root, "index.html"), "utf8").catch(() => "");
  if (/GODOT_THREADS_ENABLED\s*=\s*true/.test(index)) return true;
  for (const dir of [root, join(root, "Build")]) {
    const names = await readdir(dir).catch(() => [] as string[]);
    if (names.some((n) => /\.worker\.js(\.(br|gz))?$/i.test(n))) return true;
  }
  return false;
}

/** The registered builds (in memory: a restart forgets them, the phone registers again on its next tap). */
export class WebBuilds {
  private readonly all = new Map<string, WebBuild>();

  /**
   * Registers a build folder of a project. Refuses a folder outside the project (also through a symlink) and a folder
   * with no index.html. The same folder keeps its address.
   *
   * @param project - The project folder.
   * @param folder - The build folder: absolute, or relative to the project.
   * @param threads - Force the thread setting (otherwise it is detected).
   * @throws With `code` 400 when the folder is not a build inside the project.
   */
  async register(project: string, folder: string, threads?: boolean): Promise<WebBuild> {
    const bad = (m: string) => Object.assign(new Error(m), { code: 400 });
    if (typeof folder !== "string" || !folder.trim() || folder.includes("\0")) throw bad("Choose the build folder.");
    const proj = await realpath(project).catch(() => undefined);
    const root = proj && (await realpath(resolve(project, folder)).catch(() => undefined));
    if (!proj || !root) throw bad("The build folder does not exist.");
    if (!isInside(proj, root)) throw bad("The build folder must be inside the project.");
    if (!(await stat(join(root, "index.html")).then((s) => s.isFile(), () => false))) throw bad("The folder has no index.html (not a web build).");
    const same = [...this.all.values()].find((b) => b.root === root);
    const entry: WebBuild = { id: same?.id ?? randomBytes(16).toString("hex"), project: proj, root, threads: threads ?? (await detectThreads(root)) };
    this.all.delete(entry.id);
    this.all.set(entry.id, entry);
    while (this.all.size > MAX_BUILDS) this.all.delete(this.all.keys().next().value as string);
    return entry;
  }

  /** @returns The build with this id, if registered. */
  get(id: string): WebBuild | undefined {
    return /^[0-9a-f]{32}$/.test(id) ? this.all.get(id) : undefined;
  }
}

/**
 * Finds a file of a build for a request path. Never leaves the folder: no `..`, no backslashes, no NUL, and the real
 * path (symlinks resolved) must stay inside the real root. A folder answers with its index.html, never a listing.
 *
 * @param root - The build's real folder.
 * @param rel - The path after `/<id>/`, already URL-decoded ("" is the page itself).
 * @returns The real file and its size, or undefined (not found or not allowed).
 */
export async function resolveBuildFile(root: string, rel: string): Promise<{ file: string; size: number } | undefined> {
  if (rel.includes("\0") || rel.includes("\\") || rel.split("/").some((p) => p === ".." || p === ".")) return undefined;
  // Compare real paths on both sides: on Windows a temp folder can be a short 8.3 name (RUNNER~1) while realpath()
  // gives the long one, so the containment check must use the root's real path too.
  const base = await realpath(root).catch(() => root);
  let file = await realpath(join(base, rel)).catch(() => undefined);
  if (!file || !isInside(base, file)) return undefined;
  let st = await stat(file).catch(() => undefined);
  if (st?.isDirectory()) {
    file = await realpath(join(file, "index.html")).catch(() => undefined);
    if (!file || !isInside(base, file)) return undefined;
    st = await stat(file).catch(() => undefined);
  }
  return st?.isFile() ? { file, size: st.size } : undefined;
}

/** Content types by the extension left after a `.br`/`.gz` is taken off. */
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", wasm: "application/wasm", txt: "text/plain; charset=utf-8",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", ico: "image/x-icon",
  mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", mp4: "video/mp4", webm: "video/webm",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
};

/**
 * The headers a file of a build needs. `app.wasm.br` is `application/wasm` with `Content-Encoding: br` (the browser
 * unpacks it while downloading and can stream-compile it); `.data.gz` is octet-stream with gzip. Unity's
 * "decompression fallback" `.unityweb` files are sent as they are (the page's own script unpacks them).
 *
 * @param file - The file name.
 * @returns Its content type and, for a pre-compressed file, its encoding.
 */
export function typeOf(file: string): { type: string; encoding?: "br" | "gzip" } {
  const name = file.toLowerCase();
  const encoding = name.endsWith(".br") ? "br" : name.endsWith(".gz") ? "gzip" : undefined;
  const base = encoding ? name.replace(/\.(br|gz)$/, "") : name;
  const ext = /\.([a-z0-9]+)$/.exec(base)?.[1] ?? "";
  return { type: TYPES[ext] ?? "application/octet-stream", ...(encoding ? { encoding } : {}) };
}

/**
 * Reads a single-range `Range` header.
 *
 * @param header - The header value ("bytes=0-99", "bytes=500-", "bytes=-100").
 * @param size - The file size.
 * @returns The inclusive byte range, "invalid" when it cannot be met (416), or undefined when there is no usable range
 *   (the whole file is sent; several ranges are not supported).
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec((header ?? "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return undefined;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "invalid";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start >= size || start > end ? "invalid" : { start, end };
}

/**
 * Headers for every answer from a build. COOP/COEP make the page cross-origin isolated (SharedArrayBuffer for
 * threads); `same-origin` resource policy keeps the files from other sites; nothing is cached, because a rebuild
 * replaces the files under the same address.
 *
 * @param threads - The build uses threads.
 */
export function buildHeaders(threads: boolean): Record<string, string> {
  return {
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    ...(threads ? { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" } : {}),
  };
}

/**
 * Why a threaded build cannot start on this page: not a secure context (needs https), or the isolation headers did
 * not arrive (a proxy or tunnel removed them).
 *
 * @param lang - "he" or "en".
 */
export function isolationNotes(lang: "he" | "en"): { insecure: string; headers: string } {
  return lang === "he"
    ? {
        insecure: "המשחק משתמש ב-threads וצריך חיבור מאובטח (https). פתחו אותו דרך כתובת Tailscale (*.ts.net) או המנהרה, לא דרך כתובת הרשת הביתית.",
        headers: "המשחק משתמש ב-threads, אבל הדף לא מבודד (cross-origin isolated): כותרות COOP/COEP לא הגיעו. אם יש פרוקסי או מנהרה בדרך, ייתכן שהם מסירים אותן.",
      }
    : {
        insecure: "This game uses threads and needs a secure (https) connection. Open it through the Tailscale (*.ts.net) address or the tunnel, not the home network address.",
        headers: "This game uses threads, but the page is not cross-origin isolated: the COOP/COEP headers did not arrive. A proxy or tunnel on the way may be removing them.",
      };
}

/**
 * The player page: the game full screen in a frame, with a small overlay (back, reload) that leaves the rest of the
 * screen to the game's touch input. It is its own page (not a frame inside KesherAI's app) because a threaded build
 * only gets SharedArrayBuffer when every page above it is cross-origin isolated too.
 *
 * A threaded build checks itself on load: when the page is not `crossOriginIsolated` (plain http on a LAN address is not
 * a secure context, or a proxy dropped COOP/COEP), a note says why the game will not start instead of a black screen.
 *
 * @param id - The build id.
 * @param lang - "he" or "en".
 * @param threads - The build uses threads (show the isolation self-check).
 */
export function playerPage(id: string, lang: "he" | "en", threads = false): string {
  const he = lang === "he";
  const back = he ? "חזרה" : "Back";
  const reload = he ? "טען מחדש" : "Reload";
  const notes = isolationNotes(lang);
  return `<!doctype html>
<html lang="${lang}" dir="${he ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${he ? "משחק" : "Game"}</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; overflow: hidden; overscroll-behavior: none; }
  iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; }
  .bar { position: fixed; top: max(8px, env(safe-area-inset-top)); inset-inline-start: 8px; display: flex; gap: 6px; z-index: 2; opacity: .55; }
  .bar:hover, .bar:focus-within { opacity: 1; }
  button { min-width: 44px; min-height: 44px; border: 0; border-radius: 22px; padding: 0 14px; background: #000a; color: #fff; font: 15px system-ui, sans-serif; }
  .note { position: fixed; inset-inline: 8px; bottom: max(8px, env(safe-area-inset-bottom)); z-index: 3; padding: 12px 14px; border-radius: 12px; background: #3a1d00f0; color: #fff; font: 15px/1.4 system-ui, sans-serif; overflow-wrap: anywhere; }
  .note[hidden] { display: none; }
</style>
</head>
<body>
<iframe id="game" src="/${id}/" allow="fullscreen; autoplay; gamepad; accelerometer; gyroscope; cross-origin-isolated" allowfullscreen></iframe>
<div class="bar">
  <button type="button" id="back" aria-label="${back}">&#8592; ${back}</button>
  <button type="button" id="reload" aria-label="${reload}">&#8635;</button>
</div>
<div class="note" id="isolation" role="alert" hidden></div>
<script>
  // The game origin has no home page: back goes to the app's page that opened this one, else the tab closes.
  document.getElementById("back").onclick = () => { if (history.length > 1) history.back(); else window.close(); };
  document.getElementById("reload").onclick = () => { document.getElementById("game").contentWindow.location.reload(); };
  // Self-check: a threaded build needs SharedArrayBuffer, which only a cross-origin isolated page has.
  if (${threads ? "true" : "false"} && !self.crossOriginIsolated) {
    const n = document.getElementById("isolation");
    n.textContent = self.isSecureContext ? ${JSON.stringify(notes.headers)} : ${JSON.stringify(notes.insecure)};
    n.hidden = false;
  }
</script>
</body>
</html>
`;
}

/** Where a project's web build goes by default (inside the project, so it can be registered). */
export const DEFAULT_WEB_FOLDER = join("Builds", "Web");

/**
 * Unity's command line for a web build: the CLI's `build` command with the Web (WebGL) target; the output is a folder.
 *
 * @param project - The Unity project folder.
 * @param out - The output folder.
 */
export function unityWebBuildArgs(project: string, out: string): string[] {
  return ["build", project, "--target", "WebGL", "--output-path", out, "--timeout", "3600", "--format", "json"];
}

/**
 * Godot's command line for a web export with the preset named "Web" (headless, no editor window).
 *
 * @param project - The Godot project folder.
 * @param out - The output folder (the page is written as index.html).
 * @param preset - The export preset name.
 */
export function godotWebExportArgs(project: string, out: string, preset = "Web"): string[] {
  return ["--headless", "--path", project, "--export-release", preset, join(out, "index.html")];
}

/**
 * Whether export_presets.cfg has a Web preset, and its name.
 *
 * @param text - The file's text.
 * @returns The preset name, or undefined.
 */
export function godotWebPreset(text: string): string | undefined {
  for (const block of text.split(/^\[preset\.\d+\]\s*$/m)) {
    if (/^platform="Web"/m.test(block)) return /^name="([^"\n]+)"/m.exec(block)?.[1];
  }
  return undefined;
}

/** What to tell about Unreal: there is no web target to build (no faking). */
export const UNREAL_WEB_NOTE = {
  he: "ל-Unreal Engine אין ייצוא רשמי לדפדפן (תמיכת HTML5 הוסרה בגרסה 4.24). אפשר לשדר את המשחק מהמחשב עם Pixel Streaming, או להשתמש בתוסף צד שלישי (WebGPU); KesherAI לא בונה את זה בשבילך.",
  en: "Unreal Engine has no official web export (HTML5 support was removed in 4.24). You can stream the game from the PC with Pixel Streaming or use a third-party WebGPU plugin; KesherAI does not build that for you.",
};
