/**
 * Whether a chat-checks job is running, shared by the checks runner and the run guard's rescue hints (which are made
 * at start-up, long before the checks): while it runs, rescue hints skip the local model, and any local call that
 * still overlaps is counted so the check's result can say the GPU was shared (29.11: 374 s instead of 181 s).
 */
export const gpuShare = {
  /** A chat-checks job is running. */
  checks: false,
  /** Local-model calls that overlapped the running job. */
  overlaps: 0,
};
