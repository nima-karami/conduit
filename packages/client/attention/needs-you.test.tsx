import '../components/loading-dom.testing';
import type { AttentionEntry } from '@conduit/workspace/attention';
import type { PendingLibraryChange } from '@conduit/workspace/network/pending-library-changes';
// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectNoMachineAddresses, remoteHandle } from '../../../test/helpers/displayed-handles';
import type { RequestsUiState, RequestView } from '../../workspace/conduit-mcp/request-types';
import type { McpUiState } from '../../workspace/conduit-mcp/ui-types';
import type { Session } from '../../workspace/types';
import { createFakeNetwork, MACHINES, PEOPLE } from '../dashboard/network.fake';
import { CLOUD_UNREACHABLE } from '../host/cloud-strings';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { loadEverything } from '../on-demand';
import { REQ_STR } from '../requests/request-strings';
import type { MachineRef } from '../settings/settings-target';
import type { IncomingAccessRequests } from '../sharing/access-request-inbox';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { NeedsYou, projectBellNeeds, useNeedsYou } from './needs-you';

const remote = vi.hoisted(() => vi.fn());
const browser = vi.hoisted(() => vi.fn(() => false));
const events = vi.hoisted(() => new Set<(event: unknown, machine?: string) => void>());
const machineId = '0d9b7e0a-6a5f-4a39-9c38-0f2b6f0f7a11';
vi.mock('../bridge', async (orig) => ({
  ...(await orig<typeof import('../bridge')>()),
  isBrowserShell: browser,
  subscribe: (cb: (event: unknown, machine?: string) => void) => {
    events.add(cb);
    return () => events.delete(cb);
  },
  callsOn: (machine: string) => ({ permissions: (op: unknown) => remote(machine, op) }),
  mcpInstallStatus: vi.fn(async () => ({ clis: [] })),
  onMcpInstallChanged: () => () => {},
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
});

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

function rv(p: Partial<RequestView> & { id: string }): RequestView {
  return {
    origin: 'm1',
    source: 'agent',
    kind: 'confirm',
    requester: 'claude-7',
    session: 's1',
    space: 'sp1',
    lead: null,
    machine: 'this computer',
    title: 'Delete 41 stale snapshot files?',
    body: '',
    options: [],
    multi: false,
    draft: null,
    thread: null,
    messageId: null,
    blocked: null,
    priority: 'normal',
    createdAt: ago(8),
    expiresAt: null,
    default: null,
    contentKey: 'k',
    state: 'open',
    endedAt: null,
    answer: null,
    withdrawnBy: null,
    withdrawReason: null,
    supersededBy: null,
    deliveredAt: null,
    permission: null,
    waiting: false,
    waitingUntil: null,
    ...p,
  };
}

function sess(id: string, name: string, handle: string): Session {
  return {
    id,
    name,
    agentId: 'claude',
    home: `/w/${id}`,
    roots: [],
    status: 'running',
    createdAt: NOW,
    lastActiveAt: NOW,
    mcpHandle: handle,
  };
}

const SESSIONS = [sess('s1', 'Nav parity', 'claude-7')];
const OPEN = [rv({ id: 'r1', title: 'Delete 41 stale snapshot files?' })];

function mcp(open: RequestView[]): ConduitMcpApi {
  const requests: RequestsUiState = {
    open,
    ended: [],
  };
  const state = {
    enabled: true,
    storeError: null,
    native: {},
    loading: false,
    sessions: {},
    threads: [],
    attention: [],
    youUnread: 0,
    youUrgent: 0,
    youUnreadByThread: [],
    switchable: [],
    notConnected: {},
    awaitingApproval: [],
    waitingAsks: 0,
    requests,
  } as unknown as McpUiState;
  return {
    state,
    getOwnerPermissions: vi.fn(async () => ({ permissions: [], nextCursor: null })),
    getThread: vi.fn(async () => null),
    send: vi.fn(async () => null),
    getAttachment: vi.fn(async () => null),
    markRead: vi.fn(),
    allowMore: vi.fn(),
    pause: vi.fn(),
    retry: vi.fn(),
    answerRequest: vi.fn(async () => ({
      ok: false as const,
      reason: 'not_found' as const,
      message: '',
      request: null,
    })),
  } as unknown as ConduitMcpApi;
}

const LATE = mcp(OPEN);
let root: Root | null = null;
let host: HTMLDivElement | null = null;

let remoteMachines: MachineRef[] = [];
let waiting: { machine: string; machineName: string; questions: number }[] = [];
/** Machines with an agent the directory says needs you. */
let asking = '';
function Bell({
  api,
  startOpen,
  accessRequests,
  agentAttention,
  onAgentAttention,
  libraryApprovals,
  onLibraryApproval,
}: {
  api: ConduitMcpApi;
  startOpen: boolean;
  accessRequests?: IncomingAccessRequests;
  agentAttention?: AttentionEntry[];
  onAgentAttention?: (entry: AttentionEntry) => void;
  libraryApprovals?: readonly PendingLibraryChange[];
  onLibraryApproval?: (entry: PendingLibraryChange) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const needs = useNeedsYou(api, remoteMachines, waiting, asking, { open, asking });
  return (
    <NeedsYou
      needs={needs}
      {...(accessRequests ? { accessRequests } : {})}
      agentAttention={agentAttention}
      onAgentAttention={onAgentAttention}
      libraryApprovals={libraryApprovals}
      onLibraryApproval={onLibraryApproval}
      mcp={api}
      sessions={SESSIONS}
      spaceNames={new Map()}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

function render(
  api: ConduitMcpApi,
  startOpen = true,
  status?: ReturnType<NetworkStore['status']>,
): HTMLDivElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const list = <Bell api={api} startOpen={startOpen} />;
  // Without a network the app is in one window with nothing to lose.
  const network =
    status &&
    ({
      status: () => status,
      directory: () => null,
      subscribe: () => () => {},
    } as unknown as NetworkStore);
  act(() =>
    root?.render(
      network ? <NetworkStoreContext value={network}>{list}</NetworkStoreContext> : list,
    ),
  );
  return host;
}
const rerender = (api: ConduitMcpApi) =>
  act(async () => root?.render(<Bell api={api} startOpen={false} />));
const bell = () => q<HTMLButtonElement>('.needs-bell');
const list = () => document.querySelector('[role="dialog"]');
const key = (name: string, target: Element = document.activeElement ?? document.body) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  });

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  host?.remove();
  host = null;
  remoteMachines = [];
  waiting = [];
  asking = '';
  remote.mockReset();
  browser.mockReset();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock('./needs-you-list');
});

