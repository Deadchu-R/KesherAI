import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listeningPorts, parseDaemon, parseServers, quotaBackAt, readAntigravityQuota, readDaemonFiles, readQuota } from "./antigravity-quota.js";

const none = async (): Promise<string[]> => [];

const CMD = `4242 C:\\Apps\\Antigravity\\resources\\app\\extensions\\antigravity\\bin\\language_server_windows_x64.exe --enable_lsp --csrf_token 1a2b-3c --extension_server_port 51000
77 C:\\Other\\language_server_windows_x64.exe --csrf_token zzz
9 node something`;

test("the Antigravity language server is found with its token; another program's is not", () => {
  assert.deepEqual(parseServers(CMD), [{ pid: 4242, csrf: "1a2b-3c", port: 51000 }]);
});

test("listening ports come from netstat (Windows) and lsof (macOS, Linux)", () => {
  const net = "  TCP    127.0.0.1:51001        0.0.0.0:0              LISTENING       4242\n  TCP    0.0.0.0:445    0.0.0.0:0    LISTENING    4";
  assert.deepEqual(listeningPorts(net, 4242), [51001]);
  const lsof = "language_ 4242 roee 12u IPv4 0x1 0t0 TCP 127.0.0.1:51002 (LISTEN)";
  assert.deepEqual(listeningPorts(lsof, 4242), [51002]);
});

test("each model's quota is read wherever it sits; a used-up model has no fraction", () => {
  const json = { userStatus: { cascadeModelConfigData: { clientModelConfigs: [
    { label: "Claude Opus 4.6 (Thinking)", quotaInfo: { resetTime: "2026-11-26T21:00:00Z" } },
    { label: "Gemini 3.1 Pro", quotaInfo: { remainingFraction: 0.4, resetTime: "2026-11-26T20:00:00Z" } },
  ] } } };
  const q = readQuota(json, 1)!;
  assert.deepEqual(q.models.map((m) => [m.name, m.left]), [["Claude Opus 4.6 (Thinking)", 0], ["Gemini 3.1 Pro", 0.4]]);
  assert.equal(quotaBackAt(q), undefined, "one model still has quota");
  assert.equal(quotaBackAt({ at: 1, models: [q.models[0]!] }), Date.parse("2026-11-26T21:00:00Z"));
  assert.equal(readQuota({ nothing: true }, 1), undefined);
});

test("the reading asks the language server on 127.0.0.1 with its token, and is undefined when Antigravity is closed", async () => {
  const asked: string[] = [];
  const run = async (file: string) => (file === "powershell.exe" ? CMD : "  TCP    127.0.0.1:51001  0.0.0.0:0  LISTENING  4242");
  const post = async (port: number, path: string, _b: string, h: Record<string, string>, tls: boolean) => {
    asked.push(`${port} ${tls} ${h["x-codeium-csrf-token"]}`);
    return port === 51001 && tls && path.endsWith("/GetUserStatus") ? JSON.stringify({ x: [{ label: "M", quotaInfo: { remainingFraction: 1 } }] }) : undefined;
  };
  const q = await readAntigravityQuota({ platform: "win32", run, post, daemon: none, now: 5 });
  assert.deepEqual(q, { at: 5, models: [{ name: "M", left: 1 }] });
  assert.equal(asked[0], "51001 true 1a2b-3c");
  assert.equal(await readAntigravityQuota({ platform: "linux", run: async () => "", post, daemon: none, now: 5 }), undefined);
});

test("the CSRF token goes only to ports the language server itself listens on, and only this user's processes are listed", async () => {
  const asked: number[] = [];
  const files: string[][] = [];
  // The command line names port 51000, but another process listens there; the server's own port is 51001.
  const run = async (file: string, args: string[]) => (files.push([file, ...args]), file === "ps" ? CMD.replace(/^\d+ C:\S+/, "4242 /opt/antigravity/language_server_linux") : "node 999 me 20u IPv4 0t0 TCP 127.0.0.1:51000 (LISTEN)\nlanguage_ 4242 me 21u IPv4 0t0 TCP 127.0.0.1:51001 (LISTEN)");
  const post = async (port: number) => (asked.push(port), undefined);
  assert.equal(await readAntigravityQuota({ platform: "linux", run, post, daemon: none, now: 5 }), undefined);
  assert.deepEqual([...new Set(asked)], [51001]);
  assert.deepEqual(files[0], ["ps", "-x", "-o", "pid=,command="]);
});

test("model names and counts in the answer are capped", () => {
  const q = readQuota({ m: Array.from({ length: 100 }, (_, i) => ({ label: `${"x".repeat(200)}${i}`, quotaInfo: { remainingFraction: 0.5 } })) }, 1);
  assert.equal(q?.models.length, 40);
  assert.ok(q!.models.every((m) => m.name.length <= 80));
});

