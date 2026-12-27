import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { runServer } from '../../../apps/engine/main';
import { createServices } from '../../../apps/engine/services';
import { testTempDir } from '../../helpers/temp-roots';

vi.mock('../../../apps/engine/services', { spy: true });

let dir: string;
let backups: string[];
beforeEach(() => {
  dir = testTempDir('state-backup-start-');
  backups = [];
  vi.mocked(createServices).mockImplementation(() => {
    const root = path.join(dir, 'state-backups');
    if (existsSync(root)) backups = readdirSync(root).filter((name) => name.includes('-from-'));
    throw Error('far enough');
  });
});
const start = () =>
  runServer(['--user-data', dir, '--e2e', '--e2e-app-version', '0.86.0-preview.1'], {
    trayProc: null,
  });

it('backs the state up before the first service can read or write it', async () => {
  writeFileSync(path.join(dir, 'sessions.json'), '{"version":1}');
  await expect(start()).rejects.toThrow('far enough');
  expect(backups).toHaveLength(1);
});

it('starts also when the state cannot be backed up', async () => {
  mkdirSync(path.join(dir, 'sessions.json'));
  await expect(start()).rejects.toThrow('far enough');
  expect(createServices).toHaveBeenCalled();
  expect(backups).toEqual([]);
});
