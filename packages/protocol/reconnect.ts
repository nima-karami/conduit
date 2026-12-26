export const STABLE_CONNECTION_MS = 30_000;

export function backoffWindow(attempt: number) {
  return Math.min(60_000, 1_000 * 2 ** Math.min(6, attempt));
}

// Equal jitter avoids both immediate retries and synchronized clients at the cap.
export function reconnectDelay(attempt: number, random = Math.random) {
  return jitter(backoffWindow(attempt), random);
}

// Keep time for authentication and the first presence report after a long outage.
export const RECOVERY_TIMEOUT_MS = 10_000;
export function recoveryDelay(attempt: number, random = Math.random) {
  return jitter(Math.min(8000, backoffWindow(attempt)), random);
}
function jitter(window: number, random: () => number) {
  return Math.round(window * (0.5 + random() * 0.5));
}
