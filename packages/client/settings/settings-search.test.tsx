// @vitest-environment jsdom
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SearchEnv, SearchHit } from './search-index';
import { aboutGroups } from './sections/about';
import { appearanceGroups } from './sections/appearance';
import { generalGroups } from './sections/general';
import { SettingsSearchField, SettingsSearchResults, useSettingsSearch } from './settings-search';

const env: SearchEnv = {
  desktop: true,
  browser: false,
  mac: true,
  phone: false,
  signedIn: true,
  signedOut: false,
  machine: { kind: 'local' },
};

let root: Root | null = null;
beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

const chosen = vi.fn<(hit: SearchHit) => void>();
function Harness({
  over,
  seed,
}: {
  over: Partial<SearchEnv>;
  seed?: Partial<typeof DEFAULT_SETTINGS>;
}) {
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, ...seed });
  const update = (patch: Partial<typeof settings>) =>
    setSettings((current) => ({ ...current, ...patch }));
  const search = useSettingsSearch({ ...env, ...over }, chosen, {
    general: generalGroups({
      settings,
      update,
      ...env,
      ...over,
      resetAll: () => {},
      serverConnected: true,
    }),
    appearance: appearanceGroups({ settings, update }),
    about: aboutGroups({
      ...env,
      ...over,
      settings,
      update,
      updateStatus: null,
      onCheckUpdate: () => {},
      onRelaunch: () => {},
      onShowReleaseNotes: () => {},
      releaseNotesBtnRef: { current: null },
    }),
  });
  return (
    <>
      <SettingsSearchField search={search} />
      <SettingsSearchResults search={search} />
    </>
  );
}

const field = () => document.querySelector<HTMLInputElement>('[aria-label="Search settings"]');
const groups = () =>
  [...document.querySelectorAll('[role="rowgroup"]')].map(
    (group) => document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent,
  );
const options = () => [...document.querySelectorAll('[role="row"]')];
const activeName = () =>
  document.getElementById(field()?.getAttribute('aria-activedescendant') ?? '')?.textContent;

async function type(
  query: string,
  over: Partial<SearchEnv> = {},
  seed?: Partial<typeof DEFAULT_SETTINGS>,
) {
  if (!root) root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<Harness over={over} seed={seed} />));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(), query);
    field()?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = (name: string) =>
  act(async () => {
    field()?.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  });

describe('the old words', () => {
  it.each([
    ['MCP', 'Permissions · This computer'],
    ['messaging', 'Permissions · This computer'],
    ['tools', 'Permissions · This computer'],
    ['set up', 'Agents · This computer'],
    ['launchers', 'Agents · This computer'],
    ['agents.json', 'Agents · This computer'],
    ['usage limits', 'Agents · This computer'],
    ['default terminal', 'Machine · This computer'],
    ['scrollback', 'Machine · This computer'],
    ['working directory', 'Machine · This computer'],
    ['reduce motion', 'Appearance'],
    ['accent', 'Appearance'],
    ['autosave', 'General'],
    ['license', 'About'],
    ['log level', 'About'],
    ['library', 'Dashboard'],
  ])('%s leads to %s', async (word, group) => {
    await type(word);
    expect(groups()).toContain(group);
  });
});

it('finds nothing that is not on this computer', async () => {
  await type('menu bar', { mac: false });
  expect(options()).toHaveLength(0);
  await type('shortcuts', { phone: true });
  expect(options()).toHaveLength(0);
  await type('copy diagnostics', { desktop: false, browser: true, machine: null });
  expect(options()).toHaveLength(0);
  await type('default terminal', { desktop: false, browser: true, machine: null });
  expect(options()).toHaveLength(0);
  await type('machine name');
  expect(groups()).toContain('Machine · This computer');
  await type('account', { signedIn: false });
  expect(groups()).not.toContain('Account');
});

it('says when nothing matches, and marks what did match', async () => {
  await type('zebra');
  expect(document.body.textContent).toContain('No settings found');
  await type('terminal');
  expect(document.querySelector('mark')?.textContent?.toLowerCase()).toBe('terminal');
});

it('moves with the arrow keys and opens with Enter', async () => {
  chosen.mockClear();
  await type('mo');
  const names = options().map((option) => option.textContent);
  expect(activeName()).toBe(names[0]);
  await key('ArrowDown');
  expect(activeName()).toBe(names[1]);
  await key('ArrowUp');
  await key('ArrowUp');
  expect(activeName()).toBe(names[0]);
  await key('ArrowDown');
  await key('Enter');
  expect(names[1]).toContain(chosen.mock.calls[0][0].name);
});

it('names a list of results only while there is one', async () => {
  const named = () => document.getElementById(field()?.getAttribute('aria-controls') ?? '');
  await type('scrollback');
  expect(field()?.getAttribute('aria-expanded')).toBe('true');
  expect(named()?.getAttribute('role')).toBe('grid');
  await type('zebra');
  expect(field()?.getAttribute('aria-expanded')).toBe('false');
  expect(field()?.hasAttribute('aria-controls')).toBe(false);
  expect(document.querySelector('[role="grid"]')).toBeNull();
  expect(document.querySelector('[role="status"]')?.textContent).toBe('No settings found');
});

it('toggles a matching control without leaving search', async () => {
  chosen.mockClear();
  await type('minimap');
  const toggle = document.querySelector<HTMLButtonElement>('[role="grid"] [role="switch"]');
  expect(toggle?.getAttribute('aria-checked')).toBe('true');
  await act(async () => toggle?.click());
  expect(toggle?.getAttribute('aria-checked')).toBe('false');
  expect(field()?.value).toBe('minimap');
  expect(chosen).not.toHaveBeenCalled();
});

it('marks the matching letters of a live control and selects its row', async () => {
  await type('mo');
  const selected = document.querySelector('[role="row"][aria-selected="true"]');
  expect(selected?.querySelector('mark')?.textContent).toBe('Mo');
  expect(selected?.querySelector('[aria-label="Monospace font"]')).not.toBeNull();
  expect(field()?.getAttribute('aria-activedescendant')).toBe(selected?.id);
});

it('resets a changed monospace font and puts focus back on its picker', async () => {
  await type('monospace', {}, { fontMono: 'firacode', fontMonoPinned: true });
  const picker = document.querySelector<HTMLButtonElement>('[aria-label="Monospace font"]');
  const reset = document.querySelector<HTMLButtonElement>('[aria-label="Reset monospace font"]');
  expect(picker?.textContent).toContain('Fira Code');
  await act(async () => reset?.click());
  expect(picker?.textContent).toContain('IBM Plex Mono');
  expect(document.activeElement).toBe(picker);
  expect(document.querySelector('[aria-label="Reset monospace font"]')).toBeNull();
});

it('resets a changed surface color and puts focus back on the hex field', async () => {
  await type('code surface', {}, { surfaceColor: '#111924', surfaceColorPinned: true });
  const hex = document.querySelector<HTMLInputElement>('[aria-label="Background color, hex"]');
  const reset = document.querySelector<HTMLButtonElement>('[aria-label="Reset background color"]');
  expect(hex?.value).toBe('#111924');
  await act(async () => reset?.click());
  expect(hex?.value).toBe(DEFAULT_SETTINGS.surfaceColor);
  expect(document.activeElement).toBe(hex);
  expect(document.querySelector('[aria-label="Reset background color"]')).toBeNull();
});
