import {
  SERVER_SETTINGS_KEYS,
  type ServerSettings,
} from '@conduit/workspace/contracts/server-protocol';
import type { AppSettings } from '@conduit/workspace/settings';

// D7: settings.json is the app's alone; it keeps a mirror of the server's keys, never strips them.
// Pure, so the renderer's settings provider and main share one key split.

/** The server's values overwrite the mirror; every UI key stays the app's. */
export function mirrorServerKeys(ui: AppSettings, server: Partial<ServerSettings>): AppSettings {
  const next: AppSettings = { ...ui };
  for (const k of SERVER_SETTINGS_KEYS) {
    if (Object.hasOwn(server, k)) Object.assign(next, { [k]: server[k] });
  }
  return next;
}

/**
 * A whole-object `updateSettings` changes UI keys only: a stale window's copy of a server key
 * must not revert another window's `updateServerSettings`.
 */
/** The settings after a window's change. Without `changed` all of `incoming` counts. */
export function mergeSettings(
  incoming: AppSettings,
  changed: readonly (keyof AppSettings)[] | undefined,
  current: AppSettings,
): AppSettings {
  if (!changed) return uiOnly(incoming, current);
  const next = { ...current };
  for (const key of changed) {
    if (Object.hasOwn(incoming, key)) Object.assign(next, { [key]: incoming[key] });
    else delete next[key as 'lastSeenVersion'];
  }
  return uiOnly(next, current);
}

export function uiOnly(incoming: AppSettings, current: AppSettings): AppSettings {
  const next: AppSettings = { ...incoming };
  delete next.lastSeenVersion;
  if (current.lastSeenVersion) next.lastSeenVersion = current.lastSeenVersion;
  for (const k of SERVER_SETTINGS_KEYS) Object.assign(next, { [k]: current[k] });
  return next;
}

export function serverPatchOf(patch: Partial<AppSettings>): Partial<ServerSettings> {
  const out: Partial<ServerSettings> = {};
  for (const k of SERVER_SETTINGS_KEYS)
    if (Object.hasOwn(patch, k)) Object.assign(out, { [k]: patch[k] });
  return out;
}
