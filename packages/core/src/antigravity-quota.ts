/**
 * Antigravity's model quota, read on this PC from Antigravity's own local language server (read-only), the way the
 * open-source "Antigravity quota" watchers do (research r-20261126-09): find the `language_server` process, take its
 * CSRF token from its command line, find the ports it listens on, and ask `GetUserStatus`. Each model in the answer
 * has `quotaInfo { remainingFraction, resetTime }`.
 *
 * Newer builds (the 2.39 "Antigravity" hub app, the "Antigravity IDE" with its `agy` CLI) no longer put the token on
 * the command line: the language server gets it from its host over stdin. They write it instead to
 * `~/.gemini/<app_data_dir>/daemon/hub_<port>.json` (`{ pid, httpsPort, httpPort, lsVersion, csrfToken }`, one file per
 * start; old ones stay behind). Those files are the second path: a file counts only while its `pid` still listens on
 * the port it names, so a stale file's token is never sent anywhere.
 *
 * Nothing leaves the PC: the requests go to 127.0.0.1 only. When anything is missing (Antigravity closed, a new
 * version with another shape) the reading is `undefined` and the inbox keeps its old guess from error texts.
 */
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import type { AntigravityQuota, AntigravityModelQuota } from "@kesher/shared";

/** Runs a program and returns what it printed (empty on any failure). */
export type RunText = (file: string, args: string[]) => Promise<string>;

/** Sends one POST to 127.0.0.1 and returns the body, or undefined. */
export type PostLocal = (port: number, path: string, body: string, headers: Record<string, string>, tls: boolean) => Promise<string | undefined>;

const runText: RunText = (file, args) =>
  new Promise((res) => {
    execFile(file, args, { windowsHide: true, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => res(String(out ?? "")));
  });

/** Reads the language servers' daemon files (raw JSON texts, newest first; empty when there are none). */
export type ReadDaemonFiles = () => Promise<string[]>;

/** The Antigravity data folders under `~/.gemini` whose `daemon` folder may hold `hub_<port>.json` files. */
const DATA_DIRS = ["antigravity", "antigravity-cli", "antigravity-ide"];

/**
 * Reads the `hub_<port>.json` files Antigravity's language servers write, newest first.
 *
 * @param home - The home folder (tests pass a temporary one).
 * @param max - How many files to read at most (old starts leave theirs behind).
 * @returns The files' texts (each capped at 4 KB; anything bigger is not one of them).
 */
export async function readDaemonFiles(home: string = homedir(), max = 12): Promise<string[]> {
  const found: { path: string; at: number }[] = [];
  for (const d of DATA_DIRS) {
    const dir = join(home, ".gemini", d, "daemon");
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const n of names) {
      if (!/^hub_\d+\.json$/.test(n)) continue;
      const st = await stat(join(dir, n)).catch(() => undefined);
      if (st?.isFile() && st.size <= 4096) found.push({ path: join(dir, n), at: st.mtimeMs });
    }
  }
  found.sort((a, b) => b.at - a.at);
  const out: string[] = [];
  for (const f of found.slice(0, max)) {
    const t = await readFile(f.path, "utf8").catch(() => undefined);
    if (t) out.push(t);
  }
  return out;
}

/** One language server as its daemon file names it. */
export interface DaemonServer {
  pid: number;
  csrf: string;
  httpsPort?: number;
  httpPort?: number;
}

/**
 * One daemon file's language server.
 *
 * @param text - The file's JSON.
 * @returns The server, or undefined when the file is not one (no pid, token or port).
 */
export function parseDaemon(text: string): DaemonServer | undefined {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const port = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 65536 ? v : undefined);
    const pid = typeof j.pid === "number" && j.pid > 0 ? j.pid : undefined;
    const csrf = typeof j.csrfToken === "string" && /^[\w-]{8,200}$/.test(j.csrfToken) ? j.csrfToken : undefined;
    const httpsPort = port(j.httpsPort);
    const httpPort = port(j.httpPort);
    if (!pid || !csrf || (!httpsPort && !httpPort)) return undefined;
    return { pid, csrf, ...(httpsPort ? { httpsPort } : {}), ...(httpPort ? { httpPort } : {}) };
  } catch {
    return undefined;
  }
}

/** The longest answer read from the language server. */
const MAX_BODY = 1024 * 1024;

