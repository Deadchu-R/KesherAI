# Kaggle worker guide

How a KesherAI batch worker must behave on Kaggle. Source: research r-20261126-01 (Gemini, 26.11) and the
Kaggle Acceptable Use Policy research of 23.12. The numbers come from community reports and Kaggle docs and can
change; check them before building on them.

## Rule first
- A persistent worker (always on, waiting for work from the hub) is against Kaggle's rules (server farming).
  The exact AUP clause is still to be quoted (see WORK_LIST, Kaggle items).
- Allowed shape: a short, scheduled batch job that takes one batch of non-sensitive tasks, runs, reports and exits.
- Never send secrets, keys, tokens or private user data to a Kaggle notebook.

## Session limits
- GPU: 2x NVIDIA T4. The P100 was retired on 15.9.2026.
- Weekly GPU quota: about 30 hours, reset weekly. It depends on demand, so read the remaining quota in the
  notebook page before a big batch.
- One session runs at most 12 hours. Plan each batch to finish well inside that (aim for 9 hours or less).
- Disk: only `/kaggle/working` survives as notebook output; everything else is lost when the session ends.

## Idle timeouts
- An interactive session is stopped after about 20 to 60 minutes with no code running or edited.
- A scheduled or committed ("Save & Run All") run is not interactive: it ends when the code ends or at the 12 hour
  limit. Use these for batches, not an open interactive session.
- Do not use keep-alive tricks (fake activity, ping loops). They break the rules above.

## Checkpointing
A session can end at any time (quota, idle, 12 hour limit), so every batch must be resumable.
1. Write progress to `/kaggle/working` after each task (finished task ids, partial results, branch names pushed).
   For training: save a checkpoint every N steps (optimizer state included), keep the last 2.
2. Keep the checkpoint small and non-sensitive; the notebook output is limited in size.
3. Export when the run ends: the notebook output is saved on a committed run. Download it with
   `kaggle kernels output <owner>/<kernel> -p <empty folder>` (into a new, empty folder).
4. Resume: push the next run with `kaggle kernels push -p <folder>`, with the checkpoint attached as a dataset or
   kernel output input. The worker reads the checkpoint first, skips finished task ids, and continues.
5. Report to the hub before exiting (finished, failed, left over), so the hub can hand the rest to the next batch.

## Before building
- Measure model startup time and tokens/s on one T4 first.
- Verify the AUP clause on long-running and outbound workers (open item in WORK_LIST).
