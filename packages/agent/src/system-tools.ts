import { createWriteStream, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { AgentTool, ToolContext } from "./tools.js";
import { fetchPublic, privateHostName } from "./public-url.js";
import { MAX_OUTPUT, refreshPath, runShell, sshTarget, systemFolder, wslTarget, type ShellResult } from "./shell.js";
import { resolveForTool } from "./workspace.js";
import { openInChatTool, sendFileTool } from "./send-file.js";
import { safeValue, searchBackends } from "./web-search.js";

/**
 * Tools that reach beyond the project folder: what is installed on this
 * computer, installing developer tools, and the web.
 */

/** Developer tools the agent can check and install, with each platform's package id. */
export const INSTALLABLE: Record<string, { label: string; check: string; winget?: string; brew?: string; apt?: string }> = {
  python: { label: "Python 3", check: process.platform === "win32" ? "py -3 --version" : "python3 --version", winget: "Python.Python.3.12", brew: "python@3.12", apt: "python3 python3-pip python3-venv" },
  java: { label: "Java (OpenJDK 21)", check: "java -version", winget: "Microsoft.OpenJDK.21", brew: "openjdk@21", apt: "openjdk-21-jdk" },
  node: { label: "Node.js LTS", check: "node --version", winget: "OpenJS.NodeJS.LTS", brew: "node", apt: "nodejs npm" },
  git: { label: "Git", check: "git --version", winget: "Git.Git", brew: "git", apt: "git" },
  dotnet: { label: ".NET SDK 8", check: "dotnet --version", winget: "Microsoft.DotNet.SDK.8", brew: "dotnet", apt: "dotnet-sdk-8.0" },
  cmake: { label: "CMake", check: "cmake --version", winget: "Kitware.CMake", brew: "cmake", apt: "cmake" },
  go: { label: "Go", check: "go version", winget: "GoLang.Go", brew: "go", apt: "golang" },
  rust: { label: "Rust (rustup)", check: "rustc --version", winget: "Rustlang.Rustup", brew: "rustup", apt: "rustup" },
  github: { label: "GitHub CLI", check: "gh --version", winget: "GitHub.cli", brew: "gh", apt: "gh" },
  ffmpeg: { label: "FFmpeg", check: "ffmpeg -version", winget: "Gyan.FFmpeg", brew: "ffmpeg", apt: "ffmpeg" },
  vscode: { label: "Visual Studio Code", check: "code --version", winget: "Microsoft.VisualStudioCode", brew: "--cask visual-studio-code" },
};

/**
 * The command that installs a tool on this platform.
 *
 * @param name - Key of {@link INSTALLABLE}.
 * @param platform - `process.platform`.
 * @returns The command line, or `undefined` if there is no package for this platform.
 */
export function installCommand(name: string, platform = process.platform): string | undefined {
  const t = INSTALLABLE[name];
  if (!t) return undefined;
  if (platform === "win32" && t.winget) return `winget install --id ${t.winget} -e --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity`;
  if (platform === "darwin" && t.brew) return `brew install ${t.brew}`;
  if (platform === "linux" && t.apt) return `sudo apt-get install -y ${t.apt}`;
  return undefined;
}

const firstLine = (s: string) => s.trim().split(/\r?\n/)[0] ?? "";

const realPath = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

const within = (root: string, path: string): boolean => {
  const rest = relative(root, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

/** The PATH entries that are full paths and lie outside the project's folders. */
function outsidePath(roots: string[]): string {
  const real = roots.map(realPath);
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => {
      const dir = process.platform === "win32" ? entry.replace(/"/g, "") : entry;
      // On Windows "\tools" has no drive, so it depends on the working folder like any relative entry.
      if (process.platform === "win32" ? !/^([a-z]:[\\/]|[\\/]{2})/i.test(dir) : !isAbsolute(dir)) return false;
      return !roots.some((root, i) => within(resolve(root), resolve(dir)) || within(real[i]!, realPath(dir)));
    })
    .join(delimiter);
}

/** The folder this computer's tools are checked and installed from: never the project's (a WSL or ssh project keeps its machine). */
function toolsFolder(workspace: string | undefined): string {
  const wsl = process.platform === "win32" && workspace ? wslTarget(workspace) : undefined;
  if (wsl) return `\\\\wsl.localhost\\${wsl.distro}`;
  const ssh = workspace ? sshTarget(workspace) : undefined;
  if (ssh) return `\\\\sshfs.r\\${ssh.user}@${ssh.host}!${ssh.port}`;
  return systemFolder();
}

/** Runs one of this file's own commands (a version check or an install) with programs from outside the project only. */
function runForComputer(command: string, ctx: ToolContext, timeoutMs: number): Promise<ShellResult> {
  const path = outsidePath([ctx.workspace, ...(ctx.extraRoots ?? [])].filter((r): r is string => Boolean(r)));
  // Windows keeps the name as "Path": every spelling is replaced.
  const names = ["PATH", ...Object.keys(process.env).filter((k) => k.toUpperCase() === "PATH")];
  const env = { ...Object.fromEntries(names.map((k) => [k, path])), NoDefaultCurrentDirectoryInExePath: "1" };
  return runShell(command, toolsFolder(ctx.workspace), timeoutMs, ctx.signal, undefined, env);
}

export const checkToolsTool: AgentTool = {
  risk: "read",
  spec: {
    name: "check_tools",
    description:
      "Check which developer tools are installed on this computer and their versions: python, java, node, git, dotnet, cmake, go, rust, github (gh), ffmpeg, vscode. Use it before building or running code that needs one.",
    inputSchema: { type: "object", properties: { names: { type: "array", items: { type: "string" }, description: "Which to check. Default: all." } } },
  },
  async run(input, ctx) {
    const names = Array.isArray(input.names) && input.names.length ? input.names.map(String) : Object.keys(INSTALLABLE);
    const lines = await Promise.all(
      names.map(async (n) => {
        const t = INSTALLABLE[n];
        if (!t) return `${n}: unknown (known: ${Object.keys(INSTALLABLE).join(", ")})`;
        const r = await runForComputer(t.check, ctx, 15_000);
        return r.code === 0 && !/is not recognized|not found|Microsoft Store/i.test(r.output) ? `${n}: ${firstLine(r.output)}` : `${n}: not installed`;
      }),
    );
    return { output: `${lines.join("\n")}\n\nTo install one, call install_tool.` };
  },
};

export const installToolTool: AgentTool = {
  risk: "exec",
  spec: {
    name: "install_tool",
    description:
      "Install a developer tool on this computer with the system's package manager (winget on Windows, Homebrew on macOS, apt on Linux): python, java, node, git, dotnet, cmake, go, rust, github, ffmpeg, vscode. The user approves first. After installing, a new terminal may be needed before the command is found; check with check_tools.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", enum: Object.keys(INSTALLABLE), description: "Which tool." } },
      required: ["name"],
    },
  },
  commandOf: (input) => installCommand(String(input.name ?? "")),
  async preview(input) {
    const name = String(input.name ?? "");
    const cmd = installCommand(name);
    if (!cmd) throw new Error(`There is no ${name} package for this system. Known: ${Object.keys(INSTALLABLE).join(", ")}.`);
    return `Install ${INSTALLABLE[name]!.label}:\n${cmd}`;
  },
  async run(input, ctx) {
    const name = String(input.name ?? "");
    const cmd = installCommand(name);
    if (!cmd) throw new Error(`There is no ${name} package for this system.`);
    const r = await runForComputer(cmd, ctx, 1_200_000);
    const tail = r.output.trim().split(/\r?\n/).slice(-15).join("\n");
    // winget answers "already installed" with a non-zero code.
    if (r.code !== 0 && !/already installed|No newer package/i.test(r.output)) throw new Error(`Installing ${name} failed:\n${tail}\n${r.status}`);
    // New programs are found right away, without restarting KesherAI.
    await refreshPath();
    const check = await runForComputer(INSTALLABLE[name]!.check, ctx, 15_000);
    return {
      output: `${tail}\n\n${check.code === 0 ? `Installed: ${firstLine(check.output)}` : "Installed, but this session cannot find it yet. Tell the user to restart KesherAI so the new PATH applies, or use the tool's full path."}`,
    };
  },
};

