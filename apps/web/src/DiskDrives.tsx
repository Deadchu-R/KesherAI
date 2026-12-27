import { L, size } from "./disk-ui";
import { Button } from "./ui/Button";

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
 */
export function DiskDrives({ drives, active, onPick }: { drives: DriveItem[]; active: string; onPick: (root: string) => void }) {
  if (drives.length < 2) return null;
  return (
    <div className="disk-drives" role="tablist" aria-label={L("כוננים", "Drives")}>
      {drives.map((d) => {
        const on = (d.system ? "" : d.root) === active;
        return (
          <Button key={d.root} type="button" role="tab" aria-selected={on} className={`disk-drive${on ? " on" : ""}`} onClick={() => onPick(d.system ? "" : d.root)}>
            <bdi dir="ltr" className="disk-drive-name">{d.label}</bdi>
            <span className="muted small disk-drive-sub" dir="auto">
              {d.free !== undefined && d.total ? L(`${size(d.free)} פנויים`, `${size(d.free)} free`) : ""}
              {d.indexed ? "" : L(" · לא נסרק", " · not scanned")}
            </span>
          </Button>
        );
      })}
    </div>
  );
}
