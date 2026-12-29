// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigOp } from '../../workspace/contracts/machine-config';
import { DEFAULT_SETTINGS } from '../../workspace/settings';
import { installBrowserShell } from '../bridge';
import { demoDirectory } from '../dashboard/network.fake';
import { createBrowserNotifications } from '../host/browser-host';
import { browserSettings } from '../host/browser-settings';
import { NavigationContext, NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { SettingsProvider } from './settings';
import { SettingsPage } from './settings-page';

const { rows, old, desktop, files, restoration } = vi.hoisted(() => ({
  restoration: { local: true, remote: true },
  desktop: { current: true },
  files: {
    on: [] as [string | null, ConfigOp][],
    stale: false,
    saving: null as Promise<void> | null,
  },
  rows: [] as { id: string; name: string; online?: boolean }[],
  old: { current: false },
}));
const go = vi.fn();
vi.mock('../bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bridge')>()),
  get initialSettings() {
    return { ...DEFAULT_SETTINGS, restoreSessions: restoration.local };
  },
  get isDesktop() {
    return desktop.current;
  },
  readLogTail: () => Promise.resolve({ off: true, tail: '' }),
  callsOn: (machine: string | null) => ({
    permissions: async () => ({
      ok: true,
      result: { op: 'native', rev: 'n1', sessions: {}, impact: null },
    }),
    config: async (request: ConfigOp) => {
      const { op } = request;
      if (op === 'file.get' || op === 'file.set') files.on.push([machine, request]);
      if (op === 'file.set') await files.saving;
      if (op === 'file.set' && files.stale)
        return {
          ok: false,
          error: 'stale',
          message: 'Changed',
          current: { op: 'file', file: 'agents', rev: 'two', text: '{"theirs":1}' },
        };
      if (op === 'file.set')
        return { ok: true, result: { op: 'file', file: 'agents', rev: 'two', text: request.text } };
      if (op === 'settings.get' && old.current)
        return { ok: false, error: 'peer_incompatible', message: 'Update needed' };
      if (op === 'settings.get')
        return {
          ok: true,
          result: {
            op: 'settings',
            rev: 'one',
            values: { ...DEFAULT_SETTINGS, restoreSessions: restoration.remote },
          },
        };
      if (op === 'file.get')
        return { ok: true, result: { op: 'file', file: 'agents', rev: 'one', text: '{}' } };
      return { ok: true, result: { op: 'launchers', rev: 'one', agents: [], launchers: [] } };
    },
  }),
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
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
  go.mockReset();
  old.current = false;
  desktop.current = true;
  files.on.length = 0;
  files.stale = false;
  files.saving = null;
  restoration.local = true;
  restoration.remote = true;
});