// The 2.39 hub app and the IDE's agy (12.12): no --csrf_token on any command line; the token is in a daemon file.
const HUB = `13900 C:\\Users\\me\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe --standalone --override_ide_name antigravity --subclient_type hub --https_server_port 0 --read_host_bridge_token_from_stdin
11432 C:\\Users\\me\\.gemini\\bin\\agy.exe --hub --hub-port=62528 --app_data_dir=antigravity`;
const NET = "  TCP    127.0.0.1:56690  0.0.0.0:0  LISTENING  13900\n  TCP    127.0.0.1:56691  0.0.0.0:0  LISTENING  13900";
const FILE = (pid: number, https: number, http: number, tok: string) => JSON.stringify({ pid, httpsPort: https, httpPort: http, lsVersion: "2.39.0", csrfToken: tok });

test("a daemon file gives the server's pid, ports and token; anything else is not one", () => {
  assert.deepEqual(parseDaemon(FILE(13900, 56690, 56691, "aaaa-bbbb-cccc")), { pid: 13900, csrf: "aaaa-bbbb-cccc", httpsPort: 56690, httpPort: 56691 });
  assert.equal(parseDaemon("{}"), undefined);
  assert.equal(parseDaemon("not json"), undefined);
  assert.equal(parseDaemon(JSON.stringify({ pid: 1, httpPort: 5, csrfToken: "x y" })), undefined, "a token with spaces is not one");
});

test("without a token on the command line, the daemon file of a running server is used; a stale file's token is never sent", async () => {
  const sent: string[] = [];
  const run = async (file: string) => (file === "powershell.exe" ? HUB : NET);
  const post = async (port: number, _p: string, _b: string, h: Record<string, string>, tls: boolean) => {
    sent.push(`${port} ${tls} ${h["x-codeium-csrf-token"]}`);
    return port === 56690 && tls ? JSON.stringify({ userStatus: { m: [{ label: "Gemini 3.1 Pro", quotaInfo: { remainingFraction: 0.5 } }] } }) : undefined;
  };
  // The stale file (pid 9028) comes first and names a port no process listens on.
  const daemon = async () => [FILE(9028, 51992, 51990, "stale-token-1"), FILE(13900, 56690, 56691, "live-token-22")];
  const q = await readAntigravityQuota({ platform: "win32", run, post, daemon, now: 7 });
  assert.deepEqual(q, { at: 7, models: [{ name: "Gemini 3.1 Pro", left: 0.5 }] });
  assert.deepEqual(sent, ["56690 true live-token-22"]);
});

test("a daemon file whose pid does not own the port is not asked (another process bound it)", async () => {
  const sent: number[] = [];
  const run = async (file: string) => (file === "powershell.exe" ? HUB : "  TCP    127.0.0.1:56690  0.0.0.0:0  LISTENING  555");
  let why = "";
  const q = await readAntigravityQuota({ platform: "win32", run, post: async (p) => (sent.push(p), undefined), daemon: async () => [FILE(13900, 56690, 56691, "live-token-22")], now: 7, why: (w) => (why = w) });
  assert.equal(q, undefined);
  assert.deepEqual(sent, []);
  assert.match(why, /command line: a language server runs, but without a token there/);
  assert.match(why, /daemon files: 1 found, 0 of a running server/);
  assert.match(why, /tasks may still run/);
  assert.doesNotMatch(why, /live-token/, "the token is never in the text");
});

test("with neither path, the text says both were tried", async () => {
  let why = "";
  await readAntigravityQuota({ platform: "win32", run: async (f) => (f === "powershell.exe" ? HUB : ""), post: async () => undefined, daemon: none, now: 1, why: (w) => (why = w) });
  assert.match(why, /command line: .*; daemon files: none/);
});

test("daemon files are read from ~/.gemini/antigravity*/daemon, newest first, and only hub_<port>.json", async () => {
  const home = await mkdtemp(join(tmpdir(), "agq-"));
  try {
    const a = join(home, ".gemini", "antigravity", "daemon");
    const c = join(home, ".gemini", "antigravity-cli", "daemon");
    await mkdir(a, { recursive: true });
    await mkdir(c, { recursive: true });
    await writeFile(join(a, "hub_1.json"), "old");
    await writeFile(join(c, "hub_2.json"), "new");
    await writeFile(join(a, "other.json"), "no");
    await writeFile(join(a, "hub_3.json"), "x".repeat(5000));
    await utimes(join(a, "hub_1.json"), new Date(1000), new Date(1000));
    assert.deepEqual(await readDaemonFiles(home), ["new", "old"]);
    assert.deepEqual(await readDaemonFiles(join(home, "nobody")), []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
