import { mkdirSync, openSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkAgentsText, loadAgentsConfig } from '../../../packages/workspace/config';
import { CONFIG_FILE_MAX_BYTES } from '../../../packages/workspace/contracts/machine-config';
import { tempRoots } from '../../../test/helpers/temp-roots';
import { createConfigFiles } from './config-files';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

const roots = tempRoots('config-files-');
afterEach(roots.cleanup);

const agent = { id: 'demo', command: 'demo' };
const agentText = JSON.stringify([agent]);
const limitText = JSON.stringify({ version: 1, rules: [] });

describe('checked machine files', () => {
  it.each([
    ['invalid agent', JSON.stringify([agent, { id: 'missing-command' }]), 'missing-command'],
    ['duplicate agent', JSON.stringify([agent, agent]), 'demo'],
    [
      'too many agents',
      JSON.stringify(Array.from({ length: 201 }, (_, id) => ({ ...agent, id: String(id) }))),
      '200',
    ],
    ['wrong root', '{}', 'array'],
  ])('rejects %s before saving any entry', (_, text, message) => {
    const dir = roots.root();
    const files = createConfigFiles(dir);
    expect(checkAgentsText(text)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
    expect(files.write('agents', 'absent', text)).toMatchObject({
      ok: false,
      error: 'invalid_value',
      message: expect.stringContaining(message),
    });
    expect(files.read('agents')).toEqual({ ok: true, rev: 'absent', text: '' });
  });

  it('keeps the startup agent loader forgiving', () => {
    const dir = roots.root();
    const file = join(dir, 'agents.json');
    writeFileSync(file, JSON.stringify([agent, { id: 'missing-command' }]));
    expect(
      loadAgentsConfig(file, {
        homeDir: dir,
        e2e: false,
        warn: () => {},
        error: () => {},
      }).defs,
    ).toEqual([{ ...agent, label: 'demo', args: [] }]);
  });

  it.each([
    ['corrupt', '{', 'JSON'],
    ['newer', JSON.stringify({ version: 999, rules: [] }), 'newer'],
    [
      'invalid',
      JSON.stringify({ version: 1, rules: [{ id: 'bad-cli', cli: 'invalid' }] }),
      'bad-cli',
    ],
    [
      'invalid pattern',
      JSON.stringify({
        version: 1,
        rules: [{ id: 'bad-regex', cli: '*', enabled: true, match: '[' }],
      }),
      'bad-regex',
    ],
  ])('rejects %s limit rules', (_, text, message) => {
    const files = createConfigFiles(roots.root());
    expect(files.write('limits', 'absent', text)).toMatchObject({
      ok: false,
      error: 'invalid_value',
      message: expect.stringContaining(message),
    });
    expect(files.write('limits', 'absent', limitText)).toMatchObject({ ok: true });
  });

  it('preserves the exact previous agent text and refuses an external edit', () => {
    const dir = roots.root();
    const files = createConfigFiles(dir);
    const path = join(dir, 'agents.json');
    const original = ` ${agentText}\n`;
    writeFileSync(path, original);
    const base = files.read('agents');
    if (!base.ok) throw new Error(base.error);
    const replacement = JSON.stringify([{ ...agent, label: 'New label' }]);
    const saved = files.write('agents', base.rev, replacement);
    expect(saved).toMatchObject({ ok: true });
    expect(readFileSync(join(dir, 'agents.previous.json'), 'utf8')).toBe(original);
    expect(files.read('agents')).toEqual({ ...saved, text: replacement });

    writeFileSync(path, agentText);
    if (!saved.ok) throw new Error(saved.error);
    expect(files.write('agents', saved.rev, replacement)).toEqual({ ok: false, error: 'stale' });
    expect(readFileSync(path, 'utf8')).toBe(agentText);
  });

  it('never reads or writes through a symlink', () => {
    const dir = roots.root();
    const target = join(dir, 'other.json');
    writeFileSync(target, agentText);
    symlinkSync(target, join(dir, 'agents.json'));
    const files = createConfigFiles(dir);
    expect(files.read('agents')).toEqual({ ok: false, error: 'unavailable' });
    expect(files.write('agents', 'absent', '[]')).toEqual({ ok: false, error: 'unavailable' });
    expect(readFileSync(target, 'utf8')).toBe(agentText);
  });

  it('applies the maximum to UTF-8 bytes in both directions', () => {
    const dir = roots.root();
    const text = JSON.stringify([{ ...agent, label: 'é'.repeat(CONFIG_FILE_MAX_BYTES / 2) }]);
    const files = createConfigFiles(dir);
    expect(files.write('agents', 'absent', text)).toEqual({ ok: false, error: 'too_large' });
    writeFileSync(join(dir, 'agents.json'), text);
    expect(files.read('agents')).toEqual({ ok: false, error: 'too_large' });
  });
});

describe('config file refusal', () => {
  it('will not downgrade an existing newer limit rules file', () => {
    const dir = roots.root();
    const path = join(dir, 'limit-rules.json');
    const newer = JSON.stringify({ version: 999, rules: [] });
    writeFileSync(path, newer);
    const files = createConfigFiles(dir);
    const base = files.read('limits');
    if (!base.ok) throw new Error(base.error);
    expect(files.write('limits', base.rev, limitText)).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(readFileSync(path, 'utf8')).toBe(newer);
  });

  it.each(['constructor', '__proto__', '../elsewhere'])('refuses file name %s', (file) => {
    const files = createConfigFiles(roots.root());
    expect(Reflect.apply(files.read, files, [file])).toEqual({ ok: false, error: 'unavailable' });
    expect(Reflect.apply(files.write, files, [file, 'absent', '[]'])).toEqual({
      ok: false,
      error: 'unavailable',
    });
  });

  it('refuses invalid UTF-8 and leaves the original bytes in place', () => {
    const dir = roots.root();
    const path = join(dir, 'agents.json');
    const invalid = Buffer.from([0xff]);
    writeFileSync(path, invalid);
    const files = createConfigFiles(dir);
    expect(files.read('agents')).toEqual({ ok: false, error: 'unavailable' });
    expect(files.write('agents', 'absent', '[]')).toEqual({ ok: false, error: 'unavailable' });
    expect(readFileSync(path)).toEqual(invalid);
  });

  it('refuses a directory in place of a config file', () => {
    const dir = roots.root();
    const path = join(dir, 'limit-rules.json');
    mkdirSync(path);
    vi.mocked(openSync).mockClear();
    const files = createConfigFiles(dir);
    expect(files.read('limits')).toEqual({ ok: false, error: 'unavailable' });
    expect(files.write('limits', 'absent', limitText)).toEqual({ ok: false, error: 'unavailable' });
    expect(statSync(path).isDirectory()).toBe(true);
    expect(openSync).not.toHaveBeenCalled();
  });
});
