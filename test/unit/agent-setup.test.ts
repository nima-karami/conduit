import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentRuntimePaths } from '../../server/mcp/hook-client-file';
import { createServerInstall } from '../../server/mcp/install';
import { readHook, readSkill } from '../../server/mcp/setup-items';
import { sessionStartCommand } from '../../src/claude-hook-settings';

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

function install() {
  return createServerInstall({
    homeDir: home,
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
  it('distinguishes unsupported, missing, foreign, unreadable, current, edited, outdated and other owners', () => {
    expect(readSkill(undefined, owner).status.state).toBe('unsupported');
    expect(readSkill(skill, owner).status.state).toBe('missing');
    write(skill, 'Other skill');
    expect(readSkill(skill, owner).status.state).toBe('foreign');
    write(hook, '{invalid');
    expect(readHook(hook, 'claude', owner).status.state).toBe('unreadable');

    readSkill(skill, owner).write?.(false);
    const current = raw(skill);
    expect(raw(path.join(`${path.dirname(skill)}.conduit-backup`, 'SKILL.md'))).toBe('Other skill');
    expect(readSkill(skill, owner).status.state).toBe('current');
    expect(readSkill(skill, home).status).toMatchObject({ state: 'other-conduit', owner });
    write(skill, `${current}Personal edits`);
    expect(readSkill(skill, owner).status.state).toBe('edited');

    const older = '---\nname: conduit\n---\nOld stub\n';
    const hash = createHash('sha256').update(older).digest('hex');
    write(
      skill,
      older.replace('---\n', `---\nconduit-setup: ${JSON.stringify({ owner, format: 0, hash })}\n`),
    );
    expect(readSkill(skill, owner).status.state).toBe('outdated');
    install().refresh();
    expect(raw(skill)).toBe(current);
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
    fs.unlinkSync(skill);
    fs.rmdirSync(path.dirname(skill));
    expect(setup.status(null).attention).toEqual([
      { cli: 'claude', item: 'skill', state: 'missing' },
    ]);
    expect(setup.apply(setup.plan({ cli: 'claude', action: 'remove' }).id)[0]?.ok).toBe(true);
    expect(JSON.parse(raw(mcp))).toEqual({ mcpServers: { foreign: { command: 'another' } } });
    expect(raw(hook)).toContain('mcp__conduit');
  });
});