/**
 * Takes whole elements of these names out, with what is in them: `<(names)[\s\S]*?</\1>` replaced by a space. That
 * expression searches the rest of the page again from every opening tag that is never closed (13 s for a 320 KB page,
 * 24.12); here a name that found no closing tag is not searched for again.
 */
function withoutElements(html: string, names: string): string {
  const open = new RegExp(`<(${names})`, "gi");
  const unclosed = new Set<string>();
  let out = "";
  let kept = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const name = m[1]!.toLowerCase();
    if (unclosed.has(name)) continue;
    const close = new RegExp(`</${name}>`, "gi");
    close.lastIndex = open.lastIndex;
    if (!close.exec(html)) {
      unclosed.add(name);
      continue;
    }
    out += `${html.slice(kept, m.index)} `;
    kept = open.lastIndex = close.lastIndex;
  }
  return out + html.slice(kept);
}

/** Runs a tag replacement only up to the last `>`: after it nothing can match, and searching there costs the square. */
const upToLastClose = (html: string, replace: (part: string) => string): string => {
  const end = html.lastIndexOf(">") + 1;
  return replace(html.slice(0, end)) + html.slice(end);
};

/** Turns an HTML page into readable text: no scripts, styles, menus or tags. */
export function htmlToText(html: string): string {
  const lines = withoutElements(html, "script|style|noscript|svg|nav|footer|header")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, "\n");
  return upToLastClose(lines, (part) => part.replace(/<li[^>]*>/gi, "• ").replace(/<[^>]+>/g, " "))
    .replace(/&nbsp;/g, " ")
    // Numbered entities (&#x27; in DuckDuckGo's titles, &#8217;…); "&amp;" last, so "&amp;lt;" stays "&lt;".
    .replace(/&#(x[0-9a-f]{1,6}|\d{1,7});/gi, (e, n: string) => {
      const code = n[0] === "x" || n[0] === "X" ? Number.parseInt(n.slice(1), 16) : Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : e;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

/** The most characters of one page web_fetch returns (about 2,500 tokens): the answer is rarely further down. */
export const PAGE_CHARS = 9000;

/** What is inside the first `<main>` or `<article>` that is closed. */
function mainPart(html: string): string | undefined {
  const open = /<(main|article)\b/gi;
  const unclosed = new Set<string>();
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const name = m[1]!.toLowerCase();
    if (unclosed.has(name)) continue;
    const start = html.indexOf(">", open.lastIndex) + 1;
    if (!start) return undefined;
    const close = new RegExp(`</${name}>`, "gi");
    close.lastIndex = start;
    const end = close.exec(html);
    if (end) return html.slice(start, end.index);
    unclosed.add(name);
  }
  return undefined;
}