async function mount(
  onClose: () => void,
  missingServerKeys?: 'defaultAgentId'[],
  initialMachineId?: string,
  phone?: boolean,
  serverConnected?: boolean,
) {
  if (!root) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  const [mine] = demoDirectory.machines;
  const directory = {
    ...demoDirectory,
    machines: rows.map((row) => ({ ...mine, ...row })),
  } as typeof demoDirectory;
  const network = {
    ...createSignedOutNetwork(),
    directory: () => (rows.length ? directory : null),
  };
  await act(async () =>
    root?.render(
      <NavigationContext
        value={{ place: { view: 'editor', session: null }, go, back() {}, forward() {} }}
      >
        <NetworkStoreContext value={network}>
          <SettingsProvider>
            <SettingsPage
              agents={[]}
              phone={phone}
              initialMachineId={initialMachineId}
              initialTab={initialMachineId ? 'mcp' : undefined}
              initialMcpTab={initialMachineId ? 'agents' : undefined}
              missingServerKeys={missingServerKeys}
              serverConnected={serverConnected}
              onClose={onClose}
              onSetChangesView={() => {}}
              signOut={() => {}}
            />
          </SettingsProvider>
        </NetworkStoreContext>
      </NavigationContext>,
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
  it.each([false, true])(
    'uses each machine’s restore setting for relaunch availability (%s)',
    async (local) => {
      restoration.local = local;
      restoration.remote = !local;
      rows.push({ id: 'laptop', name: 'Laptop', online: true });
      const relaunch = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((control) => {
          const labelId = control.getAttribute('aria-labelledby');
          const label = labelId ? document.getElementById(labelId)?.textContent : control.ariaLabel;
          return label === 'Relaunch unfinished sessions on startup';
        });
      await mount(() => {}, [], undefined, false, true);
      expect(relaunch()?.disabled).toBe(!local);
      await chooseLaptop();
      expect(document.querySelector('h1')?.textContent).toBe('General on Laptop');
      expect(relaunch()?.disabled).toBe(local);
    },
  );

  it('renders a labelled region with a Back button and no modal backdrop', async () => {
    await mount(() => {});
    expect(document.querySelector('.modal__backdrop')).toBeNull();
    const region = document.querySelector('[role="region"][aria-label="Settings"]');
    expect(region).not.toBeNull();
    expect(region?.classList.contains('settings-page')).toBe(true);
    expect(back()).toBeDefined();
  });

  it('heads the page with the picked section', async () => {
    await mount(() => {});
    const head = () => document.querySelector('.settings__head h1')?.textContent;
    await act(async () => button('Appearance')?.click());
    expect(head()).toBe('Appearance');
    await act(async () => button('Shortcuts')?.click());
    expect(head()).toBe('Shortcuts');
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

  it('a phone shows the section list, then one section with a way back to the list', async () => {
    const onClose = vi.fn();
    await mount(onClose, undefined, undefined, true);
    const nav = () => document.querySelector<HTMLElement>('.settings__nav');
    const pane = () => document.querySelector<HTMLElement>('.settings__main');
    const up = () => document.querySelector<HTMLButtonElement>('[aria-label="All settings"]');
    expect([nav()?.hidden, pane()?.hidden, up()]).toEqual([false, true, null]);
    await act(async () => button('General')?.click());
    expect([nav()?.hidden, pane()?.hidden]).toEqual([true, false]);
    expect(document.activeElement).toBe(up());
    await act(async () => up()?.click());
    expect([nav()?.hidden, pane()?.hidden]).toEqual([false, true]);
    await act(async () => button('Appearance')?.click());
    const pressEscape = () =>
      act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
    await pressEscape();
    expect([nav()?.hidden, onClose.mock.calls.length]).toEqual([false, 0]);
    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a phone opens the section that was asked for', async () => {
    rows.push({ id: 'laptop', name: 'Laptop' });
    await mount(() => {}, undefined, 'laptop', true);
    expect(document.querySelector<HTMLElement>('.settings__nav')?.hidden).toBe(true);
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

  it('keeps the page of a machine that is no longer there, and nothing on it works', async () => {
    rows.push({ id: 'laptop', name: 'Laptop' });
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
    ).toEqual(expect.arrayContaining(['General', 'Agents and launchers', 'Usage limits', 'MCP']));
    expect(document.body.textContent).not.toContain('Reset all');
    rows.length = 0;
    await mount(() => {});
    expect(document.querySelector('h1')?.textContent).toBe('General on Laptop');
    expect(document.querySelector('.settings-machine-state')?.textContent).toBe(
      'Laptop isn’t available any more.',
    );
    expect(
      document.querySelectorAll('.settings__pane :is(button, input, select):not([hidden] *)'),
    ).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Reset all');
    expect(document.querySelector('[role="combobox"]')?.textContent).toBe('Laptop');

    rows.push({ id: 'laptop', name: 'Laptop' });
    await mount(() => {});
    expect(document.querySelector('.settings-machine-state')).toBeNull();
    expect(
      document.querySelectorAll('.settings__pane :is(button, input, select)').length,
    ).toBeGreaterThan(0);

    rows.length = 0;
    await mount(() => {});
    await act(async () => document.querySelector<HTMLButtonElement>('[role="combobox"]')?.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find((item) => item.textContent === 'This computer')
        ?.click(),
    );
    expect(document.body.textContent).toContain('Reset all');
  });

  it('says what Reset all keeps, and can’t confirm it once Conduit’s server is away', async () => {
    await mount(() => {});
    expect(document.body.textContent).toContain('Keeps agent permissions and this computer’s name');
    await act(async () => button('Reset all')?.click());
    expect(button('Click again to confirm')?.disabled).toBe(false);
    await mount(() => {}, undefined, undefined, undefined, false);
    expect(button('Click again to confirm')?.disabled).toBe(true);
  });

  it('a link to a machine that isn’t there never opens this computer’s page', async () => {
    await mount(() => {}, undefined, 'laptop');
    expect(document.querySelector('.settings-machine-state')?.textContent).toBe(
      'This machine isn’t available any more.',
    );
    expect(document.querySelector('[role="tab"]')).toBeNull();
  });

  it('asks before leaving an edited machine file and preserves it on Cancel', async () => {
    rows.push({ id: 'laptop', name: 'Laptop' });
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
    await act(async () => tab('General')?.click());
    await act(async () =>
      [...document.querySelectorAll('button')]
        .find((item) => item.textContent === 'Discard changes')
        ?.click(),
    );
    expect(document.querySelector('h1')?.textContent).toBe('General on Laptop');
  });

  it('keeps what was typed when the machine goes away and comes back', async () => {
    rows.push({ id: 'laptop', name: 'Laptop' });
    const close = vi.fn();
    await mount(close);
    await chooseLaptop();
    const name = () => document.querySelector<HTMLInputElement>('[aria-label="Machine name"]');
    const input = name();
    if (!input) throw new Error('Expected the machine name input');
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'Work laptop',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    rows.length = 0;
    await mount(close);
    expect(document.activeElement?.textContent).toBe('General on Laptop');
    await act(async () => back()?.click());
    expect(close).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      'Discard unsaved changes?',
    );
    await act(async () => button('Cancel')?.click());
    rows.push({ id: 'laptop', name: 'Laptop' });
    await mount(close);
    expect(name()?.value).toBe('Work laptop');
    expect(name()?.closest('[hidden]')).toBeNull();
  });

  it('keeps an edited machine file when the machine goes away and comes back', async () => {
    rows.push({ id: 'laptop', name: 'Laptop' });
    await mount(() => {});
    await chooseLaptop();
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('.settings__navitem')]
        .find((item) => item.textContent === 'Agents and launchers')
        ?.click(),
    );
    const editor = () => document.querySelector('textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        editor(),
        'edited',
      );
      editor()?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    rows.length = 0;
    await mount(() => {});
    rows.push({ id: 'laptop', name: 'Laptop' });
    await mount(() => {});
    expect(editor()?.value).toBe('edited');
  });

  describe('leaving while a file is still being saved', () => {
    const question = () => document.querySelector('[role="alertdialog"]');
    async function leaveWhileSaving(leave: () => HTMLElement | undefined) {
      const close = vi.fn();
      let saved = () => {};
      files.saving = new Promise((resolve) => {
        saved = resolve;
      });
      await mount(close);
      await act(async () => button('Agents and launchers')?.click());
      const editor = document.querySelector('textarea');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
          editor,
          'edited',
        );
        editor?.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => button('Save')?.click());
      await act(async () => {
        leave()?.focus();
        leave()?.click();
      });
      expect(question()?.textContent).toContain('Discard unsaved changes?');
      expect(close).not.toHaveBeenCalled();
      return { close, finish: () => act(async () => saved()) };
    }

    it('goes on by itself once the file is saved', async () => {
      const { close, finish } = await leaveWhileSaving(back);
      await finish();
      expect(question()).toBeNull();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('opens the section that was asked for, with the focus on it', async () => {
      const section = () => button('Usage limits');
      const { finish } = await leaveWhileSaving(section);
      await finish();
      expect(question()).toBeNull();
      expect(document.querySelector('.settings__head h1')?.textContent).toBe('Usage limits');
      expect(document.activeElement).toBe(section());
    });

    it('still asks when the file could not be saved', async () => {
      files.stale = true;
      const { close, finish } = await leaveWhileSaving(back);
      await finish();
      expect(question()).not.toBeNull();
      expect(close).not.toHaveBeenCalled();
      await act(async () => button('Discard changes')?.click());
      expect(close).toHaveBeenCalledTimes(1);
    });
  });

  it.each(['Escape', 'Back'])(
    'protects the machine name draft when leaving through %s',
    async (method) => {
      rows.push({ id: 'laptop', name: 'Laptop' });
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

  it('a machine with an older Conduit is updated from its own page', async () => {
    rows.push({ id: 'laptop', name: 'Laptop' });
    old.current = true;
    const close = vi.fn();
    await mount(close);
    await chooseLaptop();
    await act(async () => button('Open Laptop')?.click());
    expect(close).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith({ view: 'dashboard', section: 'machines', machine: 'laptop' });
  });

  it('focus is on Back after open', async () => {
    await mount(() => {});
    expect(document.activeElement).toBe(back());
  });
});

describe('workbench behind Settings', () => {
  it('app.tsx marks each view inert exactly while something covers it', () => {
    const app = readFileSync(join(__dirname, '../app.tsx'), 'utf8');
    expect(app).toMatch(
      /<div\s+className="workbench"[^>]*?\sinert=\{settingsOpen \|\| view === 'dashboard'\}(?=\s|>)/,
    );
    expect(app).toMatch(/<DashboardFrame\s[^>]*?\sinert=\{settingsOpen\}(?=\s|>)/);
  });

  it('app.tsx closes Settings only through closeSettings', () => {
    const app = readFileSync(join(__dirname, '../app.tsx'), 'utf8');
    const closes = app.match(/setSettingsOpen\(false\)/g) ?? [];
    expect(closes).toHaveLength(1);
    expect(app).toMatch(/const closeSettings = useCallback\([\s\S]*?setSettingsOpen\(false\);/);
  });
});

it('opens MCP Agents for the machine supplied by the Permissions button', async () => {
  rows.push({ id: 'laptop', name: 'Laptop' });
  await mount(vi.fn(), undefined, 'laptop');
  expect(document.querySelector('h1')?.textContent).toBe('MCP on Laptop');
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Agents');
});

describe('what belongs to the computer itself', () => {
  const FROM_THE_OS = 'Ask how to open files and folders from the OS';
  const open = async (tab: string) => {
    const button = [...document.querySelectorAll('button')].find((one) => one.textContent === tab);
    await act(async () => button?.click());
  };

  it.each([true, false])('is in Settings only in Desktop (%s)', async (inDesktop) => {
    desktop.current = inDesktop;
    await mount(() => {});
    expect(document.body.textContent?.includes(FROM_THE_OS)).toBe(inDesktop);
    expect(document.body.textContent?.includes('Copy diagnostics')).toBe(inDesktop);
    await open('Appearance');
    expect(document.body.textContent).toContain('Reduce motion');
    await open('About');
    expect(document.body.textContent?.includes('Recent log')).toBe(inDesktop);
    expect(document.body.textContent).toContain('Updates');
  });
});

const navItems = () =>
  [...document.querySelectorAll('.settings__navitem')].map((item) => item.textContent);
const navigate = (name: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('.settings__navitem')]
      .find((item) => item.textContent === name)
      ?.click(),
  );
const picked = () => document.querySelector('[aria-label="Settings machine"]')?.textContent;
async function typeInFile(value: string) {
  const editor = document.querySelector<HTMLTextAreaElement>('textarea');
  if (!editor) throw new Error('Expected the agents.json editor');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      editor,
      value,
    );
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return editor;
}

it('edits agents.json on this computer', async () => {
  await mount(() => {});
  expect(navItems()).toEqual(expect.arrayContaining(['Agents and launchers', 'Usage limits']));
  await navigate('Agents and launchers');
  expect(document.querySelector('textarea')?.disabled).toBe(false);
  await typeInFile('{"mine":1}');
  await act(async () => button('Save')?.click());
  expect(files.on).toEqual([
    [null, { op: 'file.get', file: 'agents' }],
    [null, { op: 'file.set', file: 'agents', baseRev: 'one', text: '{"mine":1}' }],
  ]);
  expect(button('Add')).toBeDefined();
  await navigate('Usage limits');
  expect(files.on.at(-1)).toEqual([null, { op: 'file.get', file: 'limits' }]);
});

it('a stale save on this computer shows the conflict', async () => {
  files.stale = true;
  await mount(() => {});
  await navigate('Agents and launchers');
  const editor = await typeInFile('{"mine":2}');
  await act(async () => button('Save')?.click());
  const conflict = document.querySelector('.settings-conflict');
  expect(conflict?.querySelector('[role="status"]')?.textContent).toBe('Changed');
  expect(button('Apply mine')).toBeDefined();
  await act(async () => button('Use theirs')?.click());
  expect(editor.value).toBe('{"theirs":1}');
});

describe('in a browser', () => {
  let dispose = () => {};
  beforeEach(async () => {
    const { installBrowserShell } = await import('../bridge');
    dispose = installBrowserShell('1');
    desktop.current = false;
  });
  afterEach(() => dispose());

  it('browser opens on the first online own machine', async () => {
    rows.push({ id: 'off', name: 'Server', online: false }, { id: 'laptop', name: 'Laptop' });
    await mount(() => {});
    expect(picked()).toBe('Laptop');
    expect(document.querySelector('h1')?.textContent).toBe('General on Laptop');
    expect(navItems()).toEqual([
      'Account',
      'Network',
      'General',
      'Agents and launchers',
      'Usage limits',
      'MCP',
      'Library',
      'Appearance',
      'Shortcuts',
      'About',
    ]);
    await navigate('Appearance');
    // A page that isn’t about a machine names no machine.
    expect(document.querySelector('h1')?.textContent).toBe('Appearance');
    expect(picked()).toBe('Laptop');
  });

  it('a machine that comes online later doesn’t move the pick', async () => {
    rows.push({ id: 'off', name: 'Server', online: false }, { id: 'laptop', name: 'Laptop' });
    await mount(() => {});
    rows[0].online = true;
    await mount(() => {});
    expect(picked()).toBe('Laptop');
  });
});

describe('browser notification switch', () => {
  const settings = browserSettings('notification-test');
  let dispose = () => {};
  afterEach(() => {
    dispose();
    localStorage.clear();
  });

  async function open(
    read: () => NotificationPermission,
    request: () => Promise<NotificationPermission>,
    stored: boolean,
  ) {
    settings.save({ ...settings.load(), osAttention: stored });
    desktop.current = false;
    dispose = installBrowserShell('1', {
      person: 'notification-test',
      notifications: createBrowserNotifications(read, request, () => {}),
    });
    await mount(() => {}, undefined, undefined, undefined, true);
  }

  const row = () =>
    [...document.querySelectorAll('.set')].find((element) =>
      element.textContent?.includes('OS notifications when a background session finishes'),
    );
  const toggle = () => row()?.querySelector<HTMLButtonElement>('[role="switch"]');
  const status = () => row()?.querySelector('[role="status"]')?.textContent;
  const reset = async () => {
    await act(async () => button('Reset all')?.click());
    await act(async () => button('Click again to confirm')?.click());
  };

  it('announces the blocked state and clears it when permission is granted', async () => {
    let permission: NotificationPermission = 'default';
    const request = vi.fn(async () => (permission = 'denied' as const));
    await open(() => permission, request, false);
    expect(status()).toBe('');
    await act(async () => toggle()?.click());
    expect(status()).toBe('Blocked in this browser');
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    permission = 'granted';
    await act(async () => toggle()?.click());
    expect(status()).toBe('');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps the empty status mounted and takes it out of the row layout', async () => {
    const css = readFileSync(join(__dirname, '../styles.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = css.match(/\.set__desc \{[\s\S]*?(?=\.set__control \{)/)?.[0] ?? '';
    document.head.append(style);
    try {
      await open(
        () => 'default',
        async () => 'denied',
        false,
      );
      const region = row()?.querySelector('[role="status"]');
      const label = region?.parentElement;
      if (!region || !label) throw new Error('Expected a mounted notification status');
      expect(getComputedStyle(label).position).toBe('absolute');
      expect(getComputedStyle(label).display).not.toBe('none');
      expect(getComputedStyle(region).visibility).toBe('visible');
      await act(async () => toggle()?.click());
      expect(row()?.querySelector('[role="status"]')).toBe(region);
      expect(region.textContent).toBe('Blocked in this browser');
      expect(getComputedStyle(label).position).not.toBe('absolute');
    } finally {
      style.remove();
    }
  });

  it('Reset all cancels a pending request and a late grant stays off', async () => {
    const answer = Promise.withResolvers<NotificationPermission>();
    const request = vi.fn(() => answer.promise);
    await open(() => 'default', request, false);
    await act(async () => toggle()?.click());
    await reset();
    await act(async () => answer.resolve('granted'));
    expect(request).toHaveBeenCalledTimes(1);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(settings.load().osAttention).toBe(false);
  });

  it('Reset all clears saved opt-in and the blocked message without asking again', async () => {
    const request = vi.fn(async () => 'denied' as const);
    await open(() => 'denied', request, true);
    expect(status()).toBe('Blocked in this browser');
    expect(settings.load().osAttention).toBe(true);
    await reset();
    expect(status()).toBe('');
    expect(settings.load().osAttention).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
