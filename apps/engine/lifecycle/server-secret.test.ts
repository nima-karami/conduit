import * as fs from 'node:fs';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readServerSecret,
  SERVER_SECRET_FILE,
} from '../../../packages/workspace/runtime/server-secret';
import { writeServerSecret } from './server-secret';

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function userData(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'secret-test-'));
  directories.push(dir);
  return dir;
}

describe('server secret file', () => {
  it.skipIf(process.platform === 'win32')(
    'writeServerSecret writes 0600 and a new value each start',
    async () => {
      const dir = await userData();
      const first = writeServerSecret(dir);
      const file = path.join(dir, SERVER_SECRET_FILE);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(readServerSecret(dir)).toBe(first);
      const second = writeServerSecret(dir);
      expect(second).not.toBe(first);
      expect(readServerSecret(dir)).toBe(second);
    },
  );

  it('the secret is 32 random bytes as base64url', async () => {
    const secret = writeServerSecret(await userData());
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('a failed rename leaves no temp file behind', async () => {
    const dir = await userData();
    // A non-empty directory cannot be renamed over, so the write fails after the temp file exists.
    mkdirSync(path.join(dir, SERVER_SECRET_FILE));
    writeFileSync(path.join(dir, SERVER_SECRET_FILE, 'occupied'), 'x');
    expect(() => writeServerSecret(dir)).toThrow();
    expect(readdirSync(dir)).toEqual([SERVER_SECRET_FILE]);
  });

  it.each(['EPERM', 'EBUSY', 'EACCES'])(
    'waits a moment for a program that reads the old one: %s',
    async (code) => {
      const dir = await userData();
      writeServerSecret(dir);
      let refusals = 2;
      const secret = writeServerSecret(dir, {
        ...fs,
        renameSync(from, to) {
          if (refusals-- > 0) throw Object.assign(new Error(code), { code });
          fs.renameSync(from, to);
        },
      });
      expect(readServerSecret(dir)).toBe(secret);
      expect(readdirSync(dir)).toEqual([SERVER_SECRET_FILE]);
    },
  );

  it('readServerSecret is null when no file exists', async () => {
    expect(readServerSecret(await userData())).toBeNull();
  });
});
