# Collaboration plan (live co-editing)

Decision for KesherAI's live co-editing between the PC, the phone and any collaborator without an engine
(GE-10 in `docs/research/SYNTHESIS-2026-11-22.md`; c-12 Part B, c-39).

## Decision

**Server-authoritative last-writer-wins per property, plus a soft lock while dragging.**

- The server (`packages/core/src/scene-edits.ts`) is the single source of truth for every scene property
  (position, rotation, scale, visibility, material slot). Each property carries its own version; when two
  writes arrive, the later timestamp wins for that property only, so unrelated edits never collide.
- While a participant drags an object or holds a transform gizmo, the server grants a **soft lock** on that
  object (`packages/core/src/collab-locks.ts`, default TTL 30 s, renewed by the drag stream). A second writer
  sees "taken by Dana" instead of silently overwriting, and the chip in the stand-in shows who holds it.
- Locks are soft: they expire when not renewed, so a dropped connection never leaves anything stuck, and the
  project's owner can always take a lock over.
- **No Yjs / Automerge for transforms.** CRDTs are kept for text-only surfaces (chat, docs); scene transforms
  stay as plain numbers with the server deciding order. Reasons: the existing stand-in and engine bridges
  already speak JSON ops, the conflict surface is small (one object at a time), and the soft-lock model gives
  the UX we want (visible ownership, no surprise merges) without the bundle and tuning cost of a transform
  CRDT.

## What is built

- Soft locks: `packages/core/src/collab-locks.ts` (pure logic, injected clock, snapshot/restore), tested in
  `collab-locks.test.ts`.
- Scene edits with per-property versions and drag locking: `packages/core/src/scene-edits.ts`, tested in
  `scene-edits.test.ts`.
- Stand-in UI chips showing who holds each scene: `apps/web/src/SceneLockChip.tsx` + `useSceneLocks`, used by
  `apps/web/src/StandInScenes.tsx` (`OwnerSceneLocks`).
- Server routes: `/api/projects/:id/locks` (list/take/release), wired through `routes/games.ts`.

## What is left (step 2, M — AGY)

- Presence: show other participants' cursors / cameras in the stand-in and in the 3D editor viewport, with
  colour matching the lock chip.
- Camera sharing: one participant can hand their current view to another ("follow me"), useful for phone ↔ PC.
- Soft-lock chips inside the 3D editor itself (not only the Scenes list): Unity overlay, Unreal viewport widget,
  Godot addon panel.
- Two-tab and phone-as-participant check: open the same project in two browser tabs and on the phone, drag in
  one, see the chip and the refusal in the others.

## Dependencies

- GE-9 (revision tokens and resource locks) — provides the lease/heartbeat shape that GE-10 reuses for the
  drag lock. GE-9 is NEW in the synthesis; the soft-lock book here is the first concrete piece.