import { qualify } from '@conduit/workspace/contracts/machine-id';
import { afterEach, expect, it, vi } from 'vitest';
import { createBrowserNotifications } from './browser-host';
import { browserSettings } from './browser-settings';
import { createRemoteCalls } from './remote-session';
import { createTransport } from './transport';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
const machine = crypto.randomUUID();
const path = qualify(machine, '/a');
async function setup() {
  const local = {
    machine: { settings: vi.fn(), change: vi.fn(), update: vi.fn() },
    post: vi.fn(),
    lsp: vi.fn(async () => ({ ok: true })),
    subscribe: vi.fn(),
    gitAction: vi.fn(),
    writeFile: vi.fn(),
  };
  vi.stubGlobal('window', { agentDeck: local, addEventListener: vi.fn() });
  const bridge = await import('../bridge');
  const invoke = vi.fn();
  const calls = vi.fn(() => createRemoteCalls(invoke));
  const post = vi.fn();
  const transport = createTransport({
    peer: { state: () => 'online', onEvent: () => vi.fn(), onState: () => vi.fn(), open: vi.fn() },
    online: () => true,
    closeViews: vi.fn(),
  });
  const uninstall = bridge.installTransport({ ...transport, calls, post });
  return { bridge, local, invoke, calls, post, uninstall };
}
it('keeps remote posts, saves, git and language calls on the source machine', async () => {
  const { bridge, local, invoke, calls, post } = await setup();
  bridge.post({ type: 'readDir', path });
  expect(post).toHaveBeenCalledWith({ type: 'readDir', path });
  expect(local.post).not.toHaveBeenCalled();
  invoke.mockResolvedValue({ ok: true });
  await bridge.writeFile(path, 'text');
  await bridge.gitAction({ root: path, op: 'stageAll' });
  expect(invoke).toHaveBeenCalledWith('writeFile', ['/a', 'text', undefined]);
  expect(invoke).toHaveBeenCalledWith('gitAction', [{ root: '/a', op: 'stageAll' }]);
  expect(local.gitAction).not.toHaveBeenCalled();
  expect(calls).toHaveBeenCalledWith(machine);
  invoke.mockResolvedValue({ serverKey: 'key', state: 'ready' });
  expect(
    await bridge.lspInvoke({ type: 'lsp:open', path, languageId: 'go', version: 1, text: '' }),
  ).toMatchObject({ serverKey: qualify(machine, 'key') });
  expect(await bridge.callsOn(null).folders.recent()).toEqual({ ok: false, error: 'offline' });
});
it('routes complete sets and cancellations, clearing stale visibility', async () => {
  const { bridge, local, invoke } = await setup();
  bridge.post({ type: 'visible', ids: ['a', path] });
  expect(local.post).toHaveBeenCalledWith({ type: 'visible', ids: ['a'] });
  invoke.mockResolvedValue({ ok: true });
  await bridge.lspInvoke({ type: 'lsp:visible', paths: ['/here', path] });
  await bridge.lspInvoke({ type: 'lsp:visible', paths: [] });
  expect(local.lsp).toHaveBeenCalledWith({ type: 'lsp:visible', paths: ['/here'] });
  expect(invoke).toHaveBeenCalledWith('lsp:visible', [{ type: 'lsp:visible', paths: ['/a'] }]);
  expect(invoke).toHaveBeenCalledWith('lsp:visible', [{ type: 'lsp:visible', paths: [] }]);
  const pending = bridge.lspInvoke({
    type: 'lsp:request',
    requestId: 'q',
    path,
    version: 1,
    op: 'definition',
    line: 0,
    character: 0,
  });
  await bridge.lspInvoke({ type: 'lsp:cancel', requestId: 'q' });
  expect(invoke).toHaveBeenCalledWith('lsp:cancel', [{ type: 'lsp:cancel', requestId: 'q' }]);
  await pending;
});
it('uses local machine settings only for this computer', async () => {
  const { bridge, local, invoke } = await setup();
  const settings = { name: 'Here', startsWithComputer: null, remoteAccess: false, update: null };
  local.machine.settings.mockResolvedValue({ ok: true, value: settings });
  expect(await bridge.callsOn(null).machine.settings()).toEqual({ ok: true, value: settings });
  const remote = bridge.callsOn(machine).machine;
  invoke.mockResolvedValue({ ok: true, value: settings });
  expect(await remote.settings()).toEqual({ ok: true, value: settings });
  await remote.change({ set: 'name', to: 'Desk' });
  await remote.update('2');
  expect(invoke.mock.calls).toEqual([
    ['machine.settings', []],
    ['machine.change', [{ set: 'name', to: 'Desk' }]],
    ['machine.update', ['2']],
  ]);
  expect(local.machine.settings).toHaveBeenCalledTimes(1);
  expect(local.machine.change).not.toHaveBeenCalled();
  expect(local.machine.update).not.toHaveBeenCalled();
});