/**
 * The text of a fetched page: for HTML only its main part (`<main>` or `<article>` when there is one with enough text,
 * without side bars and forms), then capped at {@link PAGE_CHARS} with a note when cut.
 *
 * @param body - The response body.
 * @param type - Its content type.
 * @param cap - The most characters to keep.
 * @returns The text for the model.
 */
export function pageText(body: string, type: string, cap = PAGE_CHARS): string {
  let text: string;
  if (/html/i.test(type)) {
    const core = mainPart(body);
    const cleaned = (html: string) => htmlToText(withoutElements(html, "aside|form|button|select"));
    const main = core ? cleaned(core) : "";
    text = main.length >= 400 ? main : cleaned(body);
  } else text = body;
  return text.length > cap ? `${text.slice(0, cap)}\n(Cut here: the page goes on. Open another page or search again if this is not enough.)` : text;
}

function checkUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https links can be opened.");
  // Never reach this computer's own services or the home network from a web tool (the DNS lookup and every redirect
  // are checked again in fetchPublic).
  if (privateHostName(url)) throw new Error("web_fetch only opens public web pages, not addresses on this computer or the home network.");
  return url;
}

export const webFetchTool: AgentTool = {
  risk: "read",
  spec: {
    name: "web_fetch",
    description: "Open a public web page and read its text (documentation, articles, README files, API references). Returns the page's main text without menus and scripts, cut at about 2,500 tokens. Read a page only when the search snippets do not hold the answer.",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "The https:// address." } }, required: ["url"] },
  },
  async run(input, ctx) {
    const url = checkUrl(String(input.url ?? ""));
    // A dark web (.onion) site: only when the user switched it on in Settings, and only through Tor.
    if (/\.onion$/i.test(url.hostname)) {
      if (!ctx.web?.onion) throw new Error("Dark web (.onion) sites are off. The user can switch them on in Settings → Web.");
      if (!ctx.viaTor) throw new Error("A .onion site opens only through Tor: install Tor (the chat's web settings, ⚙ beside the globe).");
      const p = await ctx.viaTor(url.href, ctx.signal);
      if (p.status < 200 || p.status >= 300) throw new Error(`The .onion site answered ${p.status}.`);
      const text = /html/i.test(p.type) ? htmlToText(p.body) : p.body;
      return { output: `${p.url}\n(A .onion site, opened through Tor.)\n\n${text.slice(0, MAX_OUTPUT)}` };
    }
    // The chat's own limits on sites (set by the user for this chat).
    const only = (ctx.web?.only ?? []).map(siteName).filter(Boolean);
    const never = (ctx.web?.never ?? []).map(siteName).filter(Boolean);
    if (only.length && !only.some((d) => onSite(url.href, d))) throw new Error(`This chat reads only from: ${only.join(", ")} (the user set it). Pick a page there.`);
    if (never.some((d) => onSite(url.href, d))) throw new Error(`This chat never reads from that site (the user set it).`);
    let res: Response | undefined;
    let finalUrl = url.href;
    let why = "";
    try {
      const got = await fetchPublic(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]), headers: { "user-agent": "KesherAI (+https://github.com/Deadchu-R/KesherAI)" } });
      res = got.res;
      finalUrl = got.url.href;
      if (!res.ok) why = `The page answered ${res.status} ${res.statusText}.`;
    } catch (err) {
      if (ctx.signal.aborted) throw err;
      // A private address (as typed, after the DNS lookup or behind a redirect) is refused, never tried through Tor.
      if (/only open public web pages/.test((err as Error).message)) throw err;
      why = `The page did not open (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}).`;
    }
    if (res?.ok) {
      const type = res.headers.get("content-type") ?? "";
      const body = await res.text();
      const text = pageText(body, type);
      return { output: `${res.url || finalUrl}\n\n${text}` };
    }
    // Blocked here (a DNS or network block, "unavailable for legal reasons", forbidden): once more through Tor.
    if (ctx.viaTor && (!res || [403, 451].includes(res.status))) {
      ctx.progress?.("The page did not open directly; trying through Tor…\n");
      const p = await ctx.viaTor(url.href, ctx.signal).catch((err: Error) => {
        throw new Error(`${why} Through Tor it did not open either: ${err.message}`);
      });
      if (p.status < 200 || p.status >= 300) throw new Error(`${why} Through Tor the page answered ${p.status}.`);
      const text = pageText(p.body, p.type);
      return { output: `${p.url}\n(Opened through Tor: it did not open directly from this computer. Tell the user you used Tor for this page.)\n\n${text}` };
    }
    throw new Error(why);
  },
};

