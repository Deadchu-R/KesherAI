/** The sides, in the order the panel lists them. */
export const FAILURE_SIDES = ["ours", "provider", "model", "user", "unknown"];
/** The side and the hint (he, en) of each code. The side is the usual one; a rule may still pick another. */
export const FAILURE_HINTS = {
    "path-not-allowed": { side: "ours", he: "המשימה ניסתה לכתוב מחוץ לנתיבים המותרים שלה. הוסיפו את הנתיב ל-allowedPaths ותנו לה לרוץ שוב.", en: "The task tried to write outside its allowed paths. Add the path to allowedPaths and run it again." },
    "privacy-scan": { side: "ours", he: "סריקת הפרטיות עצרה את השליחה. בדקו איזה כלל נתפס (בפרטים); אם זה התראת שווא, תקנו את הכלל או את נוסח המשימה.", en: "The privacy scan stopped the send. Check which rule matched (in the detail); if it is a false positive, fix the rule or the task's wording." },
    "guard-refused": { side: "ours", he: "אחד הכללים של KesherAI עצר את המשימה (נתיב אסור, סוד או פקודה לא מותרת). בדקו מה נחסם.", en: "One of KesherAI's own rules stopped the task (a forbidden path, a secret or a command that is not allowed). Check what was blocked." },
    "needs-owner": { side: "ours", he: "המשימה צריכה התקנה או רשת, ולמשימה אוטומטית אסור. עשו את הצעד בעצמכם או בצ'אט במחשב, והריצו שוב.", en: "The task needs an install or the network, which a task run may not do. Do that step yourself or in a chat on the PC, then run it again." },
    "stale-state": { side: "ours", he: "המצב השמור לא תאם את התהליך (אחרי הפעלה מחדש או עצירה). הריצו שוב.", en: "The saved state did not match the process (after a restart or a stop). Run it again." },
    "stopped-by-user": { side: "user", he: "עצרתם את המשימה. העבודה נשמרה בענף חלקי אם הייתה.", en: "You stopped the task. Any work so far is kept on a partial branch." },
    "provider-error": { side: "provider", he: "שגיאה אצל הספק (שרת או מודל לא זמין). נסו שוב מאוחר יותר או העבירו לספק אחר.", en: "An error on the provider's side (a server or model that is not available). Try again later or move it to another provider." },
    "rate-limit": { side: "provider", he: "הספק הגביל את קצב הבקשות. המשימה תחכה ותנסה שוב; אפשר גם להעביר לספק אחר.", en: "The provider limited the request rate. The task waits and tries again; you can also move it to another provider." },
    quota: { side: "provider", he: "המכסה אצל הספק נגמרה. חכו לאיפוס או העבירו לספק אחר.", en: "The provider's quota ran out. Wait for the reset or move it to another provider." },
    auth: { side: "provider", he: "הספק דחה את ההתחברות (מפתח חסר או לא תקף). בדקו את המפתח בהגדרות > חיבורים.", en: "The provider refused the sign-in (a missing or invalid key). Check the key in Settings > Connections." },
    timeout: { side: "model", he: "הריצה חרגה מהזמן המותר. פצלו את המשימה לחלקים קטנים או הגדילו את המגבלה.", en: "The run went past its time limit. Split the task into smaller parts or raise the limit." },
    network: { side: "unknown", he: "בעיית רשת בזמן הריצה (חיבור נותק או לא נמצא). בדקו את החיבור ונסו שוב.", en: "A network problem during the run (a connection dropped or was not found). Check the connection and try again." },
    stalled: { side: "model", he: "המודל לא התקדם (תקוע או חוזר על אותו צעד). נסחו את המשימה מחדש או נסו מודל אחר.", en: "The model made no progress (stuck, or repeating the same step). Reword the task or try another model." },
    "step-budget": { side: "model", he: "המודל ניצל את תקציב הבקשות בלי לסיים. פצלו את המשימה.", en: "The model used its request budget without finishing. Split the task." },
    "no-output": { side: "model", he: "הריצה הסתיימה בלי שינוי ובלי ענף. המודל לא כתב כלום; נסחו את המשימה ברור יותר או נסו מודל אחר.", en: "The run ended with no change and no branch. The model wrote nothing; make the task clearer or try another model." },
    "tests-failed": { side: "model", he: "הבדיקות נכשלו אחרי העבודה. פתחו את הבדיקה במשימה לראות מה נשבר.", en: "The tests failed after the work. Open the check on the task to see what broke." },
    "build-failed": { side: "model", he: "הבנייה או בדיקת הטיפוסים נכשלו אחרי העבודה. פתחו את הבדיקה במשימה.", en: "The build or the type check failed after the work. Open the check on the task." },
    unknown: { side: "unknown", he: "לא זוהתה סיבה. פתחו את ההערה והצעדים של המשימה.", en: "No cause was recognised. Open the task's note and steps." },
};
/** The statuses that mean a run did not succeed (a "done" run is not a failure). */
const FAILED_STATUSES = ["failed", "partial", "deferred-quota", "declined", "skipped"];
/** Whether a status is one a failure is recorded for. */
export const isFailureStatus = (s) => FAILED_STATUSES.includes(s);
/** `[rule: x]` as the runner writes it in a note when the privacy scan stops a send (the rule's name, never the text). */
const RULE_MARK = /\[rule: ([\w:. /-]{1,60})\]/i;
/** A test that matches the note with a regex; the detail is the first group when there is one. */
const noteIs = (re) => (_i, note) => {
    const m = re.exec(note);
    return m ? (m[1] ?? "") : undefined;
};
/** The repo-relative path in a "path not allowed" step reason ("path not allowed: tools/x.json"). */
const stepPath = (s) => (s.fail?.code === "path-not-allowed" ? (s.reason ?? "").replace(/^path not allowed:\s*/i, "") : undefined);
/** A failed check whose name matches. */
const failedCheck = (i, re) => i.checks?.find((c) => !c.ok && re.test(c.name))?.name;
/**
 * The ordered rules. A rule earlier in the list wins, so: the user's own actions first, then our own refusals, then
 * what the provider said, then what the model did (or did not do), then the checks, then "no output".
 */
