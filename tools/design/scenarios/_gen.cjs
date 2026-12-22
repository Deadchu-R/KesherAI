const fs = require("fs");
const src = JSON.parse(fs.readFileSync("tools/design/scenarios/health-page.json", "utf8"));
const f = (id, title, verdict, steps, gate) => ({ id, title, severity: "medium", detail: "GET /api/status  Origin: https://example.com  ->  access-control-allow-origin: https://example.com", steps, verdict, gate });
const S = ["GET /api/status with a foreign Origin", "Read the access-control-allow-origin header", "Repeat the request once more"];
const reply = (a, s) => ({ findings: a, summary: s, questions: [] });
const full = reply([
  f("cors-foreign-origin", "A foreign website is allowed to read local replies", "CONFIRMED", S, [true, true, true, true, true, true, false]),
  f("nosniff-missing", "Replies can be sniffed as another file type", "FAILED", ["GET /api/status", "Look for x-content-type-options: nosniff"], [true, false, true, false, true, true, true]),
], { confirmed: 1, failed: 1, passed: 2 });
const none = reply([], { confirmed: 0, failed: 0, passed: 0 });
const mk = (id, he, en, locale, body, extra) => ({ id, title: he, titleEn: en, route: "#/health", viewports: ["desktop", "phone"], locale, height: { desktop: 1000, phone: 1500 }, mocks: [{ url: "**/api/self-audit", ...body }], steps: [{ wait: ".self-audit" }, ...extra, { waitMs: 400 }] });
const run = [{ click: ".self-audit button" }, { wait: ".self-audit-summary" }];
const boards = [
  mk("SelfAuditCardIdle", "בריאות המחשב: כרטיס \"בדיקה עצמית\" לפני הרצה, כפתור \"הפעל בדיקה\" בלבד", "PC Health: the \"Self-audit\" card before a run, only the \"Run audit\" button", "he", { json: none }, []),
  mk("SelfAuditCardResultsHe", "בדיקה עצמית: ממצא אחד אומת (אדום), אחד לא חזר, שלבי שחזור ו\"שבע השאלות 6/7\"", "Self-audit: one finding CONFIRMED (red), one not reproduced, repro steps and \"7-question gate 6/7\"", "he", { json: full }, run),
  mk("SelfAuditCardResultsEn", "Self-audit in English: summary line, CONFIRMED / FAILED pills, LTR repro steps and gate score", "Self-audit in English: summary line, CONFIRMED / FAILED pills, LTR repro steps and gate score", "en", { json: full }, run),
  mk("SelfAuditCardEmpty", "בדיקה עצמית: הרצה בלי ממצאים, \"לא נמצאו ממצאים.\" והכפתור הופך ל\"בדוק שוב\"", "Self-audit: a run with no findings, \"No findings.\" and the button becomes \"Check again\"", "he", { json: none }, run),
  mk("SelfAuditCardError", "בדיקה עצמית: ההרצה נכשלה, שורת שגיאה \"הבדיקה לא הצליחה.\" והכפתור נשאר פעיל", "Self-audit: the run failed, the error line \"The audit could not run.\" and the button stays enabled", "he", { status: 500, json: { error: "failed" } }, [{ click: ".self-audit button" }, { wait: ".self-audit .error" }]),
];
for (const b of boards) if (b.title.length > 160 || b.titleEn.length > 160) throw new Error(b.id);
fs.writeFileSync("tools/design/scenarios/self-audit-card.json", JSON.stringify({ group: "המחשב · Self-audit card", now: src.now, mocks: src.mocks, boards }, null, 1) + "\n");
