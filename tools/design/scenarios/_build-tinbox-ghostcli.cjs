// Temporary helper (deleted after running): builds the GhostCLI boards for TaskInboxSection.
const fs = require("fs");
const path = require("path");
const P = path.join(__dirname, "task-inbox-section.json");
const j = JSON.parse(fs.readFileSync(P, "utf8"));

const HE_TITLE = "הגדרות › תיבת משימות › GhostCLI: ריליי שולח מחדש עם המפתח אחרי הפניית 307 — בדיקה עונה, כמה״ל 24/40";
const EN_TITLE = "Settings › Task inbox › GhostCLI: the relay resends with the key after a 307 — check answers, quota 24/40";
if (HE_TITLE.length > 160 || EN_TITLE.length > 160) throw new Error("title too long: " + HE_TITLE.length);

const baseState = () => {
  const m = j.mocks[0].json;
  return {
    settings: {
      ...m.settings,
      ghostcli: {
        enabled: true,
        heavy: true,
        dailyCap: 40,
        usedToday: 24,
        models: ["claude-opus-5-5", "gpt-5-codex", "qwen3-coder"],
        trialDaysLeft: 5
      }
    },
    ready: true,
    answering: true,
    runHere: true,
    project: "KesherAI",
    today: { date: "2026-12-19", used: 6 },
    busy: { free: true, reasons: [] },
    lastFetch: { $agoMs: "2m" },
    tasks: []
  };
};

function mock(url, state, status) {
  return { url, method: "GET", ...(status ? { status } : {}), json: state };
}

const offState = {
  ...baseState(),
  settings: { ...baseState().settings, ghostcli: { enabled: false, heavy: false, dailyCap: 40, usedToday: 0, models: [], trialDaysLeft: 0 } },
  ready: false,
  answering: false
};

const boards = [
  {
    id: "TinboxGhostcliResendHe",
    title: HE_TITLE,
    titleEn: EN_TITLE,
    route: "#/settings/inbox",
    viewports: ["desktop", "phone"],
    locale: "he",
    height: { desktop: 900, phone: 1500 },
    steps: [{ wait: ".ghostcli-trial-card" }, { scroll: ".ghostcli-trial-card" }, { waitMs: 400 }]
  },
  {
    id: "TinboxGhostcliResendEn",
    title: EN_TITLE,
    titleEn: "Settings › Task inbox › GhostCLI: resends the key after a 307 redirect",
    route: "#/settings/inbox",
    viewports: ["desktop", "phone"],
    locale: "en",
    height: { desktop: 900, phone: 1500 },
    steps: [{ wait: ".ghostcli-trial-card" }, { scroll: ".ghostcli-trial-card" }, { waitMs: 400 }]
  },
  {
    id: "TinboxGhostcliNoKey",
    title: "GhostCLI בלתי פעיל: אין חיבור עם מפתח — רשימת המודלים מוסתרת, \"לא עונה\" בהתראת הבדיקה",
    titleEn: "GhostCLI off: no connection with a key — the model list is hidden, \"Not answering\" on the check line",
    route: "#/settings/inbox",
    viewports: ["desktop", "phone"],
    locale: "he",
    height: { desktop: 900, phone: 1300 },
    steps: [{ wait: ".ghostcli-trial-card" }, { scroll: ".ghostcli-trial-card" }, { waitMs: 400 }]
  }
];

j.now = "2026-12-19T00:40:00.000Z";
j.mocks = [
  mock("**/api/task-inbox", baseState()),
  mock("**/api/task-inbox?*", baseState()),
  mock("**/api/task-inbox?ghost=off", offState)
];
j.boards = boards;
fs.writeFileSync(P, JSON.stringify(j, null, 2) + "\n", "utf8");
console.log("wrote", boards.length, "boards");