import fs from "node:fs";

const out = "tools/design/scenarios/personas-page.json";

// 41 personas: 40 drawn at first (step 40), 1 hidden behind "Show more (1 more)".
// Groups: agent (agentWhen), knowledge (knowledge), chat (plain). The filter
// shows only when personas.length > 1, so all boards get the Segmented control.
const mk = (i, kind) => {
  const base = {
    id: `p${i}`,
    name: `פרסונה ${i}`,
    icon: "🎭",
    instructions: `הוראות לדוגמה לפרסונה ${i}: עונה בעברית, קצר וברור, ומציע צעד אחד להמשך.`,
  };
  if (kind === "agent") return { ...base, agentWhen: "לבדוק קוד Unity לבעיות ביצועים", modelId: "llamacpp/Qwen3.8-27B-Q4" };
  if (kind === "knowledge") return { ...base, knowledge: "מאגר ידע לדוגמה", modelId: "llamacpp/Qwen3.8-27B-Q4" };
  return base;
};
const personas = [];
for (let i = 1; i <= 41; i++) {
  const kind = i <= 14 ? "agent" : i <= 28 ? "knowledge" : "chat";
  personas.push(mk(i, kind));
}

const templates = [
  { name: "Unity mentor", icon: "🎮", instructions: "Mentor for Unity work: explain the scene, then the fix.", starters: ["How do I fix this error?"] },
  { name: "Code reviewer", icon: "🔍", instructions: "Review code for bugs and readability, one issue at a time." },
  { name: "Translator", icon: "🌐", instructions: "Translate between Hebrew and English, keep the tone." },
  { name: "Editor", icon: "✏️", instructions: "Edit Hebrew text: fix grammar, keep the voice." },
  { name: "Teacher", icon: "📚", instructions: "Explain simply, as to a 12-year-old, with one example." },
];

const mock = {
  url: "**/api/personas",
  method: "GET",
  json: { personas, templates },
};

const board = (id, title, titleEn, locale, steps) => ({
  id,
  title,
  titleEn,
  route: "#/personas",
  viewports: ["desktop", "phone"],
  height: { desktop: 1000, phone: 1700 },
  locale,
  mocks: [mock],
  steps,
});

const heSteps = [
  { local: { key: "kesher-token", value: "design" } },
  { wait: ".page.personas" },
  { wait: ".persona-card" },
  { wait: ".show-more-rows" },
  { scroll: ".show-more-rows" },
];

const enSteps = [
  { local: { key: "kesher-token", value: "design" } },
  { wait: ".page.personas" },
  { wait: ".persona-card" },
  { wait: ".show-more-rows" },
  { scroll: ".show-more-rows" },
];

const doc = {
  group: "פרסונות · Personas",
  now: "2026-12-25T22:45:00Z",
  mocks: [],
  boards: [
    board(
      "PersonasPageWindowed",
      "פרסונות: 41 פרסונות בקבוצות \"סוכנים\", \"עם מאגר ידע\" ו\"שיחה\"; 40 הראשונים מוצגים ובסוף \"הצג עוד (1 נוסף)\"",
      "Personas: 41 personas grouped \"Agents\", \"With a knowledge base\" and \"Chat\"; the first 40 show, and at the end \"Show more (1 more)\"",
      "he",
      heSteps,
    ),
    board(
      "PersonasPageWindowedEn",
      "Personas: 41 personas grouped \"Agents\", \"With a knowledge base\" and \"Chat\"; the first 40 show, and at the end \"Show more (1 more)\"",
      "Personas: 41 personas grouped \"Agents\", \"With a knowledge base\" and \"Chat\"; the first 40 show, and at the end \"Show more (1 more)\"",
      "en",
      enSteps,
    ),
  ],
};

fs.writeFileSync(out, JSON.stringify(doc, null, 1) + "\n");
console.log("wrote", out, "personas:", personas.length);
