/**
 * Identity cases for the Rust port `claude_settings_hooks` (apps/kesherd/crates/kesher-core). Made-up data only; the
 * temporary folders never reach the fixture.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { PluginError } from "./claude-plugin-store.js";
import { importSettingsHooks, maskSecrets, scanSettingsHooks, SETTINGS_HOOKS_PLUGIN, type SettingsHooksDeps } from "./claude-settings-hooks.js";

interface Saved {
  used: boolean;
  event: string;
  matcher?: string;
  command: string;
  type?: "prompt";
  timeoutMs: number;
}
type SavedPlugin = { name: string; hooks: Saved[] };

const COMMANDS = [
  "",
  "node check.js",
  "run --api_key=abc123 now",
  "run --API-KEY = 'abc123' now",
  "run accesskey:\"abc 123\"",
  "curl -H 'Authorization: Bearer abcdefghijklmnop12345'",
  "Bearer abcdefghijk",
  "bearer abcdefghijklmnop12345",
  "xBearer abcdefghijklmnop12345",
  "Bearer\u00a0\u3000abcdefghijklmnop12345",
  "Bearer\u0085abcdefghijklmnop12345",
  "echo ghp_abcdefghijklmnop1234",
  "echo sk-abcdefghijkl AKIAABCDEFGHIJKL xoxb-123456789012 AIzaSyABCDEFGHIJKLM",
  "echo SK-abcdefghijklmnop",
  "git clone https://user:pw1234@host/x",
  "git clone https://averylongusername:pw1234@host/x",
  "git clone https://משתמש:סיסמה@host/x",
  "git clone https://host:80/x@y",
  "TOKEN=$TOKEN ./go.sh",
  "TOKEN=${TOKEN} PASSWORD=\"%PASS%\" secret: '$S' ./go.sh",
  "TOKEN=$TOKEN-tail ./go.sh",
  "TOKEN=$סוד ./go.sh",
  "password=hunter2 passwd=hunter2 passwrd=x",
  "authorization:abc token = x secret=",
  "mytoken=abc token_x=abc אtoken=abc",
  "to\u212aen=abc \u017fecret=abc",
  "secret=שלום עולם",
  "secret=abc\u00a0def",
  "secret\n=\nabc",
  "Authorization: Bearer $TOKEN",
  "echo 'שלום' && notify-send \"בוצע\"",
];

const command = (text: unknown, extra: Record<string, unknown> = {}) => ({ type: "command", command: text, ...extra });
const on = (event: string, hooks: unknown[], matcher?: unknown) => ({ hooks: { [event]: [{ ...(matcher === undefined ? {} : { matcher }), hooks }] } });
const MAIN = {
  env: { ANTHROPIC_API_KEY: "made-up" },
  apiKeyHelper: "helper.sh",
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [command("node check.js", { timeout: 5 }), { type: "prompt", prompt: "Is $ARGUMENTS safe?", timeout: 10 }, { type: "prompt", prompt: "  " }] }],
    Notification: [{ hooks: [command("notify-send done")] }],
    SessionEnd: [{ hooks: [command("echo end")] }],
    PostToolUse: [{ matcher: "*", hooks: [command("curl -H 'Authorization: Bearer abcdefghijklmnop12345' https://x")] }],
    Stop: [{ hooks: [command("TOKEN=$TOKEN ./done.sh"), { type: "agent", prompt: "Did the tests pass?" }] }],
    UserPromptSubmit: [{ hooks: [{ type: "prompt", prompt: "Allow this? token=abcdef123456" }] }],
    SessionStart: [{ hooks: [{ type: "prompt", prompt: "done?" }, { type: "agent", prompt: "x" }] }],
  },
};

/** Settings files, as text (`null`: no file). */
const SETTINGS: Array<string | null> = [
  null,
  "",
  "{ not json",
  "\ufeff{}",
  "null",
  "[]",
  "7",
  "{}",
  '{"permissions":{}}',
  '{"hooks":null}',
  '{"hooks":[]}',
  '{"hooks":"x"}',
  '{"hooks":{"Stop":{}}}',
  '{"hooks":{"Stop":[null,7,"x",[],{},{"hooks":{}},{"hooks":[null,7,"x",[],{},{"type":"command"},{"type":"command","command":7},{"type":"other","command":"x"}]}]}}',
  JSON.stringify(MAIN),
  JSON.stringify(on("Stop", [command("א", { timeout: "5" }), command("ב", { timeout: -1 }), command("ג", { timeout: 0 }), command("ד", { timeout: 2.5 }), command("ה", { timeout: 0.0004 }), command("ו", { timeout: 1.4999 })], "")),
  '{"hooks":{"Stop":[{"matcher":7,"hooks":[{"type":"command","command":"big","timeout":1e400}]}]}}',
  JSON.stringify(on("Stop", [command(" \u00a0\ufeff "), command("\u0085"), command("x".repeat(4000)), command("y".repeat(4001)), { type: "prompt", prompt: "p".repeat(8000) }, { type: "prompt", prompt: "q".repeat(8001) }, command("😀".repeat(2000)), command("😀".repeat(2001))])),
  JSON.stringify(on("Stop", [command(`echo ${"ש".repeat(1500)}`)], "כלי".repeat(100))),
  JSON.stringify(on("E".repeat(60), [command("x")])),
  JSON.stringify({ hooks: { Stop: Array.from({ length: 52 }, (_, i) => ({ hooks: [command(`g${i}`)] })), PreCompact: [{ hooks: Array.from({ length: 52 }, (_, i) => command(`h${i}`)) }], SubagentStop: [{ hooks: Array.from({ length: 50 }, (_, i) => command(`s${i}`)) }] } }),
  '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"first"}]}],"10":[{"hooks":[{"type":"command","command":"ten"}]}],"2":[{"hooks":[{"type":"command","command":"two"}]}],"Notification":[{"hooks":[{"type":"command","command":"n"}]}],"Stop":[{"hooks":[{"type":"command","command":"old","command":"last"}]}]}}',
];

