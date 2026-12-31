/**
 * MC4.1 (docs/RUST_TASKS.md): a recording of the code page's terminal sessions, its file, SSH and editor routes, and
 * how the app starts kesherd (no `--allow-pty`, so `/v1/pty` stays off), as the TypeScript does it today. The terminal
 * library, every program start and the "does this program exist" checks are fakes, in a throwaway home folder: no
 * shell, editor, ssh or installer is ever started.
 *
 * Writes `terminals.jsonl`; `packages/core/src/terminals.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `kesherd` (the arguments and environment of the child, and the `/v1/pty` contract), `sessions` (the terminal
 * WebSocket with a terminal library and, when it cannot load, over pipes), `clis` (agent CLIs), `files` (read and save
 * for the editor), `ssh` (routes/ssh.ts), `ides` (routes/ide.ts and ide.ts). The `/v1/pty` endpoint itself is Rust
 * (`kesher-core/src/pty.rs`) and tested there.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/terminals.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - A pseudo-terminal: spawn (program, arguments, name, size, folder, environment), output, exit, write, resize, kill;
 *   or a child over pipes when there is none.
 * - Programs: `where`/`which`, `ssh`, `ssh-keygen`, `winget`, `vswhere`, an editor (started detached).
 * - Files: the conversation's folder, its environment actions, the home folder (`.ssh`), editors' settings and themes.
 * - The platform, `ComSpec`, `SHELL`, `PATH`, `APPDATA`, `LOCALAPPDATA`; kesherd's `agent-clis` answer.
 * - Whether a request is from this computer; the clock (the 400 ms before a named command is typed, editor caches).
 */
import { EventEmitter } from "node:events";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import websocket from "../../../packages/core/node_modules/@fastify/websocket/index.js";
import { kesherdArgs, kesherdEnv } from "../../../apps/desktop/src/kesherd-launch.js";
import { ideRoutes } from "../../../packages/core/src/routes/ide.js";
import { sshLogin, sshRoutes, sshfsPath } from "../../../packages/core/src/routes/ssh.js";
import { AGENT_CLIS, agentClisFromKesherd, agentEnv, terminalRoutes } from "../../../packages/core/src/routes/terminal.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { KESHERD_ENDPOINTS } from "../../../packages/shared/src/kesherd-rpc.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const require = createRequire(import.meta.url);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const root = await realpath(await mkdtemp(join(tmpdir(), "terminals-")));
const home = join(root, "home");
const slashes = (s: string) => s.replaceAll("\\", "/");

// A home of its own, and none of this computer's settings.
await mkdir(join(root, "tmp"), { recursive: true });
await mkdir(home, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_|KESHERD_|TERM$)/i.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(root, "appdata"), LOCALAPPDATA: join(root, "local"), TMPDIR: join(root, "tmp"), TEMP: join(root, "tmp"), TMP: join(root, "tmp") });
process.env.PATH = "/example/bin";

let platform: NodeJS.Platform = "linux";
Object.defineProperty(process, "platform", { get: () => platform, configurable: true });

// Every program start and existence check is a fake from here on.
const calls: unknown[] = [];
const present = new Set<string>();
let program: (cmd: string, args: string[]) => { code?: number; out?: string } = () => ({ code: 1 });
const fs = require("node:fs") as typeof import("node:fs");
const childProcess = require("node:child_process") as Record<string, unknown>;
const realExists = fs.existsSync;
fs.existsSync = ((p: string) => {
  const s = slashes(String(p));
  return s.startsWith(slashes(root)) || s.startsWith(slashes(repo)) ? realExists(p) : present.has(s);
}) as typeof fs.existsSync;

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin = { write: (d: string) => void calls.push({ stdin: d }) };
  kill() {
    calls.push("kill");
  }
  unref() {}
}
const children: FakeChild[] = [];
childProcess.spawn = (file: string, args: string[], opts: Obj = {}) => {
  const child = new FakeChild();
  children.push(child);
  if (file === "where" || file === "which") {
    calls.push({ spawn: file, args });
    const r = program(file, args);
    setImmediate(() => {
      if (r.out) child.stdout.emit("data", Buffer.from(r.out));
      child.emit("close", r.code ?? 0);
    });
  } else {
    calls.push({ spawn: file, args, ...(opts.cwd ? { cwd: opts.cwd } : {}), ...(opts.detached ? { detached: true, stdio: opts.stdio } : {}), windowsHide: opts.windowsHide });
  }
  return child;
};
childProcess.execFile = (file: string, args: string[], opts: Obj, done: (e: Error | null, out: string, err: string) => void) => {
  calls.push({ execFile: file, args, timeout: opts.timeout });
  const r = program(file, args);
  setImmediate(() => done(r.code ? Object.assign(new Error("made-up failure"), { code: r.code }) : null, r.out ?? "", ""));
};

