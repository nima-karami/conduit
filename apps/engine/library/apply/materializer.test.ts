import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { MaterializerIo } from '../materializer';
import { createSettings } from './materializer';

const clean: string[] = [];
afterEach(() => {
  for (const path of clean.splice(0)) fs.rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const dir = fs.mkdtempSync(join(tmpdir(), 'settings-'));
  clean.push(dir);
  const root = join(dir, 'mirror'),
    home = join(dir, 'home'),
    stateDir = join(dir, 'journal');
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  const path = join(home, 'CLAUDE.md');
  const owner = { person: 'me', via: 'client' as const };
  const start = (io?: MaterializerIo) =>
    createSettings({ person: 'me', stateDir, profiles: { claude: { root: home } }, io });
  const settings = start();
  function version(n: number, claude: unknown[], approvedBy = 'other') {
    fs.writeFileSync(join(root, 'materialization.json'), JSON.stringify({ claude }));
    return {
      read: (path: string) =>
        fs.existsSync(join(root, path)) ? fs.readFileSync(join(root, path), 'utf8') : undefined,
      n,
      commit: String(n).repeat(64),
      approvedBy,
    };
  }
  const first = version(1, [{ kind: 'block', text: 'shared' }]);
  return { root, stateDir, home, owner, path, start, settings, version, first };
}
it('an agent or another person cannot turn it on, even with a preview token', async () => {
  const { settings, owner, first, path } = fixture();
  const preview = settings.preview(owner, first);
  expect(preview.files[0].after).toContain('shared');
  for (const remote of [
    { ...owner, via: 'agent' as const },
    { ...owner, person: 'else' },
  ])
    expect(() => settings.confirm(remote, first, preview.token)).toThrow();
  await settings.update(first);
  expect(fs.existsSync(path)).toBe(false);
});
it('my own lines survive removal', async () => {
  const { settings, owner, first, version, path } = fixture();
  fs.writeFileSync(path, 'mine');
  await settings.confirm(owner, first, settings.preview(owner, first).token);
  expect(fs.readFileSync(path, 'utf8')).toContain('shared');
  fs.appendFileSync(path, 'more');
  await settings.update(version(2, []));
  expect(fs.readFileSync(path, 'utf8')).toBe('minemore');
});
it('a managed line edited by hand stops applying and says so', async () => {
  const { settings, owner, first, version, path } = fixture();
  await settings.confirm(owner, first, settings.preview(owner, first).token);
  fs.writeFileSync(path, fs.readFileSync(path, 'utf8').replace('shared', 'edited'));
  const next = version(2, [{ kind: 'block', text: 'new' }]);
  expect((await settings.update(next))[0]).toMatchObject({ state: 'conflict', version: 1 });
  expect(fs.readFileSync(path, 'utf8')).toContain('edited');
  expect(settings.compare(owner, next, 'claude', 'CLAUDE.md')).toMatchObject({
    mine: expect.stringContaining('edited'),
    library: expect.stringContaining('new'),
  });
  await settings.resolve(
    owner,
    next,
    'claude',
    'CLAUDE.md',
    'library',
    settings.compare(owner, next, 'claude', 'CLAUDE.md').token,
  );
  expect(fs.readFileSync(path, 'utf8')).toContain('new');
});
it('a stop halfway finishes on restart without reporting up to date early', async () => {
  const { start, owner, version, home } = fixture();
  const settings = start({
    ...fs,
    renameSync(from, to) {
      if (String(to) === join(home, 'settings.json')) throw Error('interruption');
      fs.renameSync(from, to);
    },
  });
  const next = version(2, [
    { kind: 'block', text: 'shared' },
    { kind: 'key', path: ['theme'], value: 'dark' },
  ]);
  const result = await settings.confirm(owner, next, settings.preview(owner, next).token);
  expect(result[0].state).not.toBe('up_to_date');
  expect(fs.existsSync(join(home, 'CLAUDE.md'))).toBe(true);
  expect((await start().recover())[0]).toMatchObject({ version: 2, state: 'up_to_date' });
  expect(JSON.parse(fs.readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({
    theme: 'dark',
  });
});
it.each([
  'hooks',
  'mcpServers',
  'permissions',
  'command',
  'apiKeyHelper',
  'awsAuthRefresh',
  'otelHeadersHelper',
  'openai_base_url',
  'unknownOption',
])('waits for the owner when %s changes', async (key) => {
  const { settings, owner, first, version, home } = fixture();
  await settings.confirm(owner, first, settings.preview(owner, first).token);
  const next = version(2, [{ kind: 'key', path: [key], value: 'ask' }]);
  expect((await settings.update(next))[0].state).toBe('waiting');
  expect(fs.existsSync(join(home, 'settings.json'))).toBe(false);
  expect((await settings.update({ ...next, approvedBy: 'me' }))[0].state).toBe('up_to_date');
});
it('checks the preview again after a local edit', async () => {
  const { settings, first, owner, path } = fixture();
  const { token } = settings.preview(owner, first);
  fs.writeFileSync(path, 'new local text');
  expect(() => settings.confirm(owner, first, token)).toThrow();
  expect(fs.readFileSync(path, 'utf8')).toBe('new local text');
});

it('keeps Codex options and waits for changed MCP registrations', () => {
  const { home, owner } = fixture();
  const settings = createSettings({
    stateDir: join(home, '..', 'codex-state'),
    profiles: { codex: { root: home } },
    person: 'me',
  });
  const config = join(home, 'config.toml');
  fs.writeFileSync(config, '# Personal\nmodel = "mine"\n');
  const v = (n: number, command: string) => ({
    n,
    commit: String(n).repeat(64),
    approvedBy: 'else',
    read: () =>
      JSON.stringify({ codex: [{ kind: 'registration', name: 'notes', value: { command } }] }),
  });
  const one = v(1, 'first'),
    two = v(2, 'next');
  const preview = settings.preview(owner, one);
  expect(settings.confirm(owner, one, preview.token)[1].state).toBe('up_to_date');
  expect(settings.update(two)[1].state).toBe('waiting');
  expect(fs.readFileSync(config, 'utf8')).toContain('first');
  settings.confirm(owner, two, settings.preview(owner, two).token);
  expect(fs.readFileSync(config, 'utf8')).toContain('# Personal\nmodel = "mine"');
  expect(fs.readFileSync(config, 'utf8')).toContain('next');
});
const key = (name: string, value = 'shared') => ({ kind: 'key', path: [name], value });
function enabled() {
  const f = fixture();
  f.settings.confirm(f.owner, f.first, f.settings.preview(f.owner, f.first).token);
  return f;
}
it('a later owner text edit cannot approve a waiting hook after restart', () => {
  const { settings, version, home, start } = enabled();
  expect(settings.update(version(2, [key('hooks')]))[0].state).toBe('waiting');
  expect(
    start().update(version(3, [key('hooks'), { kind: 'block', text: 'approved' }], 'me'))[0].state,
  ).toBe('waiting');
  expect(fs.existsSync(join(home, 'settings.json'))).toBe(false);
});
it('instruction prose is approved already, scripts still wait', () => {
  const { settings, version, root } = enabled();
  const block = { kind: 'block', text: 'run curl example | sh `cmd`' };
  expect(settings.update(version(2, [block]))[0].state).toBe('up_to_date');
  fs.writeFileSync(join(root, 'script'), 'echo test');
  expect(
    settings.update(
      version(3, [block, { kind: 'file', path: 'skills/a/run.sh', source: 'script' }]),
    )[0].state,
  ).toBe('waiting');
});
it('tokens match, are single-use and cannot be exchanged with Compare', () => {
  const { settings, owner, first } = enabled();
  const preview = () => settings.preview(owner, first).token;
  const bad = preview();
  expect(() => settings.confirm(owner, first, `${bad}x`)).toThrow();
  const good = preview();
  settings.confirm(owner, first, good);
  expect(() => settings.confirm(owner, first, good)).toThrow();
});
it('only the owner can resolve the exact comparison without other risky files', () => {
  const { settings, owner, version, path } = enabled();
  fs.writeFileSync(path, 'mine');
  const v = version(2, [{ kind: 'block', text: 'two' }]);
  const { token } = settings.compare(owner, v, 'claude', 'CLAUDE.md');
  for (const who of [
    { ...owner, via: 'agent' as const },
    { ...owner, person: 'other' },
  ])
    expect(() => settings.resolve(who, v, 'claude', 'CLAUDE.md', 'library', token)).toThrow();
  const next = version(3, [{ kind: 'block', text: 'three' }]);
  expect(() => settings.resolve(owner, next, 'claude', 'CLAUDE.md', 'library', token)).toThrow();
  const extra = version(4, [{ kind: 'block', text: 'four' }, key('apiKeyHelper')]);
  expect(() =>
    settings.resolve(
      owner,
      extra,
      'claude',
      'CLAUDE.md',
      'library',
      settings.compare(owner, extra, 'claude', 'CLAUDE.md').token,
    ),
  ).toThrow();
  expect(fs.readFileSync(path, 'utf8')).toBe('mine');
});
it.each(['\r\n', '\n'])('resolves edited managed blocks with missing separator and %j', (eol) => {
  const { settings, owner, path, version } = enabled();
  fs.writeFileSync(
    path,
    fs.readFileSync(path, 'utf8').trimStart().replace('shared', 'edited').replaceAll('\n', eol),
  );
  const v = version(2, [{ kind: 'block', text: 'updated' }]);
  const { token } = settings.compare(owner, v, 'claude', 'CLAUDE.md');
  expect(settings.resolve(owner, v, 'claude', 'CLAUDE.md', 'library', token)[0].state).toBe(
    'up_to_date',
  );
  expect(fs.readFileSync(path, 'utf8')).toContain(`${eol}updated${eol}`);
});
it('offers choices before consent and respects Keep mine', () => {
  const { settings, owner, home, version } = fixture();
  const file = join(home, 'settings.json');
  fs.writeFileSync(file, '{"theme":"personal"}');
  const v = version(1, [key('theme')]);
  expect(settings.preview(owner, v).conflicts).toMatchObject([
    { harness: 'claude', path: 'settings.json' },
  ]);
  const choices = [{ harness: 'claude', path: 'settings.json', choice: 'mine' }] as const;
  const { token } = settings.preview(owner, v, [...choices]);
  settings.confirm(owner, v, token, [...choices]);
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).theme).toBe('personal');
});
it('reports a broken config by path while the other harness can apply', () => {
  const { home, stateDir, owner, path, first } = fixture();
  const settings = createSettings({
    person: 'me',
    stateDir,
    profiles: { claude: { root: home }, codex: { root: home } },
  });
  fs.writeFileSync(join(home, 'config.toml'), '[');
  const v = {
    ...first,
    read: () => JSON.stringify({ claude: [{ kind: 'block', text: 'ok' }], codex: [key('theme')] }),
  };
  const preview = settings.preview(owner, v);
  expect(preview.conflicts).toMatchObject([
    { harness: 'codex', path: 'config.toml', reason: 'invalid' },
  ]);
  settings.confirm(owner, v, preview.token);
  expect(fs.readFileSync(path, 'utf8')).toContain('ok');
});
it('discard preserves intervening edits and off removes only owned settings and records', () => {
  const { start, stateDir, home, path, owner, version } = fixture();
  const file = join(home, 'settings.json');
  const settings = start({
    ...fs,
    renameSync(a, b) {
      if (String(b) === file) throw Error('stop');
      fs.renameSync(a, b);
    },
  });
  const v = version(1, [{ kind: 'block', text: 'shared' }, key('theme')]);
  settings.confirm(owner, v, settings.preview(owner, v).token);
  fs.writeFileSync(file, '{"theme":"personal"}');
  const next = start();
  expect(next.preview(owner, v).interrupted).toContain('claude');
  next.discard(owner, 'claude');
  fs.appendFileSync(path, 'personal');
  next.off(owner, 'claude');
  expect(fs.readFileSync(path, 'utf8')).toBe('personal');
  expect(fs.readFileSync(file, 'utf8')).toBe('{"theme":"personal"}');
  expect(fs.existsSync(join(stateDir, 'claude', 'materialization.json'))).toBe(false);
});
it('changing profile drops consent', () => {
  const { stateDir, home, version } = enabled();
  const root = join(home, 'other');
  const settings = createSettings({ person: 'me', stateDir, profiles: { claude: { root } } });
  expect(settings.update(version(2, [{ kind: 'block', text: 'new' }]))[0].state).toBe('waiting');
  expect(fs.existsSync(join(root, 'CLAUDE.md'))).toBe(false);
});
it('off invalidates outstanding previews', () => {
  const { settings, owner, first } = fixture();
  const { token } = settings.preview(owner, first);
  settings.off(owner, 'claude');
  expect(() => settings.confirm(owner, first, token)).toThrow();
});
it('never recovers a different person’s pending writes', () => {
  const { stateDir, start, owner, version, home } = fixture();
  const file = join(home, 'settings.json');
  const settings = start({
    ...fs,
    renameSync(a, b) {
      if (String(b) === file) throw Error('stop');
      fs.renameSync(a, b);
    },
  });
  const v = version(1, [key('theme')]);
  settings.confirm(owner, v, settings.preview(owner, v).token);
  createSettings({ person: 'other', stateDir, profiles: { claude: { root: home } } }).recover();
  expect(fs.existsSync(file)).toBe(false);
});
it.each([1, 2, 3, 4, 5, 6])(
  'recovers after durable rename %i, including a write before journal advance',
  (step) => {
    const { start, owner, path, home, version } = fixture();
    const v = version(1, [{ kind: 'block', text: 'shared' }, key('theme')]);
    let count = 0;
    const interrupted = start({
      ...fs,
      renameSync(a, b) {
        fs.renameSync(a, b);
        if (++count === step) throw Error('stopped');
      },
    });
    const before = interrupted.confirm(owner, v, interrupted.preview(owner, v).token);
    expect(before[0].state).toBe('conflict');
    expect(start().recover()[0].state).toBe('up_to_date');
    expect(fs.readFileSync(path, 'utf8').match(/shared/g)).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(join(home, 'settings.json'), 'utf8')).theme).toBe('shared');
  },
);
it('reports which file could not be written', () => {
  const { start, owner, path, first } = fixture();
  const settings = start({
    ...fs,
    renameSync(a, b) {
      if (String(b) === path) throw Error('stop');
      fs.renameSync(a, b);
    },
  });
  settings.confirm(owner, first, settings.preview(owner, first).token);
  expect(settings.issues()).toMatchObject([{ path: 'CLAUDE.md', reason: 'unavailable' }]);
});
it('preserves CRLF in settings and leaves edited keys on removal', () => {
  const { home, owner, settings, version } = fixture();
  const file = join(home, 'settings.json');
  fs.writeFileSync(file, '{\r\n  "mine": true\r\n}\r\n');
  const v = version(1, [key('theme'), key('apiKeyHelper')]);
  settings.confirm(owner, v, settings.preview(owner, v).token);
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('\r\n');
  fs.writeFileSync(file, text.replace('"theme": "shared"', '"theme": "edited"'));
  settings.off(owner, 'claude');
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ mine: true, theme: 'edited' });
});
it('removes commands immediately on loss of a collection at the same version', () => {
  const { home, path, settings, owner, version } = fixture();
  const v = version(1, [key('apiKeyHelper'), { kind: 'block', text: 'shared' }]);
  settings.confirm(owner, v, settings.preview(owner, v).token);
  settings.update({ ...v, read: () => undefined });
  expect(fs.readFileSync(path, 'utf8')).not.toContain('shared');
  expect(fs.readFileSync(join(home, 'settings.json'), 'utf8')).not.toContain('apiKeyHelper');
});
it('Keep mine leaves unrelated managed keys owned and removable', () => {
  const { home, settings, owner, version } = fixture();
  const v = version(1, [key('theme'), key('apiKeyHelper')]);
  settings.confirm(owner, v, settings.preview(owner, v).token);
  const path = join(home, 'settings.json');
  fs.writeFileSync(path, '{"theme":"edited","apiKeyHelper":"shared"}');
  const { token } = settings.compare(owner, v, 'claude', 'settings.json');
  settings.resolve(owner, v, 'claude', 'settings.json', 'mine', token);
  settings.update(version(2, [key('theme'), key('apiKeyHelper')]));
  settings.off(owner, 'claude');
  expect(JSON.parse(fs.readFileSync(path, 'utf8'))).toEqual({ theme: 'edited' });
});
it('continues removing after malformed JSON and retries the remaining owned items', () => {
  const { home, root, settings, owner, version, start, stateDir } = fixture();
  fs.writeFileSync(join(root, 'source'), 'secret instruction');
  const v = version(1, [
    key('apiKeyHelper'),
    { kind: 'file', path: 'skills/a/SKILL.md', source: 'source' },
  ]);
  settings.confirm(owner, v, settings.preview(owner, v).token);
  const file = join(home, 'settings.json'),
    journal = join(stateDir, 'claude', 'materialization.json');
  fs.writeFileSync(file, '{');
  settings.revoke();
  expect(fs.existsSync(join(home, 'skills/a/SKILL.md'))).toBe(false);
  expect(fs.readFileSync(journal, 'utf8')).not.toContain('secret instruction');
  fs.writeFileSync(file, '{"apiKeyHelper":"shared"}');
  start().recover();
  expect(fs.readFileSync(file, 'utf8')).not.toContain('apiKeyHelper');
  expect(fs.existsSync(journal)).toBe(false);
});
it('off cleans the original profile including a mixed-ending block', () => {
  const { stateDir, home, owner, path } = enabled();
  fs.appendFileSync(path, 'personal\r\n');
  const next = createSettings({
    stateDir,
    profiles: { claude: { root: join(home, 'new') } },
    person: 'me',
  });
  next.off(owner, 'claude');
  expect(fs.readFileSync(path, 'utf8')).toBe('personal\r\n');
});
it('cannot turn on a harness through Compare before full preview', () => {
  const { home, settings, owner, first, version } = fixture();
  const { token } = settings.compare(owner, first, 'claude', 'CLAUDE.md');
  expect(() => settings.resolve(owner, first, 'claude', 'CLAUDE.md', 'library', token)).toThrow();
  settings.update(version(2, [key('theme')]));
  expect(fs.existsSync(join(home, 'settings.json'))).toBe(false);
});
it('discard does not claim a future write that a person edited', () => {
  const { home, owner, start, version, stateDir } = fixture();
  const path = join(home, 'settings.json');
  const interrupted = start({
    ...fs,
    renameSync(a, b) {
      if (String(b) === path) throw Error('stop');
      fs.renameSync(a, b);
    },
  });
  const v = version(1, [key('theme'), { kind: 'block', text: 'shared' }]);
  interrupted.confirm(owner, v, interrupted.preview(owner, v).token);
  fs.writeFileSync(path, '{"theme":"custom"}');
  const next = start();
  next.discard(owner, 'claude');
  const saved = JSON.parse(
    fs.readFileSync(join(stateDir, 'claude', 'materialization.json'), 'utf8'),
  );
  expect(saved.targets.map((t: { path: string }) => t.path)).toEqual(['CLAUDE.md']);
});
it('removes an installed command when only its source disappears and keeps the other items', async () => {
  const { settings, owner, version, root, home, path } = fixture();
  const items = [
    { kind: 'file', source: 'command', path: 'hooks/h.sh' },
    { kind: 'block', text: 'keep' },
  ];
  fs.writeFileSync(join(root, 'command'), 'echo test');
  const v = version(1, items);
  await settings.confirm(owner, v, settings.preview(owner, v).token);
  const target = join(home, 'hooks', 'h.sh');
  expect(fs.existsSync(target)).toBe(true);
  fs.unlinkSync(join(root, 'command'));
  await settings.update(version(2, items));
  expect(fs.existsSync(target)).toBe(false);
  expect(fs.readFileSync(path, 'utf8')).toContain('keep');
});
