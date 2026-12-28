import { createPrivateKey, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { writeServerSecret } from '../../apps/engine/lifecycle/server-secret';
import { createLogFile } from '../../packages/node-support/log-file';
import { formatRecord } from '../../packages/protocol/log-record';
import { LOG_ROLL_BYTES } from '../../packages/workspace/logging';
import { testTempDir } from '../helpers/temp-roots';
import { maskSecrets, saveEngineLogs } from './failure-artifacts.mjs';

afterEach(() => vi.unstubAllEnvs());

function attempt() {
  const root = testTempDir('conduit-artifacts-');
  vi.stubEnv('E2E_ARTIFACT_DIR', root);
  vi.stubEnv('E2E_SCENARIO', 'some');
  vi.stubEnv('E2E_ATTEMPT', '1');
  return join(root, 'some', 'attempt-1');
}

it('masks what could open something, wherever it stands in a line', () => {
  // A key whose text has a slash early and late, so that no other rule takes the whole of it.
  const head = Buffer.from('302e020100300506032b657004220420', 'hex');
  const raw = Buffer.concat([head, Buffer.alloc(32, 0xff)]);
  const key = createPrivateKey({ key: raw, format: 'der', type: 'pkcs8' });
  const der = key.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const secrets = [
    writeServerSecret(testTempDir('conduit-secret-')),
    randomBytes(32).toString('hex'),
    `ghs_${'aB3'.repeat(12)}`,
    der,
  ];
  for (const secret of secrets)
    for (const around of ['', '"', ' ', "'"])
      expect(maskSecrets(`refused:${around}${secret}${around}`)).toBe(
        `refused:${around}[masked]${around}`,
      );
  expect(maskSecrets('Authorization: Bearer abc.def')).toBe('Authorization: Bearer [masked]');
  expect(maskSecrets('GET https://a.example/x?page=2&access_token=short&code=1234')).toBe(
    'GET https://a.example/x?page=2&access_token=[masked]&code=[masked]',
  );
});

it('keeps what a failure is read by', () => {
  const line = formatRecord(
    {
      ts: 1798400744109,
      level: 'warn',
      scope: 'files',
      msg: 'fsMove',
      traceId: randomBytes(16).toString('hex'),
      data: {
        id: randomUUID(),
        launch: randomBytes(16).toString('hex'),
        ms: 4200,
        at: 'C:\\Users\\me\\AppData\\Local\\Temp\\conduit-ud-5068-595d784a-library-offline-94KWXB\\server.log',
        error: Object.assign(new TypeError('x'), { code: 'EPERM' }),
      },
    },
    { service: 'conduit-server', version: '0.0.0', instance: randomUUID() },
  );
  expect(maskSecrets(line)).toBe(line);
});

it("saves each profile's engine and supervisor log, masked, and passes over one that is gone", () => {
  const dir = attempt();
  const base = testTempDir('conduit-profiles-');
  const [one, two, gone] = ['one', 'two', 'gone'].map((name) => join(base, name, 'user-data'));
  for (const profile of [one, two]) mkdirSync(profile, { recursive: true });
  const secret = writeServerSecret(one);
  writeFileSync(join(one, 'server.log'), `first ${secret}\n`);
  writeFileSync(join(one, 'tray.log'), `tray ${secret}\n`);
  writeFileSync(join(two, 'server.log'), 'second\n');
  saveEngineLogs([one, two, gone]);
  expect(readdirSync(dir).sort()).toEqual([
    'one-user-data-server.log',
    'one-user-data-tray.log',
    'two-user-data-server.log',
  ]);
  expect(readFileSync(join(dir, 'one-user-data-server.log'), 'utf8')).toBe('first [masked]\n');
  expect(readFileSync(join(dir, 'one-user-data-tray.log'), 'utf8')).toBe('tray [masked]\n');
  expect(readFileSync(join(dir, 'two-user-data-server.log'), 'utf8')).toBe('second\n');
});

it('saves the supervisor log and the older files of each log, and nothing else of the profile', () => {
  const dir = attempt();
  const profile = join(testTempDir('conduit-profiles-'), 'one', 'user-data');
  mkdirSync(profile, { recursive: true });
  const now = Date.now();
  const source = { service: 'conduit-server', version: '0.0.0', instance: randomUUID() } as const;
  const file = join(profile, 'server.log');
  writeFileSync(file, 'x'.repeat(LOG_ROLL_BYTES));
  createLogFile({ path: file, source, now: () => now }).write({
    ts: now,
    level: 'info',
    scope: 'server',
    msg: 'after the roll',
  });
  const rolled = readdirSync(profile).filter((name) => name !== 'server.log');
  expect(rolled).toHaveLength(1);
  for (const name of ['supervisor.log', 'tray.log.1', 'server-secret', 'server-notes.log'])
    writeFileSync(join(profile, name), 'text\n');
  saveEngineLogs([profile]);
  expect(readdirSync(dir).sort()).toEqual(
    ['server.log', 'supervisor.log', 'tray.log.1', ...rolled]
      .map((name) => `one-user-data-${name}`)
      .sort(),
  );
});

it('saves nothing outside the runner', () => {
  vi.stubEnv('E2E_ARTIFACT_DIR', '');
  expect(() => saveEngineLogs([testTempDir('conduit-none-')])).not.toThrow();
});
