const G = 1024 ** 3;
const two = { gpus: [{ index: 0, name: "NVIDIA GeForce RTX 4090", vramTotal: 24 * G, vramFree: 22 * G, computeCap: 8.9, fastest: true }, { index: 1, name: "NVIDIA GeForce RTX 3060", vramTotal: 12 * G, vramFree: 11 * G, computeCap: 8.6, fastest: false }], prefs: { mode: "auto" }, examples: [{ modelGb: 8, leader: null, parts: [{ index: 0, share: 100 }] }, { modelGb: 30, leader: 0, parts: [{ index: 0, share: 67 }, { index: 1, share: 33 }] }], current: "Qwen3-32B Q4_K_M", comfyGpu: null };
const sp = { ...two, prefs: { mode: "auto", use: [0] }, comfyGpu: 1, examples: [{ modelGb: 8, leader: null, parts: [{ index: 0, share: 100 }] }] };
const one = { gpus: [two.gpus[0]], prefs: { mode: "auto" }, examples: [{ modelGb: 8, leader: null, parts: [{ index: 0, share: 100 }] }], current: null };
const none = { gpus: [], prefs: { mode: "auto" }, examples: [], current: null };
const defs = [
  ["GpuSectionTwoCards", two, "הגדרות › המחשב: כרטיסי מסך — שני כרטיסים (RTX 4090 מוביל, RTX 3060), מצב אוטומטי, פיצול וחלוקת עבודה", "Settings › Computer: Graphics cards — two cards (RTX 4090 leading, RTX 3060), auto mode, split and work split"],
  ["GpuSectionChatAndComfy", sp, "כרטיסי מסך: צ׳אט על כרטיס אחד ו-ComfyUI ותמונות על השני, כך שהצ׳אט עונה בזמן שנוצרת תמונה", "Graphics cards: chat on one card, ComfyUI and pictures on the other, so the chat answers while a picture is made"],
  ["GpuSectionOneCard", one, "כרטיסי מסך: כרטיס אחד בלבד — בלי מצב, פיצול וחלוקת עבודה, והדוגמה רצה עליו לבדו", "Graphics cards: a single card — no mode, split or work split, and the example runs on it alone"],
  ["GpuSectionNone", none, "כרטיסי מסך: לא נמצא כרטיס NVIDIA, המודלים רצים על המעבד", "Graphics cards: no NVIDIA card found, models run on the processor"],
];
const boards = [];
for (const [id, json, title, titleEn] of defs) {
  for (const loc of ["he", "en"]) {
    boards.push({ id: id + (loc === "en" ? "En" : ""), title, titleEn, route: "#/settings/computer", viewports: ["desktop", "phone"], locale: loc, height: { desktop: 1000, phone: 1500 }, mocks: [{ url: "**/api/engines/gpus", method: "GET", json }], steps: [{ wait: "section.gpus, section.card h2" }, { top: "section.gpus, section.card:has(h2)" }, { waitMs: 300 }] });
  }
}
for (const b of boards) if (b.title.length > 160 || b.titleEn.length > 160) throw new Error("title too long");
require("fs").writeFileSync(__dirname + "/gpu-section.json", JSON.stringify({ group: "דפדפן ומחשב · Browser & computer", now: "2026-12-12T01:00:00Z", boards }, null, 1) + "\n");
