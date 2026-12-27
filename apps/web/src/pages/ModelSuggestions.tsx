/**
 * The two "recommended for this computer" cards of the wide Models screen (design board DesktopRedesignModels):
 * download and run, download only, or the running download with Cancel.
 */
import { useState } from "react";
import { pickSetup } from "@kesher/shared";
import { api } from "../api";
import { ACTIVE, DownloadBar, useDownloads } from "../Downloads";
import type { Estimate } from "../Estimate";
import { getLocale, t, he$ } from "../i18n";
import { toast } from "../library";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

export interface Suggested {
  id: string; name: string; repo: string; filePattern: string; sizeGb: number; goodForCode: boolean; downloaded: boolean;
  note: Record<string, string> & { en: string }; estimate: Estimate;
}

/** Downloads the model's file without loading it (the same file and place "Download and run" uses). */
async function downloadOnly(m: Suggested): Promise<void> {
  const files = await api<Array<{ path: string }>>(`/api/hub/files?repo=${encodeURIComponent(m.repo)}`);
  const file = files.find((f) => new RegExp(m.filePattern, "i").test(f.path));
  if (!file) throw new Error(`No file matching ${m.filePattern} in ${m.repo}`);
  await api("/api/downloads", { method: "POST", body: { repo: m.repo, path: file.path, category: "chat" } });
}

/**
 * Up to two models this computer does not have yet, the balanced setup's picks first.
 *
 * @param p.code - Only models that are good at code (the Code tab).
 */
export function ModelSuggestions({ models, code, busy, onRun }: { models: Suggested[]; code?: boolean; busy: boolean; onRun: (id: string) => void }) {
  const downloads = useDownloads();
  const [asking, setAsking] = useState("");
  const picks = pickSetup(models.map((m) => ({ ...m, rating: m.estimate.rating })), "balanced");
  const rank = (m: Suggested) => (m.id === (code ? picks.code : picks.chat) ? 0 : m.id === picks.chat || m.id === picks.code ? 1 : 2);
  const shown = models.filter((m) => !m.downloaded && m.estimate.rating !== "too-big" && (!code || m.goodForCode)).sort((a, b) => rank(a) - rank(b)).slice(0, 2);
  if (!shown.length) return null;
  return (
    <section className="models-suggest" aria-label={L("מומלצים למחשב הזה", "Recommended for this computer")}>
      <h2>{L("מומלצים למחשב הזה", "Recommended for this computer")}</h2>
      <div className="models-suggest-grid">
        {shown.map((m) => {
          const job = downloads.find((j) => ACTIVE.has(j.status) && j.url?.includes(`/${m.repo}/resolve/`));
          return (
            <Card variant="card" key={m.id} className="stack">
              <div className="row">
                <strong className="grow" dir="auto">{m.name}</strong>
                <span className="muted small" dir="ltr">{m.sizeGb} GB</span>
              </div>
              <span className="muted small">{m.note[getLocale()] ?? m.note.en}</span>
              <div className="row">
                {job ? (
                  <>
                    <span className="pill">{L("יורד", "Downloading")}{job.total ? ` ${Math.floor((100 * job.received) / job.total)}%` : ""}</span>
                    <Button type="button" onClick={() => void api(`/api/downloads/${job.id}`, { method: "DELETE" })}>{t("cancel")}</Button>
                  </>
                ) : (
                  <>
                    <Button variant="primary" type="button" disabled={busy} onClick={() => onRun(m.id)}>{t("downloadAndRun")}</Button>
                    <button type="button" disabled={asking === m.id} onClick={() => {
                      setAsking(m.id);
                      void downloadOnly(m).catch((e: Error) => toast(e.message)).finally(() => setAsking(""));
                    }}>{t("download")} · <bdi dir="ltr">{m.sizeGb} GB</bdi></button>
                  </>
                )}
              </div>
              {!job && <DownloadBar repo={m.repo} />}
            </Card>
          );
        })}
      </div>
    </section>
  );
}
