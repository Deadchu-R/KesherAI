# KesherAI PC Health: a full disk manager…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#27 — KesherAI PC Health: A Full Disk Manager That Finds and Fixes What Fills the Drive by Itself

## 1. Executive Summary
A truly autonomous **PC Health & Disk Manager** inside **KesherAI** must solve two distinct engineering problems: **sub-3-second whole-drive visibility** (knowing *what* is filling the disk and *what grew* since last week without stalling the PC) and **zero-regret autonomous remediation** (reclaiming tens of gigabytes of caches, superseded Windows updates, orphaned build artifacts, and duplicates without deleting user data or breaking OS stability).

Studying the seven reference utilities—**WizTree**, **TreeSize**, **WinDirStat**, **SpaceSniffer**, **CCleaner / BleachBit**, **Windows Storage Sense**, and **Disk Cleanup (`cleanmgr.exe` / DISM)**—reveals a clear architectural split:
* **Scanning:** Raw NTFS `$MFT` sector reading (WizTree) scans 1,000,000+ files in **1–3 seconds**, whereas Win32 directory traversal (`FindFirstFile`, classic WinDirStat/SpaceSniffer) takes **30–180 seconds**. Combining a one-time raw `$MFT` scan with **USN Change Journal (`FSCTL_READ_USN_JOURNAL`)** tailing gives KesherAI instant live "what just filled my drive?" awareness with near-zero CPU overhead.
* **Cleaning:** Proprietary registry cleaners (CCleaner) carry high risk and user distrust, whereas declarative open-source rule engines (`CleanerML` / `winapp2.ini` via BleachBit), official OS handlers (`cleanmgr` `StateFlags`, `DISM /StartComponentCleanup`, Storage Sense policies), and developer-aware artifact rules (`node_modules`, `target/`, `.gradle`, Docker/HF/Ollama model caches) safely recover far more space with deterministic rollback.

---

## 2. Competitor & Built-In Tool Analysis

