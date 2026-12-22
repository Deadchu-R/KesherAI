import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createCatalogIndex, type CatalogEntry } from "./catalog-index.js";

const entries: CatalogEntry[] = [
  {
    kind: "connector", id: "sample", titleEn: "Calendar connector", titleHe: "מחבר יומן",
    descriptionEn: "Syncs meetings", descriptionHe: "מסנכרן פגישות",
    trustBadge: "verified", runtimeBadge: "remote",
  },
  {
    kind: "app", id: "sample", titleEn: "Budget app", titleHe: "יישום תקציב",
    descriptionEn: "Tracks expenses", descriptionHe: "עוקב אחר הוצאות",
    trustBadge: "first-party", runtimeBadge: "desktop",
  },
  {
    kind: "skill", id: "sample", titleEn: "Calendar summary skill", titleHe: "מיומנות סיכום",
    descriptionEn: "Summarizes meetings", descriptionHe: "מסכמת פגישות",
    trustBadge: "community", runtimeBadge: "agent",
  },
  {
    kind: "local-model", id: "sample", titleEn: "Speech model", titleHe: "מודל דיבור",
    descriptionEn: "Transcribes audio", descriptionHe: "מתמלל הקלטות",
    trustBadge: "unreviewed", runtimeBadge: "offline",
  },
];

test("catalog searches both languages and badges across all four kinds", () => {
  using db = new DatabaseSync(":memory:");
  const catalog = createCatalogIndex(db);
  for (const entry of entries) catalog.upsert(entry);

  const queries = [
    ["Calendar connector", "מחבר יומן", "syncs פגישות", "verified remote"],
    ["Budget", "יישום תקציב", "expenses הוצאות", "first-party desktop"],
    ["summary skill", "מיומנות סיכום", "summarizes פגישות", "community agent"],
    ["Speech model", "מודל דיבור", "audio הקלטות", "unreviewed offline"],
  ];
  for (const [index, entry] of entries.entries()) {
    for (const query of queries[index]) {
      assert.deepEqual(catalog.search(query).map((result) => ({ ...result })), [entry], query);
    }
  }
  assert.deepEqual(catalog.search("calendar").map((entry) => entry.kind), ["connector", "skill"]);
  assert.deepEqual(catalog.search('unknown" OR calendar*'), []);
  assert.deepEqual(catalog.search("?!"), []);
});

test("catalog updates and deletes index terms atomically and can reopen the schema", () => {
  using db = new DatabaseSync(":memory:");
  const catalog = createCatalogIndex(db);
  catalog.upsert(entries[0]);
  catalog.upsert(entries[1]);

  db.exec("BEGIN");
  catalog.upsert({ ...entries[0], titleEn: "Mail connector", titleHe: "מחבר דואר", runtimeBadge: "desktop" });
  catalog.remove("app", "sample");
  assert.equal(catalog.search("mail דואר desktop").length, 1);
  assert.deepEqual(catalog.search("calendar"), []);
  assert.deepEqual(catalog.search("budget"), []);
  db.exec("ROLLBACK");

  const reopened = createCatalogIndex(db);
  assert.equal(reopened.search("calendar remote").length, 1);
  assert.equal(reopened.search("budget").length, 1);
  assert.deepEqual(reopened.search("mail"), []);
  reopened.remove("connector", "sample");
  assert.deepEqual(reopened.search("calendar"), []);
  assert.equal(reopened.search("budget").length, 1);
});
