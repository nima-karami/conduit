import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentRuntimePaths } from '../mcp/hook-client-file';
import { createServerInstall } from '../mcp/install';
import { readHook } from '../mcp/setup-items';
import { sessionStartCommand } from './claude-hook-settings';

let home: string;
let owner: string;
let skill: string;
let hook: string;
let mcp: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(tmpdir(), 'agent-setup-'));
  owner = path.join(home, 'conduit data');
  skill = path.join(home, '.claude', 'skills', 'conduit', 'SKILL.md');
  hook = path.join(home, '.claude', 'settings.json');
  mcp = path.join(home, '.claude.json');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function install(homeDir = home) {
  return createServerInstall({
    homeDir,
    env: {},
    userDataDir: owner,
    platform: 'linux',
    execPath: '/fixture/node',
    shimPath: '/fixture/conduit-mcp-shim.cjs',
    onPath: (cli) => cli === 'claude' || cli === 'codex',
    knownHome: () => null,
    log: { info: () => undefined, warn: () => undefined },
  }).setup;
}
function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const raw = (file: string) => fs.readFileSync(file, 'utf8');

describe('setup ownership', () => {
  it('reports an unreadable hook', () => {
    write(hook, '{invalid');
    expect(readHook(hook, 'claude', owner).status.state).toBe('unreadable');
  });

  it('keeps foreign commands, matcher groups and keys in order when updating and removing hooks', () => {
    const before = {
      permissions: { allow: ['Read'] },
      hooks: {
        SessionStart: [
          { matcher: 'startup', hooks: [{ type: 'command', command: 'external' }] },
          { hooks: [{ type: 'command', command: 'another' }] },
        ],
        Stop: [{ hooks: [{ type: 'command', command: 'stop' }] }],
      },
    };
    const own = {
      type: 'command',
      command: sessionStartCommand(agentRuntimePaths(owner).launcher, 'claude'),
      timeout: 5,
    };
    const seeded = structuredClone(before);
    seeded.hooks.SessionStart[1]?.hooks.push(own, own);
    write(hook, JSON.stringify(seeded));
    const snapshot = readHook(hook, 'claude', owner);
    expect(snapshot.status.state).toBe('outdated');
    expect(readHook(hook, 'claude', home).status).toMatchObject({ state: 'other-conduit', owner });
    snapshot.write?.(false);
    seeded.hooks.SessionStart[1]?.hooks.pop();
    expect(JSON.parse(raw(hook))).toEqual(seeded);
    const updated = readHook(hook, 'claude', owner);
    expect(updated.status.state).toBe('current');
    updated.write?.(true);
    expect(raw(hook)).toBe(`${JSON.stringify(before, null, 2)}\n`);
  });
});

describe('review and apply', () => {
  it('writes nothing at plan time and skips changed CLIs while continuing with peers', () => {
    const setup = install();
    const plan = setup.plan({ action: 'setup' });
    expect(fs.readdirSync(home)).toEqual([]);
    expect(plan.entries).toContainEqual(
      expect.objectContaining({ cli: 'claude', item: 'mcp', action: 'add', path: mcp }),
    );
    write(mcp, '{"untouched": true}');
    const result = setup.apply(plan.id);
    expect(result).toEqual([
      { cli: 'claude', ok: false, code: 'ECHANGED', path: mcp, notes: [] },
      { cli: 'codex', ok: true, notes: [] },
    ]);
    expect(setup.apply(plan.id)).toEqual(result);
    expect(fs.existsSync(hook)).toBe(false);
    expect(raw(mcp)).toBe('{"untouched": true}');
  });

  it('records installs, detects missing items and removes only owned files', () => {
    write(mcp, '{"mcpServers":{"foreign":{"command":"another"}}}');
    const setup = install();
    expect(setup.apply(setup.plan({ cli: 'claude', action: 'setup' }).id)[0]?.ok).toBe(true);
    expect(setup.status(null).attention).toEqual([]);
    expect(fs.existsSync(skill)).toBe(false);
    const settings = JSON.parse(raw(hook));
    write(hook, JSON.stringify({ ...settings, hooks: {} }));
    expect(setup.status(null).attention).toEqual([
      { cli: 'claude', item: 'hook', state: 'missing' },
    ]);
    expect(setup.apply(setup.plan({ cli: 'claude', action: 'remove' }).id)[0]?.ok).toBe(true);
    expect(JSON.parse(raw(mcp))).toEqual({ mcpServers: { foreign: { command: 'another' } } });
    expect(raw(hook)).toContain('mcp__conduit');
  });
});

