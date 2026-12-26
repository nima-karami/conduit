// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { SettingsMachinePicker } from './settings-machine-picker';
import type { MachineRef } from './settings-target';

let root: Root | undefined;
const machines: MachineRef[] = [
  { machineId: 'laptop', name: 'Laptop', state: 'up' },
  { machineId: 'desktop', name: 'Desktop', state: 'down' },
];

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

function Fixture({ rows }: { rows: MachineRef[] }) {
  const [value, change] = useState<string | null>(null);
  return <SettingsMachinePicker machines={rows} value={value} onChange={change} />;
}

async function mount(rows: MachineRef[]) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root?.render(<Fixture rows={rows} />));
}

it('is absent without another machine, and offers an offline one', async () => {
  await mount([]);
  expect(document.querySelector('[role="combobox"]')).toBeNull();
  await act(async () => root?.unmount());
  await mount([machines[1]]);
  await act(async () => document.querySelector<HTMLElement>('[role="combobox"]')?.click());
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain('DesktopOffline');
});

it('keeps focus on the combobox while navigating by keyboard', async () => {
  await mount(machines);
  const combo = document.querySelector<HTMLElement>('[role="combobox"]');
  if (!combo) throw new Error('Missing machine picker');
  combo.focus();
  const key = (key: string) =>
    act(async () => {
      combo.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  await key('ArrowDown');
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  await key('End');
  await key('Enter');
  expect(combo.textContent).toContain('Desktop');
  expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Settings for Desktop');
  expect(document.activeElement).toBe(combo);
  await key('l');
  await key('Enter');
  expect(combo.textContent).toContain('Laptop');
  await key('ArrowDown');
  await key('Escape');
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(combo);
});