### A. WizTree (Antibody Software)
* **Link:** [diskanalyzer.com](https://diskanalyzer.com/)
* **How it works end-to-end:** Opens the raw NTFS volume (`\\.\C:`) with Administrator privileges and reads the **Master File Table (`$MFT`)** sequentially in large contiguous disk reads rather than calling Windows filesystem APIs per file. It builds an in-memory parent-child tree from MFT file reference numbers, distinguishes **Logical Size** vs. **Allocated Size** (accounting for 4 KB clusters, resident files <900 bytes inside the MFT, NTFS compression, and hardlinks), and renders a flat folder tree, top-1,000 largest files view, and squarified cushion treemap. Falls back to standard folder traversal on non-NTFS / network drives.

### B. TreeSize Free & Professional (JAM Software)
* **Link:** [jam-software.com/treesize/features.shtml](https://www.jam-software.com/treesize/features.shtml)
* **How it works end-to-end:** Uses MFT scanning on local NTFS volumes and multithreaded traversal (2 threads in Free, up to 32 in Pro) on network/cloud shares (SMB, S3, WebDAV, VHDX). Differentiates itself with **XML/snapshot diffing** ("which folders grew since last scan?"), **NTFS hardlink deduplication** (replacing identical files with hardlinks without breaking paths), **per-branch NTFS/LZX compression**, and **file-age distribution** histograms.

### C. WinDirStat (Open Source, v2.9+)
* **Links:** [windirstat.net](https://windirstat.net/) | [apps.microsoft.com/detail/9ph1gl95p3wf](https://apps.microsoft.com/detail/9ph1gl95p3wf)
* **How it works end-to-end:** Historically famous for single-threaded `FindFirstFile` recursion + cushion treemap visualization. Modern **WinDirStat 2.x (v2.9.3, late 2026)** added elevated **direct NTFS volume scanning**, flame graphs and sunburst charts alongside treemaps, sparse-hash + SHA duplicate detection, NTFS hardlink deduplication, and custom user-defined cleanup shell commands.

### D. SpaceSniffer (Uderzo Software)
* **Link:** [uderzo.it/main_products/space_sniffer/](http://www.uderzo.it/main_products/space_sniffer/)
* **How it works end-to-end:** Uses multithreaded Win32 directory scanning paired with **live incremental treemap animation** (rectangles resize smoothly as threads discover subdirectories) and **real-time filesystem watching** (`ReadDirectoryChangesW`), flashing treemap blocks when background processes write or delete files. Supports interactive filter syntax (`>100mb`, `*.log`, `older:1y`).

### E. CCleaner & Open-Source Alternative BleachBit
* **Links:** [opensourcealternatives.to/item/bleachbit](https://www.opensourcealternatives.to/item/bleachbit) | [bleachbit.org](https://www.bleachbit.org/)
* **How they work end-to-end:** Both match known application cache/log paths using declarative rule databases—**`CleanerML` XML** in BleachBit (GPL-3.0) and community **`winapp2.ini`** definitions (compatible with both CCleaner and BleachBit). BleachBit enforces a **Preview-first** dry run and locks risky "Deep Scan" rules behind an explicit Expert Mode guard. CCleaner bundles proprietary registry cleaning, startup management, and background smart-cleaning monitors, whereas BleachBit avoids registry surgery entirely and exposes a scriptable CLI (`bleachbit_console.exe --clean ...`).

### F. Windows Storage Sense & Disk Cleanup (`cleanmgr.exe` / DISM)
* **Links:** [learn.microsoft.com/en-us/troubleshoot/windows-server/backup-and-storage/automating-disk-cleanup-tool](https://learn.microsoft.com/en-us/troubleshoot/windows-server/backup-and-storage/automating-disk-cleanup-tool) | [github.com/dundee/gdu](https://github.com/dundee/gdu)
* **How they work end-to-end:**
  * **Disk Cleanup (`cleanmgr.exe`):** Enumerates COM volume cache handlers registered under `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\VolumeCaches\*` (Windows Update Cleanup, Delivery Optimization, DirectX Shader Cache, Recycle Bin, Temporary Setup Files). Supports headless automation via `cleanmgr /sageset:N` (writes `StateFlagsNNNN` DWORDs) followed by `cleanmgr /sagerun:N`.
  * **DISM Component Store Cleanup:** `DISM /Online /Cleanup-Image /StartComponentCleanup` (and `/ResetBase`) safely purges superseded `WinSxS` packages that ordinary file deletion cannot touch.
  * **Windows Storage Sense:** Background OS policy engine (`HKCU\Software\Microsoft\Windows\CurrentVersion\StorageSense\Parameters\StoragePolicy`) triggered automatically on low free space or schedule to purge Temp files, Recycle Bin items older than N days, and dehydrate OneDrive cloud-backed files.

---

## 3. What to Take and What to Leave for KesherAI

### What to Take
* **Raw NTFS `$MFT` Scan + USN Journal Live Delta (WizTree + SpaceSniffer):** Read `$MFT` directly via elevated helper (`ntfs-mft` / `usn-journal-rs` in Rust) for <3 s full-drive scans, then subscribe to `FSCTL_READ_USN_JOURNAL` so KesherAI detects runaway log/cache growth in real time without rescanning the drive.
* **Snapshot Growth Diffing (TreeSize):** Store compact SQLite directory-size snapshots so KesherAI can answer *"What ate 40 GB since Tuesday?"* immediately.
* **Declarative Rule Engine + OS Native Handlers (BleachBit `CleanerML` + `cleanmgr` / `DISM`):** Delegate Windows system/update cleanup to official `cleanmgr /sagerun` and `DISM /StartComponentCleanup`, and execute app/dev cache cleanup using auditable `CleanerML`-compatible rules + developer workspace detectors (`node_modules`, `.venv`, `target/`, Unreal `DerivedDataCache` / `Intermediate`, Docker/Ollama unused blobs).
* **Tiered Autonomy with Preview & Reversible Trash:** Auto-clean only **Tier 1 (Zero-Risk Regenerable Caches)** silently on schedule/low-disk threshold, move **Tier 2 (Stale Downloads / Orphaned Dev Artifacts)** to a time-boxed staging/Recycle Bin, and require one-click user confirmation for **Tier 3 (Large Personal Media / Duplicates / `WinSxS /ResetBase`)**.

### What to Leave
* **Leave out Windows Registry Cleaning (CCleaner style):** Saves zero meaningful disk space (<1 MB) and risks breaking COM registrations or installed apps.
* **Leave out Unthrottled Full-Disk SHA-256 Duplicate Hashing on Every Scan:** Hashing every file on a 2 TB drive thrashing I/O takes hours. Only hash files that share identical **Allocated Size** (and match first/last 4 KB sparse chunks) inside user-selected folders.
* **Leave out Mandatory UAC Prompts on App Launch:** Run KesherAI's main UI unprivileged; invoke a lightweight, signed **on-demand elevation helper** (or background Windows Service) *only* when executing raw `$MFT` scans or `DISM` cleanup, falling back gracefully to multi-threaded user-space traversal (`jwalk`/`rayon`) when unprivileged.

---

## 4. Concrete Plan for KesherAI

1. **Build a Cross-Platform Native Disk Scanner Binary (`kesher-disk-scan` in Rust):**
   * On Windows (elevated helper): Parse raw NTFS `$MFT` (`ntfs-mft`) to emit a compact binary/JSON tree with logical size, allocated cluster size, hardlink refcount, and last-modified timestamps in <3 seconds, plus a lightweight `usn-journal-rs` watcher for real-time growth alerts.
   * On Windows (unprivileged) / macOS (APFS `getattrlistbulk`) / Linux (`ext4`/`btrfs` reflink-aware traversal like `gdu`): Fall back to parallel `jwalk` traversal.
2. **Persist Time-Series Directory Snapshots in SQLite:**
   Store top-level and 4-level-deep folder aggregates per scan in SQLite (`scans`, `dir_nodes`) to power instant **"Fastest Growing Folders"** and **"Space Timeline"** views without re-reading the drive.
3. **Implement a 3-Tier Autonomous Cleanup & Policy Engine (`DiskRemediationEngine.ts`):**
   * **Tier 1 (Auto-Safe):** Browser/GPU shader caches, OS Temp, CrashDumps, `cleanmgr /sagerun` handlers, `DISM /StartComponentCleanup`, and package manager caches (`npm`, `pip`, `cargo` cache)—executable autonomously when free space drops below threshold (e.g., <15% or <30 GB).
   * **Tier 2 (Reversible Staging):** Stale `node_modules` / Unreal `Intermediate` / `Saved` folders untouched >60 days and old installers in `Downloads`—moved to Recycle Bin or a 7-day `.kesher_trash` quarantine.
   * **Tier 3 (AI-Guided Review):** Large video/ISO files, sparse-hash verified duplicates (with hardlink deduplication option), and LLM/ComfyUI model weights—presented in chat with exact space savings and one-click approval.
4. **Integrate an AI "Unknown Folder & Bloat Explainer" Tool:**
   When a top space-consuming folder is not matched by deterministic rules, pass only its anonymized folder name, parent path pattern, file extensions, and age distribution to KesherAI's LLM to identify the owning software and rate deletion safety (`safe_cache`, `rebuildable_dev`, `user_data`).
5. **Ship a Responsive Treemap + Actionable Cleanup Card UI:**
   Render a canvas/WebGL squarified treemap synced with a sortable folder tree, growth badges (`+18.4 GB this week`), and a **"Reclaim X GB Now"** summary card on desktop (and remote disk health alerts on KesherAI's mobile companion).

---

## 5. Language and Runtime Suitability

| Component | Recommended Language / Runtime | Rationale |
| :--- | :--- | :--- |
| **Raw `$MFT` Reader, USN Watcher & Parallel Scanner** | **Rust (`ntfs-mft`, `usn-journal-rs`, `jwalk`, `rayon`)** | Direct Win32 `DeviceIoControl` / raw volume sector access without CLR/.NET overhead (~15–25 MB RSS), sub-3-second MFT parsing, and native macOS/Linux fallback in one binary. |
| **Cleanup Orchestrator, Rule Parser & AI Classifier** | **TypeScript (Node.js / Electron Desktop Core)** | Parses `CleanerML` / JSON rules, invokes `cleanmgr.exe` / `DISM.exe` safely, queries KesherAI's local/cloud LLM for unknown folders, and syncs mobile notifications. |
| **Snapshot History & Quarantine Ledger** | **SQLite (WAL mode)** | Stores historical folder-size snapshots for growth diffing and logs every moved/deleted path for 1-click undo/restore. |
| **Interactive Treemap & PC Health Dashboard** | **TypeScript + React + HTML5 Canvas** | Renders 50,000+ treemap rectangles smoothly at 60 FPS without DOM node bloat. |

---

## Public Sources Named
1. **WizTree Official Site** — [diskanalyzer.com](https://diskanalyzer.com/)
2. **JAM Software — TreeSize Features** — [jam-software.com/treesize/features.shtml](https://www.jam-software.com/treesize/features.shtml)
3. **WinDirStat Official Site & v2.9 Microsoft Store Release Notes** — [windirstat.net](https://windirstat.net/) & [apps.microsoft.com/detail/9ph1gl95p3wf](https://apps.microsoft.com/detail/9ph1gl95p3wf)
4. **SpaceSniffer Official Documentation** — [uderzo.it/main_products/space_sniffer/](http://www.uderzo.it/main_products/space_sniffer/)
5. **BleachBit Open-Source Cleaner** — [opensourcealternatives.to/item/bleachbit](https://www.opensourcealternatives.to/item/bleachbit) & [bleachbit.org](https://www.bleachbit.org/)
6. **Microsoft Learn — Automating Disk Cleanup (`cleanmgr.exe` `/sageset` & `/sagerun`)** — [learn.microsoft.com/en-us/troubleshoot/windows-server/backup-and-storage/automating-disk-cleanup-tool](https://learn.microsoft.com/en-us/troubleshoot/windows-server/backup-and-storage/automating-disk-cleanup-tool)
7. **`gdu` Cross-Platform Disk Usage Analyzer (APFS/btrfs Reflink Handling)** — [github.com/dundee/gdu](https://github.com/dundee/gdu)

Tasks: [L] Build cross-platform Rust disk scanner (`kesher-disk-scan`) supporting elevated raw NTFS `$MFT` parsing, USN journal change tailing, and unprivileged parallel traversal; [M] Persist directory size snapshots in SQLite and compute week-over-week folder growth deltas; [M] Implement 3-tier remediation engine integrating `CleanerML` rules, `cleanmgr /sagerun`, `DISM /StartComponentCleanup`, and Recycle Bin quarantine; [S] Add AI unknown-folder classifier using anonymized path/extension metadata and safety tiers; [M] Build Canvas squarified treemap and one-click "Reclaim Space" PC Health UI in KesherAI.

## Sources

- [WizTree Official Disk Space Analyzer](https://diskanalyzer.com/)
- [TreeSize Professional Features - JAM Software](https://www.jam-software.com/treesize/features.shtml)
- [WinDirStat - Windows Directory Statistics](https://windirstat.net/)
- [BleachBit: Open Source Alternative to CCleaner](https://www.opensourcealternatives.to/item/bleachbit)
- [Automating Disk Cleanup tool - Microsoft Learn](https://learn.microsoft.com/en-us/troubleshoot/windows-server/backup-and-storage/automating-disk-cleanup-tool)
- [dundee/gdu - Fast disk usage analyzer](https://github.com/dundee/gdu)

## Tasks

- L: Build cross-platform Rust disk scanner (kesher-disk-scan) supporting elevated raw NTFS MFT parsing, USN journal change tailing, and parallel traversal fallback. (done when: kesher-disk-scan scans a 1M-file NTFS volume in under 3 seconds via MFT and falls back cleanly without admin rights or on macOS/Linux.)
- M: Persist directory size snapshots in SQLite and compute historical folder growth deltas. (done when: Running two scans writes directory aggregates to SQLite and accurately highlights folders with the largest byte growth delta.)
- M: Implement 3-tier remediation engine integrating CleanerML rules, cleanmgr /sagerun, DISM /StartComponentCleanup, and Recycle Bin quarantine. (done when: Triggering Tier 1 cleanup runs CleanerML rules, cleanmgr /sagerun, and DISM /StartComponentCleanup without deleting user files, while Tier 2 moves files to Recycle Bin.)
- S: Add AI unknown-folder classifier using anonymized path/extension metadata and safety tiers. (done when: Unrecognized large folders receive an AI-generated owner label and safety rating without sending private file contents to the model.)
- M: Build Canvas squarified treemap and one-click Reclaim Space PC Health UI in KesherAI. (done when: PC Health view renders a 60 FPS Canvas treemap, folder growth badges, and a working Reclaim Space button that updates freed bytes live.)

## Language and weight

- **Rust (Native Scanner + Cleanup Worker Binary):** Fastest and lightest (~15–25 MB RSS) for raw NTFS `$MFT` parsing (`ntfs-mft`), Windows USN Change Journal tailing (`usn-journal-rs`), parallel `jwalk`/`rayon` fallback scans on APFS/ext4/network shares, and safe file/hardlink operations with zero GC pauses.
- **TypeScript (Node.js / Electron / React Native UI & AI Planner):** Best for orchestrating cleanup plans, running LLM classification on unfamiliar application folders, managing approval gates, and rendering interactive squarified treemaps + folder trees across desktop and mobile companion views.
- **SQLite (WAL mode):** Lightest local store (<10 MB) for persisting scan snapshots, folder growth deltas over time, and reversible rollback/audit logs.
- **What to measure first:** Cold-cache full-drive scan time on a 1M-file NTFS volume comparing raw `$MFT` vs. `FSCTL_ENUM_USN_DATA` (target <3 seconds) and peak RSS memory during tree aggregation (target <120 MB).