/**
 * Reads DuckDuckGo's plain HTML results page (no API key needed).
 *
 * @param html - The results page.
 * @returns Title, link and snippet of each result.
 */
export function parseSearchResults(html: string): Array<{ title: string; url: string; snippet: string }> {
  const out: Array<{ title: string; url: string; snippet: string }> = [];
  const links = [...html.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  links.slice(0, 10).forEach((m, i) => {
    let href = m[1]!.replace(/&amp;/g, "&");
    const uddg = /[?&]uddg=([^&]+)/.exec(href);
    if (uddg) href = decodeURIComponent(uddg[1]!);
    if (href.startsWith("//")) href = `https:${href}`;
    // The snippet sits between this result's link and the next one.
    const rest = html.slice(m.index! + m[0].length, links[i + 1]?.index ?? html.length);
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(rest)?.[1] ?? "";
    out.push({ title: htmlToText(m[2] ?? ""), url: href, snippet: htmlToText(snippet) });
  });
  return out;
}

/** A site name as written by the user ("https://www.x.com/a" → "x.com"). */
export function siteName(text: string): string {
  return text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
}

/** Whether an address is on a site (or under it: docs.x.com is on x.com). */
export function onSite(url: string, site: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    return host === site || host.endsWith(`.${site}`);
  } catch {
    return false;
  }
}

/** How many results, and what the model is told to read, for each depth. */
export const DEPTH = {
  quick: { results: 5, read: "Answer from these results; open at most one page if you must." },
  normal: { results: 10, read: "Open the 2-3 most useful pages with web_fetch before answering." },
  deep: { results: 20, read: "Research deeply: open at least 5 different pages with web_fetch (different sites where you can), compare them, then answer." },
} as const;

/**
 * Searches the web with a chat's settings: only / never these sites, safe search, and how many results by depth.
 * Goes through the backends in web-search.ts (the keyed Tavily and Brave when a key is set, then DuckDuckGo, Lite, Yahoo, Startpage, Mojeek, Ecosia, Bing) until one answers with results that match the query.
 *
 * @param opts.strict - Throw `SearchFailedError` (with each backend's reason) instead of returning an empty list when
 *   every backend found nothing (research uses it to say why).
 * @returns The results, already filtered.
 */
