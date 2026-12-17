// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WebviewToHost } from '../../src/protocol';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { SettingsPage } from '../../webview/components/settings-page';
import { SettingsProvider } from '../../webview/settings';

const { rows, old, updates } = vi.hoisted(() => ({
  rows: [] as { machine_id: string; machine: string; state: string }[],
  old: { current: false },
  updates: [] as string[],
}));
vi.mock('../../webview/network-store', () => ({ useNetworkState: () => ({ machines: rows }) }));
vi.mock('../../webview/host-request', () => ({
  requestHost: async (send: (id: number) => WebviewToHost) => {
    const message = send(1);
    if (message.type === 'remote:update') {
      updates.push(message.machineId);
      return { type: 'remote:updateResult', requestId: 1, error: null };
    }
    if (message.type !== 'remote:config') throw new Error('Unexpected request');
    const op = message.op.op;
    if (op === 'settings.get' && old.current)
      return {
        type: 'remote:configResult',
        requestId: 1,
        result: { ok: false, error: 'peer_incompatible', message: 'Update needed' },
      };
    const result =
      op === 'settings.get'
        ? { op: 'settings', rev: 'one', values: { ...DEFAULT_SETTINGS } }
        : op === 'file.get'
          ? { op: 'file', file: 'agents', rev: 'one', text: '{}' }
          : { op: 'launchers', rev: 'one', agents: [], launchers: [] };
    return { type: 'remote:configResult', requestId: 1, result: { ok: true, result } };
  },
}));

vi.mock('../../webview/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../webview/bridge')>()),
  readLogTail: () => Promise.resolve({ off: true, tail: '' }),
}));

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
let root: Root | null = null;
afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  document.body.innerHTML = '';
  rows.length = 0;
  updates.length = 0;
  old.current = false;
});

async function mount(
  onClose: () => void,
  missingServerKeys?: 'defaultAgentId'[],
  initialMachineId?: string,
) {
  if (!root) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () =>
    root?.render(
      <SettingsProvider>
        <SettingsPage
          onOpenConnection={() => {}}
          agents={[]}
          initialMachineId={initialMachineId}
          initialTab={initialMachineId ? 'mcp' : undefined}
          initialMcpTab={initialMachineId ? 'agents' : undefined}
          missingServerKeys={missingServerKeys}
          onClose={onClose}
          onSetChangesView={() => {}}
        />
      </SettingsProvider>,
    ),
  );
}
const back = () =>
  [...document.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.textContent === 'Back to Conduit',
  );

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent === name,
  );

async function chooseLaptop() {
  await act(async () => document.querySelector<HTMLButtonElement>('[role="combobox"]')?.click());
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((item) => item.textContent?.includes('Laptop'))
      ?.click(),
  );
}

