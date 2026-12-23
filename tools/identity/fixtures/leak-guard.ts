/**
 * Golden fixtures of the leak guard and the Codex gates, for tests/leak_guard.rs (K105). Everything is made up; the
 * key shapes are put together here so this file holds none.
 */
import { findLeaks, redactLeaks, looksFakeKey, leakSummary, LEAK_LABEL, type LeakContext } from "../../../packages/shared/src/leak-guard.js";
import { isSecurityFile, safeForRelay, safeForTrainingProvider, taskSensitivity } from "../../../packages/shared/src/task-inbox.js";
import { codexMayPull, codexMayTake } from "../../../packages/core/src/inbox-runner.js";
import { taskSize } from "../../../packages/core/src/task-inbox.js";
import { buildHandoffNote, serverDropNote } from "../../../packages/shared/src/task-handoff.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
// The key shapes are written with a mark inside (the test takes it out), so no secret scanner stops the fixture file.
const SHAPES = /gh[pousr]_|github_pat_|sk-|[rs]k_(?:live|test)_|AKIA|AIza|xox[abprs]-|hf_|glpat-|npm_|gsk_|xai-|nvapi-|eyJ|PRIVATE KEY|123456789:/g;
const add = (fn: string, i: unknown, out: unknown) => cases.push(JSON.parse(JSON.stringify({ fn, in: i, out }).replace(SHAPES, (m) => `${m[0]}⟂${m.slice(1)}`)));

// A fixed pseudo-random sequence, so the cases are the same every run.
let seed = 11;
const rand = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const coin = () => rand(2) === 0;

