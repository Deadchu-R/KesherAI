/**
 * `/v1/chat-search` against the app's `/api/conversations/search` (which searches in TypeScript: kesherd is off in a new
 * data folder). kesherd answers the whole passage and unrounded scores; the app's last steps (ordering ties by the chat
 * list, the snippet, two decimals) are applied to its answer here, as conversation-search.ts applies them.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { snippet } from "../../../packages/core/src/conversation-search.js";

const chat = (id, day, title, texts, more = {}) => ({
  id,
  projectId: null,
  title,
  kind: "chat",
  modelId: "made/up",
  mode: "ask",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: `2026-01-${day}T00:00:00.000Z`,
  messages: [],
  events: texts.map((text, i) => ({ type: i % 2 ? "assistant" : "user", text, seq: i + 1, turn: 1, at: "2026-01-01T00:00:00.000Z" })),
  ...more,
});

const CHATS = [
  chat("c-rome", "05", "Trip to Rome", ["Which museums in Rome are worth a morning?", "The Borghese gallery, booked ahead."], { tags: ["travel", "italy"] }),
  chat("c-bread", "04", "Bread", ["איך מכינים לחם מחמצת בבית?", "מערבבים קמח ומים ומחכים. The oven must be very hot."]),
  chat("c-long", "03", "Notes", ["Tell me about ovens.", `${"filler words here. ".repeat(150)}The oven in Rome was clay.`]),
  chat("c-hidden", "06", "Secret", ["Rome oven, but incognito."], { incognito: true }),
];
const incognito = CHATS.filter((c) => c.incognito).map((c) => c.id);

export const watch = ["library/conversations"];

/** @param {string} dir - The data folder. */
export async function seed(dir) {
  await mkdir(join(dir, "library", "conversations"), { recursive: true });
  for (const c of CHATS) {
    const text = JSON.stringify(c);
    await writeFile(join(dir, "library", "conversations", `${c.id}.json`), c.id === "c-long" ? gzipSync(text) : text);
  }
}

/** One word changed in kesherd's copy. */
export async function plant(dir) {
  const file = join(dir, "library", "conversations", "c-rome.json");
  await writeFile(file, (await readFile(file, "utf8")).replace("Borghese", "Vatican"));
}

const view = (h, text) => ({ id: h.id, seq: h.seq, role: h.role, score: h.score, snippet: text, guest: h.guest || "" });

export const cases = ["museums Rome", "לחם מחמצת", "oven", "Borghese gallery", "travel", "nothingmatches"].map((q) => ({
  name: `search ${q}`,
  app: { url: `/api/conversations/search?${new URLSearchParams({ q, limit: "3" })}` },
  kesherd: (dir) => ({ url: `/v1/chat-search?${new URLSearchParams({ dir: join(dir, "library"), q, limit: "3", skip: incognito.join(",") })}` }),
  fromApp: (hits) => hits.map((h) => view(h, h.snippet)),
  fromKesherd: (body) => {
    const updated = new Map(CHATS.map((c) => [c.id, c.updatedAt]));
    return [...body.hits]
      .sort((a, b) => b.score - a.score || updated.get(b.id).localeCompare(updated.get(a.id)))
      .slice(0, 3)
      .map((h) => view({ ...h, score: Math.round(h.score * 100) / 100 }, snippet(h.text, q)));
  },
}));
