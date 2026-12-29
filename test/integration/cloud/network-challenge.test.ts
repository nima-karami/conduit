import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectNetworkPeer } from '@conduit/protocol/network/connect-peer';
import { signRegistration } from '@conduit/protocol/network/verify';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createPerson } from '../../../apps/cloud/identity/accounts';
import { createDevices, createSigner, revoke } from '../../../apps/cloud/identity/devices';
import { hash, secret } from '../../../apps/cloud/identity/sessions';
import { startCloud } from '../../../apps/cloud/main';
import { createDesktopNetwork } from '../../../apps/desktop/main/network';
import { createDesktopKeys } from '../../../apps/desktop/main/network/desktop-keys';
import { createNetworkIdentity } from '../../../apps/engine/network/identity/module';
import { createSessionLifecycle } from '../../../apps/engine/network/session/lifecycle';
import { createMachineSettings } from '../../../apps/engine/network/session/machine-settings';
import { createSizeArbiter } from '../../../apps/engine/runtime/size-owner';
import { createBrowserHost } from '../../../packages/client/host/browser-host';
import { createBrowserKeys } from '../../../packages/client/host/browser-keys';

afterEach(() => vi.unstubAllGlobals());
async function loopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw Error('Missing address');
  return address.port;
}

it.each(['desktop', 'browser', 'engine'])(
  '%s survives a late admission but leaves when revoked',
  async (kind) => {
    const data = await mkdtemp(join(tmpdir(), 'challenge-'));
    const port = await loopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    let now = Date.now();
    const cloud = await startCloud({ origin, data, port, providers: {}, clock: () => now });
    let close = async () => {};
    onTestFinished(async () => {
      await close();
      await cloud.close();
      await rm(data, { recursive: true, force: true });
    });
    const { ctx } = cloud;
    const devices = createDevices(ctx, origin, await createSigner(data));
    const person = createPerson(ctx, { name: 'Viewer', email: 'viewer@example.org' });
    const token = secret();
    const original = fetch;
    const answers: string[] = [];
    let delayed = false;
    vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      if (kind === 'browser' && input.pathname === '/v2/account')
        headers.set('cookie', `__Host-session=${token}`);
      const admission = input.pathname === '/v2/admissions';
      if (admission && !delayed) {
        delayed = true;
        now += 61000;
      }
      const response = await original(input, { ...init, headers });
      if (admission) {
        const result = await response.clone().json();
        answers.push(result.ok ? 'ok' : result.error);
      }
      return response;
    });
    const wait = { timeout: 6000 };
    async function retry() {
      await vi.waitFor(() => expect(answers).toContain('expired'), wait);
      expect(answers).not.toContain('no_access');
      await vi.waitFor(() => expect(answers).toContain('ok'), wait);
    }
    if (kind === 'engine') {
      const dir = data;
      const identity = createNetworkIdentity({
        leaving: async () => {},
        dir: join(dir, 'device'),
        origin,
        form: 'lite',
        version: '1',
        system: 'linux',
        name: 'Tower',
      });
      const settings = createMachineSettings({
        file: join(dir, 'settings.json'),
        name: 'Tower',
        owner: () => person,
        startsWithComputer: null,
        changed: () => life.settingsChanged(),
      });
      const sizeOwner = createSizeArbiter({
        announce: vi.fn(),
        apply: vi.fn(),
        currentSize: vi.fn(),
        now: Date.now,
        after: vi.fn(),
      });
      const life = createSessionLifecycle({
        dir,
        log: { debug() {}, info() {}, warn() {} },
        identity,
        settings,
        form: 'lite',
        version: '1',
        sizeOwner,
        ended: async () => null,
        running: () => null,
        onOutput: () => () => {},
        observe: vi.fn(),
        input: vi.fn(),
        here: vi.fn(),
        agents: () => [],
        remoteAsks: () => 0,
        agentWork: { start: vi.fn(), exists: vi.fn(), deliver: vi.fn(), run: vi.fn() },
        tasksChanged: vi.fn(),
        projects: () => ({ list: [], complete: true }),
        createProject: () => null,
        spacesChanged: () => {},
        claimProject: () => {},
        renameProject: () => {},
        removeProject: () => {},
        moveSession: () => {},
        ownersOnly: () => false,
        startedSessions: () => [],
        departures: () => {},
        stopDeparted: async () => {},
        dropped: vi.fn(),
        sessions: () => [],
        warn: vi.fn(),
        peopleUnsaved: vi.fn(),
        notCleared: vi.fn(),
        notOpened: vi.fn(),
        reportRefused: vi.fn(),
      });
      close = async () => {
        await life.close();
        await identity.close();
      };
      await identity.start();
      const prepared = await identity.handle('network.state', { prepare: true }, 1);
      if (
        !prepared?.ok ||
        !prepared.value ||
        !('state' in prepared.value) ||
        prepared.value.state !== 'signed_out' ||
        !prepared.value.engine
      )
        throw Error('Missing prepared engine');
      const { machine, certificate } = (
        await devices.prepareEnrollment(person, prepared.value.engine)
      )();
      expect((await identity.handle('network.adopt', { origin, certificate }, 1))?.ok).toBe(true);
      await retry();
      await vi.waitFor(
        () =>
          expect(
            ctx.db.prepare('SELECT online FROM presence WHERE machine=?').get(machine)?.online,
          ).toBe(1),
        wait,
      );
      expect(life.machine()).toBe(machine);
      revoke(ctx, person, machine);
      await vi.waitFor(() => expect(identity.state().state).toBe('signed_out'), wait);
      expect(life.machine()).toBeNull();
      return;
    }
    vi.stubGlobal('indexedDB', new IDBFactory());
    const desktopKeys = createDesktopKeys({ file: 'unused', storage: null });
    const keys = kind === 'desktop' ? desktopKeys : createBrowserKeys();
    const pair = await keys.create('client');
    const { machine } = (
      await devices.prepareEnrollment(person, {
        name: 'Test',
        system: 'linux',
        version: '1',
        sign: pair.sign,
        encrypt: pair.encrypt,
        proof: await signRegistration(pair, origin, now),
      })
    )();
    await keys.adopt(machine, pair);
    let status: () => string;
    if (kind === 'desktop') {
      const desktop = createDesktopNetwork({
        origin,
        version: '1',
        system: 'linux',
        keys: desktopKeys,
        connect: connectNetworkPeer,
        register: () => true,
        onOpenUrl: () => vi.fn(),
        open: vi.fn(),
        focus: vi.fn(),
        engine: {
          'network.state': async () => ({ ok: true, value: { state: 'signed_out' } }),
          'network.adopt': vi.fn(),
          'network.join': vi.fn(),
          'network.leave': vi.fn(),
        },
      });
      close = desktop.close;
      status = () =>
        desktop.status().state === 'signed-out' ? 'signed-out' : desktop.status().connection;
    } else {
      ctx.db
        .prepare('INSERT INTO sessions VALUES(?,?,?,?,1,NULL)')
        .run(hash(token), person, machine, now + 86400000);
      const browser = await createBrowserHost({
        origin,
        version: '1',
        loadPeer: async () => connectNetworkPeer,
        events: { closeViews: vi.fn() },
        install: () => () => {},
      });
      close = browser.close;
      status = browser.network.status;
    }
    await retry();
    await vi.waitFor(() => expect(status()).toBe('online'), wait);
    expect((await keys.load())?.id).toBe(machine);
    revoke(ctx, person, machine);
    await vi.waitFor(async () => {
      expect(status()).toBe('signed-out');
      expect(await keys.load()).toBeNull();
    }, wait);
  },
  20000,
);
