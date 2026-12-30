import { describe, expect, it } from 'vitest';
import {
  SETTINGS_SECTIONS,
  type SettingsEnv,
  settingsGroups,
  settingsPlace,
} from './settings-route';

describe('old places', () => {
  it.each([
    ['mcp', undefined, { page: 'agents' }],
    ['mcp', 'settings', { page: 'agents' }],
    ['mcp', 'roles', { page: 'permissions', tab: 'roles' }],
    ['mcp', 'agents', { page: 'permissions', tab: 'agents' }],
    ['mcp', 'grants', { page: 'permissions', tab: 'grants' }],
    ['mcp', 'activity', { page: 'permissions', tab: 'activity' }],
    ['agents', undefined, { page: 'agents' }],
    ['limits', undefined, { page: 'agents' }],
    ['library', undefined, { page: 'library' }],
    ['about', undefined, { page: 'about' }],
  ])('%s %s', (section, tab, place) => {
    expect(settingsPlace(section, tab)).toEqual(place);
  });

  it('opens Settings as a whole when no page was asked for', () => {
    expect(settingsPlace(undefined)).toEqual({});
  });

  it('opens General for a place it does not know', () => {
    expect(settingsPlace('editor')).toEqual({ page: 'general' });
    expect(settingsPlace('toString')).toEqual({ page: 'general' });
  });

  it('keeps the tab of Permissions, and ignores one it does not know', () => {
    expect(settingsPlace('permissions', 'grants')).toEqual({ page: 'permissions', tab: 'grants' });
    expect(settingsPlace('permissions', 'settings')).toEqual({ page: 'permissions' });
  });

  it('knows every section it accepts from a stored place', () => {
    for (const section of SETTINGS_SECTIONS)
      expect(settingsPlace(section).page, section).toBeDefined();
  });
});

const desktop: SettingsEnv = {
  phone: false,
  signedIn: true,
  signedOut: false,
  hasMachine: true,
};
const listed = (env: Partial<SettingsEnv>) =>
  settingsGroups({ ...desktop, ...env }).map(({ pages }) => pages);

describe('the list of pages', () => {
  it('has three groups', () => {
    expect(listed({})).toEqual([
      ['account', 'network'],
      ['general', 'appearance', 'shortcuts', 'about'],
      ['machine', 'agents', 'permissions'],
    ]);
  });

  it('has the Library only while signed out, and then no account pages', () => {
    expect(listed({ signedIn: false, signedOut: true })).toEqual([
      ['general', 'appearance', 'shortcuts', 'library', 'about'],
      ['machine', 'agents', 'permissions'],
    ]);
  });

  it('has no Shortcuts on a phone', () => {
    expect(listed({ phone: true })[1]).toEqual(['general', 'appearance', 'about']);
  });

  it('hides the machine pages until there is a machine to show', () => {
    expect(listed({ hasMachine: false })).toHaveLength(2);
  });
});
