import { test } from "node:test";
import assert from "node:assert/strict";
import { byCategoryOrder, filterBySensitivity, isTaskSensitivity, safeForRelay, sensitivityCounts, sensitivityHits, sensitivityReasonText, taskSensitivity, touchesSecurity, wordsOnlySensitivity } from "./index.js";

test("taskSensitivity: clean text is clean, with no reasons", () => {
  assert.deepEqual(taskSensitivity({ title: "Add a clear button", goal: "Add a Clear all button to the list.", allowedPaths: ["apps/web/src/**"] }), { level: "clean", reasons: [] });
});

test("taskSensitivity: security words, English and Hebrew, come back as the reasons", () => {
  const en = taskSensitivity({ title: "Rotate the API keys", goal: "Change the access token handling." });
  assert.equal(en.level, "sensitive");
  assert.deepEqual(en.reasons, ["word: api keys", "word: access token"]);
  const he = taskSensitivity({ title: "החלפת סיסמה", goal: "טקסט" });
  assert.equal(he.level, "sensitive");
  assert.ok(he.reasons.includes("word: סיסמ") || he.reasons.some((r) => r.startsWith("word: ")));
});

test("taskSensitivity: high risk and security paths make a task sensitive", () => {
  assert.deepEqual(taskSensitivity({ title: "Tidy", goal: "Tidy", risk: "high" }).reasons, ["high-risk"]);
  assert.deepEqual(taskSensitivity({ title: "Tidy", goal: "Tidy", allowedPaths: ["packages/core/src/auth/**", ".github/workflows/x.yml"] }).reasons, ["path: packages/core/src/auth/**", "path: .github/workflows/x.yml"]);
});

test("taskSensitivity: never weaker than touchesSecurity (same answer on every sample)", () => {
  const samples = [
    { title: "Add a clear button", goal: "UI only" },
    { title: "Fix the installer", goal: "x" },
    { title: "Pairing screen", goal: "x", allowedPaths: ["apps/web/**"] },
    { title: "x", goal: "x", risk: "high" },
    { title: "x", goal: "x", allowedPaths: ["packages/core/src/relay-keys.ts"] },
    { title: "x", goal: "the readFirst note", readFirst: "CVE-2024-1234" },
    { title: "x", goal: "x", allowedPaths: [".env.local"] },
  ];
  for (const t of samples) assert.equal(taskSensitivity(t).level === "sensitive", touchesSecurity(t), JSON.stringify(t));
});

test("taskSensitivity: the reasons stay short and repeated words count once", () => {
  const r = taskSensitivity({ title: "secret secret Secret", goal: "secret password api key auth crypto sandbox pairing installer" });
  assert.ok(r.reasons.length <= 6);
  assert.equal(r.reasons.filter((x) => x === "word: secret").length, 1);
});

test("isTaskSensitivity: only the stored shape passes", () => {
  assert.equal(isTaskSensitivity({ level: "clean", reasons: [] }), true);
  assert.equal(isTaskSensitivity({ level: "maybe", reasons: [] }), false);
  assert.equal(isTaskSensitivity({ level: "clean" }), false);
  assert.equal(isTaskSensitivity(null), false);
});

test("the filter keeps the order it is given, counts add up, and category order is stable", () => {
  const s = { level: "sensitive", reasons: ["word: token"] };
  const c = { level: "clean", reasons: [] };
  const tasks = [{ id: "a", category: "5", sensitivity: s }, { id: "b", category: "0a", sensitivity: c }, { id: "c", category: "0a", sensitivity: s }, { id: "d", sensitivity: undefined }];
  assert.deepEqual(filterBySensitivity(tasks, "sensitive").map((t) => t.id), ["a", "c"]);
  assert.deepEqual(filterBySensitivity(tasks, "clean").map((t) => t.id), ["b", "d"]);
  assert.deepEqual(filterBySensitivity(tasks, "all").map((t) => t.id), ["a", "b", "c", "d"]);
  assert.deepEqual(sensitivityCounts(tasks), { all: 4, sensitive: 2, clean: 2 });
  assert.deepEqual(byCategoryOrder(filterBySensitivity(tasks, "sensitive")).map((t) => t.id), ["c", "a"]);
  assert.equal(sensitivityReasonText(tasks[0]!), "token");
});

