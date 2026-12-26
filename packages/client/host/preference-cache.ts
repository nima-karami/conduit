import { type Preferences, preferences } from '@conduit/protocol/network/directory';

export function createPreferenceCache() {
  const key = 'conduit.network.preferences';
  return {
    load() {
      try {
        const result = preferences.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'));
        return result.success ? result.data : null;
      } catch {
        return null;
      }
    },
    save(value: Preferences) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // Storage may be disabled. The live store still has the confirmed preferences.
      }
    },
    clear() {
      try {
        localStorage.removeItem(key);
      } catch {
        // No storage is available in this window.
      }
    },
  };
}