const B = "aZ3kQ9mT7pL2xV8nR4wY6sD1fG5hJ0cB";
const body = (n: number) => B.repeat(5).slice(0, n);
const keys = [
  "AKIA" + "QWERTY7UIOPLKJHG", "ghp_" + body(36), "github_pat_" + body(44), "sk-" + body(30), "sk-" + "ant-" + body(40), "sk_live_" + body(20), "AIza" + body(35),
  "xoxb-" + body(20), "hf_" + body(32), "glpat-" + body(22), "npm_" + body(36), "gsk_" + body(44), "xai-" + body(44), "nvapi-" + body(44),
  "eyJ" + body(12) + ".eyJ" + body(14) + "." + body(16), "123456789:" + body(35), body(40), "sk-test-" + "abc123".repeat(6), "ghp_" + "x".repeat(36),
  "AKIA" + "SHORT", "sha512-" + body(64), "base64," + body(50), body(31), body(40) + "==", "a".repeat(40),
];
const snippets = [
  ...keys,
  "-----BEGIN " + "RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----", "-----BEGIN " + "PRIVATE KEY-----\nnever closed",
  "API_KEY=abc123def", "API_KEY=short", 'password: "hunter22"', "password: 'abc'", "password: string", "token = getToken()", 'const key = "id"', "maxTokens = 4096",
  '"clientSecret": "Zm9vYmFyYmF6cXV4MTIz"', 'secret: "<your secret>"', "secret=${SECRET}", 'token: "aaaaaaaaaaaaaaaa"', "pwd=hunter2hunter2", "apikey : `q1w2e3r4t5y6`", "auth_key: a1b2c3d4e5", "PASSWORD=Correct-Horse",
  "access-key='not closed", "credentials:obj.value1", 'token="correcthorsebatterystaple"', 'API_KEY="your-key-here"', "x-secret :  'sixteen-chars-ok!'", "password=\"😀😀😀\"", "X".repeat(205) + "_TOKEN=abcd1234efgh",
  "postgres://admin:s3cretpw@db.local/x", "https://u:${PASS}@host", "redis://a:b:c@h", "git://x.y@z",
  "runner.levi@corp.co.il", "git@github.com", "noreply@anything.io", "a@example.com", "icon@2x.png", "x@1.2.ab", "first+last@sub.domain.museum.",
  "+972 50-123-4567", "+972 50 123 4567abc", "+1 (415) 555 0100 99", "052-1234567", "0521234567.", ".0521234567", "(415) 555-0100", "a(415) 555-0100", "12+972501234567", "version 1.0521234567",
  "ת.ז 123456782", 'ת"ז: 000000018', "ID: 123456782", "id: 123456782", "ID number 123456789", "national ID #123456782", "ID 1234567820",
  "123-45-6789", "000-45-6789", "666-45-6789", "912-45-6789", "123-00-6789", "123-45-0000", "1123-45-6789",
  "4111 1111 1111 1111", "4111-1111-1111-1111", "4111 1111-1111 1111", "4111111111111112", "5555555555554444 1", "3.4111111111111111", "4111 1111 1111 1111.",
  "/home/runner/project/a.ts", "/home/runner/work", "/Users/Runner Levi/x", "C:\\Users\\runner\\x", "c:/users/Public/y", "D:\\Users\\<name>\\z", "/srv/people/runner/.cfg", "\\srv\\people\\Runner", "/srv/people/runner-old", "path\\runner\\", "/runner'", "/danas", "runner alone",
  "Project Falcon", "project falconer", "xproject falcon", "שלום פלקון.", "ופלקון", "secret-plans/q3.txt", "secret-plans\\Q3.TXT", "C++ (v2)", "a.b*c",
  "plain words only", "commit 0123456789abcdef0123456789abcdef01234567", "const x = 1;", "שורה בעברית בלי כלום",
];
const ctxs: LeakContext[] = [
  { platform: "linux" },
  { platform: "linux", username: "runner", home: "/srv/people/runner", neverSend: ["Project Falcon", "פלקון", "secret-plans/q3.txt", "C++ (v2)", "a.b*c", " x "] },
  { platform: "win32", username: "Runner", home: "\\srv\\people\\runner", neverSend: ["falcon", "/q3"] },
];
// Byte offsets, as the Rust has them.
const bytes = (text: string, at: number) => Buffer.byteLength(text.slice(0, at), "utf8");
const scan = (text: string, ctx: LeakContext) => {
  const r = redactLeaks(text, ctx);
  add("redact", { text, username: ctx.username ?? "", home: ctx.home ?? "", neverSend: ctx.neverSend ?? [], windows: ctx.platform === "win32" }, { text: r.text, hits: findLeaks(text, ctx).map((h) => [h.kind, bytes(text, h.start), bytes(text, h.end)]) });
  const hits = r.hits.filter((h) => h.kind !== "path" && h.kind !== "user" && !(h.kind === "key" && looksFakeKey(text.slice(h.start, h.end))));
  add("readLeaks", { text, username: ctx.username ?? "", home: ctx.home ?? "", neverSend: ctx.neverSend ?? [], windows: ctx.platform === "win32" }, hits.length ? leakSummary(hits).map((s) => `${s.count} ${LEAK_LABEL[s.kind].en}`).join(", ") : null);
};
for (const ctx of ctxs) for (const s of snippets) scan(s, ctx);
const glue = [" ", "\n", "", "a", "_", "-", ".", ",", ":", "=", '"', "/", "\\", "(", "1", "é", "א", "\u00a0", "\ufeff"];
for (let n = 0; n < 500; n++) scan(Array.from({ length: 1 + rand(4) }, () => one(glue) + one(snippets) + one(glue)).join(""), one(ctxs));
for (const k of keys) add("looksFakeKey", { key: k }, looksFakeKey(k));

for (const k of [keys[1]!, "runner.levi@corp.co.il"]) {
  const r = { by: "claude" as const, status: "failed" as const, files: [{ path: "/home/runner/a.ts", added: 1, removed: 0 }], summary: `left: use ${k}`, watch: [`password=hunter22`] };
  add("handoffNote", { by: "Claude", summary: r.summary, path: "/home/runner/a.ts", watch: r.watch[0] }, buildHandoffNote(r, { platform: "linux" }).replace("Claude Code", "Claude"));
  add("dropNote", { summary: r.summary, acceptance: k }, serverDropNote({ drops: 2, summary: r.summary, acceptance: k }, { platform: "linux" }));
}