export const RULES = [
    { code: "stopped-by-user", test: (i, n) => (i.status === "skipped" || /^\s*(?:stopped|skipped) by you\b/i.test(n) ? "" : undefined) },
    { code: "needs-owner", test: (_i, n) => (/^Held for you\b/.test(n) ? "" : undefined) },
    { code: "stale-state", test: noteIs(/queue was cleared when kesherai restarted|process (?:is )?gone|no longer running|stale state|stopped, but .*still (?:marked )?running/i) },
    { code: "privacy-scan", test: (_i, n) => (/not sent to \w+|looks sensitive|privacy scan/i.test(n) ? (RULE_MARK.exec(n)?.[1] ?? "") : undefined) },
    { code: "path-not-allowed", test: (_i, n) => (/outside the allowed paths|may not change|path not allowed/i.test(n) ? "" : undefined) },
    { code: "guard-refused", test: (i, n) => (i.status === "declined" || /privacy guard|may not use|personal path|user name|declined|forbidden|secret file|not on the command list/i.test(n) ? "" : undefined) },
    // A run whose own failed steps were refused by the path guard: the model kept trying, and every write was refused.
    { code: "path-not-allowed", test: (i) => i.stepLog?.map(stepPath).find((p) => p !== undefined) },
    { code: "auth", side: "user", test: noteIs(/check its key|has no model to offer|no (?:api )?key|add google gemini with a|sign in again: run codex login/i) },
    { code: "auth", test: (i, n) => (i.http === 401 || i.http === 403 || /\b40[13]\b|unauthori[sz]ed|invalid api key|authentication|not logged in|permission denied/i.test(n) ? (i.http ? `HTTP ${i.http}` : "") : undefined) },
    // A cut answer is put off like a limit stop (its work is kept), but it is the provider's server, not a quota (11.12).
    { code: "provider-error", test: noteIs(/did not complete the request/i) },
    { code: "quota", test: (i, n) => (i.status === "deferred-quota" || /quota|usage limit|limit reached|credits?\b|billing|exhausted|daily limit|out of quota/i.test(n) ? "" : undefined) },
    { code: "rate-limit", test: (i, n) => (i.http === 429 || /\b429\b|rate.?limit|too many requests|cooling down|busy right now/i.test(n) ? (i.http ? `HTTP ${i.http}` : "") : undefined) },
    { code: "timeout", test: noteIs(/safety limit|minute limit|timed out|timeout|etimedout|deadline exceeded/i) },
    { code: "network", test: noteIs(/econnreset|enotfound|econnrefused|fetch failed|network error|socket hang up|connection (?:reset|refused|closed)/i) },
    { code: "provider-error", test: (i, n) => (/model provider|stopped with an error|bad gateway|overloaded|service unavailable|internal server error|server error|\b5\d\d\b/i.test(n) || (i.http !== undefined && i.http >= 500) ? (i.http ? `HTTP ${i.http}` : (/\b(5\d\d)\b/.exec(n)?.[1] ? `HTTP ${/\b(5\d\d)\b/.exec(n)[1]}` : "")) : undefined) },
    { code: "step-budget", test: noteIs(/request budget/i) },
    { code: "stalled", test: noteIs(/no progress|same step repeated|stalled|stuck/i) },
    { code: "tests-failed", test: (i, n) => failedCheck(i, /test/i) ?? (/tests? failed|failing tests?/i.test(n) ? "" : undefined) },
    { code: "build-failed", test: (i, n) => failedCheck(i, /build|type.?check|lint|compile/i) ?? (/build failed|type errors?|compile error/i.test(n) ? "" : undefined) },
    { code: "path-not-allowed", test: (i) => failedCheck(i, /^paths$/i) },
    // Ended with nothing: no files, no pushed branch ("Done after 2 min" and no branch).
    { code: "no-output", test: (i, n) => ((i.status === "failed" || i.status === "partial" || /^\s*done after\b/i.test(n)) && !i.pushed && !i.files?.length ? "" : undefined) },
];
/** A detail with only safe characters, short. */
const safeDetail = (s) => {
    const d = (s ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    return d || undefined;
};
/**
 * Classifies why a task did not succeed.
 *
 * @param input - The task's end status, note, step log and checks.
 * @param at - When it is recorded (ms).
 * @returns The failure, or undefined for a run that succeeded (`done`, or a state that is not an end).
 */
export function classifyFailure(input, at) {
    if (!isFailureStatus(input.status))
        return undefined;
    const note = input.note ?? "";
    for (const rule of RULES) {
        const detail = rule.test(input, note);
        if (detail === undefined)
            continue;
        const h = FAILURE_HINTS[rule.code];
        return { side: rule.side ?? h.side, code: rule.code, ...(safeDetail(detail) ? { detail: safeDetail(detail) } : {}), hint: { he: h.he, en: h.en }, at };
    }
    const h = FAILURE_HINTS.unknown;
    return { side: h.side, code: "unknown", hint: { he: h.he, en: h.en }, at };
}
/** An absolute path (a drive, the user folders, system folders) in a text, hidden. Repo-relative paths stay. */
const hideAbsolute = (s) => s.replace(/\b[a-z]:[\\/][^\s"'`<>]*/gi, "<path>").replace(/(^|[\s("'`=])(?:\/(?:home|Users|mnt|tmp|var|etc|opt|root|private|usr|srv|Volumes)\b|~[\\/])[^\s"'`<>]*/g, "$1<path>");
/**
 * The reason of a failed step: a refused write (the write guard's "Refused: this task may not change X...") is
 * "path not allowed: X", another refusal is a guard refusal, anything else keeps its first line, cleaned.
 *
 * @param error - The step's error text.
 * @returns The reason and its side and code (the step's text is never kept whole).
 */
export function classifyStepError(error) {
    const text = error.replace(/\s+/g, " ").trim();
    const refused = /may not change (.+?)\.\s+It may change only files under/i.exec(text);
    if (refused)
        return { reason: `path not allowed: ${hideAbsolute(refused[1]).slice(0, 100)}`, fail: { side: "ours", code: "path-not-allowed" } };
    if (/^refused\b|not allowed|forbidden|secret file|not on the command list|outside the worktree/i.test(text))
        return { reason: hideAbsolute(text).slice(0, 120), fail: { side: "ours", code: "guard-refused" } };
    if (/\b429\b|rate.?limit|quota/i.test(text))
        return { reason: hideAbsolute(text).slice(0, 120), fail: { side: "provider", code: "rate-limit" } };
    if (/model provider|\b5\d\d\b|bad gateway|overloaded/i.test(text))
        return { reason: hideAbsolute(text).slice(0, 120), fail: { side: "provider", code: "provider-error" } };
    return { reason: hideAbsolute(text).slice(0, 120), fail: { side: "unknown", code: "unknown" } };
}
const emptySides = () => ({ ours: 0, provider: 0, model: 0, user: 0, unknown: 0 });
/**
 * Counts the failures of the last `days` days: by side, by code and per executor, with the top five codes and an
 * example task for each.
 *
 * @param tasks - The tasks (those with a `failure` count).
 * @param days - The window (7 or 30).
 * @param now - The time now (ms).
 * @returns The summary.
 */
export function summarizeFailures(tasks, days, now) {
    const since = now - days * 86_400_000;
    const bySide = emptySides();
    const codes = new Map();
    const execs = new Map();
    let total = 0;
    for (const t of tasks) {
        const f = t.failure;
        if (!f || f.at < since)
            continue;
        total++;
        bySide[f.side]++;
        const c = codes.get(f.code) ?? { code: f.code, side: f.side, count: 0, at: 0, example: { id: t.id, title: t.title, executor: t.runBy } };
        c.count++;
        // The newest failure is the example.
        if (f.at >= c.at)
            Object.assign(c, { at: f.at, example: { id: t.id, title: t.title.slice(0, 120), executor: t.runBy, ...(f.detail ? { detail: f.detail } : {}) } });
        codes.set(f.code, c);
        const e = execs.get(t.runBy) ?? { executor: t.runBy, total: 0, bySide: emptySides(), topCode: f.code, codes: new Map() };
        e.total++;
        e.bySide[f.side]++;
        e.codes.set(f.code, (e.codes.get(f.code) ?? 0) + 1);
        execs.set(t.runBy, e);
    }
    const byCode = [...codes.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)).map(({ at: _at, ...c }) => c);
    const byExecutor = [...execs.values()]
        .map((e) => ({ executor: e.executor, total: e.total, bySide: e.bySide, topCode: [...e.codes.entries()].sort((a, b) => b[1] - a[1])[0][0] }))
        .sort((a, b) => b.total - a.total || a.executor.localeCompare(b.executor));
    return { days, total, bySide, byCode, top: byCode.slice(0, 5), byExecutor };
}
