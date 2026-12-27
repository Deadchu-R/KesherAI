import { useCallback, useEffect, useState } from "react";
import { MINI_APP_IFRAME_SANDBOX, type MiniAppManifest, type MiniAppPermission, type MiniAppPermissionChange } from "@kesher/shared";
import { api, withToken } from "../api";
import { toast } from "../library";
import { L } from "../disk-ui";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

/** One installed app as `GET /api/mini-apps` sends it (routes/mini-apps.ts `MiniAppView`). */
interface MiniAppView {
  id: string;
  currentVersion: number;
  latestVersion: number;
  manifest: MiniAppManifest;
  updatedAt: number;
  pending?: { version: number; changes: MiniAppPermissionChange[] };
}

/** One saved version, with what it asks for beyond the version in use. */
interface VersionRow {
  version: number;
  createdAt: number;
  permission: MiniAppPermission;
  changes: MiniAppPermissionChange[];
}

/** A move to another version that waits for the user's yes (it asks for more permissions). */
interface Ask {
  app: MiniAppView;
  version: number;
  changes: MiniAppPermissionChange[];
}

const tierName = (p: MiniAppPermission): string =>
  ({
    sandboxed: L("ארגז חול (בלי קבצים ובלי רשת)", "Sandboxed (no files, no network)"),
    files: L("קבצים", "Files"),
    network: L("רשת", "Network"),
    system: L("מערכת", "System"),
  })[p];

/** One line of the re-approval prompt. */
const changeLine = (c: MiniAppPermissionChange): string =>
  c.scope === "app"
    ? L(`האפליקציה: ${tierName(c.from!)} ← ${tierName(c.to)}`, `The app: ${tierName(c.from!)} → ${tierName(c.to)}`)
    : c.from
      ? L(`הכלי ${c.name}: ${tierName(c.from)} ← ${tierName(c.to)}`, `Tool ${c.name}: ${tierName(c.from)} → ${tierName(c.to)}`)
      : L(`כלי חדש ${c.name}: ${tierName(c.to)}`, `New tool ${c.name}: ${tierName(c.to)}`);

/**
 * Installed Mini-Apps (research r-20261201-192): every installed app with its version and permission, an update that
 * waits (with the re-approval prompt when it asks for more), rollback to any saved version, uninstall, and the app's
 * pages opened in an offline sandboxed frame. Works without the chat: every action is its own API call.
 */
