import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMaterializer, type MaterializerIo } from './materializer';

const first = '1'.repeat(64);
const second = '2'.repeat(64);

describe('Engine profile materialization', () => {
  let base: string;
  let root: string;
  let profile: string;
  let stateDir: string;

  beforeEach(() => {
    base = fs.mkdtempSync(join(tmpdir(), 'conduit-materialize-'));
    root = join(base, 'source');
    profile = join(base, 'profile');
    stateDir = join(base, 'state');
    for (const dir of [root, profile]) fs.mkdirSync(dir);
  });

  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  function manifest(claude: unknown[], codex?: unknown[]) {
    fs.writeFileSync(join(root, 'materialization.json'), JSON.stringify({ claude, codex }));
  }

  function start(io?: MaterializerIo) {
    return createMaterializer({ stateDir, profiles: { claude: { root: profile } }, io });
  }

  function install(engine: ReturnType<typeof start>, revision: string) {
    const read = (path: string) => fs.readFileSync(join(root, path), 'utf8');
    const { journal } = engine.preview({ revision, read }, 'person', revision === first ? 1 : 2);
    engine.install(journal);
    expect(engine.readState().applied).toBe(revision);
  }

  it('writes default Claude registrations beside the profile and syncs directory entries', () => {
    const synced: string[] = [];
    const dirs = new Map<number, string>();
    const io: MaterializerIo = {
      ...fs,
      openSync(file, flags, mode) {
        const fd = fs.openSync(file, flags, mode);
        if (fs.fstatSync(fd).isDirectory()) dirs.set(fd, String(file));
        else dirs.delete(fd);
        return fd;
      },
      fsyncSync(fd) {
        if (dirs.has(fd)) synced.push(String(dirs.get(fd)));
        fs.fsyncSync(fd);
      },
    };
    const engine = createMaterializer({
      stateDir,
      profiles: { claude: { root: profile, defaultClaudeHome: true } },
      io,
    });
    manifest([
      { kind: 'registration', name: 'review', value: { command: 'test' } },
      { kind: 'block', text: 'hello' },
    ]);
    install(engine, first);
    expect(fs.existsSync(join(profile, 'CLAUDE.md'))).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(join(base, '.claude.json'), 'utf8')).mcpServers.review.command,
    ).toBe('test');
    if (process.platform !== 'win32')
      expect(synced).toEqual(expect.arrayContaining([base, profile, stateDir]));
  });

  it.skipIf(process.platform === 'win32')(
    'retries a failed intent flush before writing any target',
    () => {
      let journal = -1;
      let fail = true;
      const io: MaterializerIo = {
        ...fs,
        openSync(file, flags, mode) {
          const fd = fs.openSync(file, flags, mode);
          if (file === stateDir) journal = fd;
          else if (fd === journal) journal = -1;
          return fd;
        },
        fsyncSync(fd) {
          if (fd === journal && fail) throw Error('intent fsync');
          fs.fsyncSync(fd);
        },
      };
      manifest([{ kind: 'block', text: 'approved' }]);
      const materializer = start(io);
      expect(() => install(materializer, first)).toThrow('intent fsync');
      expect(fs.existsSync(join(profile, 'CLAUDE.md'))).toBe(false);
      expect(() => materializer.recover('person')).toThrow('intent fsync');
      expect(fs.existsSync(join(profile, 'CLAUDE.md'))).toBe(false);
      fail = false;
      materializer.recover('person');
      expect(materializer.readState().applied).toBe(first);
    },
  );

  it('removes each managed contribution and preserves local values', () => {
    const settings = join(profile, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({ local: true, items: ['local'] }));
    manifest([
      { kind: 'key', path: ['env', 'FLAG'], value: 'enabled' },
      { kind: 'list', path: ['items'], value: 'managed' },
      { kind: 'hook', event: 'PostToolUse', value: { matcher: 'Edit', hooks: [] } },
      { kind: 'block', text: 'Network instructions' },
      { kind: 'file', path: 'rules/managed.md', source: 'note.md' },
      { kind: 'registration', name: 'review', value: { url: 'https://example.test/mcp' } },
    ]);
    fs.writeFileSync(join(root, 'note.md'), 'rule');
    const engine = start();
    install(engine, first);
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toMatchObject({
      local: true,
      env: { FLAG: 'enabled' },
      items: ['local', 'managed'],
      hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [] }] },
    });
    expect(fs.readFileSync(join(profile, 'rules/managed.md'), 'utf8')).toBe('rule');
    expect(fs.readFileSync(join(profile, 'CLAUDE.md'), 'utf8')).toContain('Network instructions');
    const registrations = join(profile, '.claude.json');
    expect(JSON.parse(fs.readFileSync(registrations, 'utf8')).mcpServers.review).toBeDefined();
    const local = JSON.parse(fs.readFileSync(settings, 'utf8'));
    local.items.push('later');
    local.env.LOCAL = 'keep';
    fs.writeFileSync(settings, JSON.stringify(local));
    manifest([]);
    install(start(), second);
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({
      local: true,
      env: { LOCAL: 'keep' },
      items: ['local', 'later'],
      hooks: { PostToolUse: [] },
    });
    expect(JSON.parse(fs.readFileSync(registrations, 'utf8'))).toEqual({ mcpServers: {} });
    expect(fs.existsSync(join(profile, 'rules/managed.md'))).toBe(false);
    expect(fs.readFileSync(join(profile, 'CLAUDE.md'), 'utf8')).toBe('');
  });

  it('preserves unrelated Codex TOML bytes when applying and removing settings', () => {
    const engine = createMaterializer({ stateDir, profiles: { codex: { root: profile } } });
    const file = join(profile, 'config.toml');
    const unrelated = '# Local settings\n[features]\nkeep  =  true # custom\n';
    fs.writeFileSync(file, unrelated);
    manifest(
      [],
      [
        { kind: 'key', path: ['model'], value: 'example' },
        { kind: 'registration', name: 'conduit', value: { url: 'https://example.test/mcp' } },
      ],
    );
    install(engine, first);
    expect(parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      model: 'example',
      mcp_servers: { conduit: { url: 'https://example.test/mcp' } },
    });
    manifest([]);
    install(engine, second);
    const remaining = fs.readFileSync(file, 'utf8');
    expect(remaining).toContain(unrelated);
    expect(parse(remaining)).toEqual({ features: { keep: true }, mcp_servers: {} });
  });

  it('preflights invalid configuration and refuses symlinks before writing any targets', () => {
    const file = join(profile, 'settings.json');
    const instructions = join(profile, 'CLAUDE.md');
    manifest([
      { kind: 'block', text: 'instructions' },
      { kind: 'key', path: ['flag'], value: true },
    ]);
    fs.writeFileSync(file, '{invalid');
    expect(() => install(start(), first)).toThrow(
      expect.objectContaining({ path: 'settings.json', reason: 'invalid' }),
    );
    expect(fs.existsSync(instructions)).toBe(false);
    fs.unlinkSync(file);
    const external = join(base, 'external.json');
    fs.writeFileSync(external, '{}');
    fs.symlinkSync(external, file, 'file');
    expect(() => install(start(), first)).toThrow(
      expect.objectContaining({ path: 'settings.json', reason: 'conflict' }),
    );
    expect(fs.existsSync(instructions)).toBe(false);
    expect(fs.readFileSync(external, 'utf8')).toBe('{}');
  });

  it('guards the destination again after staging replacement bytes', () => {
    const file = join(profile, 'settings.json');
    manifest([{ kind: 'key', path: ['flag'], value: 'first' }]);
    install(start(), first);
    manifest([{ kind: 'key', path: ['flag'], value: 'second' }]);
    const racingIo: MaterializerIo = {
      ...fs,
      openSync(target, flags, mode) {
        const fd = fs.openSync(target, flags, mode);
        if (String(target).startsWith(`${file}.tmp-`) && flags === 'wx') {
          fs.writeFileSync(file, '{"flag":"user"}');
        }
        return fd;
      },
    };
    const engine = start(racingIo);
    expect(() => install(engine, second)).toThrow(
      expect.objectContaining({ path: 'settings.json', reason: 'conflict' }),
    );
    expect(engine.readState()).toMatchObject({ applied: first, pending: { revision: second } });
    expect(fs.readFileSync(file, 'utf8')).toBe('{"flag":"user"}');
    fs.writeFileSync(file, '{\n  "flag": "first"\n}\n');
    const restarted = start();
    restarted.recover('person');
    expect(restarted.readState().applied).toBe(second);
  });

  it('retries sharing violations and resumes an interrupted update after restart', () => {
    const file = join(profile, 'settings.json');
    manifest([{ kind: 'key', path: ['flag'], value: 'first' }]);
    install(start(), first);
    manifest([
      { kind: 'block', text: 'new instructions' },
      { kind: 'key', path: ['flag'], value: 'second' },
    ]);
    let failures = 0;
    const locked: MaterializerIo = {
      ...fs,
      renameSync(from, to) {
        if (to === file) {
          failures++;
          throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
        }
        fs.renameSync(from, to);
      },
    };
    expect(() => install(start(locked), second)).toThrow(
      expect.objectContaining({ path: 'settings.json', reason: 'unavailable' }),
    );
    expect(failures).toBe(4);
    expect(fs.readFileSync(join(profile, 'CLAUDE.md'), 'utf8')).toContain('new instructions');
    const restarted = start();
    expect(restarted.readState()).toMatchObject({ applied: first, pending: { revision: second } });
    expect(() => install(restarted, first)).toThrow();
    restarted.recover('person');
    expect(restarted.readState().applied).toBe(second);
    expect(restarted.readState().pending).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ flag: 'second' });
  });
});