describe('reviewed file operations', () => {
  it.each(['claude', 'codex'] as const)('detects an mtime-only change to the %s hook', (cli) => {
    const file = cli === 'claude' ? hook : path.join(home, '.codex', 'hooks.json');
    write(file, '{"kept":true}');
    const setup = install();
    const plan = setup.plan({ cli, action: 'setup' });
    const current = fs.statSync(file);
    fs.utimesSync(file, current.atime, new Date(current.mtimeMs + 2000));
    expect(setup.apply(plan.id)[0]).toMatchObject({ ok: false, code: 'ECHANGED', path: file });
    expect(raw(file)).toBe('{"kept":true}');
  });

  it('edits the target of config links and preserves file mode and the link', () => {
    if (process.platform === 'win32') return;
    const target = path.join(home, 'actual-settings.json');
    const actualMcp = path.join(home, 'actual-mcp.json');
    write(target, '{"unrelated":true}');
    write(actualMcp, '{"mcpServers":{"foreign":{"command":"test"}}}');
    fs.chmodSync(target, 0o600);
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.symlinkSync(target, hook);
    fs.symlinkSync(actualMcp, mcp);
    const setup = install();
    expect(setup.apply(setup.plan({ cli: 'claude', action: 'setup' }).id)[0]).toMatchObject({
      ok: true,
    });
    expect(fs.lstatSync(hook).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(mcp).isSymbolicLink()).toBe(true);
    expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(JSON.parse(raw(target))).toMatchObject({
      unrelated: true,
      hooks: { SessionStart: [{}] },
    });
    expect(JSON.parse(raw(actualMcp)).mcpServers).toHaveProperty('foreign');
  });

  it('keeps planning for peers when a permission file is uneditable', () => {
    fs.mkdirSync(hook, { recursive: true });
    const setup = install();
    const plan = setup.plan({ action: 'setup' });
    expect(plan.entries).toContainEqual(
      expect.objectContaining({
        cli: 'claude',
        item: 'mcp',
        action: 'skip',
        reason: 'unreadable',
        path: hook,
      }),
    );
    expect(setup.apply(plan.id)).toContainEqual({ cli: 'codex', ok: true, notes: [] });
  });

  it('leaves an older installed skill alone during setup, refresh and removal', () => {
    const legacyBody = '---\nname: conduit\n---\nOld stub\n';
    const hash = createHash('sha256').update(legacyBody).digest('hex');
    const metadata = JSON.stringify({ owner, format: 0, hash });
    const olderSkill = legacyBody.replace('---\n', `---\nconduit-setup: ${metadata}\n`);
    write(skill, olderSkill);
    const record = path.join(owner, 'agent-setup-installed.json');
    write(record, JSON.stringify([[JSON.stringify(['claude', 'skill', skill]), true]]));
    const setup = install();
    const status = setup.status(null);
    expect(status.clis[0]?.items.skill).toEqual({ state: 'unsupported', path: '' });
    expect(status.attention).toEqual([]);
    for (const action of ['setup', 'remove', 'replace', 'adopt']) {
      expect(() => setup.plan({ cli: 'claude', item: 'skill', action })).toThrow(
        'Invalid agent setup request',
      );
    }
    const add = setup.plan({ cli: 'claude', action: 'setup' });
    expect(add.entries.map(({ item }) => item)).toEqual(['hook', 'mcp']);
    expect(setup.apply(add.id)[0]?.ok).toBe(true);
    expect(raw(skill)).toBe(olderSkill);
    setup.refresh();
    expect(raw(skill)).toBe(olderSkill);
    const remove = setup.plan({ cli: 'claude', action: 'remove' });
    expect(remove.entries.map(({ item }) => item)).toEqual(['hook', 'mcp']);
    expect(setup.apply(remove.id)[0]?.ok).toBe(true);
    expect(raw(skill)).toBe(olderSkill);
  });

  it('preserves an empty hooks object that the user created', () => {
    write(hook, '{"hooks":{}}');
    const setup = install();
    setup.apply(setup.plan({ cli: 'claude', action: 'setup', item: 'hook' }).id);
    setup.apply(setup.plan({ cli: 'claude', action: 'remove', item: 'hook' }).id);
    expect(JSON.parse(raw(hook))).toEqual({ hooks: {} });
  });

  it('removes a Conduit-created hook file after the last hook is removed', () => {
    const file = path.join(home, '.codex', 'hooks.json');
    const setup = install();
    setup.apply(setup.plan({ cli: 'codex', action: 'setup' }).id);
    expect(fs.existsSync(file)).toBe(true);
    expect(setup.apply(setup.plan({ cli: 'codex', action: 'remove' }).id)[0]).toMatchObject({
      ok: true,
    });
    expect(fs.existsSync(file)).toBe(false);
  });

  it('removes a Conduit-created hook file under a linked home', () => {
    if (process.platform === 'win32') return;
    const real = path.join(home, 'real-home');
    const linked = path.join(home, 'linked-home');
    fs.mkdirSync(real);
    fs.symlinkSync(real, linked);
    const setup = install(linked);
    setup.apply(setup.plan({ cli: 'codex', action: 'setup' }).id);
    expect(fs.existsSync(path.join(real, '.codex', 'hooks.json'))).toBe(true);
    expect(setup.apply(setup.plan({ cli: 'codex', action: 'remove' }).id)[0]).toMatchObject({
      ok: true,
    });
    expect(fs.existsSync(path.join(real, '.codex', 'hooks.json'))).toBe(false);
  });

  it('keeps a hook file the user turned into a link after Conduit created it', () => {
    if (process.platform === 'win32') return;
    const file = path.join(home, '.codex', 'hooks.json');
    const target = path.join(home, 'my-hooks.json');
    const setup = install();
    setup.apply(setup.plan({ cli: 'codex', action: 'setup' }).id);
    fs.renameSync(file, target);
    fs.symlinkSync(target, file);
    expect(setup.apply(setup.plan({ cli: 'codex', action: 'remove' }).id)[0]).toMatchObject({
      ok: true,
    });
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(JSON.parse(raw(target))).toEqual({});
  });

  it('keeps an edited matcher at startup and removes its owned hook on review', () => {
    const command = sessionStartCommand(agentRuntimePaths(owner).launcher, 'claude');
    const text = JSON.stringify({
      hooks: {
        SessionStart: [
          { matcher: 'startup', hooks: [{ type: 'command', command, timeout: 10 }] },
          { matcher: 'resume', hooks: [{ type: 'command', command: 'user-command' }] },
        ],
      },
    });
    write(hook, text);
    const setup = install();
    setup.refresh();
    expect(raw(hook)).toBe(text);
    expect(fs.existsSync(skill)).toBe(false);
    expect(readHook(hook, 'claude', owner).status.state).toBe('edited');
    expect(setup.apply(setup.plan({ cli: 'claude', action: 'remove' }).id)[0]).toMatchObject({
      ok: true,
    });
    expect(JSON.parse(raw(hook)).hooks.SessionStart).toEqual([
      { matcher: 'resume', hooks: [{ type: 'command', command: 'user-command' }] },
    ]);
  });

  it('skips a Codex command rewrite at startup and keeps an unrelated owner', () => {
    const file = path.join(home, '.codex', 'hooks.json');
    const text = JSON.stringify({
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: `/bin/sh '${agentRuntimePaths(owner).launcher}' session-context codex`,
              },
            ],
          },
        ],
      },
    });
    write(file, text);
    const foreign = sessionStartCommand(agentRuntimePaths(home).launcher, 'claude');
    write(
      hook,
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: foreign }] }] },
      }),
    );
    const existing = raw(hook);
    const setup = install();
    expect(readHook(file, 'codex', owner).status.state).toBe('outdated');
    setup.refresh();
    expect(raw(file)).toBe(text);
    expect(raw(hook)).toBe(existing);
  });
});