const q = <T extends Element = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};

const trigger = () => q<HTMLButtonElement>(`button[aria-label="${REQ_STR.needsMenu.trigger}"]`);
const menuItem = (label: string) => {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(
    (el) => el.textContent?.includes(label),
  );
  if (!item) throw new Error(`no menu item ${label}`);
  return item;
};

// First: the tests after it have the list's code.
it('opens before the list is here, and gives it the keyboard when it comes', async () => {
  const listCode = Promise.withResolvers<void>();
  const markCode = Promise.withResolvers<void>();
  const markAll = vi.fn();
  vi.doMock('./needs-you-list', async (original) => {
    await listCode.promise;
    return original();
  });
  vi.doMock('./marks', async (original) => {
    await markCode.promise;
    const module = await original<typeof import('./marks')>();
    return {
      ...module,
      markAllRead: () => {
        markAll();
        module.markAllRead();
      },
    };
  });
  render(mcp(OPEN), false);
  await act(async () => bell().click());
  expect(document.querySelector('.needs-list')).toBeNull();
  expect(document.activeElement).toBe(list());
  expect(list()?.querySelector('.still-water[aria-busy="true"]')).not.toBeNull();
  await act(async () => {
    list()?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'E',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(markAll).not.toHaveBeenCalled();
  await act(async () => {
    const loaded = import('./needs-you-list');
    markCode.resolve();
    listCode.resolve();
    await loaded;
  });
  await vi.waitFor(() => expect(markAll).toHaveBeenCalledOnce());
  vi.doUnmock('./marks');
  await vi.waitFor(() => expect(document.activeElement).toBe(q('.needs-list')));
  await vi.waitFor(() => expect(list()?.querySelector('[aria-busy="true"]')).toBeNull());
});

it('has the list ready before it is opened, once the page has nothing else to do', async () => {
  const idle: (() => void)[] = [];
  vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run));
  vi.stubGlobal('cancelIdleCallback', () => {});
  const fetched = vi.fn();
  vi.resetModules();
  vi.doMock('./needs-you-list', async (original) => {
    fetched();
    return original();
  });
  const fresh = await import('./needs-you');
  function Closed() {
    return (
      <fresh.NeedsYou
        needs={fresh.useNeedsYou(LATE)}
        mcp={LATE}
        sessions={SESSIONS}
        spaceNames={new Map()}
        open={false}
        onOpenChange={() => {}}
      />
    );
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root?.render(<Closed />));
  expect(fetched).not.toHaveBeenCalled();
  await act(async () => {
    for (const run of idle) run();
  });
  await vi.waitFor(() => expect(fetched).toHaveBeenCalledOnce());
});

