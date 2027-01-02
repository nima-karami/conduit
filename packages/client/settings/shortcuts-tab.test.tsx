// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../workspace/settings';
import { isMac } from '../shortcuts';
import { ShortcutsTab, useShortcutSettings } from './shortcuts-tab';

vi.mock('../monaco/monaco-nav-keybindings', () => ({
  readMonacoDefaultBindings: () => [],
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let host: HTMLElement;
let root: Root;

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function Fixture({ initial }: { initial: Record<string, string> }) {
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, shortcuts: initial });
  const controls = useShortcutSettings({
    settings,
    showing: true,
    update: (patch) => setSettings((current) => ({ ...current, ...patch })),
  });
  return (
    <>
      <ShortcutsTab {...controls} />
      {controls.overlay}
    </>
  );
}

async function mount(initial: Record<string, string> = {}) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Fixture initial={initial} />));
}

const row = (name: string) => host.querySelector(`[data-setting="${name}"]`);
const recorder = (name: string) =>
  row(name)?.querySelector<HTMLButtonElement>('.shortcuts__keys button');

describe('shortcut clashes', () => {
  it('shows both sides of a clash immediately after recording and announces the other shortcut', async () => {
    await mount();
    await act(async () => recorder('Next session')?.click());
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'p', ctrlKey: !isMac, metaKey: isMac }),
      ),
    );
    expect(row('Next session')?.querySelector('.shortcuts__clash')?.textContent).toBe(
      'Also Search files & sessions',
    );
    expect(row('Search files & sessions')?.querySelector('.shortcuts__clash')?.textContent).toBe(
      'Also Next session',
    );
    expect(
      row('Next session')?.querySelector('.shortcuts__clash-dot')?.getAttribute('aria-hidden'),
    ).toBe('true');
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain(
      'Shortcut clash. Also Search files & sessions.',
    );
    expect(recorder('Search files & sessions')?.getAttribute('aria-description')).toContain(
      'Shortcut clash. Also Next session.',
    );
  });

  it('summarizes three rows sharing the same keys and describes both peers', async () => {
    await mount({ nextSession: 'Mod+P', previousSession: 'Mod+P' });
    const note = row('Search files & sessions')?.querySelector('.shortcuts__clash');
    expect(note?.firstChild?.textContent).toBe('Also Next session');
    expect(note?.querySelector('[aria-hidden]')?.textContent).toBe(' +1');
    expect(note?.querySelector('.sr-only')?.textContent).toBe(' and 1 more');
    expect(recorder('Search files & sessions')?.getAttribute('aria-description')).toContain(
      'Also Next session. Also Previous session.',
    );
  });
});
