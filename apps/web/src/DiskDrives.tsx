import { L, size } from "./disk-ui";

/** One scannable drive as the PC lists it (`/api/pc-health/disk/drives`). */
export interface DriveItem {
  root: string;
  key: string;
  label: string;
  system: boolean;
  free?: number;
  total?: number;
  indexed: boolean;
  scanning: boolean;
}

/**
 * The drive chips of the disk manager (C:, D:, E:, or the home folder and mounted volumes on macOS / Linux). One tap
 * switches the whole manager to that drive's own index. Wraps onto the next line on a 390 px phone; nothing leaves its box.
 *
 * @param drives - The drives the PC lists.
 * @param active - The chosen drive's root (`""` = the system drive).
 * @param onPick - Called with the root (`""` for the system drive).
 * @param state - Optional: `"loading"`, `"empty"` or `"error"` show that card; without it, fewer than two drives render nothing.
 * @param compact - In-chat card mode (max 560 px): the same chips, tighter, inside a bordered card.
 * @param onRetry - Called by the retry button of the error state.
 */
export function DiskDrives({ drives, active, onPick, state, compact, onRetry }: { drives: DriveItem[]; active: string; onPick: (root: string) => void; state?: "loading" | "empty" | "error"; compact?: boolean; onRetry?: () => void }) {
  const cls = compact ? " disk-drives-compact" : "";
  if (state === "loading") {
    return (
      <div className={`disk-drives disk-drives-state${cls}`} role="status" aria-busy="true" aria-label={L("טוען כוננים", "Loading drives")}>
        <span className="disk-drive disk-drive-skeleton" aria-hidden="true" />
        <span className="disk-drive disk-drive-skeleton" aria-hidden="true" />
        <span className="disk-drive disk-drive-skeleton" aria-hidden="true" />
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className={`disk-drives disk-drives-state${cls}`} role="alert">
        <span className="small" dir="auto">{L("לא הצלחתי לקרוא את רשימת הכוננים.", "Could not read the drive list.")}</span>
        {onRetry ? <button type="button" className="disk-drive-retry" onClick={onRetry}>{L("נסה שוב", "Try again")}</button> : null}
      </div>
    );
  }
  if (state === "empty" || (state && drives.length === 0)) {
    return (
      <div className={`disk-drives disk-drives-state${cls}`} role="status">
        <span className="muted small" dir="auto">{L("לא נמצאו כוננים לסריקה.", "No drives found to scan.")}</span>
      </div>
    );
  }
  if (drives.length < 2) return null;
  return (
    <div className={`disk-drives${cls}`} role="tablist" aria-label={L("כוננים", "Drives")}>
      {drives.map((d) => {
        const on = (d.system ? "" : d.root) === active;
        return (
          <button key={d.root} type="button" role="tab" aria-selected={on} className={`disk-drive${on ? " on" : ""}`} onClick={() => onPick(d.system ? "" : d.root)}>
            <bdi dir="ltr" className="disk-drive-name">{d.label}</bdi>
            <span className="muted small disk-drive-sub" dir="auto">
              {d.free !== undefined && d.total ? L(`${size(d.free)} פנויים`, `${size(d.free)} free`) : ""}
              {d.indexed ? "" : L(" · לא נסרק", " · not scanned")}
            </span>
          </button>
        );
      })}
    </div>
  );
}
