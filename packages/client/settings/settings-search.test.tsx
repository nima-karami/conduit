// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SearchEnv, SearchHit } from './search-index';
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
function Harness({ over }: { over: Partial<SearchEnv> }) {
  const search = useSettingsSearch({ ...env, ...over }, chosen);
  return (
    <>
      <SettingsSearchField search={search} />
      <SettingsSearchResults search={search} />
    </>
  );
}

const field = () => document.querySelector<HTMLInputElement>('[aria-label="Search settings"]');
const groups = () =>
  [...document.querySelectorAll('[role="group"]')].map(
    (group) => document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent,
  );
const options = () => [...document.querySelectorAll('[role="option"]')];
const activeName = () =>
  document.getElementById(field()?.getAttribute('aria-activedescendant') ?? '')?.textContent;

async function type(query: string, over: Partial<SearchEnv> = {}) {
  if (!root) root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<Harness over={over} />));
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
  expect(options()).toHaveLength(0);
  await type('account', { signedIn: false });
  expect(groups()).not.toContain('Account');
});

it('says when nothing matches, and marks what did match', async () => {
  await type('zebra');
  expect(document.body.textContent).toContain('Nothing matches');
  await type('dens');
  expect(document.querySelector('mark')?.textContent).toBe('Dens');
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
  expect(chosen.mock.calls[0][0].name).toBe(names[1]);
});

it('names a list of results only while there is one', async () => {
  const named = () => document.getElementById(field()?.getAttribute('aria-controls') ?? '');
  await type('scrollback');
  expect(field()?.getAttribute('aria-expanded')).toBe('true');
  expect(named()?.getAttribute('role')).toBe('listbox');
  await type('zebra');
  expect(field()?.getAttribute('aria-expanded')).toBe('false');
  expect(field()?.hasAttribute('aria-controls')).toBe(false);
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Nothing matches');
});
