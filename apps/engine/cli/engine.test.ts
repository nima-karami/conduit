import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVER_PROTOCOL_GENERATION } from '@conduit/workspace/contracts/server-protocol';
import { expect, it } from 'vitest';
import { version } from '../../../package.json';
import { checkEngine } from './engine';
import { createPipe } from './pipe';

it('refuses Desktop and newer engines before a switch', () => {
  const hello = {
    serverVersion: version,
    generation: SERVER_PROTOCOL_GENERATION,
    instance: 'instance',
    pid: 1,
    form: 'lite' as const,
  };
  expect(() => checkEngine(hello)).not.toThrow();
  expect(() => checkEngine({ ...hello, serverVersion: '999.0.0' })).toThrow(/downgrade/i);
  expect(() => checkEngine({ ...hello, serverVersion: '0.0.1', form: 'full' })).toThrow(/Desktop/);
  expect(() => checkEngine({ ...hello, form: undefined })).toThrow();
});
it.each([true, false])('accepts a lost reply only after restart was sent (%s)', async (after) => {
  const dir = await mkdtemp(join(tmpdir(), 'restart-'));
  const path =
    process.platform === 'win32' ? `\\\\.\\pipe\\restart-${process.pid}` : join(dir, 'pipe');
  await writeFile(join(dir, 'server-secret'), 'private');
  const server = createServer((socket) => {
    socket.once('data', () => {
      if (!after) {
        socket.end();
        return;
      }
      socket.write(`${JSON.stringify({ id: 1, result: { pid: 1, form: 'lite' } })}\n`);
      socket.once('data', () => socket.end());
    });
  });
  try {
    server.listen(path);
    await once(server, 'listening');
    const request = createPipe(dir, path).restart();
    if (after) await expect(request).resolves.toBeDefined();
    else await expect(request).rejects.toThrow();
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

import { installLock, previousRelease } from './launcher';

it('serializes installer writes and releases the lock on failure', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lock-'));
  try {
    await expect(
      installLock(async () => {
        await expect(installLock(async () => {}, home)).rejects.toThrow(/in progress/);
        throw Error('interrupted');
      }, home),
    ).rejects.toThrow('interrupted');
    await installLock(async () => {}, home);
    const file = join(home, 'conduit');
    await writeFile(file, 'another command');
    await expect(previousRelease(file, home, false)).rejects.toThrow(file);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

import { checkPending } from './launcher';

it('refuses an interrupted downgrade even after reboot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'previous-'));
  try {
    await checkPending(home);
    await writeFile(join(home, 'switch-version'), '999.0.0');
    await expect(checkPending(home)).rejects.toThrow(/downgrade/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

import { checkProfile, ownsSupervisor } from './engine';
import { launcherText, pendingRelease } from './launcher';

it('refuses newer and Desktop profiles while stopped and honors both records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'profile-'));
  try {
    await checkProfile(dir);
    await writeFile(
      join(dir, 'server-version'),
      JSON.stringify({ version: '999.0.0', linkMajor: 1 }),
    );
    await expect(checkProfile(dir)).rejects.toThrow(/downgrade/);
    await writeFile(
      join(dir, 'server-version'),
      JSON.stringify({ version: '0.0.1', form: 'full' }),
    );
    await expect(checkProfile(dir)).rejects.toThrow(/Desktop/);
    await rm(join(dir, 'server-version'));
    await writeFile(
      join(dir, 'profile-version'),
      JSON.stringify({ version: '0.0.1', form: 'full' }),
    );
    await expect(checkProfile(dir)).rejects.toThrow(/Desktop/);
  } finally {
    await rm(dir, { recursive: true });
  }
});
it('requires the same Lite supervisor to request a restart', () => {
  expect(ownsSupervisor({ form: 'lite', supervisor: { terminal: 'ours' } }, 'ours')).toBe(true);
  expect(ownsSupervisor({ form: 'lite', supervisor: { terminal: 'other' } }, 'ours')).toBe(false);
  expect(ownsSupervisor({ form: 'full', supervisor: { terminal: 'ours' } }, 'ours')).toBe(false);
});
it('finds a pending upgrade and refuses an older installer or foreign launcher', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pending-'));
  try {
    const key = `999.0.0-${'a'.repeat(64)}-${'b'.repeat(16)}`;
    await writeFile(join(dir, 'switch-version'), key);
    expect(await pendingRelease(dir)).toBe(key);
    await expect(checkPending(dir)).rejects.toThrow(/downgrade/);
    const cmd = join(dir, 'conduit');
    await writeFile(cmd, launcherText(key, false));
    await expect(previousRelease(cmd, dir, false)).rejects.toThrow(/downgrade/);
  } finally {
    await rm(dir, { recursive: true });
  }
});
it.each([
  ['full', /Desktop/],
  ['lite', /supervisor/],
] as const)('refuses a restart after a different %s handshake', async (form, reason) => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-'));
  const endpoint =
    process.platform === 'win32' ? `\\\\.\\pipe\\desktop-${process.pid}` : join(dir, 'pipe');
  await writeFile(join(dir, 'server-secret'), 'private');
  let restarted = false;
  const server = createServer((socket) =>
    socket.once('data', () => {
      socket.write(
        `${JSON.stringify({ id: 1, result: { form, supervisor: { terminal: 'someone else' } } })}\n`,
      );
      socket.once('data', () => {
        restarted = true;
        socket.end();
      });
    }),
  );
  try {
    server.listen(endpoint);
    await once(server, 'listening');
    await expect(createPipe(dir, endpoint).restart('ours')).rejects.toThrow(reason);
    expect(restarted).toBe(false);
  } finally {
    server.close();
    await rm(dir, { recursive: true });
  }
});

it('repairs corrupt profile metadata only during installation and never ignores Desktop or newer records', async () => {
  const home = await mkdtemp(join(tmpdir(), 'repair-'));
  try {
    const record = join(home, 'profile-version');
    await writeFile(record, '{');
    await expect(checkProfile(home)).rejects.toThrow(/profile-version.*installer/);
    await expect(checkProfile(home, version, 'install')).rejects.toThrow(/--use-lite/);
    await checkProfile(home, version, 'use-lite');
    await writeFile(join(home, 'server-version'), JSON.stringify({ version, form: 'full' }));
    await expect(checkProfile(home, version, 'install')).rejects.toThrow(/--use-lite/);
    await checkProfile(home, version, 'use-lite');
    await writeFile(record, JSON.stringify({ version: '999.0.0', form: 'full' }));
    await expect(checkProfile(home, version, 'use-lite')).rejects.toThrow(/downgrade/i);
  } finally {
    await rm(home, { recursive: true });
  }
});

it('only the installer can replace malformed switch metadata', async () => {
  const home = await mkdtemp(join(tmpdir(), 'marker-'));
  try {
    await writeFile(join(home, 'switch-version'), '@@@');
    await expect(pendingRelease(home)).rejects.toThrow(/installer/);
    await checkPending(home);
  } finally {
    await rm(home, { recursive: true });
  }
});

it('a command waits for the installer to release the switch lock', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wait-'));
  try {
    let waiting: Promise<string> | undefined;
    await installLock(async () => {
      waiting = installLock(async () => 'ready', home, 1000);
      waiting.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 80));
    }, home);
    await expect(waiting).resolves.toBe('ready');
  } finally {
    await rm(home, { recursive: true });
  }
});