it('leaves the keyboard where the person took it while the list was on its way', async () => {
  vi.resetModules();
  const fresh = await import('./needs-you');
  const field = document.body.appendChild(document.createElement('input'));
  function Late() {
    const needs = fresh.useNeedsYou(LATE);
    return (
      <fresh.NeedsYou
        needs={needs}
        mcp={LATE}
        sessions={SESSIONS}
        spaceNames={new Map()}
        open
        onOpenChange={() => {}}
      />
    );
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root?.render(<Late />));
  field.focus();
  await vi.waitFor(() => expect(document.querySelector('.needs-list')).not.toBeNull());
  expect(document.activeElement).toBe(field);
});

describe('the bell', () => {
  beforeAll(loadEverything);

  it('caps the visible count and uses a dot for news alone', () => {
    render(mcp(Array.from({ length: 100 }, (_, i) => rv({ id: `ask-${i}` }))), false);
    expect(bell().textContent).toBe('99+');
    expect(bell().getAttribute('aria-label')).toBe('Needs you, 100');
    act(() =>
      root?.render(
        <Bell
          api={mcp([])}
          startOpen={false}
          agentAttention={[
            {
              key: 'news',
              kind: 'session',
              sessionId: 's1',
              threadId: null,
              reason: null,
              handle: null,
              news: true,
              finished: true,
            },
          ]}
        />,
      ),
    );
    expect(bell().textContent).toBe('');
    expect(bell().querySelector('.needs-bell__dot')).toBeTruthy();
  });

  it('it never opens by itself', async () => {
    render(mcp([]), false);
    expect(bell().getAttribute('aria-label')).toBe('Needs you');
    await rerender(mcp(OPEN));
    expect(bell().getAttribute('aria-label')).toBe('Needs you, 1');
    expect(bell().getAttribute('aria-expanded')).toBe('false');
    await rerender(mcp([...OPEN, rv({ id: 'r2', waiting: true, priority: 'urgent' })]));
    expect(list()).toBeNull();
    expect(bell().getAttribute('aria-expanded')).toBe('false');
  });

  it('a click opens it and another closes it', () => {
    render(mcp(OPEN), false);
    act(() => bell().click());
    expect(list()?.getAttribute('aria-label')).toBe('Needs you');
    expect(bell().getAttribute('aria-expanded')).toBe('true');
    act(() => bell().click());
    expect(list()).toBeNull();
  });

  it('opens onto the list, and Escape returns to the bell', async () => {
    render(mcp(OPEN), false);
    act(() => bell().click());
    expect(document.activeElement).toBe(q('.needs-list'));
    await key('Escape');
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(bell());
  });

  it('a mouse press on the bell drops the ring the keyboard left there', async () => {
    render(mcp(OPEN), false);
    act(() => bell().focus());
    await act(async () => {
      bell().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(document.activeElement).not.toBe(bell());
    act(() => bell().click());
    expect(document.activeElement).toBe(q('.needs-list'));
  });

  it('Escape in its menu closes only the menu', async () => {
    render(mcp(OPEN));
    act(() => trigger().click());
    await key('Escape');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(list()).not.toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('stays while something else on the page scrolls or the window loses focus', async () => {
    render(mcp(OPEN));
    const terminal = document.body.appendChild(document.createElement('div'));
    await act(async () => {
      await new Promise((done) => requestAnimationFrame(done));
      terminal.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('blur'));
    });
    expect(list()).not.toBeNull();
    await act(async () => {
      terminal.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(list()).toBeNull();
  });
});

describe('the list', () => {
  it('renders the panel and the menu trigger', () => {
    render(mcp(OPEN));
    expect(q('.needs-pane')).toBeTruthy();
    expect(trigger().getAttribute('aria-label')).toBe(REQ_STR.needsMenu.trigger);
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  });

  it('keeps needs visible when h toggles History and leaves text entry alone', () => {
    render(mcp(OPEN));
    const history = q<HTMLButtonElement>('button[aria-pressed="false"]');
    expect(history.getAttribute('aria-label')).toBe(REQ_STR.history);
    const requests = q('.needs-list');
    const input = q('.needs-pane').appendChild(document.createElement('input'));
    const sendKey = (target: Element) =>
      act(() => {
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'h', bubbles: true, cancelable: true }),
        );
      });
    sendKey(input);
    expect(history.getAttribute('aria-pressed')).toBe('false');
    sendKey(requests);
    expect(history.getAttribute('aria-pressed')).toBe('true');
    expect(q('.needs-list')).toBe(requests);
    expect(q('.needs-history')).toBeTruthy();
    input.remove();
  });

  it('Clear resets the filters', () => {
    render(mcp(OPEN));
    act(() => trigger().click());
    act(() => menuItem(REQ_STR.filterSection.type).click());
    act(() => {
      const approve = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
        (el) => el.textContent?.includes(REQ_STR.typeWord.approve),
      );
      approve?.click();
    });
    expect(q('.needs-filterbar')).toBeTruthy();
    act(() => q<HTMLButtonElement>('.needs-filterbar__clear').click());
    expect(document.querySelector('.needs-filterbar')).toBeNull();
  });

  it('puts owner permissions in the open list and expired permissions in History', async () => {
    const api = mcp(OPEN);
    const row = {
      id: 'p1',
      sessionId: 's1',
      requester: 'claude-7',
      space: 'sp1',
      lead: 's1',
      machine: 'local',
      title: 'Close target',
      tool: 'close_session' as const,
      why: 'Worker asks',
      state: 'open' as const,
      createdAt: ago(2),
      expiresAt: null,
      endedAt: null,
      withdrawReason: null,
      grantable: true,
      answerable: true,
      choices: [{ who: 'session' as const, on: 'target' as const, for: 'session-end' as const }],
    };
    vi.mocked(api.getOwnerPermissions).mockImplementation(async (state) => ({
      permissions:
        state === 'open'
          ? [row]
          : [
              {
                ...row,
                id: 'p2',
                state: 'expired' as const,
                title: 'Expired target',
                tool: 'open_url' as const,
                endedAt: ago(1),
              },
            ],
      nextCursor: null,
    }));
    render(api);
    await act(async () => undefined);
    expect([...document.querySelectorAll('[role="option"]')].map((e) => e.textContent)).toEqual([
      expect.stringContaining('Close a session'),
      expect.stringContaining('Delete 41'),
    ]);
    // The bell counts what the list shows: permissions too.
    expect(bell().getAttribute('aria-label')).toBe('Needs you, 2');
    expect(bell().textContent).toBe('2');
    act(() => q<HTMLButtonElement>('button[aria-pressed="false"]').click());
    expect(q('.needs-history').textContent).toContain('Open a web page');
    act(() => q<HTMLButtonElement>('.needs-history button').click());
    expect(q('.needs-permission').textContent).toContain('Allow next time');
  });

  it('says in words what a permission is for, never by its tool id', async () => {
    const api = mcp([]);
    vi.mocked(api.getOwnerPermissions).mockImplementation(async (state) => ({
      permissions:
        state === 'open'
          ? [{ ...remotePermission, title: 'attach_folder', tool: 'attach_folder' as const }]
          : [],
      nextCursor: null,
    }));
    render(api);
    await act(async () => undefined);
    const row = q('[role="option"]');
    act(() => (row as HTMLElement).click());
    expect(row.textContent).toContain('Attach a folder');
    expect(q('.needs-permission').textContent).toContain('Attach a folder');
    expect(list()?.textContent).not.toContain('attach_folder');
  });

  // The owner gets no approval card for another machine's agent: the request is all they have to go on.
  it('shows what another machine’s program would run', async () => {
    const api = mcp([]);
    vi.mocked(api.getOwnerPermissions).mockImplementation(async (state) => ({
      permissions:
        state === 'open'
          ? [
              {
                ...remotePermission,
                title: 'open_terminal · bash · /work/repo',
                tool: 'open_terminal' as const,
              },
            ]
          : [],
      nextCursor: null,
    }));
    render(api);
    await act(async () => undefined);
    act(() => (q('[role="option"]') as HTMLElement).click());
    const said = q('.needs-permission').textContent;
    expect(said).toContain('Run a program');
    expect(said).toContain('bash · /work/repo');
    expect(said).not.toContain('open_terminal');
  });

  it('does not say nothing needs you while Conduit Cloud is out of reach', () => {
    render(mcp([]), true, 'offline');
    expect(list()?.textContent).toContain(CLOUD_UNREACHABLE);
    expect(list()?.textContent).not.toContain(REQ_STR.empty);
  });

  it('does not say nothing needs you over a list that could not be loaded', async () => {
    const api = mcp([]);
    vi.mocked(api.getOwnerPermissions).mockResolvedValue(null);
    render(api);
    await act(async () => undefined);
    expect(list()?.textContent).toContain('Could not load permission requests.');
    expect(list()?.textContent).not.toContain(REQ_STR.empty);
  });

  it('What the icons mean opens the legend', () => {
    render(mcp(OPEN));
    act(() => trigger().click());
    act(() => menuItem(REQ_STR.legend).click());
    expect(q('.needs-legend')).toBeTruthy();
  });
});

const remotePermission = {
  id: 'p1',
  sessionId: 's1',
  requester: 'claude-7',
  space: 'sp1',
  lead: 's1',
  machine: 'local',
  title: 'Close target',
  tool: 'close_session' as const,
  why: 'Worker asks',
  state: 'open' as const,
  createdAt: ago(2),
  expiresAt: null,
  endedAt: null,
  withdrawReason: null,
  grantable: true,
  answerable: true,
  choices: [{ who: 'session' as const, on: 'target' as const, for: 'session-end' as const }],
};

describe('Needs you in the browser', () => {
  const studio: MachineRef = { machineId, name: 'Studio', state: 'up' };
  const laptop: MachineRef = { machineId: MACHINES.laptop, name: 'Laptop', state: 'up' };
  it.each([
    { label: 'no machines', machines: [], failed: false, shown: false, calls: 0 },
    {
      label: 'only offline machines',
      machines: [{ ...studio, state: 'down' }],
      failed: false,
      shown: false,
      calls: 0,
    },
    {
      label: 'one online machine fails',
      machines: [studio, laptop],
      failed: true,
      shown: true,
      calls: 3,
    },
    {
      label: 'all online machines answer',
      machines: [studio, laptop],
      failed: false,
      shown: true,
      calls: 4,
    },
  ] satisfies Array<{
    label: string;
    machines: MachineRef[];
    failed: boolean;
    shown: boolean;
    calls: number;
  }>)('$label', async ({ machines, failed, shown, calls }) => {
    browser.mockReturnValue(true);
    remoteMachines = machines;
    const api = { ...mcp(OPEN), state: null };
    vi.mocked(api.getOwnerPermissions).mockResolvedValue(null);
    remote.mockImplementation(async (id, op) =>
      failed && id === laptop.machineId
        ? { ok: false, error: 'no_answer' }
        : {
            ok: true,
            result: {
              op: 'requests',
              rev: 'r1',
              page: {
                permissions:
                  id === studio.machineId && op.state === 'open' ? [remotePermission] : [],
                nextCursor: null,
              },
            },
          },
    );
    render(api);
    await act(async () => undefined);
    expect(api.getOwnerPermissions).not.toHaveBeenCalled();
    expect(remote).toHaveBeenCalledTimes(calls);
    const text = list()?.textContent;
    expect(text?.includes('Could not load permission requests.')).toBe(failed);
    expect(text?.includes('Close a session')).toBe(shown);
    expect(text?.includes('Nothing needs you')).toBe(!shown);
  });
});

// An engine that restarts is still listed as online for a while, and nothing else asks again.
it('says nothing of a machine that is away, and reads it again when the directory changes', async () => {
  browser.mockReturnValue(true);
  const studio: MachineRef = { machineId, name: 'Studio', state: 'up' };
  remoteMachines = [studio];
  remote.mockResolvedValue({ ok: false, error: 'peer_unreachable' });
  render({ ...mcp(OPEN), state: null });
  await act(async () => undefined);
  expect(list()?.textContent).not.toContain('Could not load permission requests.');
  expect(list()?.textContent).toContain('Nothing needs you');
  remote.mockImplementation(async (_, op) => ({
    ok: true,
    result: {
      op: 'requests',
      rev: 'r1',
      page: { permissions: op.state === 'open' ? [remotePermission] : [], nextCursor: null },
    },
  }));
  remoteMachines = [{ ...studio }];
  await rerender({ ...mcp(OPEN), state: null });
  expect(list()?.textContent).toContain('Close a session');
});

it('lists a permission on my other machine and returns Allow once to that machine', async () => {
  const api = mcp(OPEN);
  remoteMachines = [{ machineId, name: 'Studio', state: 'up' }];

  remote.mockImplementation(async (_, op) =>
    op.op === 'requests.get'
      ? {
          ok: true,
          result: {
            op: 'requests',
            rev: 'r1',
            page: { permissions: op.state === 'open' ? [remotePermission] : [], nextCursor: null },
          },
        }
      : { ok: true, result: { op: 'answered', rev: 'r2', id: 'p1' } },
  );
  render(api);
  await act(async () => undefined);
  expect(bell().textContent).toBe('2');
  const entry = [...document.querySelectorAll<HTMLElement>('[role=option]')].find((e) =>
    e.textContent?.includes('Close a session'),
  );
  expect(entry?.textContent).toContain('Studio');
  act(() => entry?.click());
  const allow = [...document.querySelectorAll<HTMLButtonElement>('.needs-permission button')].find(
    (b) => b.textContent === 'Allow once',
  );
  await act(async () => allow?.click());
  expect(remote).toHaveBeenCalledWith(machineId, {
    op: 'requests.answer',
    id: 'p1',
    answer: { outcome: 'allowed' },
  });
});

it('keeps the Control confirmation open when its pointer interaction dismisses the bell', async () => {
  const submit = vi.fn();
  const network = createFakeNetwork({
    cloud: (route) => {
      if (route === 'POST access-requests/:id/answer') submit();
      return { ok: true, value: {} };
    },
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <NetworkStoreContext value={network.store}>
        <Bell
          api={mcp(OPEN)}
          startOpen
          accessRequests={[
            {
              id: PEOPLE.jo,
              from: PEOPLE.sam,
              level: 'control',
              at: NOW,
              on: { kind: 'session', machine: MACHINES.laptop, session: 'checkout' },
            },
          ]}
        />
      </NetworkStoreContext>,
    ),
  );
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === name);
  const access = q<HTMLButtonElement>('button[aria-label^="Sam, Asks to type"]');
  expect(button('Allow')).toBeUndefined();
  await act(async () => access.click());
  await vi.waitFor(() => expect(button('Allow')).toBeDefined());
  await act(async () => button('Allow')?.click());
  const confirm = button('Give control');
  expect(confirm).toBeDefined();
  await act(async () => confirm?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
  expect(list()).toBeNull();
  expect(confirm?.isConnected).toBe(true);
  await act(async () => confirm?.click());
  expect(submit).toHaveBeenCalledOnce();
});

it('counts one row for a blocked agent and keeps the request for an agent that already asked', async () => {
  await loadEverything();
  render(mcp(OPEN));
  const blocked: AttentionEntry = {
    key: 'blocked',
    kind: 'session',
    sessionId: 'unlisted',
    threadId: null,
    reason: null,
    handle: null,
    agentStatus: { name: 'Build worker', text: 'Waiting on approval' },
  };
  const openAgent = { ...blocked, key: 'request-agent', sessionId: OPEN[0].session };
  const onAgentAttention = vi.fn();
  await act(async () =>
    root?.render(
      <Bell
        api={mcp(OPEN)}
        startOpen
        agentAttention={[blocked, { ...blocked, key: 'again' }, openAgent]}
        onAgentAttention={onAgentAttention}
      />,
    ),
  );
  expect(bell().getAttribute('aria-label')).toBe('Needs you, 2');
  const buttons = [
    ...document.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Build worker — Waiting on approval"]',
    ),
  ];
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0].click());
  expect(onAgentAttention).toHaveBeenCalledWith(blocked);
});

