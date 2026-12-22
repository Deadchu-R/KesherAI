const fs = require("fs");
const f = "failure-views.json";
const j = JSON.parse(fs.readFileSync(f, "utf8"));
const mk = (he) => ({
  id: "WhyFailNeedsOwner" + (he ? "" : "En"),
  title: he
    ? "למה נכשלו: משימה שצריכה התקנה או רשת — \"ממתינה לך\" בצד שלך, בלי ניסיון חוזר"
    : "Why tasks fail: a task that needs an install or the network shows \"waits for you\" on your side, no retry",
  titleEn: "Why tasks fail: a task that needs an install or the network is \"waits for you\" on your side, no retry",
  route: "#/task-inbox",
  viewports: ["desktop", "phone"],
  locale: he ? "he" : "en",
  height: { desktop: 1000, phone: 1300 },
  mocks: [{
    url: "**/api/task-inbox/failures*",
    json: {
      days: 7, total: 4,
      bySide: { ours: 0, provider: 0, model: 1, user: 3, unknown: 0 },
      byCode: [
        { code: "needs-owner", side: "user", count: 3, example: { id: "t-0610", title: he ? "להוסיף ספרייה לייצוא CSV" : "Add a CSV export library", executor: "ghostcli", detail: "NEEDS-OWNER: pnpm install" } },
        { code: "tests-failed", side: "model", count: 1, example: { id: "t-0602", title: he ? "לתקן את מיון ההורדות לפי גודל" : "Fix the downloads size sort", executor: "opencode", detail: "downloads.test.ts" } },
      ],
      byExecutor: [
        { executor: "ghostcli", total: 3, bySide: { ours: 0, provider: 0, model: 0, user: 3, unknown: 0 }, topCode: "needs-owner" },
        { executor: "opencode", total: 1, bySide: { ours: 0, provider: 0, model: 1, user: 0, unknown: 0 }, topCode: "tests-failed" },
      ],
    },
  }],
  steps: [{ wait: ".fail-panel .fail-top" }, { top: ".fail-panel" }],
});
const i = j.boards.findIndex((x) => x.id === "WhyFailWeekEn");
j.boards.splice(i + 1, 0, mk(true), mk(false));
fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");
