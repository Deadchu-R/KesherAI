/**
 * The chat's `design_publish_status` tool (Roee, 4.12): where "Publish all to folder" writes, whether that folder can be
 * written to, how many approved designs wait and what the last batch did. Read only: the batch itself is a button on the
 * Designs tab (it acts directly, no model). Its result opens the "design-publish" surface, a status card in the message
 * (apps/web/src/pages/DesignPublishFolder.tsx `PublishStatusCard`). The model reads counts and the folder path only.
 */
import type { AgentTool } from "@kesher/agent";
import type { DriveView } from "./design-drive-ledger.js";
import type { DesignProposals } from "./design-proposals.js";

/** The surface data kind the tool sets (the web side's `DESIGN_PUBLISH_KIND`). */
export const DESIGN_PUBLISH_KIND = "design-publish";

/**
 * The status as text for the model (English; the card shows the owner's language).
 *
 * @param s - What {@link DesignProposals.publishStatus} returned.
 */
export function designPublishText(s: Awaited<ReturnType<DesignProposals["publishStatus"]>>): string {
  const lines = [
    `Publish folder: ${s.dir}${s.isDefault ? " (default)" : ""}; ${s.check.writable ? "writable" : `NOT writable: ${s.check.reason}`}${s.check.looksLikeDrive ? "; looks like a Google Drive folder" : ""}.`,
    `Google Drive upload: ${s.drive.on ? "on" : s.drive.available ? "off" : "off (not signed in to Google)"}.`,
    `Approved designs waiting to be published: ${s.approved}.`,
    ...(s.lastDrive ? [driveText(s.lastDrive)] : []),
    s.lastBatch ? `Last batch ${s.lastBatch.batchId} at ${s.lastBatch.at}: ${s.lastBatch.written} written, ${s.lastBatch.failed.length} failed${s.lastBatch.failed[0] ? ` (${s.lastBatch.failed[0].error})` : ""}.` : "No batch has run yet.",
  ];
  return lines.join("\n");
}

/**
 * The last batch's Google Drive copy as one line for the model: how many files are up, the folder link and what is left.
 *
 * @param v - What {@link DesignProposals.publishStatus} gave as `lastDrive`.
 */
export function driveText(v: DriveView): string {
  const left = v.pending.length ? `; ${v.pending.length} not up yet (${v.pending.slice(0, 3).map((p) => (p.error ? `${p.file}: ${p.error}` : p.file)).join(", ")}${v.pending.length > 3 ? ", ..." : ""}), design_drive_retry sends them` : "";
  return `Last batch in Google Drive: ${v.uploaded} of ${v.total} files${v.link ? `, folder ${v.link}` : ""}, ${v.designs.length} design folders${left}.`;
}

/**
 * @param d - Where the status comes from (undefined while the design store is not ready).
 * @returns `design_publish_status` (read only) and `design_drive_retry` (sends the files of the last batch that are not in Google Drive yet).
 */
export function designPublishTools(d: { store: () => DesignProposals | undefined; now?: () => number }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "design_publish_status",
        description: "Shows the Designs tab's publish folder: its path, whether it can be written to, how many approved designs wait to be published and what the last 'Publish all to folder' batch wrote or failed to write. Read only; the batch is a button on the Designs tab.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const store = d.store();
        if (!store) return { output: "The design store is not ready yet.", isError: true };
        const at = (d.now ?? Date.now)();
        return { output: designPublishText(await store.publishStatus()), surface: { kind: DESIGN_PUBLISH_KIND, data: { at } } };
      },
    },
    {
      risk: "write",
      spec: {
        name: "design_drive_retry",
        description: "Finishes the last 'Publish all to folder' batch's copy in the user's Google Drive: only the files that are not in Drive yet are sent (never twice), with the Google sign-in the app already has. Use it when design_publish_status says some files are not up yet.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const store = d.store();
        if (!store) return { output: "The design store is not ready yet.", isError: true };
        try {
          const r = await store.retryDrive();
          const at = (d.now ?? Date.now)();
          return { output: `${r.run.uploaded} file(s) uploaded now, ${r.run.failed.length} failed. ${driveText(r.view)}`, surface: { kind: DESIGN_PUBLISH_KIND, data: { at } } };
        } catch (e) {
          return { output: (e as Error).message, isError: true };
        }
      },
    },
  ];
}