it('shows a finished agent with a finished icon and its machine beside its name', async () => {
  render(mcp([]));
  await act(async () => {
    root?.render(
      <Bell
        api={mcp([])}
        startOpen
        agentAttention={[
          {
            key: 'known',
            kind: 'session',
            sessionId: 's1',
            threadId: null,
            reason: null,
            handle: null,
            detail: 'Completed the tests',
            news: true,
            finished: true,
          },
        ]}
      />,
    );
  });
  await act(async () => {
    await loadEverything();
  });
  const mark = document.querySelector('.attention-row .needs-row-icon--finished');
  expect(mark?.getAttribute('aria-hidden')).toBe('true');
  expect(q('.attention-row__heading .attention-row__place').textContent).toBe('This computer');
});

it('uses readable handles in the bell list and its labels', async () => {
  render(mcp([]));
  await act(async () => {
    root?.render(
      <Bell
        api={mcp([])}
        startOpen={false}
        agentAttention={[
          {
            key: 'remote-ask',
            kind: 'ask',
            sessionId: 's1',
            threadId: null,
            reason: null,
            handle: remoteHandle,
          },
        ]}
      />,
    );
  });
  await act(async () => {
    await loadEverything();
  });
  expect(document.body.textContent).toContain('reader-7 · another machine');
  expectNoMachineAddresses(document.body);
});

