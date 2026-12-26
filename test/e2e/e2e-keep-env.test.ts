import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { keepThroughHc } from './keep-env.mjs';

const dir = mkdtempSync(join(tmpdir(), 'conduit-keep-env-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const print = 'console.log(JSON.stringify(process.env))';
for (const name of ['supervise.js', 'session.js']) writeFileSync(join(dir, name), print);

/** What hc does on Windows: the registry's values go over the environment a terminal was given. */
const registry = {
  HOME: '/real',
  USERPROFILE: '/real',
  PATH: '/real/bin',
  CODEX_HOME: '/real/.codex',
};

function seenBy(script: string): Record<string, string> {
  const given = keepThroughHc({ HOME: '/test', USERPROFILE: '/test', Path: '/fake/bin' });
  const out = spawnSync(process.execPath, [join(dir, script)], {
    env: { ...given, ...registry },
    encoding: 'utf8',
  });
  return JSON.parse(out.stdout);
}

describe('keepThroughHc', () => {
  it('gives the supervisor the test’s profile and PATH back, whatever was laid over them', () => {
    const env = seenBy('supervise.js');
    expect(env).toMatchObject({ HOME: '/test', USERPROFILE: '/test', PATH: '/fake/bin' });
    expect(env.CODEX_HOME).toBeUndefined();
  });

  it('leaves every other process as it was started', () => {
    expect(seenBy('session.js')).toMatchObject(registry);
  });

  it('adds its preload once and keeps the options already there', () => {
    const once = keepThroughHc({ NODE_OPTIONS: '--no-warnings' });
    expect(keepThroughHc(once).NODE_OPTIONS).toBe(once.NODE_OPTIONS);
    expect(once.NODE_OPTIONS).toMatch(/^--no-warnings --import=file:/);
  });
});
