/**
 * TO2.1 (docs/RUST_TASKS.md): a recording of what the file, web and agent tools of packages/agent answer and refuse
 * today (output, diff, cards, preview, error text). The files are made up in a throwaway folder; the shell, DNS, the
 * network and the search engines are scripted fakes, and it runs as if on Linux. No command or program is started and
 * nothing leaves this computer.
 *
 * Writes `tool-results.jsonl`; `packages/core/src/tool-results.scenarios.test.ts` holds it to the TypeScript. Paths
 * are written as `<ws>/…` (the chat's folder) and `<other>/…` (a folder the user granted).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/tool-results.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The tool context: the workspace folder, granted folders, the chat's web settings (only, never, depth, onion),
 *   Tor (`viaTor`), recording a change for Undo, progress text, the cancel signal.
 * - Files: stat, readdir, read, write, mkdir, real path.
 * - Processes: starting a shell command and reading its output and exit code.
 * - Network: looking a host name up, one HTTP request without redirects, the search engines' pages.
 * - The platform (which package manager installs a tool).
 */
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { AgentTool, ToolContext } from "../../../packages/agent/src/tools.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const require = createRequire(import.meta.url);
for (const k of Object.keys(process.env)) if (/^(KESHER|TAVILY|BRAVE)/i.test(k) && k !== "KESHER_GOLDEN_DIR") delete process.env[k];
Object.defineProperty(process, "platform", { get: () => "linux", configurable: true });

/** What the fake shell answers, by the start of the command; anything else is "not found". */
const shell: Array<[string, string, number]> = [
  ["python3 --version", "Python 3.12.0\n", 0],
  ["git --version", "git version 2.45.0\n", 0],
  ["echo example", "\u001b[32mexample\u001b[0m\n", 0],
  ["make example", `${"compiling\n".repeat(6)}error: made-up failure\n`, 2],
  ["sudo apt-get install -y cmake", "Reading package lists...\nUnable to locate package cmake\n", 100],
  ["sudo apt-get", "Setting up the made-up package\n", 0],
];
const commands: string[] = [];
const childProcess = require("node:child_process");
childProcess.spawn = (command: string) => {
  commands.push(command);
  const hit = shell.find(([start]) => command.startsWith(start));
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, kill: () => true });
  setImmediate(() => {
    child.stdout.end(hit ? hit[1] : "sh: 1: example: not found\n", () => {
      setImmediate(() => {
        child.emit("exit", hit ? hit[2] : 127, null);
        child.emit("close", hit ? hit[2] : 127, null);
      });
    });
  });
  return child;
};

/** Names the fake DNS knows: a public address, or a private one. */
const names: Record<string, string> = { "example.com": "93.184.215.14", "docs.example.com": "93.184.215.14", "home.example.com": "192.168.1.10", "blocked.example.com": "93.184.215.14" };
const dns = require("node:dns/promises");
dns.lookup = async (host: string) => {
  const address = names[host];
  if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
  return [{ address, family: 4 }];
};

const html = (body: string) => `<html><head><title>Example</title><style>p{}</style></head><body><nav>menu</nav>${body}<script>x()</script></body></html>`;
const article = `<main><h1>Example guide</h1>${"<p>A made-up sentence about the example library &amp; its use.</p>".repeat(10)}<aside>side bar</aside></main>`;
const pages: Record<string, [number, Record<string, string>, string]> = {
  "https://example.com/guide": [200, { "content-type": "text/html" }, html(article)],
  "https://example.com/long": [200, { "content-type": "text/plain" }, "0123456789\n".repeat(1000)],
  "https://example.com/data.bin": [200, { "content-type": "application/octet-stream" }, "made-up bytes\n"],
  "https://example.com/moved": [301, { location: "/guide" }, ""],
  "https://example.com/loop": [302, { location: "/loop" }, ""],
  "https://example.com/inside": [302, { location: "http://127.0.0.1:8080/" }, ""],
  "https://example.com/missing": [404, { "content-type": "text/html" }, html("<p>gone</p>")],
  "https://blocked.example.com/page": [451, { "content-type": "text/html" }, ""],
};
const reasons: Record<number, string> = { 200: "OK", 301: "Moved Permanently", 302: "Found", 404: "Not Found", 451: "Unavailable For Legal Reasons" };
const fakeRequest = (url: URL, options: any, answer: (res: any) => void) => {
  const req = new EventEmitter() as any;
  req.end = () => {
    options.lookup(url.hostname, { all: false }, (err: Error | null) => {
      if (err) return void req.emit("error", err);
      const [status, headers, body] = pages[url.href] ?? [404, {}, ""];
      const res = Object.assign(new PassThrough(), { statusCode: status, statusMessage: reasons[status] ?? "", headers, rawHeaders: Object.entries(headers).flat() });
      answer(res);
      res.end(body);
    });
  };
  return req;
};
require("node:http").request = fakeRequest;
require("node:https").request = fakeRequest;
syncBuiltinESMExports();