export function MiniAppsPage() {
  const [apps, setApps] = useState<MiniAppView[] | undefined>();
  const [error, setError] = useState("");
  const [versions, setVersions] = useState<{ id: string; rows: VersionRow[] } | undefined>();
  const [ask, setAsk] = useState<Ask | undefined>();
  const [open, setOpen] = useState<{ id: string; page: string } | undefined>();

  const load = useCallback(() => {
    api<{ apps: MiniAppView[] }>("/api/mini-apps", { cache: "no-store" })
      .then((r) => (setApps(r.apps), setError("")))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(load, [load]);

  const showVersions = async (id: string) => {
    if (versions?.id === id) return setVersions(undefined);
    try {
      const r = await api<{ versions: VersionRow[] }>(`/api/mini-apps/${id}/versions`, { cache: "no-store" });
      setVersions({ id, rows: r.versions });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  /** Moves to `version`; asks first when it raises a permission, unless `approve` is the user's yes. */
  const use = async (app: MiniAppView, version: number, changes: MiniAppPermissionChange[], approve = false) => {
    if (changes.length && !approve) return setAsk({ app, version, changes });
    try {
      await api(`/api/mini-apps/${app.id}/use`, { method: "POST", body: { version, approve } });
      setAsk(undefined);
      setVersions(undefined);
      toast(L(`${app.manifest.name}: גרסה ${version}`, `${app.manifest.name}: version ${version}`));
      load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const uninstall = async (app: MiniAppView) => {
    if (!window.confirm(L(`להסיר את ${app.manifest.name} עם כל הגרסאות והקבצים שלה?`, `Uninstall ${app.manifest.name} with all its versions and files?`))) return;
    try {
      await api(`/api/mini-apps/${app.id}`, { method: "DELETE" });
      if (open?.id === app.id) setOpen(undefined);
      load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>{L("מיני-אפליקציות מותקנות", "Installed Mini-Apps")}</h1>
        <p className="muted">
          {L(
            "אפליקציות קטנות שנבנו בצ'אט. הן רצות בלי רשת, בתוך ארגז חול. עדכון שמבקש הרשאה נוספת מחכה לאישור שלך, ואפשר לחזור לכל גרסה קודמת.",
            "Small apps built in chat. They run offline in a sandbox. An update that asks for more permission waits for your approval, and you can go back to any earlier version.",
          )}
        </p>
      </div>
      {error && <p className="error">{error}</p>}
      {!apps && !error && <p className="page-loading">{L("טוען…", "Loading…")}</p>}
      {apps?.length === 0 && <p className="muted">{L("עוד אין מיני-אפליקציות מותקנות.", "No mini-apps installed yet.")}</p>}

      {ask && (
        <Card variant="card" role="alertdialog" aria-label={L("אישור הרשאות", "Approve permissions")}>
          <strong>{L(`${ask.app.manifest.name} גרסה ${ask.version} מבקשת עוד הרשאות:`, `${ask.app.manifest.name} version ${ask.version} asks for more permissions:`)}</strong>
          <ul>
            {ask.changes.map((c, i) => (
              <li key={i}>{changeLine(c)}</li>
            ))}
          </ul>
          <div className="row">
            <Button variant="primary" type="button" onClick={() => void use(ask.app, ask.version, ask.changes, true)}>
              {L("לאשר ולעדכן", "Approve and update")}
            </Button>
            <Button type="button" onClick={() => setAsk(undefined)}>
              {L("לא עכשיו", "Not now")}
            </Button>
          </div>
        </Card>
      )}

      {apps?.map((app) => (
        <Card variant="card" key={app.id}>
          <div className="row">
            <strong>{app.manifest.name}</strong>
            <span className="muted">
              {L(`גרסה ${app.currentVersion}`, `Version ${app.currentVersion}`)} · {tierName(app.manifest.permission)}
              {app.manifest.hotkey ? ` · ${app.manifest.hotkey}` : ""}
            </span>
          </div>
          {app.manifest.description && <p className="muted">{app.manifest.description}</p>}
          {app.pending && (
            <div className="row">
              <span>
                {L(`גרסה ${app.pending.version} מוכנה`, `Version ${app.pending.version} is ready`)}
                {app.pending.changes.length ? L(" (מבקשת עוד הרשאות)", " (asks for more permissions)") : ""}
              </span>
              <Button variant="primary" type="button" onClick={() => void use(app, app.pending!.version, app.pending!.changes)}>
                {L("לעדכן", "Update")}
              </Button>
            </div>
          )}
          <div className="row">
            {app.manifest.pages.map((p) => (
              <Button type="button" key={p.id} style={{ height: "auto", minHeight: 40, maxWidth: "100%", overflowWrap: "anywhere" }} onClick={() => setOpen(open?.id === app.id && open.page === p.id ? undefined : { id: app.id, page: p.id })}>
                {p.title}
              </Button>
            ))}
            <Button type="button" onClick={() => void showVersions(app.id)}>
              {L("גרסאות", "Versions")}
            </Button>
            <Button type="button" className="danger" onClick={() => void uninstall(app)}>
              {L("הסרה", "Uninstall")}
            </Button>
          </div>
          {versions?.id === app.id && (
            <ul>
              {versions.rows.map((v) => (
                <li key={v.version} className="row">
                  <span>
                    {L(`גרסה ${v.version}`, `Version ${v.version}`)} · {new Date(v.createdAt).toLocaleString()} · {tierName(v.permission)}
                  </span>
                  {v.version === app.currentVersion ? (
                    <span className="muted">{L("בשימוש", "In use")}</span>
                  ) : (
                    <Button type="button" onClick={() => void use(app, v.version, v.changes)}>
                      {v.version < app.currentVersion ? L("לחזור לגרסה הזו", "Roll back to this") : L("לעבור לגרסה הזו", "Use this version")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {open?.id === app.id && (
            <iframe
              title={app.manifest.name}
              sandbox={MINI_APP_IFRAME_SANDBOX}
              referrerPolicy="no-referrer"
              src={withToken(`/api/mini-apps/${app.id}/pages/${open.page}`)}
              style={{ width: "100%", height: "60vh", border: "1px solid var(--border, #8884)", borderRadius: 8, background: "#fff" }}
            />
          )}
        </Card>
      ))}
    </div>
  );
}
