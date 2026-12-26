import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createMirror } from '../mirror';
import { createMachineSettings } from './materializer';

it('failed status publishing does not undo confirmation and revocation cleans up', async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'cleanup-'));
  const cloud = {
    library: async () => ({ ok: false as const, error: 'machine_offline' as const }),
  };
  const mirror = createMirror(dir, randomBytes(32), cloud, Date.now);
  try {
    const person = 'p',
      network = 'n',
      who = { person, via: 'client' as const };
    const root = join(dir, 'home');
    fs.mkdirSync(root);
    const file = join(root, 'CLAUDE.md');
    fs.writeFileSync(file, 'personal');
    mirror.save(
      network,
      'head',
      Buffer.from(
        JSON.stringify({
          network,
          person,
          version: { n: 1, commit: 'a'.repeat(64) },
          entries: [{ path: 'materialization.json', oid: 'manifest' }],
          updated: Date.now(),
        }),
      ),
    );
    mirror.save(
      network,
      'manifest',
      Buffer.from(JSON.stringify({ claude: [{ kind: 'block', text: 'shared' }] })),
    );
    const settings = createMachineSettings(
      { person, network, profiles: { claude: { root } } },
      join(dir, 'state'),
      mirror,
      cloud,
      () => person,
    );
    expect((await settings.confirm(who, settings.preview(who).token))[0].state).toBe('up_to_date');
    expect(fs.readFileSync(file, 'utf8')).toContain('shared');
    settings.revoke(network);
    expect(fs.readFileSync(file, 'utf8')).toBe('personal');
    expect(
      fs.existsSync(join(dir, 'state', network, person, 'claude', 'materialization.json')),
    ).toBe(false);
    expect(settings.status()[0].state).not.toBe('up_to_date');
  } finally {
    mirror.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import type { LibraryRoute } from '@conduit/protocol/network/cloud-caller';
import type { libraryRoutes } from '@conduit/protocol/network/library';
import type { z } from 'zod';
import { blobId } from '../secret-patterns';

it.each(['me', 'other', 'tamper', 'retry'])(
  'checks intervening commands approved by %s across a skipped revision',
  async (approvedBy) => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'history-'));
    const hook = { kind: 'key', path: ['apiKeyHelper'], value: 'run' };
    let historyReads = 0;
    const manifest = JSON.stringify({ claude: [hook] });
    const cloud = {
      async library<K extends LibraryRoute>(_: string, key: K, _request?: unknown) {
        if (key === 'GET history') historyReads++;
        const result =
          key === 'GET history'
            ? [
                {
                  n: 2,
                  approvedBy: approvedBy === 'other' ? 'other' : 'me',
                  commit: '2'.repeat(64),
                },
              ]
            : key === 'GET versions/:n/tree'
              ? [
                  {
                    path: 'materialization.json',
                    oid: blobId(Buffer.from(approvedBy === 'tamper' ? 'changed' : manifest)),
                    size: manifest.length,
                  },
                ]
              : key === 'GET versions/:n/file'
                ? { text: manifest }
                : null;
        return {
          ok: true as const,
          value: result as z.output<(typeof libraryRoutes)[K]['result']>,
        };
      },
    };
    const mirror = createMirror(dir, randomBytes(32), cloud, Date.now);
    try {
      const person = 'me',
        network = 'network',
        who = { person, via: 'client' as const },
        root = join(dir, 'home');
      const settings = createMachineSettings(
        { person, network, profiles: { claude: { root } } },
        join(dir, 'state'),
        mirror,
        cloud,
        () => person,
      );
      function version(n: number, claude: unknown[]) {
        mirror.save(
          network,
          'head',
          Buffer.from(
            JSON.stringify({
              network,
              person,
              version: { n, commit: String(n).repeat(64), approvedBy: 'other' },
              entries: [{ path: 'materialization.json', oid: 'manifest' }],
              updated: Date.now(),
            }),
          ),
        );
        mirror.save(network, 'manifest', Buffer.from(JSON.stringify({ claude })));
      }
      version(1, []);
      await settings.confirm(who, settings.preview(who).token);
      version(3, [hook, { kind: 'block', text: 'later prose' }]);
      const snap = mirror.current(network);
      if (!snap) throw Error('Missing snapshot.');
      if (approvedBy === 'retry') {
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(join(root, 'settings.json'), '[');
        await settings.update(snap);
        fs.unlinkSync(join(root, 'settings.json'));
      }
      await settings.update(snap);
      if (approvedBy === 'other') {
        for (let i = 0; i < 10; i++) await settings.update(snap);
        expect(historyReads).toBe(1);
      }
      expect(settings.status()[0].state).toBe(
        ['me', 'retry'].includes(approvedBy) ? 'up_to_date' : 'waiting',
      );
      expect(fs.existsSync(join(root, 'settings.json'))).toBe(['me', 'retry'].includes(approvedBy));
    } finally {
      mirror.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
