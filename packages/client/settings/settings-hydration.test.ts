import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../workspace/settings';
import { changedSettings, splitSettingsPatch } from './settings-hydration';

describe('settings hydration channels', () => {
  it('keeps server-only optimistic patches outside the UI echo gate', () => {
    const patch = splitSettingsPatch({ conduitMcp: false, sidebarCollapsed: true });
    expect(patch.server).toEqual({ conduitMcp: false });
    expect(patch.ui).toEqual({ sidebarCollapsed: true });
  });

  it('names what a window changed, without the keys of the server', () => {
    const before = { ...DEFAULT_SETTINGS, conduitMcp: true, sidebarCollapsed: false };
    const after = { ...before, conduitMcp: false, sidebarCollapsed: true };
    expect(changedSettings(before, after)).toEqual(['sidebarCollapsed']);
    expect(changedSettings(before, before)).toEqual([]);
  });
});
