import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { clearImmediate, setImmediate } from "node:timers";
import { setImmediate as yieldLoop, setTimeout as sleep } from "node:timers/promises";

import console from "node:console";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { CanvasStore } from "../../../packages/core/src/canvas.ts";
import { DeckStore } from "../../../packages/core/src/decks.ts";
import { DocStore } from "../../../packages/core/src/docs.ts";
import { SqliteHistoryStore } from "../../../packages/core/src/history-db.ts";
import { Pages } from "../../../packages/core/src/pages.ts";
import { canvasRoutes } from "../../../packages/core/src/routes/canvas.ts";
import { deckRoutes } from "../../../packages/core/src/routes/decks.ts";
import { docRoutes } from "../../../packages/core/src/routes/docs.ts";
import { historyRoutes } from "../../../packages/core/src/routes/history.ts";
import { pagesRoutes } from "../../../packages/core/src/routes/pages.ts";
import { sheetRoutes } from "../../../packages/core/src/routes/sheets.ts";
import { SheetStore } from "../../../packages/core/src/sheets.ts";
import { addr } from "../../../packages/shared/src/sheet.ts";

const requireCore = createRequire(new URL("../../../packages/core/package.json", import.meta.url));
const Fastify = requireCore("fastify");

const samples = 11;
const warmups = 3;
function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

// An immediate on each turn records when the main thread could next yield.
// The final tick also catches work when a response completes in one turn.
async function measure(run) {
  const start = performance.now();
  let previous = start;
  let peak = 0;
  function tick() {
    const now = performance.now();
    peak = Math.max(peak, now - previous);
    previous = now;
    immediate = setImmediate(tick);
  }
  let immediate = setImmediate(tick);
  try {
    const response = await run();
    const elapsed = performance.now() - start;
    await yieldLoop();
    return { peak, elapsed, response };
  } finally {
    clearImmediate(immediate);
  }
}

async function sample(run, verify = () => {}) {
  const stalls = [];
  const requests = [];
  for (let i = -warmups; i < samples; i += 1) {
    const { peak, elapsed, response } = await measure(run);
    verify(response);
    if (i >= 0) {
      stalls.push(peak);
      requests.push(elapsed);
    }
  }
  return { stall: median(stalls), elapsed: median(requests) };
}

async function setup(app, dir, db) {
  const canvases = new CanvasStore(join(dir, "canvas"));
  const decks = new DeckStore(join(dir, "decks"));
  const docs = new DocStore(join(dir, "docs"));
  const pages = new Pages(join(dir, "pages"));
  const sheets = new SheetStore(join(dir, "sheets"));
  const history = new SqliteHistoryStore(db);

  // Register only the route groups backed by these fixtures. No server bootstrap.
  await canvasRoutes(app, canvases, () => undefined);
  await deckRoutes(app, decks);
  await docRoutes(app, docs);
  await pagesRoutes(app, {}, pages);
  await sheetRoutes(app, sheets);
  await historyRoutes(app, history);

  const count = 24;
  const body = "sample text ".repeat(16_000);
  const elements = Array.from({ length: 2000 }, (_, i) => ({
    id: `shape-${i}`, type: "rectangle", x: i % 50 * 20, y: Math.floor(i / 50) * 20,
    width: 18, height: 18, strokeColor: "#000000", backgroundColor: "#ffffff",
  }));
  const slides = Array.from({ length: 20 }, (_, i) => ({
    title: `Slide ${i}`, bullets: ["Example point"], notes: "sample notes ".repeat(250),
  }));
  const cells = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [
    addr(i % 20, Math.floor(i / 20)), `Sample value ${i}`,
  ]));

  let canvas;
  let sheet;
  for (let i = 0; i < count; i += 1) {
    const title = `Sample ${i}`;
    const created = await canvases.create(title);
    canvas = await canvases.save(created.id, elements, created.rev);
    await decks.create({ title, slides });
    await docs.create({ title, body });
    await pages.save({ title, content: body });
    sheet = await sheets.create({ title, cells });
  }

  const log = "sample history ".repeat(1000);
  for (let i = 0; i < 1000; i += 1) {
    await history.put({
      kind: "task", id: `task-${i}`, title: `Task ${i}`,
      updatedAt: new Date(i * 1000).toISOString(), text: log + "benchmark",
    });
  }

  // Check actual fixture results outside the timed window.
  const lengthIs = (length, key) => (json) => assert.equal((key ? json[key] : json).length, length);
  const collection = (name) => ({
    route: `/api/${name}`, verify: lengthIs(count, name === "pages" ? undefined : name),
  });
  const canvasSave = {
    method: "PUT", route: "/api/canvases/:id", url: `/api/canvases/${canvas.id}`,
    payload: () => ({ elements, rev: canvas.rev }),
    verify: (json) => {
      assert.equal(json.elements.length, elements.length);
      assert.equal(json.rev, canvas.rev + 1);
      canvas = json;
    },
  };
  return [
    ...["canvases", "decks", "docs", "pages", "sheets"].map(collection),
    {
      route: "/api/history", url: "/api/history?q=benchmark&limit=100", verify: lengthIs(100, "items"),
    },
    {
      route: "/api/history/changes", url: "/api/history/changes?limit=50",
      verify: lengthIs(50, "changes"),
    },
    {
      route: "/api/history/:kind/:id", url: "/api/history/task/task-0",
      verify: (json) => assert.equal(json.text, log + "benchmark"),
    },
    canvasSave,
    {
      route: "/api/canvases/:id", url: `/api/canvases/${canvas.id}`, verify: lengthIs(elements.length, "elements"),
    },
    {
      route: "/api/sheets/:id", url: `/api/sheets/${sheet.id}`,
      verify: (json) => assert.equal(Object.keys(json.cells).length, 20_000),
    },
    {
      method: "POST", route: "/api/sheets", payload: () => ({ title: "Import sample", cells }),
      verify: (json) => assert.equal(Object.keys(json.cells).length, 20_000),
    },
  ];
}

const app = Fastify();
const db = new DatabaseSync(":memory:");
const dir = await mkdtemp(fileURLToPath(new URL("./route-stalls-", import.meta.url)));
try {
  const routes = await setup(app, dir, db);
  await app.ready();
  const idle = await sample(() => sleep(20));
  const results = [];
  for (const { method = "GET", route, url = route, payload, verify } of routes) {
    const request = { method, url };
    if (payload) {
      request.headers = { "content-type": "application/json" };
      request.payload = JSON.stringify(payload());
    }
    const result = await sample(() => {
      // Supply serialized request bodies so timing excludes client-side encoding.
      return app.inject(request);
    }, (response) => {
      assert.equal(response.statusCode, 200, `${method} ${route}`);
      verify(response.json());
      if (payload) request.payload = JSON.stringify(payload());
    });
    results.push({ route: `${method} ${route}`, ...result });
  }
  console.log(`Idle event-loop gap: ${idle.stall.toFixed(2)} ms (median peak over 20 ms)`);
  console.log("| Route | Loop stall (ms) | Request (ms) |");
  console.log("| --- | ---: | ---: |");
  for (const { route, stall, elapsed } of results.sort((a, b) => b.stall - a.stall)) {
    console.log(`| \`${route}\` | ${stall.toFixed(2)} | ${elapsed.toFixed(2)} |`);
  }
} finally {
  await app.close();
  db.close();
  await rm(dir, { recursive: true, force: true });
}