it('boots the real browser with no demo sessions or invented local machine', async () => {
  const bridge = await import('../bridge');
  const off = bridge.installBrowserShell('1.2.3');
  const events = vi.fn();
  const done = bridge.subscribe(events);
  bridge.post({ type: 'ready' });
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'state',
        sessions: [],
        projects: [],
        repos: [],
        agents: [],
        about: expect.objectContaining({ version: '1.2.3' }),
      }),
      null,
    ),
  );
  expect(events).toHaveBeenCalledWith(
    { type: 'server:state', state: { state: 'connected' } },
    null,
  );
  done();
  off();
});
it('a browser has the Cloud’s spaces, and hears when they or an agent’s place change', async () => {
  const bridge = await import('../bridge');
  const { createFakeNetwork, demoDirectory, MACHINES, SPACES } = await import(
    '../dashboard/network.fake'
  );
  const call = vi.fn().mockResolvedValue({ ok: true, value: { id: 'new' } });
  const network = createFakeNetwork({ cloud: call });
  let deliver: Parameters<ReturnType<typeof createTransport>['subscribe']>[0] = () => {};
  const transport = createTransport({
    peer: { state: () => 'online', onEvent: () => vi.fn(), onState: () => vi.fn(), open: vi.fn() },
    online: () => true,
    closeViews: vi.fn(),
  });
  const uninstall = bridge.installTransport({
    ...transport,
    subscribe(listener) {
      deliver = listener;
      return () => {};
    },
  });
  const off = bridge.installBrowserShell('1', { network: network.store });
  const states: { machine: string | null; projects: string[]; at: (string | undefined)[] }[] = [];
  const done = bridge.subscribe((message, machine) => {
    if (message.type === 'state')
      states.push({
        machine,
        projects: message.projects.map(({ name }) => name),
        at: message.sessions.map(({ projectId }) => projectId),
      });
  });
  bridge.post({ type: 'ready' });
  expect(states.pop()).toMatchObject({ machine: null, projects: ['shop', 'infra'] });

  bridge.post({ type: 'project:create', name: 'Docs', requestId: 1 });
  expect(call).toHaveBeenCalledWith('POST spaces', expect.anything());

  const session = { id: qualify(MACHINES.workstation, 'deploy'), projectId: 'its own' };
  deliver({ type: 'state', projects: [], sessions: [session] } as never, MACHINES.workstation);
  expect(states.pop()).toMatchObject({ machine: MACHINES.workstation, at: [SPACES.infra] });

  const [shop] = demoDirectory.spaces;
  network.set({ ...demoDirectory, spaces: [{ ...shop, name: 'Store' }] });
  expect(states.map(({ projects }) => projects)).toEqual([['Store'], []]);
  done();
  off();
  uninstall();
});
it('preserves a local language tools refusal', async () => {
  const { bridge, local } = await setup();
  local.lsp.mockResolvedValueOnce({ ok: false });
  expect(await bridge.lspInvoke({ type: 'lsp:visible', paths: ['/a'] })).toEqual({ ok: false });
});
it('refuses remote shell identifiers with a message', async () => {
  const { bridge, local } = await setup();
  const listener = vi.fn();
  bridge.subscribe(listener);
  for (const [sessionId, paths] of [
    ['local', [path]],
    [path, ['/local']],
  ] as const)
    bridge.post({ type: 'fs:startNativeDrag', sessionId, paths: [...paths], dragId: 'd' });
  expect(local.post).not.toHaveBeenCalled();
  expect(listener).toHaveBeenCalledTimes(2);
});
async function browserNotifications(
  permission: () => NotificationPermission | 'unsupported' = () => 'default',
  stored = false,
) {
  const window = new EventTarget();
  vi.stubGlobal('window', window);
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
  };
  vi.stubGlobal('localStorage', storage);
  const settings = browserSettings('person');
  settings.save({ ...settings.load(), osAttention: stored });
  const request = vi.fn<() => Promise<NotificationPermission>>();
  const notifications = createBrowserNotifications(permission, request, vi.fn());
  const bridge = await import('../bridge');
  const dispose = bridge.installBrowserShell('1.0', { person: 'person', notifications });
  const storageEvent = (key: string | undefined) =>
    window.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea: storage }));
  return { bridge, request, settings, dispose, storageEvent, window };
}

it.each(['granted', 'default', 'denied', 'unsupported'] as const)(
  'restores saved opt-in with %s permission without prompting or rewriting it',
  async (permission) => {
    const { bridge, request, settings, dispose } = await browserNotifications(
      () => permission,
      true,
    );
    expect(bridge.browserNotificationState()).toBe(
      permission === 'granted' ? 'on' : permission === 'default' ? 'off' : 'blocked',
    );
    expect(request).not.toHaveBeenCalled();
    expect(settings.load().osAttention).toBe(true);
    dispose();
  },
);

