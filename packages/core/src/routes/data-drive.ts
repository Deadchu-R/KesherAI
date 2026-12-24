import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { dataLayout, DATA_FOLDER, MIN_FREE_FOR_AUTO, movableFolders, moveBulkyData, pickDataDrive, planMove } from "../data-drive.js";
import { listDrives } from "../drives.js";
import { retentionStatus } from "../retention.js";
import { changeFromKesherd } from "../kesherd-settings.js";
import { treeSizes } from "../kesherd-folder-sizes.js";
import { join } from "node:path";

/** The one-time move's progress (one at a time). */
interface MoveState {
  state: "idle" | "running" | "done" | "error";
  doneBytes: number;
  totalBytes: number;
  error?: string;
}

/**
 * Settings › Storage and PC Health: the bulky data drive (data-drive.ts). `GET` shows the chosen drive, what lives
 * there, what could still be moved and what retention freed; `PUT` changes the setting (it applies at the next start);
 * `POST /move` copies the old checkpoints and caches to the data drive in the background (resumable; models and
 * projects are never moved). Works from the phone behind the usual key. The answer holds drive ids and folder names,
 * never the user's home path.
 */
export async function dataDriveRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  let move: MoveState = { state: "idle", doneBytes: 0, totalBytes: 0 };
  const view = async () => {
    const drives = (await listDrives().catch(() => [])).filter((d) => d.kind === "fixed");
    const setting = s.config.dataDrive;
    const pick = pickDataDrive(drives, setting);
    const layout = dataLayout();
    // The walks behind the sizes and the move plan run in kesherd when it is on (docs/KESHERD.md).
    const folders = layout && !layout.onSystemDrive ? movableFolders(s.paths.root) : [];
    const walked = layout ? await treeSizes([layout.tmp, layout.checkpoints, layout.downloads, layout.logs, ...folders.map((f) => join(s.paths.root, f))], s) : [];
    const [tmp = 0, checkpoints = 0, downloads = 0, logs = 0, ...moving] = walked;
    const sizes = layout ? { tmp, checkpoints, downloads, logs } : undefined;
    const plan = { folders, bytes: moving.reduce((n, b) => n + b, 0) };
    return {
      setting,
      /** The drive the next start uses (the setting's pick); `active` is the one running now. */
      next: pick.drive?.id ?? null,
      active: layout?.driveId ?? null,
      onSystemDrive: layout?.onSystemDrive ?? true,
      folder: layout && !layout.onSystemDrive ? `${layout.driveId ?? ""}${layout.driveId?.includes(":") ? "\\" : "/"}${DATA_FOLDER}` : DATA_FOLDER,
      drives: drives.map((d) => ({ id: d.id, ...(d.label ? { label: d.label } : {}), freeBytes: d.freeBytes, totalBytes: d.totalBytes, ...(d.system ? { system: true } : {}), autoEligible: !d.system && d.freeBytes > MIN_FREE_FOR_AUTO })),
      sizes: sizes ?? null,
      movable: plan,
      move,
      freed: retentionStatus(),
    };
  };
  app.get("/api/storage/data-drive", async () => view());
  app.put<{ Body: { setting?: unknown } }>("/api/storage/data-drive", async (req, reply) => {
    const v = req.body?.setting;
    if (typeof v !== "string" || v.length > 80) return reply.code(400).send({ error: "setting must be auto, system or a drive id." });
    const drives = (await listDrives().catch(() => [])).filter((d) => d.kind === "fixed");
    if (v !== "auto" && v !== "system" && !drives.some((d) => d.id === v)) return reply.code(400).send({ error: "That is not a fixed drive of this computer." });
    if (!(await changeFromKesherd("/api/storage/data-drive", req.body, { dataDrive: true }, s))) s.config.dataDrive = v;
    await s.saveConfig();
    return view();
  });
  app.post("/api/storage/data-drive/move", async (_req, reply) => {
    const layout = dataLayout();
    if (!layout || layout.onSystemDrive) return reply.code(409).send({ error: "The data drive is the system drive now: choose another drive and restart first." });
    if (move.state === "running") return reply.code(409).send({ error: "A move is already running." });
    const plan = await planMove(s.paths.root);
    move = { state: "running", doneBytes: 0, totalBytes: plan.bytes };
    void moveBulkyData(s.paths.root, layout, (n) => (move.doneBytes = n))
      .then(() => (move = { ...move, state: "done" }))
      .catch((e: Error) => (move = { ...move, state: "error", error: e.message.slice(0, 200) }));
    return view();
  });
}
