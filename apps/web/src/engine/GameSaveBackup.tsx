import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { sizeText } from "./GameCheckpoints";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A game profile: where saves live and how they are backed up. */
export interface GameSaveProfile {
  id: string;
  name: string;
  engine: "unity" | "unreal" | "godot" | "other";
  project: string;
  savePath: string;
  /** Last backup ISO timestamp, or null if never. */
  lastBackupAt: string | null;
  /** Last sync ISO timestamp, or null if never. */
  lastSyncAt: string | null;
  /** Whether auto-backup is on. */
  autoBackup: boolean;
}

/** One snapshot of a profile's saves. */
export interface GameSaveSnapshot {
  id: string;
  profileId: string;
  at: string;
  label: string;
  files: number;
  bytes: number;
}

const ENGINE_LABEL: Record<GameSaveProfile["engine"], [string, string]> = {
  unity: ["Unity", "Unity"],
  unreal: ["Unreal", "Unreal"],
  godot: ["Godot", "Godot"],
  other: ["אחר", "Other"],
};

const when = (iso: string | null) => {
  if (!iso) return L("מעולם לא", "Never");
  return new Date(iso).toLocaleString(getLocale() === "he" ? "he-IL" : undefined, { dateStyle: "short", timeStyle: "short" });
};

/** Status dot and text for a profile. */
function statusOf(p: GameSaveProfile): { dot: "ok" | "warn" | "off"; text: string } {
  if (!p.lastBackupAt) return { dot: "off", text: L("לא גובה מעולם", "Never backed up") };
  const age = Date.now() - new Date(p.lastBackupAt).getTime();
  if (age > 7 * 24 * 60 * 60 * 1000) return { dot: "warn", text: L(`גיבוי אחרון לפני ${Math.floor(age / 86400000)} ימים`, `Last backup ${Math.floor(age / 86400000)} days ago`) };
  return { dot: "ok", text: L(`גובה ${when(p.lastBackupAt)}`, `Backed up ${when(p.lastBackupAt)}`) };
}

/**
 * The Game Save Backup panel: manage game profiles, browse their snapshots, restore one, and see backup/sync status.
 * Opens as a side panel beside the chat or full screen on the phone.
 *
 * @param props.item.id - Optional profile id to open directly.
 * @param props.full - Whether the panel is full-screen.
 * @param props.onFull - Toggle full-screen.
 */
