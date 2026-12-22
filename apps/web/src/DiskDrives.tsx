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
 * @param loading - The list is still being read: shows placeholder chips.
 * @param error - The list could not be read: shows the message and, with `onRetry`, a retry button.
 * @param onRetry - Called by the retry button of the error state.
 * @param showEmpty - With no drives at all, shows a short note instead of nothing.
 * @param compact - The card form for chat messages (max 560 px); the same layout inside `#in-chat`.
 */
export function DiskDrives({ drives, active, onPick, loading, error, onRetry, showEmpty, compact }: { drives: DriveItem[]; active: string; onPick: (root: string) => void; loading?: boolean; error?: string; onRetry?: () => void; showEmpty?: boolean; compact?: boolean }) {
  const cls = `disk-drives${compact ? " disk-drives-compact" : ""}`;
  if (loading) {
    return (
      <div className={cls} role="status" aria-busy="true" aria-label={L("טוען כוננים", "Loading drives")}>
        {[0, 1, 2].map((i) => <span key={i} className="disk-drive disk-drive-skeleton" aria-hidden="true" />)}
      </div>
    );
  }
  if (error) {
    return (
      <div className={`${cls} disk-drives-error`} role="alert">
        <span className="small" dir="auto">{L("לא הצלחתי לקרוא את הכוננים", "Could not read the drives")}: {error}</span>
        {onRetry ? <button type="button" className="disk-drive" onClick={onRetry}>{L("נסו שוב", "Try again")}</button> : null}
      </div>
    );
  }
  if (drives.length === 0 && showEmpty) {
    return <div className={`${cls} muted small`} role="status" dir="auto">{L("לא נמצאו כוננים", "No drives found")}</div>;
  }
  if (drives.length < 2) return null;
  return (
    <div className={cls} role="tablist" aria-label={L("כוננים", "Drives")}>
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
