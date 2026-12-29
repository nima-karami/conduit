import { type AppSettings, coerceSettings, DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { splitSettingsPatch } from '../settings/settings-hydration';

export const browserDefaults = { ...DEFAULT_SETTINGS, osAttention: false };

export function browserSettings(person: string | undefined) {
  const key = person && `conduit.browser.settings.${person}`;
  return {
    key,
    load(): AppSettings {
      if (!key) return browserDefaults;
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return browserDefaults;
        return {
          ...coerceSettings(splitSettingsPatch(saved).ui),
          osAttention: saved.osAttention === true,
        };
      } catch {
        return browserDefaults;
      }
    },
    /** With `changed`, the rest stays as another tab may have saved it. */
    save(settings: AppSettings, changed?: readonly (keyof AppSettings)[]) {
      if (!key) return;
      const next = changed ? { ...this.load() } : settings;
      for (const name of changed ?? []) Object.assign(next, { [name]: settings[name] });
      try {
        localStorage.setItem(key, JSON.stringify(splitSettingsPatch(next).ui));
      } catch {
        // Storage may be disabled or full. The current tab keeps its live settings.
      }
    },
  };
}