/** The search engines: only DuckDuckGo's plain page has results, and only while `searching`. */
let searching = true;
const asked: string[] = [];
const hit = (n: number, host: string) => `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`https://${host}/example-library-${n}`)}&amp;rut=1">Example library ${n}</a><a class="result__snippet" href="#">The <b>example library</b> setup, part ${n}.</a>`;
globalThis.fetch = (async (input: string | URL) => {
  const url = new URL(String(input));
  asked.push(url.hostname);
  if (!searching || url.hostname !== "html.duckduckgo.com") return new Response("", { status: 500 });
  return new Response([hit(1, "example.com"), hit(2, "docs.example.com"), hit(3, "other.test"), hit(1, "example.com")].join("\n"), { status: 200, headers: { "content-type": "text/html" } });
}) as typeof fetch;

const { CODE_TOOLS } = await import("../../../packages/agent/src/tools.js");
const { webFetchTool, webSearchTool, downloadFileTool } = await import("../../../packages/agent/src/system-tools.js");
const { sendFileTool, openInChatTool } = await import("../../../packages/agent/src/send-file.js");
const tools = new Map<string, AgentTool>([...CODE_TOOLS, webFetchTool, webSearchTool, downloadFileTool, sendFileTool, openInChatTool].map((t) => [t.spec.name, t]));