const postLocal: PostLocal = (port, path, body, headers, tls) =>
  new Promise((res) => {
    const opts = { host: "127.0.0.1", port, path, method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, timeout: 5000 };
    // The language server's certificate is its own (self-signed); the host is fixed to 127.0.0.1, so nothing else is trusted.
    const req = tls ? httpsRequest({ ...opts, rejectUnauthorized: false }) : httpRequest(opts);
    req.on("response", (r) => {
      let s = "";
      r.setEncoding("utf8");
      // A status answer is a few KB: anything past MAX_BODY is not one (and must not fill memory).
      r.on("data", (c: string) => {
        s += c;
        if (s.length > MAX_BODY) {
          req.destroy();
          res(undefined);
        }
      });
      r.on("end", () => res(r.statusCode && r.statusCode < 300 ? s : undefined));
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => res(undefined));
    req.end(body);
  });

/** One running language server: its process id, CSRF token, and the port its command line names (if any). */
export interface LangServer {
  pid: number;
  csrf: string;
  port?: number;
}

/**
 * The Antigravity language servers in a process list.
 *
 * @param lines - `pid<TAB or space>command line` per line.
 * @returns Those that are Antigravity's (`language_server…` with `--csrf_token`).
 */
export function parseServers(lines: string): LangServer[] {
  const out: LangServer[] = [];
  for (const line of lines.split(/\r?\n/)) {
    const m = /^\s*(\d+)[\s,]+(.*)$/.exec(line);
    // Newer Antigravity builds may run the server inside another program (26.11: only "ide.exe" was there): any of
    // Antigravity's processes with a CSRF token on its command line is asked.
    if (!m || !/antigravity|[\\/]agy[\\/]/i.test(m[2]!)) continue;
    const csrf = /--csrf_token[= ]"?([\w-]+)/.exec(m[2]!)?.[1];
    if (!csrf) continue;
    const port = Number(/--extension_server_port[= ]"?(\d+)/.exec(m[2]!)?.[1]) || undefined;
    out.push({ pid: Number(m[1]), csrf, ...(port ? { port } : {}) });
  }
  return out;
}

/**
 * The TCP ports a process listens on, from `netstat -ano` (Windows) or `lsof -nP -iTCP -sTCP:LISTEN` (macOS, Linux).
 *
 * @param text - The tool's output.
 * @param pid - The process.
 * @returns The ports.
 */
export function listeningPorts(text: string, pid: number): number[] {
  const ports = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const win = /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
    if (win && Number(win[2]) === pid) ports.add(Number(win[1]));
    const lsof = /^\S+\s+(\d+)\s.*TCP\s+(?:127\.0\.0\.1|\*|\[::1\]|localhost):(\d+)\s+\(LISTEN\)/.exec(line);
    if (lsof && Number(lsof[1]) === pid) ports.add(Number(lsof[2]));
  }
  return [...ports];
}

/**
 * The models' quota in a `GetUserStatus` answer, wherever it sits (the shape moved between versions): every object
 * with a `quotaInfo` and a label or model name.
 *
 * @param json - The parsed answer.
 * @param now - The time (ms), for `at`.
 * @returns The reading, or undefined when no model has quota info.
 */
export function readQuota(json: unknown, now: number): AntigravityQuota | undefined {
  const models: AntigravityModelQuota[] = [];
  const seen = new Set<string>();
  const walk = (x: unknown, depth: number): void => {
    if (!x || typeof x !== "object" || depth > 12) return;
    if (Array.isArray(x)) return x.forEach((y) => walk(y, depth + 1));
    const o = x as Record<string, unknown>;
    const q = o.quotaInfo as { remainingFraction?: unknown; resetTime?: unknown } | undefined;
    const name = typeof o.label === "string" ? o.label : typeof o.modelName === "string" ? o.modelName : typeof o.model === "string" ? o.model : undefined;
    if (q && typeof q === "object" && name && !seen.has(name) && models.length < 40) {
      seen.add(name);
      // An exhausted model has no `remainingFraction` in the answer (proto3 drops a zero).
      const left = typeof q.remainingFraction === "number" ? Math.max(0, Math.min(1, q.remainingFraction)) : 0;
      const reset = typeof q.resetTime === "string" ? Date.parse(q.resetTime) : NaN;
      models.push({ name: name.slice(0, 80), left, ...(Number.isFinite(reset) ? { resetAt: reset } : {}) });
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(json, 0);
  return models.length ? { at: now, models } : undefined;
}

const PATH = "/exa.language_server_pb.LanguageServerService/GetUserStatus";
const BODY = JSON.stringify({ metadata: { ideName: "antigravity", extensionName: "antigravity", locale: "en" } });

/**
 * Reads Antigravity's quota now. First the old path (a language server with `--csrf_token` on its command line), then
 * the daemon files (`~/.gemini/<app>/daemon/hub_<port>.json`) of the 2.39 app and the IDE's `agy`. A token goes only to
 * ports its own process listens on.
 *
 * @param o.platform - `process.platform` (tests pass another).
 * @param o.run - Runs a program (tests pass a fake).
 * @param o.post - Sends the local request (tests pass a fake).
 * @param o.daemon - Reads the daemon files (tests pass a fake).
 * @param o.now - The time.
 * @param o.why - Told, when there is no reading, which paths were tried and why each gave none.
 * @returns The reading, or undefined (Antigravity is not running, or its answer has no quota).
 */
export async function readAntigravityQuota(o: { platform?: NodeJS.Platform; run?: RunText; post?: PostLocal; daemon?: ReadDaemonFiles; now?: number; why?: (step: string) => void } = {}): Promise<AntigravityQuota | undefined> {
  const why = o.why ?? (() => undefined);
  const platform = o.platform ?? process.platform;
  const run = o.run ?? runText;
  const post = o.post ?? postLocal;
  const now = o.now ?? Date.now();
  const list =
    platform === "win32"
      ? await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process -Filter \"Name like '%language_server%' or Name like '%antigravity%' or Name = 'ide.exe' or CommandLine like '%csrf_token%'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"])
      : // `-x` without `-a`: this user's own processes only (another account's fake "language_server" is never asked).
        await run("ps", ["-x", "-o", "pid=,command="]);
  const servers = parseServers(list);
  const files = (await (o.daemon ?? (() => readDaemonFiles()))().catch(() => [] as string[])).map(parseDaemon).filter((d): d is DaemonServer => !!d);
  // What the first path saw: only the programs' names (never their paths or arguments), so the page can say what was there.
  const names = [...new Set([...list.matchAll(/([\w.-]+\.exe|language_server[\w.-]*)/gi)].map((m) => m[1]!.toLowerCase()))].slice(0, 8);
  const cmdNote = servers.length
    ? `command line: ${servers.length} server(s) with a token`
    : /language_server/i.test(list)
      ? `command line: a language server runs, but without a token there (${names.join(", ")})`
      : names.length
        ? `command line: no language server among Antigravity's programs (${names.join(", ")})`
        : list.trim()
          ? "command line: Antigravity's language server is not running"
          : "command line: the process list came back empty";
  const tail = "; Antigravity's tasks may still run, only the quota is unknown";
  if (!servers.length && !files.length) {
    why(`${cmdNote}; daemon files: none in ~/.gemini/antigravity*/daemon${tail}`);
    return undefined;
  }
  const net = platform === "win32" ? await run("netstat", ["-ano", "-p", "TCP"]) : await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"]);
  const asked: string[] = [];
  /** Asks one port; the reading, or undefined (with a note in `asked`). */
  const ask = async (port: number, tls: boolean, csrf: string): Promise<AntigravityQuota | undefined> => {
    const text = await post(port, PATH, BODY, { "content-type": "application/json", "connect-protocol-version": "1", "x-codeium-csrf-token": csrf }, tls);
    if (!text) {
      asked.push(`${port}${tls ? " https" : " http"}: no answer`);
      return undefined;
    }
    try {
      const q = readQuota(JSON.parse(text), now);
      if (!q) asked.push(`${port}: answered, but no quota in it (keys: ${Object.keys(JSON.parse(text) as object).slice(0, 6).join(", ")})`);
      return q;
    } catch {
      asked.push(`${port}: not JSON`);
      return undefined;
    }
  };
  for (const s of servers) {
    // Only ports the server's own process listens on: the command line's `--extension_server_port` belongs to another
    // process (or to whoever bound it), and the request carries the language server's CSRF token.
    const ports = listeningPorts(net, s.pid);
    if (!ports.length) asked.push(`process ${s.pid}: no listening port found`);
    for (const port of ports) {
      for (const tls of [true, false]) {
        const q = await ask(port, tls, s.csrf);
        if (q) return q;
      }
    }
  }
  let live = 0;
  const tried = new Set<string>();
  for (const d of files) {
    // A file counts only while its process still listens on the port it names (old starts leave stale files behind).
    const ports = new Set(listeningPorts(net, d.pid));
    const pairs = ([[d.httpsPort, true], [d.httpPort, false]] as const).filter((p): p is readonly [number, boolean] => !!p[0] && ports.has(p[0]));
    if (!pairs.length) continue;
    live++;
    for (const [port, tls] of pairs) {
      if (tried.has(`${port}`)) continue;
      tried.add(`${port}`);
      const q = await ask(port, tls, d.csrf);
      if (q) return q;
    }
  }
  const fileNote = files.length ? `daemon files: ${files.length} found, ${live} of a running server` : "daemon files: none";
  why(`${cmdNote}; ${fileNote}${asked.length ? `; ${asked.join("; ")}` : ""}`.slice(0, 400) + tail);
  return undefined;
}

/**
 * When Antigravity can run again: undefined while any model has quota left; else the earliest reset among the
 * models (or undefined when none says).
 *
 * @param q - The reading.
 * @returns The time (ms), or undefined.
 */
export function quotaBackAt(q: AntigravityQuota): number | undefined {
  if (q.models.some((m) => m.left > 0)) return undefined;
  const r = q.models.map((m) => m.resetAt).filter((x): x is number => x !== undefined);
  return r.length ? Math.min(...r) : undefined;
}
