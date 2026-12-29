import {
  SERVER_SETTINGS_KEYS,
  type ServerSettings,
} from '@conduit/workspace/contracts/server-protocol';
import type { AppSettings } from '@conduit/workspace/settings';
import { jsonEqual } from './settings-sync';

export function splitSettingsPatch(patch: Partial<AppSettings>): {
  ui: Partial<AppSettings>;
  server: Partial<ServerSettings>;
} {
  const ui: Partial<AppSettings> = { ...patch };
  for (const key of SERVER_SETTINGS_KEYS) delete ui[key];
  const server: Partial<ServerSettings> = {};
  for (const key of SERVER_SETTINGS_KEYS)
    if (Object.hasOwn(patch, key)) Object.assign(server, { [key]: patch[key] });
  return { ui, server };
}

/** The keys of the interface settings that differ. The server's keys go their own way. */
export function changedSettings(before: AppSettings, after: AppSettings): (keyof AppSettings)[] {
  const left = splitSettingsPatch(before).ui;
  const right = splitSettingsPatch(after).ui;
  const keys = Object.keys({ ...left, ...right }) as (keyof AppSettings)[];
  return keys.filter((key) => !jsonEqual(left[key], right[key]));
}
