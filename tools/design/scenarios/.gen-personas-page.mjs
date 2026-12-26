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

const chatBoard = (id, title, titleEn, locale, convId, userText, assistantText) => ({
  id,
  title,
  titleEn,
  route: `#/c/${convId}`,
  viewports: ["desktop", "phone"],
  height: { desktop: 1000, phone: 1700 },
  locale,
  mocks: [
    {
      url: `**/api/conversations/${convId}`,
      method: "GET",
      json: {
        id: convId,
        projectId: null,
        title: locale === "he" ? "פרסונות" : "Personas",
        kind: "chat",
        modelId: "llamacpp/Qwen3.8-27B-Q4",
        mode: "ask",
        createdAt: { $ago: "30m" },
        updatedAt: { $ago: "2m" },
        messageCount: 4,
        session: {
          id: convId,
          status: "idle",
          modelId: "llamacpp/Qwen3.8-27B-Q4",
          mode: "ask",
          pendingApprovals: [],
          pendingQuestions: [],
          canUndo: false,
          grants: [],
          queued: [],
          contextTokens: 32768,
        },
        events: [
          { seq: 1, at: { $ago: "6m" }, type: "user", text: userText },
          {
            seq: 2,
            at: { $ago: "5m" },
            type: "tool_call",
            callId: `${convId}k0`,
            name: "open_in_chat",
            input: { item: "#/personas" },
          },
          {
            seq: 3,
            at: { $ago: "5m" },
            type: "tool_result",
            callId: `${convId}k0`,
            name: "open_in_chat",
            ok: true,
            output: "Opened in the chat: #/personas\nThe user sees it in the side panel.",
          },
          { seq: 4, at: { $ago: "4m" }, type: "assistant", turn: 1, text: assistantText },
        ],
      },
    },
    { url: `**/api/conversations/${convId}/helpers`, json: { runs: [], agents: [] } },
    {
      url: `**/api/conversations/${convId}/events*`,
      body: ": hi\n\n",
      contentType: "text/event-stream",
    },
    { url: "**/api/comfy/live", json: { installed: false, up: false, managed: false, running: 0, pending: 0 } },
    { url: "**/api/models", json: { models: [{ id: "llamacpp/Qwen3.8-27B-Q4", name: "Qwen3.8 27B", providerId: "llamacpp", context: 32768 }] } },
    { url: "**/api/plugins/ui", json: { pages: [], panels: [], surfaces: [], styles: [], composerActions: [] } },
    mock,
    { url: "**/api/personas/found", json: { found: [] } },
  ],
  steps: [
    { local: { key: "kesher-token", value: "design" } },
    { wait: ".item-card" },
    { click: ".item-card" },
    { wait: ".page-panel-body" },
    { wait: ".page-panel-body .persona-card" },
    { wait: ".page-panel-body .show-more-rows" },
    { scroll: ".page-panel-body .show-more-rows" },
  ],
});

const doc = {
  group: "פרסונות · Personas",
  now: "2026-12-26T09:20:00Z",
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
    chatBoard(
      "PersonasPageInChat",
      "פרסונות בצ'אט: כרטיס #/personas, ולחיצה פותחת את העמוד בפאנל הצד (בטלפון: גיליון); 40 הראשונים ובסוף \"הצג עוד (1 נוסף)\"",
      "Personas in a chat: the #/personas card; a tap opens the page in the side panel (a sheet on the phone); first 40, then \"Show more (1 more)\"",
      "he",
      "pns1",
      "תפתח לי את הפרסונות",
      "פתחתי בצד.",
    ),
    chatBoard(
      "PersonasPageInChatEn",
      "Personas in a chat: the #/personas card; a tap opens the page in the side panel (a sheet on the phone); first 40, then \"Show more (1 more)\"",
      "Personas in a chat: the #/personas card; a tap opens the page in the side panel (a sheet on the phone); first 40, then \"Show more (1 more)\"",
      "en",
      "pns2",
      "Open the personas",
      "Opened it on the side.",
    ),
  ],
};

fs.writeFileSync(out, JSON.stringify(doc, null, 1) + "\n");
console.log("wrote", out, "personas:", personas.length);
