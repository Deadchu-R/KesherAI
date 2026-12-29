import type { FastifyInstance } from "fastify";
import { DiskScanTask, EXIT_HASH_MISMATCH, EXIT_LINK, EXIT_NOT_ADMIN } from "../disk-task.js";
import { isLocalRequest } from "../request-origin.js";

/** Why giving or removing the permission failed, in both languages. */
function failure(code: number): { error: string; errorHe: string } {
  if (code === EXIT_NOT_ADMIN) return { error: "This Windows account is not an administrator, so the permission cannot be given from it.", errorHe: "חשבון Windows הזה אינו מנהל מערכת, ולכן אי אפשר לתת ממנו את ההרשאה." };
  if (code === EXIT_HASH_MISMATCH) return { error: "The scanner did not match this version's checksum, so nothing was installed.", errorHe: "הסורק לא תואם לטביעת האצבע של הגרסה הזו, ולכן שום דבר לא הותקן." };
  if (code === EXIT_LINK) return { error: "The install folder is a link, so nothing was installed.", errorHe: "תיקיית ההתקנה היא קישור, ולכן שום דבר לא הותקן." };
  return { error: "Windows permission was not given, or the step failed.", errorHe: "האישור של Windows לא ניתן, או שהפעולה נכשלה." };
}

/**
 * Giving and removing the permission to scan without a prompt (disk-task.ts). Only a confirmed tap on the computer
 * itself: a phone, or anything that reaches the server from outside, is refused.
 */
export function diskScanPermissionRoutes(app: FastifyInstance, task: DiskScanTask): void {
  app.post<{ Body: { allow?: unknown; confirm?: unknown } }>("/api/pc-health/disk/scan-permission", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "This can only be done at the computer itself.", errorHe: "אפשר לעשות את זה רק במחשב עצמו." });
    const { allow, confirm } = req.body ?? {};
    if (typeof allow !== "boolean" || confirm !== true) return reply.code(400).send({ error: "Confirm the change first." });
    const code = allow ? await task.allow() : await task.remove();
    if (code !== 0) return reply.code(409).send(failure(code));
    return { scanPermission: (await task.status()) ?? "unavailable" };
  });
}