it.each(['denied', 'default', 'failed', 'granted'] as const)(
  'settles and saves the switch after a %s response',
  async (permission) => {
    const { bridge, request, settings, dispose } = await browserNotifications(
      () => 'default',
      true,
    );
    if (permission === 'failed') request.mockRejectedValue(new Error('Request failed'));
    else request.mockResolvedValue(permission);
    await bridge.toggleBrowserNotifications();
    expect(request).toHaveBeenCalledTimes(1);
    const enabled = permission === 'granted';
    expect(settings.load().osAttention).toBe(enabled);
    expect(bridge.browserNotificationState()).toBe(
      enabled ? 'on' : permission === 'default' ? 'off' : 'blocked',
    );
    if (permission === 'default') {
      await bridge.toggleBrowserNotifications();
      expect(request).toHaveBeenCalledTimes(2);
    }
    dispose();
  },
);

it('saves off for an unsupported browser without making a request', async () => {
  const { bridge, request, settings, dispose } = await browserNotifications(
    () => 'unsupported',
    true,
  );
  await bridge.toggleBrowserNotifications();
  expect(bridge.browserNotificationState()).toBe('blocked');
  expect(settings.load().osAttention).toBe(false);
  expect(request).not.toHaveBeenCalled();
  dispose();
});

it.each([false, true])(
  'the last press wins during permission (press on again: %s)',
  async (again) => {
    const { bridge, request, settings, dispose } = await browserNotifications();
    const answer = Promise.withResolvers<NotificationPermission>();
    request.mockReturnValue(answer.promise);
    const first = bridge.toggleBrowserNotifications();
    expect(bridge.browserNotificationState()).toBe('off');
    expect(settings.load().osAttention).toBe(false);
    await bridge.toggleBrowserNotifications();
    const last = again ? bridge.toggleBrowserNotifications() : undefined;
    answer.resolve('granted');
    await Promise.all([first, last]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(bridge.browserNotificationState()).toBe(again ? 'on' : 'off');
    expect(settings.load().osAttention).toBe(again);
    dispose();
  },
);

it('applies another tab’s changes for the same person without asking for permission', async () => {
  const { bridge, request, settings, dispose, storageEvent } = await browserNotifications(
    () => 'granted',
  );
  const listener = vi.fn();
  const unsubscribe = bridge.subscribe(listener);
  settings.save({ ...settings.load(), osAttention: true, wordWrap: true });
  storageEvent(browserSettings('someone-else').key);
  expect(bridge.initialSettings.osAttention).toBe(false);
  expect(bridge.initialSettings.wordWrap).toBe(false);
  storageEvent(settings.key);
  expect(bridge.initialSettings.osAttention).toBe(true);
  expect(bridge.initialSettings.wordWrap).toBe(false);
  expect(bridge.browserNotificationState()).toBe('on');
  expect(listener).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  bridge.post({
    type: 'updateSettings',
    settings: { ...bridge.initialSettings, sidebarCollapsed: true },
    changed: ['sidebarCollapsed'],
  });
  expect(settings.load()).toMatchObject({
    osAttention: true,
    wordWrap: true,
    sidebarCollapsed: true,
  });
  unsubscribe();
  dispose();
});

it('updates the switch on permission changes and removes the listener on dispose', async () => {
  const status = new EventTarget();
  const remove = vi.spyOn(status, 'removeEventListener');
  const query = vi.fn(async () => status);
  vi.stubGlobal('navigator', { permissions: { query } });
  let permission: NotificationPermission = 'granted';
  const { bridge, request, dispose } = await browserNotifications(() => permission, true);
  expect(query).toHaveBeenCalledWith({ name: 'notifications' });
  expect(bridge.browserNotificationState()).toBe('on');
  permission = 'denied';
  status.dispatchEvent(new Event('change'));
  expect(bridge.browserNotificationState()).toBe('blocked');
  permission = 'granted';
  status.dispatchEvent(new Event('change'));
  expect(bridge.browserNotificationState()).toBe('on');
  expect(request).not.toHaveBeenCalled();
  dispose();
  expect(remove).toHaveBeenCalledWith('change', expect.any(Function));
});

it.each(['unavailable', 'rejected'] as const)(
  'refreshes on focus when the permissions query is %s',
  async (kind) => {
    const query = vi.fn().mockRejectedValue(new Error('Permissions query unavailable'));
    const permissions = vi.fn(() => (kind === 'unavailable' ? undefined : { query }));
    vi.stubGlobal('navigator', Object.defineProperty({}, 'permissions', { get: permissions }));
    let permission: NotificationPermission = 'granted';
    const { bridge, request, dispose, window } = await browserNotifications(() => permission, true);
    expect(permissions).toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(kind === 'rejected' ? 1 : 0);
    permission = 'denied';
    window.dispatchEvent(new Event('focus'));
    expect(bridge.browserNotificationState()).toBe('blocked');
    expect(request).not.toHaveBeenCalled();
    dispose();
  },
);

it('never attaches a permission listener if its query resolves after disposal', async () => {
  const answer = Promise.withResolvers<EventTarget>();
  const query = vi.fn(() => answer.promise);
  vi.stubGlobal('navigator', { permissions: { query } });
  const { dispose } = await browserNotifications();
  expect(query).toHaveBeenCalledWith({ name: 'notifications' });
  const status = new EventTarget();
  const add = vi.spyOn(status, 'addEventListener');
  dispose();
  answer.resolve(status);
  await answer.promise;
  expect(add).not.toHaveBeenCalled();
});
it('routes every Library operation to the selected workbench', async () => {
  const { bridge, local, invoke } = await setup();
  const here = vi.fn();
  Object.assign(local, { libraryMachine: here });
  const request = { network: crypto.randomUUID() };
  await bridge.callsOn(null).library.status(request);
  expect(here).toHaveBeenCalledWith('status', request);
  await bridge.callsOn(machine).library.status(request);
  expect(invoke).toHaveBeenCalledWith('library.status', [request]);
  invoke.mockRejectedValueOnce(new Error());
  await expect(bridge.callsOn(machine).library.status(request)).rejects.toThrow();
});
it('opens browser HTML at its approved workspace path with a URL-safe name', async () => {
  const bridge = await import('../bridge');
  const preview = vi.fn();
  const off = bridge.installBrowserShell('1', { preview });
  const frame = {} as HTMLIFrameElement;
  await bridge.mountBrowserDocument(
    frame,
    qualify(machine, '/root/docs/a #.html'),
    'conduit-preview://aaaaaaaaaaaaaaaa/docs/a%20%23.html',
    vi.fn(),
  );
  expect(preview).toHaveBeenCalledWith(
    frame,
    { kind: 'document', machine, token: 'aaaaaaaaaaaaaaaa' },
    '/docs/a%20%23.html',
    expect.any(Function),
  );
  off();
});
it('uses local configuration and replacement notice calls on this computer', async () => {
  const { bridge, local, invoke } = await setup();
  const config = vi.fn(),
    get = vi.fn(),
    dismiss = vi.fn();
  Object.assign(local, { config, linksReplaced: { get, dismiss } });
  const calls = bridge.callsOn(null);
  await calls.config({ op: 'settings.get' });
  await calls.linksReplaced.get();
  await calls.linksReplaced.dismiss(null);
  expect(config).toHaveBeenCalledWith({ op: 'settings.get' });
  expect(get).toHaveBeenCalledOnce();
  expect(dismiss).toHaveBeenCalledWith(null);
  expect(invoke).not.toHaveBeenCalled();
});

it('ends the wait for a picture, a page and a file while there is no network', async () => {
  const { bridge, uninstall } = await setup();
  uninstall();
  const got = vi.fn();
  bridge.subscribe(got);
  bridge.post({ type: 'md:image', requestId: 1, path });
  bridge.post({ type: 'html:canPreview', requestId: 'p', path });
  bridge.post({ type: 'readFile', path });
  bridge.post({ type: 'readFile', path, auto: true });
  const error = 'The machine is offline';
  expect(got.mock.calls).toMatchObject([
    [{ type: 'md:imageResult', requestId: 1, error }, machine],
    [{ type: 'html:canPreviewResult', requestId: 'p', result: { ok: false } }, machine],
    [{ type: 'fileContent', doc: { path, error } }, machine],
  ]);
});

it('restores browser settings for only the same person, including notification consent', async () => {
  const bridge = await import('../bridge');
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key),
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  const install = (person: string) => bridge.installBrowserShell('1', { person });
  const first = install('first');
  expect(bridge.initialSettings.osAttention).toBe(false);
  bridge.post({
    type: 'updateSettings',
    settings: {
      ...bridge.initialSettings,
      themeOptions: { liquid: { colour: 'ember' } },
      fontMonoPinned: true,
      fontMono: 'firacode',
      osAttention: true,
    },
  });
  first();
  const second = install('second');
  expect(bridge.initialSettings.themeOptions).toEqual({});
  expect(bridge.initialSettings.osAttention).toBe(false);
  second();
  const again = install('first');
  expect(bridge.initialSettings).toMatchObject({
    themeOptions: { liquid: { colour: 'ember' } },
    fontMono: 'firacode',
    osAttention: true,
  });
  again();
  for (const key of saved.keys()) saved.set(key, '{');
  const broken = install('first');
  expect(bridge.initialSettings.osAttention).toBe(false);
  broken();
});
