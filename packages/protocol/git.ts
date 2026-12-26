export type GitFailure = 'timeout' | 'not-found' | 'failed';

export const GIT_TIMEOUT = { metadata: 2000, diff: 10000, history: 5000, blame: 10000 } as const;

export const GIT_REF_READ_ATTEMPTS = 2;

// A root lookup can precede the ref reads. A bounded fallback can then follow the last attempt.
const REFS_IPC_MARGIN_MS = 3000;
export const GIT_REFS_REPLY_TIMEOUT_MS =
  GIT_TIMEOUT.diff + (GIT_REF_READ_ATTEMPTS + 1) * GIT_TIMEOUT.history + REFS_IPC_MARGIN_MS;