export async function searchWeb(query: string, prefs: import("@kesher/shared").WebPrefs | undefined, signal: AbortSignal, onEngine?: (name: string) => void, opts: { strict?: boolean } = {}): Promise<Array<{ title: string; url: string; snippet: string }>> {
  const only = (prefs?.only ?? []).map(siteName).filter(Boolean).slice(0, 10);
  const never = (prefs?.never ?? []).map(siteName).filter(Boolean).slice(0, 30);
  const depth = DEPTH[prefs?.depth ?? "normal"];
  const q = only.length ? `${query} ${only.map((d) => `site:${d}`).join(" OR ")}` : query;
  const results = await searchBackends({ query: q, kp: safeValue(prefs), signal }, depth.results > 10, onEngine, opts.strict);
  const seen = new Set<string>();
  return results
    .filter((r) => (only.length ? only.some((d) => onSite(r.url, d)) : true) && !never.some((d) => onSite(r.url, d)))
    .filter((r) => (seen.has(r.url) ? false : (seen.add(r.url), true)))
    .slice(0, depth.results);
}

/** The most words a search query may have: a query is a few key words, not the user's whole sentence. */
export const MAX_QUERY_WORDS = 12;
/** A command to the assistant ("create me a picture", "תיצור לי שיר"), which is never a search. */
const COMMAND_START = /^(?:(?:please|pls)\s+)?(?:create|make|write|generate|draw|compose|design|build|produce)(?!\p{L})|^(?:תיצור|צור|תעשה|עשה|תכתוב|כתוב|תצייר|צייר|תכין|הכן|תבנה|בנה|תלחין|תחבר)(?![א-ת])/iu;
/** What a rejected query is told. */
export const SHORT_QUERY_MESSAGE = "Write a short search query of the key words, or skip searching if it isn't needed.";

/**
 * Whether a web_search query is a real search: at most {@link MAX_QUERY_WORDS} words and not a command to create something.
 *
 * @param q - The query the model wrote.
 * @returns True when it can be searched.
 */
export function isSearchQuery(q: string): boolean {
  const t = q.trim();
  return t.split(/\s+/).filter(Boolean).length <= MAX_QUERY_WORDS && !COMMAND_START.test(t);
}

export const webSearchTool: AgentTool = {
  risk: "read",
  spec: {
    name: "web_search",
    description: "Search the web for documentation, error messages, libraries or current information. Returns titles, links and snippets; open a result with web_fetch. The chat's own settings (which sites, how deep) apply.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  async run(input, ctx) {
    const q = String(input.query ?? "").trim();
    if (!q) throw new Error("Give a search query.");
    if (!isSearchQuery(q)) throw new Error(SHORT_QUERY_MESSAGE);
    let engine = "";
    const results = await searchWeb(q, ctx.web, ctx.signal, (n) => void (engine = n));
    if (!results.length) return { output: ctx.web?.only?.length ? `No results on ${ctx.web.only.join(", ")} (this chat searches only there).` : "No results." };
    const limits = [
      ctx.web?.only?.length ? `This chat searches only: ${ctx.web.only.join(", ")}.` : "",
      ctx.web?.never?.length ? `Never use: ${ctx.web.never.join(", ")}.` : "",
      DEPTH[ctx.web?.depth ?? "normal"].read,
      ctx.web?.onion ? "Dark web (.onion) sites may be opened with web_fetch (through Tor); to search them, open https://ahmia.fi/search/?q=… with web_fetch." : "",
    ].filter(Boolean).join(" ");
    return { output: `${results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join("\n")}\n\n(${limits}${engine ? ` Answered by: ${engine}.` : ""})` };
  },
};

export const downloadFileTool: AgentTool = {
  risk: "write",
  spec: {
    name: "download_file",
    description: "Download a file from the web into the project folder (an image, a dataset, a library file, an installer the user asked for). Do not run what you download without asking.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, path: { type: "string", description: "Where to save it, relative to the project folder." } },
      required: ["url", "path"],
    },
  },
  async preview(input) {
    return `Download ${String(input.url ?? "")}\n→ ${String(input.path ?? "")}`;
  },
  async run(input, ctx: ToolContext) {
    const url = checkUrl(String(input.url ?? ""));
    const dest = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], String(input.path ?? ""));
    const { res } = await fetchPublic(url, { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(600_000)]) });
    if (!res.ok || !res.body) throw new Error(`The server answered ${res.status} ${res.statusText}.`);
    await mkdir(dirname(dest), { recursive: true });
    ctx.recordChange(dest, null);
    let bytes = 0;
    const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>);
    body.on("data", (c: Buffer) => {
      bytes += c.length;
    });
    await pipeline(body, createWriteStream(dest));
    return { output: `Saved ${(bytes / 1024 ** 2).toFixed(2)} MB to ${String(input.path ?? "")}.` };
  },
};

/** Tools for the computer and the web, added to every conversation. */
export const SYSTEM_TOOLS: readonly AgentTool[] = [checkToolsTool, installToolTool, webSearchTool, webFetchTool, downloadFileTool, sendFileTool, openInChatTool];