// The terminal library.
const Module = require("node:module") as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = Module._load;
let ptyFails = false;
const terms: Array<{ data?: (d: string) => void; exit?: (e: { exitCode: number }) => void }> = [];
/** The environment a session got beyond this process's own. */
const extraEnv = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).filter(([k, v]) => process.env[k] !== v).map(([k, v]) => [k.toLowerCase() === "path" ? "PATH" : k, v]));
Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request !== "@lydell/node-pty") return load.call(this, request, ...rest);
  if (ptyFails) throw new Error("made-up: not built for this system");
  return {
    spawn: (file: string, args: string[], opts: Obj) => {
      const t: (typeof terms)[number] = {};
      terms.push(t);
      calls.push({ pty: file, args, name: opts.name, cols: opts.cols, rows: opts.rows, cwd: opts.cwd, env: extraEnv(opts.env as Record<string, string>) });
      return {
        onData: (cb: (d: string) => void) => void (t.data = cb),
        onExit: (cb: (e: { exitCode: number }) => void) => void (t.exit = cb),
        write: (d: string) => void calls.push({ write: d }),
        resize: (cols: number, rows: number) => void calls.push({ resize: [cols, rows] }),
        kill: () => void calls.push("kill"),
      };
    },
  };
};
syncBuiltinESMExports();