const root = await realpath(await mkdtemp(join(tmpdir(), "tool-results-")));
const ws = join(root, "ws");
const other = join(root, "other");
const empty = join(root, "empty");
await mkdir(join(ws, "src"), { recursive: true });
await mkdir(join(ws, "node_modules", "dep"), { recursive: true });
await mkdir(join(other, "notes"), { recursive: true });
await mkdir(empty, { recursive: true });
const put = (at: string, text: string | Buffer) => writeFile(at, text);
await put(join(ws, "readme.md"), "# Example\n\nA made-up project.\n");
await put(join(ws, "src", "app.ts"), "export function hello(name: string) {\n  return `hello ${name}`;\n}\n\nexport const twice = 1;\nexport const again = 1;\n");
await put(join(ws, "src", "long.txt"), Array.from({ length: 1500 }, (_, i) => `line ${i + 1}`).join("\n"));
await put(join(ws, "big.log"), "made-up log line\n".repeat(5000));
await put(join(ws, "data.bin"), Buffer.from([1, 0, 2, 0]));
await put(join(ws, "dot.png"), Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
await put(join(ws, "node_modules", "dep", "index.js"), "hello\n");
await put(join(other, "notes", "plan.md"), "hello from the granted folder\n");

const tidy = (text: string) =>
  text
    .replaceAll(ws, "<ws>")
    .replaceAll(other, "<other>")
    .replaceAll(empty, "<empty>")
    .replaceAll(root, "<root>")
    .replace(/<(?:ws|other|empty|root)>[^\s"',)]*/g, (p) => p.replaceAll("\\", "/"));
// Each string as it is, not the JSON text: there a Windows path has doubled backslashes and matches no folder.
const clean = (v: unknown): unknown => (v === undefined ? undefined : JSON.parse(JSON.stringify(v), (_key, x: unknown) => (typeof x === "string" ? tidy(x) : x)));

const cases: unknown[] = [];
let signal = new AbortController().signal;

interface Setup {
  /** Which folder is the chat's: the project (default) or an empty one. */
  folder?: "empty";
  granted?: boolean;
  web?: ToolContext["web"];
  tor?: [number, string, string] | "fails";
}

async function call(why: string, name: string, input: Record<string, unknown>, setup: Setup = {}): Promise<void> {
  const tool = tools.get(name);
  if (!tool) throw new Error(`no tool ${name}`);
  const changes: Array<[string, string | null]> = [];
  const progress: string[] = [];
  const ctx = {
    workspace: setup.folder === "empty" ? empty : ws,
    signal,
    ...(setup.granted ? { extraRoots: [other] } : {}),
    ...(setup.web ? { web: setup.web } : {}),
    ...(setup.tor
      ? {
          viaTor: async (url: string) => {
            if (setup.tor === "fails") throw new Error("made-up Tor failure");
            const [status, type, body] = setup.tor!;
            return { url, status, type, body };
          },
        }
      : {}),
    recordChange: (path: string, before: string | null) => changes.push([path, before]),
    progress: (t: string) => progress.push(t),
  } as unknown as ToolContext;
  commands.length = 0;
  asked.length = 0;
  const row: Record<string, unknown> = { why, tool: name, input, ...(Object.keys(setup).length ? { setup } : {}) };
  try {
    if (tool.preview) row.preview = await tool.preview(input, ctx);
    const r = (await tool.run(input, ctx)) as any;
    row.result = { ...r, ...(r.images ? { images: r.images.map((i: any) => ({ mimeType: i.mimeType, base64Length: i.data.length })) } : {}) };
  } catch (err) {
    row.error = (err as Error).message;
  }
  if (changes.length) row.changes = changes;
  if (progress.length) row.progress = progress;
  if (commands.length) row.commands = [...commands].sort();
  if (asked.length) row.asked = [...asked];
  cases.push(clean(row));
}

// Listing, reading and searching.
await call("the project's files", "list_files", {});
await call("a glob", "list_files", { glob: "src/**/*.ts" });
await call("nothing matches", "list_files", { glob: "**/*.rs" });
await call("a folder outside", "list_files", { path: "../other" });
await call("the granted folder", "list_files", { path: other }, { granted: true });
await call("an empty own folder with a granted one", "list_files", {}, { folder: "empty", granted: true });
await call("a file", "read_file", { path: "src/app.ts" });
await call("a part, widened to the least window", "read_file", { path: "src/long.txt", offset: 40, limit: 2 });
await call("a long file asked for whole", "read_file", { path: "src/long.txt" });
await call("past the end", "read_file", { path: "readme.md", offset: 99 });
await call("missing", "read_file", { path: "nope.txt" });
await call("a folder", "read_file", { path: "src" });
await call("binary", "read_file", { path: "data.bin" });
await call("outside", "read_file", { path: "../other/notes/plan.md" });
await call("by a path inside the granted folder", "read_file", { path: "notes/plan.md" }, { granted: true });
await call("no path", "read_file", {});
await call("matches", "search", { pattern: "hello" });
await call("in some files", "search", { pattern: "^export const", glob: "**/*.ts" });
await call("no match", "search", { pattern: "zebra" });
await call("too many to show", "search", { pattern: "line \\d", path: "src" });
await call("a bad expression", "search", { pattern: "(" });
await call("no match, a granted folder exists", "search", { pattern: "zebra" }, { granted: true });
await call("a picture", "view_image", { path: "[Attached: dot.png]" });
await call("not a picture", "view_image", { path: "readme.md" });
await call("no such picture", "view_image", { path: "none.png" });
await call("a document that is not there", "read_document", { path: "none.pdf" });
await call("a binary file through the document reader", "read_document", { path: "data.bin" });

// Writing and editing.
await call("a new file", "write_file", { path: "out/new.txt", content: "one\ntwo\n" });
await call("over a file", "write_file", { path: "readme.md", content: "# Example\n\nChanged.\n" });
await call("much less than a long file", "write_file", { path: "src/long.txt", content: "line 1\n" });
await call("a hidden-value placeholder", "write_file", { path: "env.txt", content: "KEY=[key hidden]\n" });
await call("outside", "write_file", { path: "../escape.txt", content: "x" });
await call("one place", "edit_file", { path: "src/app.ts", old_text: "return `hello ${name}`;", new_text: "return `hi ${name}`;" });
await call("twice in the file", "edit_file", { path: "src/app.ts", old_text: "= 1;", new_text: "= 2;" });
await call("every place", "edit_file", { path: "src/app.ts", old_text: "= 1;", new_text: "= 2;", replace_all: true });
await call("text not there", "edit_file", { path: "src/app.ts", old_text: "zebra", new_text: "x" });
await call("empty old text", "edit_file", { path: "src/app.ts", old_text: "", new_text: "x" });
await call("a missing file", "edit_file", { path: "nope.ts", old_text: "a", new_text: "b" });

// Commands and developer tools.
await call("colours removed", "run_command", { command: "echo example" });
await call("a failing build", "run_command", { command: "make example", output_filter: "normal" });
await call("unknown program", "run_command", { command: "example-program" });
await call("background without a host for it", "run_command", { command: "echo example", background: true });
await call("no command", "run_command", {});
await call("some tools", "check_tools", { names: ["python", "git", "cmake", "zebra"] });
await call("install", "install_tool", { name: "git" });
await call("install fails", "install_tool", { name: "cmake" });
await call("no such package", "install_tool", { name: "zebra" });

// Files into the chat.
await call("a card", "send_file", { path: "readme.md", caption: "  The   readme ", display: "attach" });
await call("outside", "send_file", { path: "../other/notes/plan.md" });
await call("missing", "send_file", { path: "nope.pdf" });
await call("a folder", "send_file", { path: "src" });
for (let i = 1; i <= 20; i++) await call(`card ${i + 1} of the turn`, "send_file", { path: "readme.md" });
signal = new AbortController().signal;
await call("open a file", "open_in_chat", { path: "readme.md" });
await call("open a page", "open_in_chat", { item: "#/docs/abc" });
await call("not an address", "open_in_chat", { item: "https://example.com" });
await call("both", "open_in_chat", { path: "readme.md", item: "#/docs/abc" });

// Web pages.
await call("an article", "web_fetch", { url: "https://example.com/guide" });
await call("a long text", "web_fetch", { url: "https://example.com/long" });
await call("a redirect", "web_fetch", { url: "https://example.com/moved" });
await call("too many redirects", "web_fetch", { url: "https://example.com/loop" });
await call("a redirect to this computer", "web_fetch", { url: "https://example.com/inside" });
await call("not found", "web_fetch", { url: "https://example.com/missing" });
await call("no such host", "web_fetch", { url: "https://nothing.test/" });
await call("another scheme", "web_fetch", { url: "file:///etc/example" });
await call("this computer", "web_fetch", { url: "http://localhost:3000/" });
await call("a name on the home network", "web_fetch", { url: "https://home.example.com/" });
await call("outside the chat's sites", "web_fetch", { url: "https://example.com/guide" }, { web: { only: ["docs.example.com"] } });
await call("a site the chat never reads", "web_fetch", { url: "https://example.com/guide" }, { web: { never: ["https://www.example.com/x"] } });
await call("blocked, no Tor", "web_fetch", { url: "https://blocked.example.com/page" });
await call("blocked, through Tor", "web_fetch", { url: "https://blocked.example.com/page" }, { tor: [200, "text/html", html(article)] });
await call("blocked, Tor gets an error", "web_fetch", { url: "https://blocked.example.com/page" }, { tor: [503, "text/html", ""] });
await call("blocked, Tor fails", "web_fetch", { url: "https://blocked.example.com/page" }, { tor: "fails" });
await call("onion off", "web_fetch", { url: "http://example.onion/" });
await call("onion without Tor", "web_fetch", { url: "http://example.onion/" }, { web: { onion: true } });
await call("onion", "web_fetch", { url: "http://example.onion/" }, { web: { onion: true }, tor: [200, "text/html", html("<p>hidden example</p>")] });

// Downloads.
await call("into the project", "download_file", { url: "https://example.com/data.bin", path: "downloads/data.bin" });
cases.push({ why: "what the download wrote", text: await readFile(join(ws, "downloads", "data.bin"), "utf8") });
await call("an error answer", "download_file", { url: "https://example.com/missing", path: "downloads/no.bin" });
await call("to outside", "download_file", { url: "https://example.com/data.bin", path: "../no.bin" });
await call("from this computer", "download_file", { url: "http://127.0.0.1/x", path: "x.bin" });

// Search.
await call("results", "web_search", { query: "example library setup" });
await call("only one site, quick", "web_search", { query: "example library setup", }, { web: { only: ["docs.example.com"], depth: "quick" } });
await call("never a site, deep, onion on", "web_search", { query: "example library setup" }, { web: { never: ["other.test"], depth: "deep", onion: true } });
await call("no query", "web_search", { query: "  " });
await call("a command, not a search", "web_search", { query: "create me a picture of an example" });
searching = false;
await call("every search engine fails", "web_search", { query: "zebra example" });
await call("every search engine fails, with sites set", "web_search", { query: "zebra example again" }, { web: { only: ["docs.example.com"] } });

writeGolden("tool-results", cases);
await rm(root, { recursive: true, force: true });
process.exit(0);