it('counts Library reviews and opens the exact change when its row is chosen', async () => {
  const review = {
    id: 'proposal',
    title: 'code-review',
    network: 'network',
    networkName: 'Studio',
  };
  const openReview = vi.fn();
  render(mcp(OPEN), false);
  await act(async () =>
    root?.render(
      <Bell
        api={mcp(OPEN)}
        startOpen={false}
        libraryApprovals={[review]}
        onLibraryApproval={openReview}
      />,
    ),
  );
  expect(bell().getAttribute('aria-label')).toBe('Needs you, 2');
  expect(document.querySelector('[data-attention-kind="library"]')).toBeNull();
  await act(async () => bell().click());
  await vi.waitFor(() =>
    expect(document.querySelector('[data-attention-kind="library"]')).not.toBeNull(),
  );
  const row = document.querySelector<HTMLButtonElement>('[data-attention-kind="library"]');
  expect(row?.title).toBe('code-review — Studio');
  await act(async () => row?.click());
  expect(openReview).toHaveBeenCalledWith(review);
  expect(bell().getAttribute('aria-expanded')).toBe('false');
});

describe('questions waiting on a machine', () => {
  const machine = { machineId, name: 'Tower', state: 'up' as const };
  const count = () => bell().getAttribute('aria-label');
  const NO_PERMISSIONS = {
    ok: true,
    result: { op: 'requests', rev: 'r1', page: { permissions: [], nextCursor: null } },
  };

  it('counts them from the directory until the machine’s own list is read, which then decides', async () => {
    remoteMachines = [machine];
    waiting = [{ machine: machineId, machineName: 'Tower', questions: 2 }];
    let answer: (page: unknown) => void = () => {};
    remote.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(mcp([]), false);
    expect(count()).toBe('Needs you, 2');
    await act(async () => answer(NO_PERMISSIONS));
    expect(count()).toBe('Needs you');
  });

  // An open channel pings, and a machine nobody opened should carry nothing.
  it('calls no machine that has nothing waiting while the bell is closed', async () => {
    const laptop = { machineId: MACHINES.laptop, name: 'Laptop', state: 'up' as const };
    remoteMachines = [machine, laptop];
    remote.mockResolvedValue(NO_PERMISSIONS);
    render(mcp([]), false);
    await act(async () => {});
    expect(remote).not.toHaveBeenCalled();
    // A permission of its own agent is in no count, only in that agent needing you.
    asking = laptop.machineId;
    await rerender(mcp([]));
    expect(new Set(remote.mock.calls.map(([id]) => id))).toEqual(new Set([laptop.machineId]));
    asking = '';
    remote.mockClear();
    await act(async () => bell().click());
    expect(new Set(remote.mock.calls.map(([id]) => id))).toEqual(
      new Set([machineId, laptop.machineId]),
    );
  });

  it('keeps the number while the list read before it rose is being read again', async () => {
    remoteMachines = [machine];
    asking = machine.machineId;
    remote.mockResolvedValue(NO_PERMISSIONS);
    render(mcp([]), false);
    await act(async () => {});
    remote.mockReturnValue(new Promise(() => {}));
    waiting = [{ machine: machineId, machineName: 'Tower', questions: 1 }];
    await rerender(mcp([]));
    expect(count()).toBe('Needs you, 1');
  });

  it('reads the machine’s list again when the number changes', async () => {
    remoteMachines = [machine];
    remote.mockResolvedValue(NO_PERMISSIONS);
    render(mcp([]), false);
    await act(async () => {});
    const before = remote.mock.calls.length;
    waiting = [{ machine: machineId, machineName: 'Tower', questions: 1 }];
    await rerender(mcp([]));
    expect(remote.mock.calls.length).toBeGreaterThan(before);
  });
});

