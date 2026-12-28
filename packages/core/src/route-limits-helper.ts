import { chmod, mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

/** The longest a screen's GET route may take, in milliseconds: the first call after start, and a repeat call. */
export const COLD_LIMIT_MS = 4000;
export const WARM_LIMIT_MS = 1000;

/** What one route's two timed calls gave. */
export interface RouteTiming {
  url: string;
  status: number;
  coldMs: number;
  warmMs: number;
}

/** Anything that answers a GET (the server's `app.inject` fits). */
export interface RouteCaller {
  get(url: string): Promise<{ statusCode: number }>;
}

/**
 * Times one GET route twice: cold (the first call), then warm (the next).
 * @param caller - Answers the GET.
 * @param url - The route, with its query.
 * @returns The status of the cold call and both times.
 */
export async function timeRoute(caller: RouteCaller, url: string): Promise<RouteTiming> {
  const t0 = performance.now();
  const first = await caller.get(url);
  const coldMs = performance.now() - t0;
  const t1 = performance.now();
  await caller.get(url);
  return { url, status: first.statusCode, coldMs, warmMs: performance.now() - t1 };
}

/**
 * Throws when a route was over a limit.
 * @param t - The timing from `timeRoute`.
 * @param cold - Cold limit in ms.
 * @param warm - Warm limit in ms.
 */
export function assertWithinLimits(t: RouteTiming, cold = COLD_LIMIT_MS, warm = WARM_LIMIT_MS): void {
  if (t.coldMs > cold) throw new Error(`${t.url} took ${Math.round(t.coldMs)} ms cold (limit ${cold} ms)`);
  if (t.warmMs > warm) throw new Error(`${t.url} took ${Math.round(t.warmMs)} ms warm (limit ${warm} ms)`);
}

/** Pads a number to a chat or task id. */
const pad = (n: number): string => String(n).padStart(6, "0");

/**
 * Fills a made-up data folder: chats in `library/conversations` and tasks in `task-inbox.json`.
 * @param dataDir - The (empty) data folder.
 * @param chats - How many chats.
 * @param tasks - How many tasks.
 */
export async function seedData(dataDir: string, chats: number, tasks: number): Promise<void> {
  const dir = join(dataDir, "library", "conversations");
  await mkdir(dir, { recursive: true });
  const now = new Date().toISOString();
  for (let start = 0; start < chats; start += 200) {
    await Promise.all(Array.from({ length: Math.min(200, chats - start) }, (_, k) => {
      const id = `chat-${pad(start + k)}`;
      const body = { id, projectId: null, title: `Made-up chat ${start + k}`, kind: "chat", modelId: "echo/echo-1", mode: "ask", messages: [], events: [], createdAt: now, updatedAt: now };
      return writeFile(join(dir, `${id}.json`), JSON.stringify(body));
    }));
  }
  const list = Array.from({ length: tasks }, (_, i) => ({
    id: `task-${pad(i)}`, title: `Made-up task ${i}`, prompt: "Made up.", status: i % 5 === 0 ? "running" : "done",
    createdAt: now, updatedAt: now,
  }));
  await writeFile(join(dataDir, "task-inbox.json"), JSON.stringify({ tasks: list }));
}

/**
 * Makes slow fake outside programs (git, nvidia-smi, ...) in a folder; each sleeps, then exits 1.
 * @param folder - Where to put them.
 * @param names - The program names.
 * @returns A PATH that finds them first.
 */
export async function slowFakePrograms(folder: string, names: string[], seconds = 2): Promise<string> {
  await mkdir(folder, { recursive: true });
  for (const name of names) {
    if (process.platform === "win32") {
      await writeFile(join(folder, `${name}.cmd`), `@echo off\r\nping -n ${seconds + 1} 127.0.0.1 >nul\r\nexit /b 1\r\n`);
    } else {
      const file = join(folder, name);
      await writeFile(file, `#!/bin/sh\nsleep ${seconds}\nexit 1\n`);
      await chmod(file, 0o755);
    }
  }
  return `${folder}${delimiter}${process.env.PATH ?? ""}`;
}
