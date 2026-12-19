# RainGen trial (task 13, r-20261215-158): protocol and results sheet

RainGen: github.com/AhmadHassan-BTed/RainGen-RainGenerator (MIT, alpha). A physics-driven weather and environment
sound engine: a plain-text scene goes in, and never-repeating rain, wind and thunder come out as a mix, stems,
5.1/ambisonics or a live stream. It runs on the CPU only (NumPy/SciPy, with an optional Rust native core). The same
scene and seed give the same output.

Status 19.12: **not run yet.** The worktree run that wrote this file had no network and could not install anything, so
nothing was downloaded, pinned or rendered. The numbers below are empty on purpose. Run this on the PC (Roee, or a
self-work run that is allowed to download), then fill in the sheet and the verdict in RESEARCH_LOG ("2026-12-19 RainGen").

## 1. Install (optional side tool, no core dependency)
- Pin to a release tag. If there is no tag, use a full commit hash. Write it here: `PIN = ________`.
- Use its own venv under the heavy-folder root (E:\KesherAI\tools\raingen\.venv), never the app's Python and never
  `packages/*`. Install from the pinned checkout. First without the Rust core, then (step 4) with it, if a wheel or
  `cargo` build is offered.
- Read the README and the CLI `--help` at the pin, and copy the real command and scene syntax into section 2. The
  syntax is not known yet; do not guess it from this file.
- Note the install size (venv plus checkout) and the time the install took.

## 2. Three scenes, 2 minutes each, fixed seed 158
| # | Scene (plain text, as RainGen expects it) | Output |
|---|---|---|
| A | tin roof, steady medium rain, gusty wind | `A-tinroof-wind.wav` |
| B | small tent in a storm: heavy rain on fabric, strong wind, distant then near thunder | `B-tent-storm.wav` |
| C | light rain in a city street: drips, gutters, far traffic | `C-city-light.wav` |

Stereo WAV, 48 kHz. For scene B, also export the stems and one 5.1 render (or ambisonics), to check the export paths
that the editors and game engines would use. Samples go to E:\KesherAI\tools\raingen\samples\, not into the repo
(audio is heavy). Name the folder in the sheet.

## 3. Measure (PowerShell, one scene at a time, nothing else heavy running)
- Wall time: `Measure-Command { <render command> }`.
- CPU: sample `Get-Counter '\Processor(_Total)\% Processor Time' -SampleInterval 1` during the render; write the
  mean and the peak, and the cores in use (Task Manager).
- Peak memory: the python process's peak working set.
- Real-time factor = render seconds / 120. Below 1 means faster than real time, which "live" needs.
- Repeat the same scene and seed once, and compare the hashes (`Get-FileHash`): they must be equal (reproducibility).

## 4. Results sheet (fill in)
| Scene | Rust core | Wall time (s) | RTF | CPU mean / peak | Peak RAM | Same hash on rerun |
|---|---|---|---|---|---|---|
| A | no | | | | | |
| B | no | | | | | |
| C | no | | | | | |
| B | yes | | | | | |

Quality notes (listen on headphones and on the phone's speaker): loops or audible repetition, clicks at the start and
end, how the wind sounds (synthetic or natural), how close and far the thunder sound, the city-rain realism, and how
the stems balance.

## 5. Go / no-go rule (decided before listening, so the verdict is not bent)
Go only if all of these hold:
1. Each 2-minute scene renders in no more than 60 s on the PC without the Rust core (RTF ≤ 0.5), or with the Rust
   core if it builds from the pin without network surprises.
2. The same seed gives the same file.
3. No audible loop or click in any scene, and at least 2 of the 3 scenes are usable as ambience without changes.
4. A headless CLI or Python API that KesherAI can call with a scene file and get a file back. The phone must not need
   anything new for this (see section 6).
5. The license stays MIT at the pin.

Otherwise no-go, with the reason. Either way, look again at the next tagged release (it is alpha).

## 6. If go: tasks (do not open them before the verdict)
1. Side-tool runner in core: detect the venv, run a render as a background job with the existing local-run tracking
   (so updates wait for it), with a scene, a seed, a length and a format; files go to the chat's folder.
2. Chat tool `ambient_sound` (he/en scene words → RainGen scene), offered while the sound or video editor is active.
   Plus a ContentSkills entry for "ambience under a video" (r-20261215-151).
3. Sound and video editors: "Add ambience" makes a new track from a scene. The seed is shown, so the result can be
   rebuilt.
4. Cat 11 games: export loopable ambience and stems for Unity (WAV plus a short import note) and Unreal (WAV, 5.1 or
   ambisonics where the engine accepts it), through the existing Unity/Unreal bridges.
5. Phone over remote: the render runs on the PC. The phone only sends the scene and plays or downloads the result,
   through the routes it already uses for editor jobs. Check that on a device (DEVICE_CHECKS).