export function GameSaveBackupPanel({ item, full, onFull }: SurfacePanelProps) {
  const [profiles, setProfiles] = useState<GameSaveProfile[]>([]);
  const [snapshots, setSnapshots] = useState<Record<string, GameSaveSnapshot[]>>({});
  const [openProfile, setOpenProfile] = useState<string>(item.id || "");
  const [editing, setEditing] = useState<GameSaveProfile | null>(null);
  const [busy, setBusy] = useState("");
  const [restoring, setRestoring] = useState("");

  const loadProfiles = () =>
    void api<GameSaveProfile[]>("/api/games/save-profiles").then(setProfiles, (e: Error) => toast(e.message));

  const loadSnapshots = (profileId: string) => {
    if (snapshots[profileId]) return;
    void api<GameSaveSnapshot[]>(`/api/games/save-profiles/${encodeURIComponent(profileId)}/snapshots`).then(
      (list) => setSnapshots((prev) => ({ ...prev, [profileId]: list })),
      (e: Error) => toast(e.message),
    );
  };

  useEffect(() => {
    loadProfiles();
  }, []);

  useEffect(() => {
    if (openProfile) loadSnapshots(openProfile);
  }, [openProfile]);

  const saveProfile = (p: GameSaveProfile) => {
    setBusy(p.id || "new");
    void api<GameSaveProfile>("/api/games/save-profiles", { method: "PUT", body: p })
      .then(() => {
        toast(L("הפרופיל נשמר", "Profile saved"));
        setEditing(null);
        loadProfiles();
      }, (e: Error) => toast(e.message))
      .finally(() => setBusy(""));
  };

  const deleteProfile = (id: string) => {
    if (!confirm(L("למחוק את הפרופיל? הגיבויים שלו יישארו על הדיסק.", "Delete this profile? Its backups stay on disk."))) return;
    void api(`/api/games/save-profiles/${encodeURIComponent(id)}`, { method: "DELETE" }).then(loadProfiles, (e: Error) => toast(e.message));
  };

  const restoreSnapshot = (snap: GameSaveSnapshot) => {
    if (!confirm(L(`לשחזר ${snap.files} קבצים מהגיבוי של ${when(snap.at)}? הקבצים הנוכחיים יישמרו קודם.`, `Restore ${snap.files} file(s) from the backup at ${when(snap.at)}? Current files are kept first.`))) return;
    setRestoring(snap.id);
    void api<{ restored: number }>(`/api/games/save-profiles/${encodeURIComponent(snap.profileId)}/snapshots/${encodeURIComponent(snap.id)}/restore`, { method: "POST" })
      .then((r) => toast(L(`שוחזרו ${r.restored} קבצים`, `Restored ${r.restored} file(s)`)), (e: Error) => toast(e.message))
      .finally(() => setRestoring(""));
  };

  const newProfile = (): GameSaveProfile => ({
    id: "",
    name: "",
    engine: "unity",
    project: "",
    savePath: "",
    lastBackupAt: null,
    lastSyncAt: null,
    autoBackup: true,
  });

  return (
    <div className={`game-save-panel${full ? " full" : ""}`} dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <div className="hd">
        <b className="grow">{L("גיבוי שמירות משחק", "Game Save Backup")}</b>
        <button type="button" className="ghost small" onClick={onFull} aria-label={L("מסך מלא", "Full screen")}>⛶</button>
      </div>

      {editing ? (
        <form className="stack game-save-edit" onSubmit={(e) => { e.preventDefault(); saveProfile(editing); }}>
          <label className="row">
            <span>{L("שם", "Name")}</span>
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required />
          </label>
          <label className="row">
            <span>{L("מנוע", "Engine")}</span>
            <select value={editing.engine} onChange={(e) => setEditing({ ...editing, engine: e.target.value as GameSaveProfile["engine"] })}>
              {(Object.keys(ENGINE_LABEL) as GameSaveProfile["engine"][]).map((k) => (
                <option key={k} value={k}>{L(...ENGINE_LABEL[k])}</option>
              ))}
            </select>
          </label>
          <label className="row">
            <span>{L("תיקיית פרויקט", "Project folder")}</span>
            <input value={editing.project} onChange={(e) => setEditing({ ...editing, project: e.target.value })} dir="ltr" />
          </label>
          <label className="row">
            <span>{L("תיקיית שמירות", "Saves folder")}</span>
            <input value={editing.savePath} onChange={(e) => setEditing({ ...editing, savePath: e.target.value })} dir="ltr" required />
          </label>
          <label className="row">
            <input type="checkbox" checked={editing.autoBackup} onChange={(e) => setEditing({ ...editing, autoBackup: e.target.checked })} />
            <span>{L("גיבוי אוטומטי", "Auto backup")}</span>
          </label>
          <div className="row wrap">
            <button type="submit" className="primary" disabled={busy === (editing.id || "new")}>{L("שמור", "Save")}</button>
            <button type="button" onClick={() => setEditing(null)}>{L("ביטול", "Cancel")}</button>
          </div>
        </form>
      ) : (
        <>
          <div className="row wrap game-save-toolbar">
            <button type="button" className="primary small" onClick={() => setEditing(newProfile())}>+ {L("פרופיל חדש", "New profile")}</button>
            <button type="button" className="small" onClick={loadProfiles}>↻</button>
          </div>

          {!profiles.length && <p className="muted small">{L("אין פרופילים עדיין. הוסף אחד כדי להתחיל לגבות שמירות.", "No profiles yet. Add one to start backing up saves.")}</p>}

          <ul className="game-save-profiles">
            {profiles.map((p) => {
              const st = statusOf(p);
              const isOpen = openProfile === p.id;
              return (
                <li key={p.id} className="game-save-profile">
                  <button type="button" className="game-save-profile-head" aria-expanded={isOpen} onClick={() => setOpenProfile(isOpen ? "" : p.id)}>
                    <span className={`dot ${st.dot}`} aria-hidden />
                    <span className="grow" dir="auto">
                      <b>{p.name || L("ללא שם", "Untitled")}</b>
                      <span className="muted small">{L(...ENGINE_LABEL[p.engine])} · {st.text}</span>
                    </span>
                    <span className="row small">
                      <button type="button" className="ghost small" onClick={(e) => { e.stopPropagation(); setEditing(p); }} title={L("ערוך", "Edit")}>✎</button>
                      <button type="button" className="ghost small danger" onClick={(e) => { e.stopPropagation(); deleteProfile(p.id); }} title={L("מחק", "Delete")}>🗑</button>
                    </span>
                  </button>
                  {isOpen && (
                    <div className="game-save-profile-body">
                      <p className="muted small" dir="ltr">{p.savePath}</p>
                      <div className="row wrap small muted">
                        <span>{L("סנכרון אחרון:", "Last sync:")} {when(p.lastSyncAt)}</span>
                        <span>{L("גיבוי אוטומטי:", "Auto backup:")} {p.autoBackup ? L("פעיל", "On") : L("כבוי", "Off")}</span>
                      </div>
                      {(() => {
                                                const list = snapshots[p.id];
                                                if (!list) return <p className="muted small">…</p>;
                                                if (!list.length) return <p className="muted small">{L("אין גיבויים עדיין.", "No backups yet.")}</p>;
                                                return (
                                                  <ul className="game-save-snaps">
                                                    {list.map((s) => (
                                                      <li key={s.id} className="game-save-snap">
                                                        <span className="mono small" dir="ltr">{when(s.at)}</span>
                                                        <span className="small" dir="auto">{s.label || L("ללא תיאור", "No description")}</span>
                                                        <span className="muted small">{s.files} {L("קבצים", "files")} · {sizeText(s.bytes)}</span>
                                                        <button type="button" className="small" disabled={restoring === s.id} onClick={() => restoreSnapshot(s)}>↺ {L("שחזר", "Restore")}</button>
                                                      </li>
                                                    ))}
                                                  </ul>
                                                );
                                              })()}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * The inline chat card for a game-save backup item: shows the profile name, status dot and last backup time,
 * and opens the panel on click.
 */
export function GameSaveBackupCard({ item }: SurfaceCardProps) {
  const [profile, setProfile] = useState<GameSaveProfile | null>(null);
  useEffect(() => {
    if (!item.id) return;
    void api<GameSaveProfile[]>(`/api/games/save-profiles?id=${encodeURIComponent(item.id)}`).then(
      (list) => setProfile(list[0] ?? null),
      () => undefined,
    );
  }, [item.id]);

  const st = profile ? statusOf(profile) : { dot: "off" as const, text: L("לא ידוע", "Unknown") };
  return (
    <div className="game-save-card row" dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <span className={`dot ${st.dot}`} aria-hidden />
      <span className="grow">
        <b dir="auto">{profile?.name || item.title || L("גיבוי שמירות", "Game save backup")}</b>
        <span className="muted small">{st.text}</span>
      </span>
    </div>
  );
}