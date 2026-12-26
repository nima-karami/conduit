import { type AppSettings, coerceSettings, DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { splitSettingsPatch } from '../settings/settings-hydration';

export const browserDefaults = { ...DEFAULT_SETTINGS, osAttention: false };

export function browserSettings(person: string | undefined) {
  const key = person && `conduit.browser.settings.${person}`;
  return {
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
    save(settings: AppSettings) {
      if (!key) return;
      try {
        localStorage.setItem(key, JSON.stringify(splitSettingsPatch(settings).ui));
      } catch {
        // Storage may be disabled or full. The current tab keeps its live settings.
      }
    },
  };
}