const words = [
  "security", "Secure", "insecurely", "vulnerability", "password", "secrets", "CVE-2024-12", "2FA", "api key", "my_api_keys", "access token", "design tokens", "token savings", "data leaks", "leak guard", "authentication", "authorise", "OAuth", "login", "permission", "sandboxed", "pairing", "code signing", "installer",
  "אבטחה", "ומאובטח", "סיסמאות", "הצפנה", "סוד", "והסודות", "סודנית", "יסודי", "מפתחים", "מפתח API", "מפתחות הצפנה", "מפתח API2", "טוקן גישה", "טוקנים API", "הרשאות", "להרשאה", "בהזדהות", "מהרשאה",
  "button", "translation keys", "relay", "fix the list", "Kelvin \u212Aey", "\u017Fecret",
];
const paths = ["src/ui/**", "packages/core/src/a.ts", "src/auth/**", "apps/web/src/token.ts", "x/api-key.ts", ".github/workflows/x.yml", "a/.env.local", "**", "**/*", "*/**", "./**", "", "docs/x.md", "tools/design/scenarios/cpu-gate.json", "tools/design/scenarios/a/gate.json", "src/Secrets.ts", "src/gateway/x", "src/updates.ts", "a_cert", "monkey.ts"];
for (const p of paths) add("isSecurityFile", { path: p }, isSecurityFile(p));
const phrase = () => Array.from({ length: rand(3) }, () => one(["", "ה", "ו", "x", " "]) + (rand(3) === 0 ? one(words) : "the list") + one(["", ".", "ים", " "])).join(" ");
const task = () => {
  const t: Record<string, unknown> = {
    kind: one(["code", "code", "design", "research"]), risk: one(["low", "low", "low", "medium", "high"]),
    allowedPaths: Array.from({ length: one([0, 1, 1, 2]) }, () => (rand(3) === 0 ? one(paths) : one(["src/ui/**", "docs/x.md"]))),
    title: phrase(), goal: phrase(), maxFiles: one([1, 3, 4, 30, 31]),
  };
  for (const k of ["readFirst", "acceptance", "outOfScope"]) if (rand(4) === 0) t[k] = phrase();
  if (coin()) t.size = one(["S", "M", "L"]);
  if (rand(4) === 0) t.sensitivity = { level: one(["sensitive", "clean"]), reasons: Array.from({ length: one([1, 2, 6]) }, () => one(["word: login", "word: permissions", "word: הרשאות", "word: security", "high-risk", "private data", "path: src/auth/" + "x".repeat(70)])) };
  return t;
};
const gates = (task: Record<string, unknown>) => {
  const t = task as never as Parameters<typeof codexMayTake>[0] & Parameters<typeof safeForTrainingProvider>[0];
  add("sensitivity", { t }, taskSensitivity(t));
  add("safeForRelay", { t }, safeForRelay(t));
  add("safeForTraining", { t, sizes: ["S"] }, safeForTrainingProvider(t));
  add("safeForTraining", { t, sizes: ["S", "M"] }, safeForTrainingProvider(t, ["S", "M"]));
  add("taskSize", { t }, taskSize(t));
  const heavy = coin();
  add("codexMayTake", { t, heavy }, codexMayTake(t, heavy));
  const q = { id: one(["a", "b"]), runBy: one(["antigravity", "opus", "local", "claude", "codex", "ghostcli"]), status: one(["waiting", "waiting", "queued", "deferred-quota", "running"]), retryAt: one([0, 50, 200]), executor: one(["auto", "codex", "opus"]), onlyThis: rand(5) === 0, ...(rand(5) === 0 ? { movedFrom: { from: one(["codex", "opus"]), via: [one(["codex", "local"])] } } : {}) };
  add("codexMayPull", { t, q, busy: ["b"], heavy, now: 100 }, codexMayPull({ ...task, ...q } as never, new Set(["b"]), heavy, 100));
};
for (const w of words) for (const kind of ["code", "design"]) gates({ kind, risk: "low", allowedPaths: ["src/ui/**"], title: `do ${w} now`, goal: `x${w}`, maxFiles: 2 });
for (let n = 0; n < 300; n++) gates(task());
writeGolden("leak-guard", cases);