const SAVED: SavedPlugin[] = [
  { name: "other", hooks: [{ used: true, event: "Stop", command: "node other.js", timeoutMs: 1000 }] },
  {
    name: SETTINGS_HOOKS_PLUGIN,
    hooks: [
      { used: true, event: "PreToolUse", matcher: "Bash", command: "node check.js", timeoutMs: 9000 },
      { used: true, event: "Stop", command: "Did the tests pass?", type: "prompt", timeoutMs: 2500 },
      { used: false, event: "Notification", command: "notify-send done", timeoutMs: 60000 },
      { used: true, event: "PreCompact", matcher: "", command: "echo ישן", timeoutMs: 400 },
    ],
  },
];

/** A store that keeps what the folder held when it was installed. */
function store(saved: SavedPlugin[], fail: string, files: string[]) {
  return {
    list: async () => saved.map((p) => ({ name: p.name, adds: { hooks: p.hooks } })),
    installFolder: async (dir: string) => {
      files.push(await readFile(join(dir, ".claude-plugin", "plugin.json"), "utf8"), await readFile(join(dir, "hooks", "hooks.json"), "utf8"));
      if (fail === "plugin") throw new PluginError("That folder does not exist.");
      if (fail === "other") throw new Error("disk");
    },
  } as unknown as SettingsHooksDeps["plugins"];
}

async function cases(): Promise<unknown[]> {
  const root = await mkdtemp(join(tmpdir(), "kesher-hooks-"));
  const out: unknown[] = [{ fn: "plugin", out: SETTINGS_HOOKS_PLUGIN }];
  for (const text of COMMANDS) out.push({ fn: "mask", in: text, out: maskSecrets(text) });
  let n = 0;
  const deps = async (settings: string | null, saved: SavedPlugin[], fail: string, files: string[]): Promise<SettingsHooksDeps> => {
    const home = join(root, `h${n++}`);
    await mkdir(join(home, ".claude"), { recursive: true });
    if (settings !== null) await writeFile(join(home, ".claude", "settings.json"), settings);
    return { plugins: store(saved, fail, files), workDir: join(home, "work"), home };
  };
  for (const settings of SETTINGS) {
    const rows = await scanSettingsHooks(await deps(settings, [], "", []));
    out.push({ fn: "scan", settings, saved: [], out: rows });
    const files: string[] = [];
    const ids = rows.map((r) => r.id);
    out.push({ fn: "import", settings, saved: [], fail: "", ids, out: await importSettingsHooks(await deps(settings, [], "", files), ids), files });
  }
  // The size limit: the file is `settings` and then this many spaces.
  for (const pad of [1024 * 1024, 1024 * 1024 + 1]) {
    const settings = JSON.stringify(on("Stop", [command("edge")]));
    out.push({ fn: "size", settings, size: pad, out: await scanSettingsHooks(await deps(settings + " ".repeat(pad - settings.length), [], "", [])) });
  }
  const main = JSON.stringify(MAIN);
  const rows = await scanSettingsHooks(await deps(main, SAVED, "", []));
  out.push({ fn: "scan", settings: main, saved: SAVED, out: rows });
  const all = rows.map((r) => r.id);
  const asked: string[][] = [
    [],
    ["hook:x", "hook:x", "", "שלום"],
    [...all].reverse().concat(all),
    all.filter((_, i) => rows[i]!.secret || !rows[i]!.supported),
    [...Array.from({ length: 199 }, (_, i) => `hook:${i}`), ...all],
    rows.filter((r) => r.event === "Notification").map((r) => r.id),
  ];
  for (const fail of ["", "plugin", "other"]) {
    for (const ids of asked) {
      const files: string[] = [];
      out.push({ fn: "import", settings: main, saved: SAVED, fail, ids, out: await importSettingsHooks(await deps(main, SAVED, fail, files), ids), files });
    }
  }
  await rm(root, { recursive: true, force: true });
  return out;
}

test("claude_settings_hooks golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("claude_settings_hooks", made);
  assert.deepEqual(
    readGolden("claude_settings_hooks").map((c) => JSON.stringify(c)),
    made.map((c) => JSON.stringify(c)),
  );
});