it('reads its own permission requests again when the machine says they changed', async () => {
  const api = mcp(OPEN);
  render(api);
  await act(async () => undefined);
  const before = vi.mocked(api.getOwnerPermissions).mock.calls.length;
  await act(async () => {
    for (const emit of events)
      emit({ type: 'permissions:changed', revs: { requests: 'next' } }, undefined);
  });
  expect(vi.mocked(api.getOwnerPermissions).mock.calls.length).toBeGreaterThan(before);
});

it('leaves out the request Conduit raised for a snoozed agent, and keeps what an agent asks', () => {
  const api = mcp([
    rv({ id: 'blocked', session: 's1', kind: 'attend', source: 'observed', title: 'At a prompt' }),
    rv({ id: 'asked', session: 's1', title: 'Delete the files?' }),
  ]);
  const quiet = { sessions: { s1: Date.now() + 60_000 }, threads: {} };
  let ids: string[] = [];
  function Probe() {
    const needs = useNeedsYou(
      { ...api, state: { ...(api.state as McpUiState), quiet } },
      remoteMachines,
      waiting,
      asking,
      { open: false, asking },
    );
    ids = (needs.requests?.open ?? []).map((r) => r.id);
    return null;
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root?.render(<Probe />));
  expect(ids).toEqual(['asked']);
});

it('gives news alone a dot and no number', () => {
  const row = (key: string, news?: true): AttentionEntry => ({
    key,
    kind: 'session',
    sessionId: key,
    threadId: null,
    reason: null,
    handle: null,
    ...(news ? { news } : {}),
  });
  const of = (...agentAttention: AttentionEntry[]) =>
    projectBellNeeds({ needs: { requests: null }, agentAttention } as unknown as Parameters<
      typeof projectBellNeeds
    >[0]);
  expect(of(row('a', true))).toMatchObject({ count: 0, dot: true, needs: [] });
  expect(of(row('a', true), row('b'))).toMatchObject({
    count: 1,
    dot: false,
    needs: [{ key: 'b' }],
    news: [{ key: 'a' }],
  });
  expect(of()).toMatchObject({ count: 0, dot: false });
});
