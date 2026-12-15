import type { FastifyInstance } from "fastify";
import "@fastify/websocket";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import type { KesherServices } from "../services.js";
import { PHONES, chosenPhones, phoneNote, summarize, type Phone } from "../phones.js";
import { adbPath, readPluggedPhone } from "../android-phone.js";
import { LogcatCrash, logcatEntry, logcatFilter } from "../android-logcat.js";
import { androidTools } from "../unreal-tools.js";

// Keep user regex execution off the server event loop. The pattern is data, never worker source.
const REGEX_WORKER = `
  const { parentPort, workerData } = require('node:worker_threads');
  const pattern = new RegExp(workerData, 'u');
  parentPort.on('message', (messages) => parentPort.postMessage(messages.map(message => pattern.test(message))));
`;

async function openUsbLogcat(signal: AbortSignal): Promise<Readable> {
  const bin = adbPath((await androidTools()).sdk);
  signal.throwIfAborted();
  const adb = spawn(bin, ["-d", "logcat", "-b", "main", "-b", "system", "-b", "crash", "-v", "threadtime", "-T", "100"], {
    signal, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
  });
  const stdout = adb.stdout.setEncoding("utf8");
  adb.on("error", (error) => stdout.destroy(signal.aborted ? undefined : error));
  return stdout;
}

/**
 * Target phones (Settings → For developers): the catalog, the chosen
 * phones, and reading the phone plugged in by USB.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 * @param openLogcat - Opens the logcat output for the lifetime of the WebSocket.
 */
export async function phoneRoutes(app: FastifyInstance, s: KesherServices, openLogcat = openUsbLogcat): Promise<void> {
  const view = () => {
    const chosen = chosenPhones(s.config.phones.targets, s.config.phones.custom as Phone[]);
    return {
      catalog: PHONES,
      custom: s.config.phones.custom,
      targets: s.config.phones.targets,
      ...(chosen.length ? { summary: summarize(chosen), brief: phoneNote(chosen) } : {}),
    };
  };

  app.get("/api/phones", async () => view());

  let liveStreams = 0;
  app.get<{ Querystring: Parameters<typeof logcatFilter>[0] }>("/api/phones/logcat", { websocket: true, logLevel: "silent" }, async (socket, req) => {
    const stop = new AbortController();
    socket.on("close", () => stop.abort());
    socket.on("error", () => stop.abort());
    const send = (event: object) => {
      if (socket.readyState !== socket.OPEN || socket.bufferedAmount > 1024 * 1024) {
        stop.abort();
        socket.close(1013);
        return;
      }
      socket.send(JSON.stringify(event));
    };
    let filter: ReturnType<typeof logcatFilter>;
    try {
      filter = logcatFilter(req.query);
    } catch {
      send({ type: "error", code: "filter" });
      socket.close(1008);
      return;
    }
    if (liveStreams >= 4) {
      send({ type: "error", code: "busy" });
      socket.close(1013);
      return;
    }
    liveStreams++;
    let worker: Worker | undefined;
    let problem = "adb";
    try {
      const stdout = await openLogcat(stop.signal);
      if (stop.signal.aborted) return;
      if (filter.regex) {
        worker = new Worker(REGEX_WORKER, { eval: true, workerData: filter.regex });
        worker.on("error", () => socket.close(1011));
      }
      const crash = new LogcatCrash(filter.pid);
      let partial = "";
      for await (const chunk of stdout) {
        if (stop.signal.aborted) break;
        const rows = (partial + String(chunk)).split("\n");
        partial = rows.pop() ?? "";
        if (partial.length > 32_768) break;
        const candidates = [];
        let report: string | undefined;
        for (const row of rows) {
          const entry = logcatEntry(row.trimEnd());
          if (!entry) continue;
          report = crash.add(entry) ?? report;
          if ((!filter.pid || entry.pid === filter.pid) && (!filter.tag || filter.tag === entry.tag) && entry.severity >= filter.minimum) candidates.push(entry);
        }
        if (report) send({ type: "crash", report });
        if (!candidates.length || stop.signal.aborted) continue;
        let lines = candidates.map((entry) => entry.text);
        if (worker) {
          problem = "regex";
          const result = once(worker, "message", { signal: AbortSignal.any([stop.signal, AbortSignal.timeout(2000)]) });
          worker.postMessage(candidates.map((entry) => entry.message));
          const [matches] = await result as [boolean[]];
          lines = lines.filter((_, i) => matches[i]);
          problem = "adb";
        }
        if (lines.length) send({ type: "lines", lines });
      }
      if (!stop.signal.aborted) send({ type: "error", code: "adb" });
    } catch {
      if (!stop.signal.aborted) send({ type: "error", code: problem });
    } finally {
      liveStreams--;
      stop.abort();
      if (worker) void worker.terminate();
      socket.close();
    }
  });

  /** The chosen phones (ids from the catalog or read over USB). */
  app.put<{ Body: { targets?: unknown } }>("/api/phones/targets", async (req, reply) => {
    const known = new Set([...PHONES, ...s.config.phones.custom].map((p) => p.id));
    if (!Array.isArray(req.body?.targets)) return reply.code(400).send({ error: "Send the list of phone ids." });
    s.config.phones.targets = [...new Set(req.body.targets.filter((t): t is string => typeof t === "string" && known.has(t)))].slice(0, 40);
    await s.saveConfig();
    return view();
  });

  /** Reads the phone plugged in now and adds it (chosen) to the list. */
  let reading = false;
  app.post("/api/phones/detect", async (_req, reply) => {
    // One read at a time (each runs adb and dumpsys on the phone).
    if (reading) return reply.code(429).send({ error: "Already reading the phone." });
    reading = true;
    const r = await readPluggedPhone().finally(() => (reading = false));
    if (!r.phone) return reply.code(409).send({ error: r.problem ?? "No phone." });
    const p = r.phone;
    s.config.phones.custom = [p, ...s.config.phones.custom.filter((c) => c.id !== p.id)].slice(0, 20);
    if (!s.config.phones.targets.includes(p.id)) s.config.phones.targets = [...s.config.phones.targets, p.id].slice(0, 40);
    await s.saveConfig();
    return { ...view(), detected: p };
  });

  /** Removes a phone read over USB. */
  app.delete<{ Params: { id: string } }>("/api/phones/custom/:id", async (req) => {
    s.config.phones.custom = s.config.phones.custom.filter((c) => c.id !== req.params.id);
    s.config.phones.targets = s.config.phones.targets.filter((t) => t !== req.params.id);
    await s.saveConfig();
    return view();
  });
}