test("taskSensitivity: words that only look like security stay clean (Roee 11.12)", () => {
  const clean = [
    // Every design task's goal says "use tokens only" (design tokens).
    { kind: "design", title: "עיצוב: PartsPage", goal: "Hebrew and English, 390 px phone; Style: like Gemini's approved boards (use tokens only). Claude only reviews and publishes." },
    { title: "Add Hebrew strings missing in editors (he/en parity scan)", goal: "Add the missing translation keys and string keys to he.json." },
    { title: "Token savings chart", goal: "Show tokens saved per day and the token budget." },
    { title: "Keyboard keys", goal: "Add the key prop and keyboard shortcut keys; works over the phone relay too." },
    { title: "כלי למפתחים", goal: "סקירה יסודית של הממשק, מסודר ובסיסי; חיסכון בטוקנים." },
    { title: "Author line", goal: "Show the author's name." },
    // A design board for a permissions screen is mock-up JSON only.
    { kind: "design", title: "עיצוב: StepPermissionsSurface", goal: "Board for the permissions card and the sign-in screen." },
  ];
  for (const t of clean) assert.deepEqual(taskSensitivity(t), { level: "clean", reasons: [] }, JSON.stringify(t));
});

test("taskSensitivity: real security subjects stay sensitive, English and Hebrew", () => {
  const sensitive = [
    { title: "הוספת אחסון מאובטח למפתח GEMINI_API_KEY", goal: "x" },
    { title: "Scoped Watch Device Pairing & Secure Token Storage", goal: "x" },
    { title: "Desktop Risk Classifier", goal: "Block prompt injection in commands." },
    { title: "x", goal: "Fix the sandbox escape in the agent shell." },
    { title: "החלפת מפתח הצפנה", goal: "x" },
    { title: "שמירת סודות", goal: "x" },
    { title: "x", goal: "Store the refresh token in the keychain." },
    { kind: "design", title: "עיצוב: Login", goal: "Board for the password reset screen." },
    { title: "Login screen", goal: "x" },
  ];
  for (const t of sensitive) assert.equal(taskSensitivity(t).level, "sensitive", JSON.stringify(t));
});

test("taskSensitivity: words inside a 'do not' instruction are only noted, the same word elsewhere counts (12.12)", () => {
  const r02 = taskSensitivity({ title: "GhostCLI sign-in state", goal: "Show the tokens used per run. Never log tokens; do not print the access token or store passwords in the log." });
  assert.deepEqual(r02, { level: "clean", reasons: [], mentions: ["access token", "passwords"] });
  assert.deepEqual(taskSensitivity({ title: "x", goal: "אל תרשום סיסמה בלוג." }).level, "clean");
  // A real subject next to an instruction still counts.
  assert.equal(taskSensitivity({ title: "x", goal: "Store the refresh token in the keychain, never log it." }).level, "sensitive");
  assert.equal(taskSensitivity({ title: "x", goal: "Fix the login, no matter what." }).level, "sensitive");
  assert.equal(taskSensitivity({ title: "x", goal: "Do not break the login screen." }).level, "sensitive");
  const hits = sensitivityHits({ title: "Rotate the API key", goal: "a\nnever print the password" });
  assert.deepEqual(hits.map((h) => [h.word, h.field, h.line, h.instruction]), [["api key", "title", 1, false], ["password", "goal", 2, true]]);
});

test("send anyway: only a words-only mark may be waved through, never private data or a risky path", () => {
  const base = { risk: "low", allowedPaths: ["docs/**"], title: "Rotate the access token", goal: "x" };
  assert.equal(wordsOnlySensitivity(taskSensitivity(base)), true);
  assert.equal(safeForRelay(base).ok, false);
  assert.equal(safeForRelay({ ...base, sendAnyway: true }).ok, true);
  assert.equal(wordsOnlySensitivity({ level: "sensitive", reasons: ["word: token", "private data"] }), false);
  assert.equal(safeForRelay({ ...base, sendAnyway: true, sensitivity: { level: "sensitive", reasons: ["word: token", "private data"] } }).ok, false);
  assert.equal(safeForRelay({ ...base, sendAnyway: true, allowedPaths: ["packages/core/src/auth/**"] }).ok, false);
});