describe('SettingsPage shell', () => {
  it('renders a labelled region with a Back button and no modal backdrop', async () => {
    await mount(() => {});
    expect(document.querySelector('.modal__backdrop')).toBeNull();
    const region = document.querySelector('[role="region"][aria-label="Settings"]');
    expect(region).not.toBeNull();
    expect(region?.classList.contains('settings-page')).toBe(true);
    expect(back()).toBeDefined();
  });

  it('Back calls onClose once', async () => {
    const onClose = vi.fn();
    await mount(onClose);
    await act(async () => back()?.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Esc calls onClose once when nothing nested is open', async () => {
    const onClose = vi.fn();
    await mount(onClose);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables the default terminal while the older server omits the setting', async () => {
    await mount(() => {}, ['defaultAgentId']);
    expect(
      document.querySelector<HTMLButtonElement>('[aria-label="Default terminal"]')?.disabled,
    ).toBe(true);
    expect(document.body.textContent).toContain(
      'Conduit’s background server is older. Restart it to change this.',
    );
    await mount(() => {}, []);
    expect(
      document.querySelector<HTMLButtonElement>('[aria-label="Default terminal"]')?.disabled,
    ).toBe(false);
  });

  it('shows machine pages and returns to this computer when the machine is removed', async () => {
    rows.push({ machine_id: 'laptop', machine: 'Laptop', state: 'up' });
    await mount(() => {});
    const picker = document.querySelector<HTMLButtonElement>('[role="combobox"]');
    await act(async () => picker?.click());
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (item) => item.textContent?.includes('Laptop'),
    );
    await act(async () => option?.click());
    expect(document.querySelector('h1')?.textContent).toBe('General on Laptop');
    expect(
      [...document.querySelectorAll('.settings__navitem')].map((item) => item.textContent),
    ).toEqual(['General', 'Agents and launchers', 'Usage limits', 'MCP', 'Library']);
    expect(document.body.textContent).not.toContain('Reset all');
    rows.length = 0;
    await mount(() => {});
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    expect(document.body.textContent).toContain('Reset all');
  });

  it('asks before leaving an edited machine file and preserves it on Cancel', async () => {
    rows.push({ machine_id: 'laptop', machine: 'Laptop', state: 'up' });
    await mount(() => {});
    await act(async () => document.querySelector<HTMLButtonElement>('[role="combobox"]')?.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find((item) => item.textContent?.includes('Laptop'))
        ?.click(),
    );
    const tab = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('.settings__navitem')].find(
        (item) => item.textContent === name,
      );
    await act(async () => tab('Agents and launchers')?.click());
    const editor = document.querySelector<HTMLTextAreaElement>('textarea');
    if (!editor) throw new Error('Expected the agents.json editor');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        editor,
        'edited',
      );
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => tab('Usage limits')?.click());
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      'Discard unsaved changes?',
    );
    await act(async () =>
      [...document.querySelectorAll('button')]
        .find((item) => item.textContent === 'Cancel')
        ?.click(),
    );
    expect(editor.value).toBe('edited');
    await act(async () => tab('Library')?.click());
    await act(async () =>
      [...document.querySelectorAll('button')]
        .find((item) => item.textContent === 'Discard changes')
        ?.click(),
    );
    expect(document.querySelector('h1')?.textContent).toBe('Library on Laptop');
    await act(async () =>
      [...document.querySelectorAll('button')]
        .find((item) => item.textContent === 'Show this computer’s library')
        ?.click(),
    );
    expect(document.querySelector('h1')?.textContent).not.toBe('Library on Laptop');
  });

  it.each(['Escape', 'Back'])(
    'protects the machine name draft when leaving through %s',
    async (method) => {
      rows.push({ machine_id: 'laptop', machine: 'Laptop', state: 'up' });
      const close = vi.fn();
      await mount(close);
      await chooseLaptop();
      const input = document.querySelector<HTMLInputElement>('[aria-label="Machine name"]');
      if (!input) throw new Error('Expected the machine name input');
      await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          'Work laptop',
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        if (method === 'Back') back()?.click();
        else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(close).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
        'Discard unsaved changes?',
      );
      await act(async () => button('Cancel')?.click());
      expect(input.value).toBe('Work laptop');
    },
  );

  it('confirms a remote update before sending it and focuses Cancel', async () => {
    rows.push({ machine_id: 'laptop', machine: 'Laptop', state: 'up' });
    old.current = true;
    await mount(() => {});
    await chooseLaptop();
    await act(async () => button('Update')?.click());
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain('Laptop');
    expect(dialog?.textContent).toContain('Installs the current version of Conduit');
    expect(document.activeElement).toBe(button('Cancel'));
    expect(updates).toEqual([]);
    await act(async () => button('Cancel')?.click());
    expect(updates).toEqual([]);
    await act(async () => button('Update')?.click());
    await act(async () => button('Update Laptop')?.click());
    expect(updates).toEqual(['laptop']);
  });

  it('focus is on Back after open', async () => {
    await mount(() => {});
    expect(document.activeElement).toBe(back());
  });
});

describe('workbench behind Settings', () => {
  it('app.tsx marks the workbench inert exactly while Settings is open', () => {
    const app = readFileSync(join(__dirname, '../../webview/app.tsx'), 'utf8');
    expect(app).toMatch(/<div\s+className="workbench"\s+inert=\{settingsOpen\}(?=\s|>)/);
  });

  it('app.tsx closes Settings only through closeSettings', () => {
    const app = readFileSync(join(__dirname, '../../webview/app.tsx'), 'utf8');
    const closes = app.match(/setSettingsOpen\(false\)/g) ?? [];
    expect(closes).toHaveLength(1);
    expect(app).toMatch(/const closeSettings = useCallback\([\s\S]*?setSettingsOpen\(false\);/);
  });
});

it('opens MCP Agents for the machine supplied by the Permissions button', async () => {
  rows.push({ machine_id: 'laptop', machine: 'Laptop', state: 'up' });
  await mount(vi.fn(), undefined, 'laptop');
  expect(document.querySelector('h1')?.textContent).toBe('MCP on Laptop');
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Agents');
});