/** The temporary folder's path differs per machine. */
function clean(v: unknown): unknown {
  if (typeof v === "string") {
    // As it is in a string, and as it is inside JSON text.
    const forms = [root, slashes(root), JSON.stringify(root).slice(1, -1)];
    if (!forms.some((f) => v.includes(f))) return v;
    return slashes(forms.reduce((s, f) => s.replaceAll(f, "<tmp>"), v)).replace(/\/\//g, "/").replace(/kesher-vscode-themes-\w+/g, "kesher-vscode-themes-ID");
  }
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
  return v;
}

const until = async (cond: () => boolean) => {
  const end = performance.now() + 30_000;
  while (!cond()) {
    if (performance.now() > end) throw new Error("it did not happen");
    await new Promise((r) => setTimeout(r, 5));
  }
};

function kesherd(): Obj {
  const env = kesherdEnv({ PATH: "/example/bin", KESHERD_TOKEN: "old", kesherd_port: "1", KESHERD_URL: "x", KESHERD_DATA_DIR: "y", KESHERD_OTHER: "kept" }, "made-up-token", "/example/data");
  return { part: "kesherd", args: kesherdArgs(7421), env, envWithoutDataFolder: kesherdEnv({}, "made-up-token"), pty: KESHERD_ENDPOINTS.find((r) => r.path === "/v1/pty") };
}

const work = join(root, "project");
const library = {
  summary: (id: string) => (id === "none" ? undefined : { id }),
};
const conversations = {
  workspaceOf: async (c: { id: string }) => (c.id === "no-folder" ? undefined : c.id === "gone" ? join(root, "gone") : work),
  environmentOf: (c: { id: string }) => (c.id === "env" ? { env: { EXAMPLE_PORT: "5173" }, actions: [{ name: "Dev", command: "npm run dev" }, { name: "Tests", command: "npm test" }] } : undefined),
};
const services = { library, conversations, config: {}, paths: { root } } as unknown as KesherServices;

async function sessions(): Promise<Obj> {
  const steps: Obj[] = [];
  const open = async (why: string, id: string, run: string | undefined, more: { host?: string; act?: (ws: { send(d: string): void; close(): void }) => Promise<void> } = {}, routes = terminalRoutes) => {
    const app = Fastify();
    await app.register(websocket);
    await routes(app, services);
    await app.ready();
    const before = calls.length;
    const received: string[] = [];
    let closed = false;
    const started = children.length + terms.length;
    // injectWS sends the version as a number, which ws 8.23 refuses; a real client sends the text.
    app.server.prependOnceListener("upgrade", (req: { headers: Record<string, unknown> }) => void (req.headers["sec-websocket-version"] = "13"));
    const ws = await app.injectWS(`/api/conversations/${id}/terminal${run === undefined ? "" : `?run=${run}`}`, { headers: { host: more.host ?? "127.0.0.1:7999" } }, {
      onInit: (w: EventEmitter) => {
        w.on("message", (d: Buffer) => received.push(d.toString()));
        w.on("close", () => (closed = true));
      },
    });
    await until(() => closed || children.length + terms.length > started);
    if (!closed && run !== undefined && (AGENT_CLIS[run] || /^action:[01]$/.test(run))) await until(() => calls.slice(before).some((c) => !!(c as Obj).write || !!(c as Obj).stdin));
    await more.act?.(ws as never);
    if (!closed) ws.close();
    await until(() => closed);
    await new Promise((r) => setTimeout(r, 30));
    await app.close();
    steps.push({ why, platform, id, run: run ?? null, calls: calls.slice(before), received });
  };
  await mkdir(work, { recursive: true });
  process.env.SHELL = "/bin/example-sh";
  process.env.ComSpec = "C:\\Windows\\system32\\cmd.exe";
  await open("no such conversation", "none", undefined);
  await open("no folder", "no-folder", undefined);
  await open("the folder is gone", "gone", undefined);
  await open("a shell: input, size, output, junk", "chat", undefined, {
    act: async (ws) => {
      const t = terms.at(-1)!;
      const before = calls.length;
      ws.send(JSON.stringify({ type: "input", data: "ls\r" }));
      ws.send(JSON.stringify({ type: "resize", cols: 3, rows: 2 }));
      ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
      ws.send(JSON.stringify({ type: "resize", cols: 0, rows: 40 }));
      ws.send(JSON.stringify({ type: "input", data: 5 }));
      ws.send("not JSON");
      ws.send(JSON.stringify({ type: "input", data: "end" }));
      await until(() => calls.slice(before).some((c) => (c as Obj).write === "end"));
      t.data!("made-up output\r\n");
    },
  });
  await open("it exits", "chat", undefined, {
    act: async () => {
      terms.at(-1)!.exit!({ exitCode: 3 });
      await new Promise((r) => setTimeout(r, 30));
    },
  });
  await open("an environment action by number", "env", "action:1");
  await open("an action that is not there", "env", "action:7");
  await open("a command is never taken from the request", "chat", "rm%20-rf%20%2F");
  await open("Claude Code on KesherAI's own model", "env", "claude-local", { host: "127.0.0.1:7999" });
  await open("no port in the host", "chat", "claude-local", { host: "localhost" });
  await open("freebuff", "chat", "freebuff");
  platform = "win32";
  await open("Windows: PowerShell", "chat", undefined);
  await open("Windows: agy with its folder first on the path", "chat", "agy");
  process.env.ComSpec = "C:\\Example\\powershell.exe";
  await open("Windows: ComSpec is a PowerShell", "chat", undefined);
  // The terminal library cannot load: a second copy of the module, as it keeps the first answer.
  ptyFails = true;
  const pipes = ((await import("../../../packages/core/src/routes/terminal.js?pipes" as string)) as { terminalRoutes: typeof terminalRoutes }).terminalRoutes;
  const speak = async (ws: { send(d: string): void }) => {
    const c = children.at(-1)!;
    const before = calls.length;
    ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
    ws.send(JSON.stringify({ type: "input", data: "dir\r" }));
    await until(() => calls.length > before);
    c.stdout.emit("data", Buffer.from("made-up out"));
    c.stderr.emit("data", Buffer.from("made-up err"));
    c.emit("exit", null);
    await new Promise((r) => setTimeout(r, 30));
  };
  await open("pipes on Windows", "chat", undefined, { act: speak }, pipes);
  platform = "linux";
  await open("pipes elsewhere", "chat", undefined, { act: speak }, pipes);
  ptyFails = false;
  return { part: "sessions", commands: AGENT_CLIS, steps };
}

async function clis(): Promise<Obj> {
  const env: Obj[] = [];
  for (const p of ["win32", "linux"] as const) {
    platform = p;
    for (const run of ["agy", "agy-install", "claude-local", "freebuff"]) env.push({ platform, run, env: agentEnv(run, 7421, { Path: "C:\\Example" }) });
  }
  const answers = ['{"agy":true,"claude":false,"freebuff":true,"npm":true}', '{"agy":true}', "null", "not JSON", undefined];
  const kesherdSays = [];
  for (const a of answers) kesherdSays.push({ answer: a ?? null, read: (await agentClisFromKesherd(async (path) => (calls.push({ ask: path }), a))) ?? null });
  const routes: Obj[] = [];
  const app = Fastify();
  await app.register(websocket);
  await terminalRoutes(app, services);
  const get = async (why: string) => {
    const before = calls.length;
    const res = await app.inject({ method: "GET", url: "/api/agent-clis" });
    routes.push({ why, platform, calls: calls.slice(before), status: res.statusCode, reply: res.json() });
  };
  program = () => ({ code: 1 });
  await get("nothing on the path");
  program = (_c, args) => (args[0] === "claude" || args[0] === "npm" ? { out: `/example/bin/${args[0]}\n` } : { code: 1 });
  await get("Claude Code and npm");
  platform = "win32";
  await mkdir(join(root, "local", "agy", "bin"), { recursive: true });
  await writeFile(join(root, "local", "agy", "bin", "agy.exe"), "made-up");
  await get("agy only in its installer's folder");
  platform = "linux";
  await app.close();
  return { part: "clis", env, kesherdSays, routes };
}

async function files(): Promise<Obj> {
  await mkdir(join(work, "src"), { recursive: true });
  await writeFile(join(work, "src", "example.txt"), "made-up text\n");
  await writeFile(join(work, "binary.bin"), Buffer.from([1, 0, 2]));
  await writeFile(join(work, "big.txt"), "x".repeat(2 * 1024 ** 2 + 1));
  const app = Fastify({ bodyLimit: 4 * 1024 ** 2 });
  await app.register(websocket);
  await terminalRoutes(app, services);
  const steps: Obj[] = [];
  const send = async (why: string, method: "GET" | "PUT", id: string, path: string | undefined, text?: string) => {
    const res = await app.inject({ method, url: `/api/conversations/${id}/files/text${method === "GET" && path !== undefined ? `?path=${encodeURIComponent(path)}` : ""}`, ...(method === "PUT" ? { payload: { ...(path !== undefined ? { path } : {}), ...(text !== undefined ? { text } : {}) } } : {}) });
    const reply = res.json() as Obj;
    // The system's own words for a missing file or a folder differ between systems.
    if (res.statusCode === 400 && /^E[A-Z]+:/.test(String(reply.error))) reply.error = "<system error>";
    steps.push({ why, method, id, path: path ?? null, status: res.statusCode, reply });
  };
  await send("read", "GET", "chat", "src/example.txt");
  await send("no conversation", "GET", "none", "src/example.txt");
  await send("outside the folder", "GET", "chat", "../secret.txt");
  await send("not there", "GET", "chat", "src/none.txt");
  await send("binary", "GET", "chat", "binary.bin");
  await send("over 2 MB", "GET", "chat", "big.txt");
  await send("save a new file in a new folder", "PUT", "chat", "new/deeper/a.txt", "made-up");
  await send("read it back", "GET", "chat", "new/deeper/a.txt");
  await send("save without text", "PUT", "chat", "new/empty.txt");
  await send("save outside", "PUT", "chat", "../out.txt", "x");
  await send("save to no conversation", "PUT", "none", "a.txt", "x");
  await app.close();
  return { part: "files", steps };
}

async function ssh(): Promise<Obj> {
  const logins = ["dana@192.168.1.20", "a@b", "dana@box;rm", "box", "-x@box", "dana@-box", " me@host.example "].map((t) => ({ target: t, login: sshLogin(t) ?? null }));
  const ports = [0, 1, 22.4, 65535, 65536, -1].map((p) => ({ port: p, login: sshLogin("a@b", p) ?? null }));
  const paths = [["~/game", 22], ["/home/me/game/", 2222], ["", 22], ["~", 22], ["game dir", 22]].map(([f, p]) => ({ folder: f, port: p, path: sshfsPath("me@box", p as number, f as string) }));
  const app = Fastify();
  await sshRoutes(app, services);
  const steps: Obj[] = [];
  const send = async (why: string, method: "GET" | "POST", url: string, payload?: Obj, from?: "phone") => {
    const before = calls.length;
    const res = await app.inject({ method, url, remoteAddress: from ? "192.168.7.20" : "127.0.0.1", ...(payload ? { payload } : {}) });
    steps.push({ why, platform, method, url, ...(payload ? { body: payload } : {}), ...(from ? { from } : {}), calls: calls.slice(before), status: res.statusCode, reply: res.json() });
  };
  for (const [method, url] of [["GET", "/api/ssh"], ["POST", "/api/ssh/key"], ["POST", "/api/ssh/check"], ["POST", "/api/ssh/install"]] as const) await send("another device", method, url, method === "POST" ? {} : undefined, "phone");
  await send("nothing is set up", "GET", "/api/ssh");
  program = () => ({ code: 1, out: "made-up: no entropy\n" });
  await send("the key cannot be made", "POST", "/api/ssh/key", {});
  program = () => {
    fs.writeFileSync(join(home, ".ssh", "id_rsa"), "made-up private key");
    fs.writeFileSync(join(home, ".ssh", "id_rsa.pub"), "ssh-rsa MADEUP kesherai\n");
    return {};
  };
  await send("the key is made", "POST", "/api/ssh/key", {});
  await send("and never replaced", "POST", "/api/ssh/key", {});
  await send("ready", "GET", "/api/ssh");
  await send("a bad login", "POST", "/api/ssh/check", { target: "box" });
  const answers: Array<[string, { code?: number; out: string }]> = [
    ["it works", { out: "kesher-ok\n" }],
    ["the key is refused", { code: 255, out: "me@box: Permission denied (publickey).\n" }],
    ["not reachable", { code: 255, out: "ssh: connect to host box port 22: Connection timed out\n" }],
    ["the host key changed", { code: 255, out: "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.\n" }],
    ["something else", { code: 1, out: "line one\nline two\nline three\n" }],
  ];
  for (const [why, a] of answers) {
    program = () => a;
    await send(why, "POST", "/api/ssh/check", { target: "me@box", port: 2222 });
  }
  await send("install outside Windows", "POST", "/api/ssh/install", {});
  platform = "win32";
  program = () => ({ code: 1, out: "Found an existing package already installed.\n" });
  present.add("C:/Program Files/SSHFS-Win/bin/sshfs.exe");
  await send("already installed", "POST", "/api/ssh/install", {});
  program = (_c, args) => (args.includes("SSHFS-Win.SSHFS-Win") ? { code: 2, out: "downloading\nmade-up installer error\n" } : {});
  await send("the second package fails", "POST", "/api/ssh/install", {});
  present.clear();
  platform = "linux";
  await send("a path", "POST", "/api/ssh/path", { target: "me@box", folder: "~/game" }, "phone");
  await send("a path with backslashes", "POST", "/api/ssh/path", { target: "me@box", folder: "a\\b" });
  await send("a path that climbs", "POST", "/api/ssh/path", { target: "me@box", folder: "/a/../b" });
  await send("a path without a login", "POST", "/api/ssh/path", { folder: "/a" });
  await app.close();
  return { part: "ssh", logins, ports, paths, steps };
}

async function ides(): Promise<Obj> {
  const steps: Obj[] = [];
  const app = async () => {
    const a = Fastify();
    await ideRoutes(a);
    return a;
  };
  const send = async (a: Awaited<ReturnType<typeof app>>, why: string, method: "GET" | "POST", url: string, payload?: Obj) => {
    const before = calls.length;
    const res = await a.inject({ method, url, ...(payload ? { payload } : {}) });
    steps.push({ why, platform, method, url, ...(payload ? { body: payload } : {}), calls: calls.slice(before), status: res.statusCode, reply: res.json() });
  };
  program = () => ({ code: 1 });
  const none = await app();
  await send(none, "no editor", "GET", "/api/ides");
  await send(none, "no look", "GET", "/api/ides/look?id=vscode");
  await send(none, "nothing to open in", "POST", "/api/ides/open", { id: "vscode", file: "/example" });

  const user = join(home, ".config", "Code", "User");
  const theme = join(home, ".vscode", "extensions", "example.theme");
  const rider = join(home, ".local", "share", "JetBrains", "Toolbox", "apps", "rider");
  const riderConfig = join(home, ".config", "JetBrains", "Rider2026.1");
  await mkdir(user, { recursive: true });
  await mkdir(join(theme, "themes"), { recursive: true });
  await mkdir(join(rider, "bin"), { recursive: true });
  await writeFile(join(rider, "bin", "rider.sh"), "made-up");
  await mkdir(join(riderConfig, "options"), { recursive: true });
  await mkdir(join(riderConfig, "colors"), { recursive: true });
  await writeFile(join(user, "settings.json"), '{\n  // a comment\n  "workbench.colorTheme": "Example Night",\n  "editor.fontFamily": "Example Mono",\n  "editor.fontSize": 15,\n  "editor.fontLigatures": true,\n  "editor.tabSize": 2,\n  "editor.minimap.enabled": false,\n}\n');
  await writeFile(join(theme, "package.json"), JSON.stringify({ contributes: { themes: [{ label: "Example Night", uiTheme: "vs-dark", path: "./themes/night.json" }] } }));
  await writeFile(join(theme, "themes", "base.json"), JSON.stringify({ colors: { "editor.background": "#101010" }, tokenColors: [{ scope: "comment, string", settings: { foreground: "#aabbcc" } }] }));
  await writeFile(join(theme, "themes", "night.json"), JSON.stringify({ include: "./base.json", colors: { "editor.foreground": "#eeeeee", "editorCursor.foreground": "red" }, tokenColors: [{ scope: ["keyword.control", "entity.name.class", "nothing.known"], settings: { foreground: "#112233", fontStyle: "italic bold" } }, { scope: "constant.numeric", settings: { fontStyle: "<bad>" } }] }));
  await writeFile(join(riderConfig, "options", "colors.scheme.xml"), '<global_color_scheme name="_@user_../../Mine" />');
  await writeFile(join(riderConfig, "options", "editor-font.xml"), '<option name="FONT_FAMILY" value="Example Mono"/><option name="FONT_SIZE" value="14"/>');
  await writeFile(join(riderConfig, "colors", "Mine.icls"), '<option name="TEXT"><value><option name="BACKGROUND" value="202020"/></value></option>\n<option name="DEFAULT_KEYWORD"><value><option name="FOREGROUND" value="ff0000"/></value></option>');
  for (const p of ["/usr/bin/code", "/usr/bin/cursor"]) present.add(p);
  const some = await app();
  await send(some, "editors", "GET", "/api/ides");
  await send(some, "a VS Code theme with its parent", "GET", "/api/ides/look?id=vscode");
  await send(some, "kept for a minute", "GET", "/api/ides/look?id=vscode");
  await send(some, "an editor with no settings: the default theme", "GET", "/api/ides/look?id=cursor");
  await send(some, "Rider with its own scheme", "GET", "/api/ides/look?id=rider");
  await send(some, "not on this computer", "GET", "/api/ides/look?id=visualstudio");
  const file = join(work, "src", "example.txt");
  await send(some, "open at a line", "POST", "/api/ides/open", { id: "vscode", file, line: 12 });
  await send(some, "open in Rider", "POST", "/api/ides/open", { id: "rider", file, line: -4 });
  await send(some, "a switch is no file", "POST", "/api/ides/open", { id: "vscode", file: "--example" });
  await send(some, "a relative path", "POST", "/api/ides/open", { id: "vscode", file: "src/example.txt" });
  await send(some, "a folder", "POST", "/api/ides/open", { id: "vscode", file: work });
  await send(some, "no line", "POST", "/api/ides/open", { id: "cursor", file });
  for (const a of [none, some]) await a.close();
  return { part: "ides", steps };
}

const lines = [kesherd(), await sessions(), await clis(), await files(), await ssh(), await ides()];
writeGolden("terminals", lines.map((l) => clean(l)));
await rm(root, { recursive: true, force: true });
process.exit(0);
