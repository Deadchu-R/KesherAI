# Board PcHealthDiskDriveChips: drive chips (new)

Screen: PC Health > Disk manager, a row of drive chips above the drive map and treemap, plus the macOS/Linux variant. Also as an in-chat card.

## What it does
Lists every drive KesherAI can manage (C:, E:, USB, mounted volumes on Mac/Linux). Tapping a chip loads that drive (`?drive=`), the treemap and rules follow it.

## Content
- Chip: drive letter or volume name (isolated LTR), a thin usage bar with the percent as text, free space ("48 GB free" / "48 GB פנויים"), a small icon for the type (system, data, removable, network), and a state word for low space ("Almost full" / "כמעט מלא") so colour is never the only signal.
- Selected chip clearly raised with the accent ring; others plain. A "Rescan" icon button per chip.
- States: one drive only (chip row still shown, no switching), 5 drives (the row scrolls sideways on the phone with a visible fade at the edge, wraps on the computer), a drive that cannot be read ("Not available" with the reason), scanning (named, with percent).
- macOS/Linux variant: volume names like `/Volumes/Data`, note "Quarantine is kept on the same volume (.kesher_trash)" / "ההסגר נשמר באותו כרך".
- Phone alert entry: when opened from the "drive almost full" notification (`#/health/disk`), the drive map is scrolled into view and its chip highlighted once.

## Layout
- 1280: chips in a single row, 220 px each, under the page title.
- 390: horizontally scrollable chip row, 160 px chips, 44 px tall touch targets; no text escapes the chip (name truncates, full name in a line under the row for the selected chip).
- Draw Hebrew and English at both widths, plus the in-chat card (selected chip + free space + "Open disk map").
